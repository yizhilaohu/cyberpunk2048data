/**
 * 校验规则的实现。每个 check 函数只管一类规则，往 ctx 里加问题。
 */
import { describeAliasUse, scanRecordAliases } from '../aliases.ts';
import { isExclusion } from '../graph.ts';
import { compareIds, idPrefix } from '../ids.ts';
import { getId, getInt, getList, getStr, isEmptyValue, type Rec } from '../model.ts';
import { EXTRA_KEY, LIST_TYPES, type EntityDef, type EntityName, type FieldDef } from '../schema.ts';
import {
  BY_DEFINITION,
  INHIBIT,
  PREREQUISITE,
  PUSH_RELATIONS,
  REVERSED_MARK,
  STARTED,
  UNSTARTED,
  type Ctx,
} from './context.ts';

const ENTITY_LISTS: [EntityName, (c: Ctx) => Rec[]][] = [
  ['node', (c) => c.ds.nodes],
  ['edge', (c) => c.ds.edges],
  ['ending', (c) => c.ds.endings],
  ['tombstone', (c) => c.ds.tombstones],
  ['source', (c) => c.ds.sources],
  ['citation', (c) => c.ds.citations],
];

function label(entity: EntityDef, rec: Rec, i: number): string {
  const id = getId(rec);
  return id === '' ? `${entity.label}第 ${i + 1} 条` : `${entity.label} ${id}`;
}

// ---------------------------------------------------------------- 字段与写法

export function checkFields(ctx: Ctx): void {
  for (const [name, list] of ENTITY_LISTS) {
    const entity = ctx.schema.entities[name];
    const records = list(ctx);
    const seen = new Map<string, number>();
    const known = new Set(entity.fields.map((f) => f.key));
    known.add(EXTRA_KEY);
    records.forEach((rec, i) => {
      const id = getId(rec);
      const where = label(entity, rec, i);
      // 编号格式
      if (id !== '') {
        let pattern = entity.idPattern;
        if (name === 'tombstone') {
          const kind = getStr(rec, 'kind');
          pattern = kind === '节点' ? ctx.schema.entities.node.idPattern : kind === '连线' ? ctx.schema.entities.edge.idPattern : undefined;
        }
        if (pattern && !pattern.test(id)) ctx.add('id.format', name, id, `${where}：编号“${id}”不合 ${pattern.source}`);
        if (!entity.log) seen.set(id, (seen.get(id) ?? 0) + 1);
      }
      for (const f of entity.storedFields) checkValue(ctx, entity, f, rec, where);
      for (const k of Object.keys(rec)) {
        if (!known.has(k)) ctx.add('field.unknown', name, id || undefined, `${where}：字段表里没有“${k}”`);
      }
    });
    for (const [id, n] of seen) if (n > 1) ctx.add('id.duplicate', name, id, `${entity.label}编号 ${id} 出现 ${n} 次`);
    // 别名不逐条报，每个（字段、别名）汇总一条。
    for (const u of scanRecordAliases(entity, records, ctx.schema, false)) {
      ctx.add('field.alias', name, undefined, `${describeAliasUse(u, ctx.schema)}；运行 pnpm cli fmt 统一`);
    }
  }
}

function checkValue(ctx: Ctx, entity: EntityDef, f: FieldDef, rec: Rec, where: string): void {
  const v = rec[f.key];
  const id = getId(rec) || undefined;
  const e = entity.name;
  if (isEmptyValue(v)) {
    if (f.required) ctx.add('field.required', e, id, `${where}：“${f.label}”为空`);
    return;
  }
  if (f.type === 'integer') {
    if (typeof v !== 'number' || !Number.isInteger(v)) ctx.add('field.integer', e, id, `${where}：“${f.label}”应为整数，现在是“${String(v)}”`);
    return;
  }
  if (f.type === 'enum') {
    const vocab = ctx.schema.vocab[f.vocab!]!;
    // 别名（旧写法）不算错，由 checkFields 汇总成一条提示。
    if (typeof v !== 'string' || (!vocab.set.has(v) && !vocab.aliases.has(v))) {
      ctx.add('field.enum', e, id, `${where}：“${f.label}”的“${String(v)}”不在词表里（可用：${vocab.values.join('、')}）`);
    }
    return;
  }
  if (LIST_TYPES.has(f.type)) {
    const items = getList(rec, f.key);
    if (f.maxItems !== undefined && items.length > f.maxItems) {
      ctx.add('field.list_too_long', e, id, `${where}：“${f.label}”有 ${items.length} 个，最多 ${f.maxItems} 个`);
    }
    for (const item of items) checkCode(ctx, entity, f, item, rec, where);
    return;
  }
  if (typeof v === 'string') checkCode(ctx, entity, f, v, rec, where);
}

function checkCode(ctx: Ctx, entity: EntityDef, f: FieldDef, code: string, rec: Rec, where: string): void {
  const id = getId(rec) || undefined;
  const e = entity.name;
  const tax = ctx.taxonomy;
  switch (f.type) {
    case 'direction':
    case 'direction_list': {
      if (!tax) return;
      if (tax.directions.has(code)) return;
      const legacy = tax.legacy.get(code);
      if (legacy && f.allowLegacy) {
        // 原技术方向本来就该是导入时的旧编号，不提示。
        if (f.importDefault === undefined) {
          const how = legacy.rule === 'per_node' ? '逐个节点判定' : '整组改到目标';
          ctx.add('direction.legacy', e, id, `${where}：“${f.label}”${code} 是旧编号，待重新归类（去向 ${legacy.to.join('/')}，${how}）`);
        }
        return;
      }
      ctx.add('direction.unknown', e, id, `${where}：“${f.label}”里的方向编号 ${code} 不存在${legacy ? '（旧编号不能用在这一栏）' : ''}`);
      return;
    }
    case 'skill_list':
      if (tax && !tax.skills.has(code)) ctx.add('skill.unknown', e, id, `${where}：“${f.label}”里的技能编号 ${code} 不存在`);
      return;
    case 'node_ref':
    case 'node_list':
      if (!ctx.index.nodeById.has(code)) ctx.add('ref.dangling', e, id, `${where}：“${f.label}”${code} 不是现存的节点`);
      return;
    case 'source_ref':
      if (!ctx.ds.sources.some((s) => getId(s) === code)) ctx.add('ref.dangling', e, id, `${where}：“${f.label}”${code} 不在文献库里`);
      return;
    case 'graph_ref':
      if (!ctx.index.nodeById.has(code) && !ctx.index.edgeById.has(code) && !ctx.index.endingById.has(code)) {
        ctx.add('ref.dangling', e, id, `${where}：“${f.label}”${code} 不是现存的节点、连线或终局`);
      }
      return;
    default:
      return;
  }
}

// ---------------------------------------------------------------- 节点

export function checkNodes(ctx: Ctx): void {
  const [lo, hi] = ctx.opts.yearRange;
  const tax = ctx.taxonomy;
  for (const n of ctx.ds.nodes) {
    const id = getId(n);
    const year = getInt(n, 'year');
    const ymin = getInt(n, 'year_min');
    const ymax = getInt(n, 'year_max');
    for (const [k, v] of [['粗略年份', year], ['年份下限', ymin], ['年份上限', ymax]] as const) {
      if (v !== undefined && (v < lo || v > hi)) ctx.add('node.year_range', 'node', id, `节点 ${id}：${k} ${v} 不在 ${lo}–${hi} 之间`);
    }
    const hasMin = !isEmptyValue(n.year_min);
    const hasMax = !isEmptyValue(n.year_max);
    if (hasMin !== hasMax) ctx.add('node.year_bounds', 'node', id, `节点 ${id}：年份下限和上限只填了一个`);
    else if (ymin !== undefined && ymax !== undefined) {
      if (ymin > ymax) ctx.add('node.year_bounds', 'node', id, `节点 ${id}：年份下限 ${ymin} 大于上限 ${ymax}`);
      else if (year !== undefined && (year < ymin || year > ymax)) {
        ctx.add('node.year_bounds', 'node', id, `节点 ${id}：粗略年份 ${year} 不在 ${ymin}–${ymax} 之间`);
      }
    }

    const type = ctx.nodeType(n);
    const eventType = getStr(n, 'event_type');
    if (type === '事件' && eventType === undefined) ctx.add('node.event_type', 'node', id, `节点 ${id}：事件节点没写事件类型`);
    if (type !== '事件' && eventType !== undefined) ctx.add('node.event_type', 'node', id, `节点 ${id}：节点类型是“${type}”，却写了事件类型“${eventType}”`);

    const threshold = getStr(n, 'threshold');
    const step = n.step;
    if (threshold !== undefined) {
      const t = ctx.index.nodeById.get(threshold);
      if (t) {
        if (ctx.nodeType(t) !== '门槛') ctx.add('node.threshold', 'node', id, `节点 ${id}：所属门槛 ${threshold} 是${ctx.nodeType(t)}，不是门槛`);
        if (threshold === id) ctx.add('node.threshold', 'node', id, `节点 ${id}：所属门槛是它自己`);
      } else if (tax && !tax.directions.has(threshold) && !tax.legacy.has(threshold)) {
        ctx.add('node.threshold', 'node', id, `节点 ${id}：所属门槛 ${threshold} 既不是节点也不是方向编号`);
      }
    }
    if (type === '门槛' && (threshold !== undefined || !isEmptyValue(step))) {
      ctx.add('node.ladder_fields', 'node', id, `节点 ${id}：门槛节点不应写所属门槛或阶梯序号`);
    } else if (type === '里程碑' && (threshold === undefined || isEmptyValue(step))) {
      ctx.add('node.ladder_fields', 'node', id, `节点 ${id}：里程碑缺${threshold === undefined ? '所属门槛' : '阶梯序号'}`);
    } else if (!isEmptyValue(step) && threshold === undefined) {
      ctx.add('node.ladder_fields', 'node', id, `节点 ${id}：写了阶梯序号却没写所属门槛`);
    }

    const home = getStr(n, 'home_ending');
    if (home !== undefined && !ctx.index.endingById.has(home)) {
      ctx.add('node.home_ending', 'node', id, `节点 ${id}：所属终局“${home}”不是已知的终局`);
    }
  }
}

// ---------------------------------------------------------------- 连线

/** 一对节点的无序键（编号小的在前）。 */
function pairKey(a: string, b: string): string {
  return compareIds(a, b) <= 0 ? `${a}\u0000${b}` : `${b}\u0000${a}`;
}

export function checkEdges(ctx: Ctx): void {
  const pairs = new Map<string, string[]>();
  /** 无序节点对 → 这对节点之间的互斥线编号。 */
  const exclusionPairs = new Map<string, string[]>();
  /** 无序节点对 → 这对节点之间的前提线、促进线（不分方向）。 */
  const pushPairs = new Map<string, Rec[]>();
  for (const e of ctx.ds.edges) {
    const id = getId(e);
    const from = getStr(e, 'from');
    const to = getStr(e, 'to');
    const rel = getStr(e, 'relation');
    if (isExclusion(e)) {
      // 互斥线没有方向、不是路：不查年份颠倒，不进 edge.duplicate；查两端的先后、自环和同一对重复。
      if (from !== undefined && from === to) {
        ctx.add('edge.exclusion_self_loop', 'edge', id, `连线 ${id}：互斥线两端都是 ${from}`);
      } else if (from !== undefined && to !== undefined) {
        if (compareIds(from, to) > 0) ctx.add('edge.exclusion_order', 'edge', id, `连线 ${id}：互斥线的起点 ${from} 编号大于终点 ${to}，应写成 ${to} 互斥 ${from}`);
        const k = pairKey(from, to);
        const l = exclusionPairs.get(k);
        if (l) l.push(id);
        else exclusionPairs.set(k, [id]);
      }
      // 互斥线可以写“按定义”：两个节点是同一件事的“成”与“不成”时，互斥就是定义上的。
      continue;
    }
    if (from !== undefined && to !== undefined && from !== to && PUSH_RELATIONS.has(rel ?? '')) {
      const k = pairKey(from, to);
      const l = pushPairs.get(k);
      if (l) l.push(e);
      else pushPairs.set(k, [e]);
    }
    if (from !== undefined && from === to) ctx.add('edge.self_loop', 'edge', id, `连线 ${id}：起点终点都是 ${from}`);
    if (from !== undefined && to !== undefined) {
      const k = `${from}\u0000${to}`;
      const l = pairs.get(k);
      if (l) l.push(id);
      else pairs.set(k, [id]);
    }
    if (getStr(e, 'basis_type') === BY_DEFINITION && rel !== PREREQUISITE) {
      ctx.add('edge.by_definition', 'edge', id, `连线 ${id}：关系是“${rel ?? ''}”，依据种类却是“按定义”`);
    }
    const span = ctx.span(e);
    const marked = (getStr(e, 'note') ?? '').includes(REVERSED_MARK);
    const maintenance = ctx.isMaintenance(e);
    if (span !== undefined && span < 0 && !maintenance) {
      ctx.add('edge.reversed', 'edge', id, `连线 ${id}：${from}（${ctx.year(from!)}）→ ${to}（${ctx.year(to!)}）`);
      if (!marked) ctx.add('edge.reversed_unmarked', 'edge', id, `连线 ${id}：年份颠倒（${ctx.year(from!)} → ${ctx.year(to!)}），注意栏没标“年份颠倒”`);
    } else if (maintenance && marked) {
      ctx.add('edge.reversed_marker_stale', 'edge', id, `连线 ${id}：注意栏写了“年份颠倒”，但终点 ${to} 是持续型节点，这条线作用在它能否一直保持上，不算颠倒`);
    } else if (span !== undefined && marked) {
      ctx.add('edge.reversed_marker_stale', 'edge', id, `连线 ${id}：注意栏写了“年份颠倒”，现在是 ${ctx.year(from!)} → ${ctx.year(to!)}`);
    }
  }
  for (const [k, ids] of pairs) {
    if (ids.length > 1) {
      const [from, to] = k.split('\u0000');
      ctx.add('edge.duplicate', 'edge', ids[0], `${from} → ${to} 有 ${ids.length} 条线：${ids.join('、')}`);
    }
  }
  for (const [k, ids] of exclusionPairs) {
    const [a, b] = k.split('\u0000');
    if (ids.length > 1) ctx.add('edge.exclusion_duplicate', 'edge', ids[0], `${a} 与 ${b} 之间有 ${ids.length} 条互斥线：${ids.join('、')}`);
    const conflicting = pushPairs.get(k);
    if (conflicting) {
      const what = conflicting.map((e) => `${getStr(e, 'relation')}线 ${getId(e)}（${getStr(e, 'from')} → ${getStr(e, 'to')}）`).join('、');
      ctx.add('edge.exclusion_conflict', 'edge', ids[0], `连线 ${ids[0]}：${a} 与 ${b} 互斥，之间却又有${what}`);
    }
  }
}

// ---------------------------------------------------------------- 终局

export function checkEndings(ctx: Ctx): void {
  for (const d of ctx.ds.endings) {
    const id = getId(d);
    const family = getStr(d, 'family');
    if (family !== undefined && family !== idPrefix(id)) {
      ctx.add('ending.family', 'ending', id, `终局 ${id}：家族字母“${family}”与编号不一致`);
    }
    if (getList(d, 'nodes').length === 0) ctx.add('ending.no_terminal', 'ending', id, `终局 ${id}${getStr(d, 'name') ? ` ${getStr(d, 'name')}` : ''}：没有终点节点`);
  }
}

// ---------------------------------------------------------------- 墓碑记录

export function checkTombstones(ctx: Ctx): void {
  // 编号 → 最后一条墓碑记录（合并链按最新的处理走）。
  const latest = new Map<string, Rec>();
  for (const t of ctx.ds.tombstones) latest.set(getId(t), t);
  const live = (id: string) => ctx.index.nodeById.has(id) || ctx.index.edgeById.has(id);
  const reported = new Set<string>();
  ctx.ds.tombstones.forEach((t, i) => {
    const id = getId(t);
    const action = getStr(t, 'action');
    const target = getStr(t, 'merged_into');
    const where = `墓碑记录第 ${i + 1} 条（${id}）`;
    if (action === '合并') {
      if (target === undefined) ctx.add('tombstone.merge_target', 'tombstone', id, `${where}：处理为“合并”却没写并入哪个编号`);
      else {
        let cur = target;
        const visited = new Set<string>([id]);
        while (!live(cur)) {
          const next = latest.get(cur);
          const nextTarget = next ? getStr(next, 'merged_into') : undefined;
          if (!next || getStr(next, 'action') !== '合并' || nextTarget === undefined || visited.has(cur)) {
            ctx.add('tombstone.merge_target', 'tombstone', id, `${where}：并入的 ${target} 沿合并链找不到现存的记录`);
            break;
          }
          visited.add(cur);
          cur = nextTarget;
        }
      }
    } else if (action !== undefined && target !== undefined) {
      ctx.add('tombstone.merge_target', 'tombstone', id, `${where}：处理为“${action}”却写了并入编号 ${target}`);
    }
    if (id !== '' && live(id) && !reported.has(id)) {
      reported.add(id);
      ctx.add('tombstone.reused', 'tombstone', id, `${id} 曾被${action ?? '处理'}，现在又是一条现存${ctx.index.nodeById.has(id) ? '节点' : '连线'}的编号`);
    }
  });
}

// ---------------------------------------------------------------- 图结构

/** 前提线子图的强连通分量（Tarjan，迭代写法，不怕深递归）。返回成环的分量。 */
export function prerequisiteCycles(ctx: Ctx): string[][] {
  const adj = new Map<string, string[]>();
  for (const e of ctx.ds.edges) {
    if (getStr(e, 'relation') !== PREREQUISITE) continue;
    const from = getStr(e, 'from');
    const to = getStr(e, 'to');
    if (from === undefined || to === undefined) continue;
    const l = adj.get(from);
    if (l) l.push(to);
    else adj.set(from, [to]);
  }
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const out: string[][] = [];
  let counter = 0;
  for (const root of [...adj.keys()].sort(compareIds)) {
    if (index.has(root)) continue;
    const work: [string, number][] = [[root, 0]];
    index.set(root, counter);
    low.set(root, counter++);
    stack.push(root);
    onStack.add(root);
    while (work.length > 0) {
      const top = work[work.length - 1]!;
      const [v, i] = top;
      const next = adj.get(v) ?? [];
      if (i < next.length) {
        top[1]++;
        const w = next[i]!;
        if (!index.has(w)) {
          index.set(w, counter);
          low.set(w, counter++);
          stack.push(w);
          onStack.add(w);
          work.push([w, 0]);
        } else if (onStack.has(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!));
        continue;
      }
      work.pop();
      if (work.length > 0) {
        const parent = work[work.length - 1]![0];
        low.set(parent, Math.min(low.get(parent)!, low.get(v)!));
      }
      if (low.get(v) === index.get(v)) {
        const comp: string[] = [];
        let w: string;
        do {
          w = stack.pop()!;
          onStack.delete(w);
          comp.push(w);
        } while (w !== v);
        if (comp.length > 1 || (adj.get(v) ?? []).includes(v)) out.push(comp.sort(compareIds));
      }
    }
  }
  return out.sort((a, b) => compareIds(a[0]!, b[0]!));
}

export function checkStructure(ctx: Ctx): void {
  const { index } = ctx;
  for (const comp of prerequisiteCycles(ctx)) {
    ctx.add('graph.prerequisite_cycle', 'node', comp[0], `这些节点之间的前提线成环：${comp.join('、')}`);
  }
  // 能走到终点节点的节点：从终点节点沿线反向走。
  const reach = new Set<string>();
  const queue: string[] = [];
  // 图结构按编号去重后看（编号重复的只看第一条，重复本身由 id.duplicate 报告）。
  const nodes = [...index.nodeById.values()];
  for (const n of nodes) {
    const id = getId(n);
    if (index.isTerminal(id) && !reach.has(id)) {
      reach.add(id);
      queue.push(id);
    }
  }
  while (queue.length > 0) {
    const v = queue.pop()!;
    for (const e of index.inEdges(v)) {
      const u = getStr(e, 'from');
      if (u !== undefined && !reach.has(u)) {
        reach.add(u);
        queue.push(u);
      }
    }
  }
  const { startedCutoff, strictStartedYear } = ctx.opts;
  for (const n of nodes) {
    const id = getId(n);
    const ins = index.inEdges(id);
    const outs = index.outEdges(id);
    const terminal = index.isTerminal(id);
    if (ins.length === 0 && outs.length === 0) {
      const excl = index.exclusionEdges(id).length;
      ctx.add('graph.isolated', 'node', id, `节点 ${id} ${getStr(n, 'name') ?? ''}：${excl > 0 ? `除了 ${excl} 条互斥线，` : ''}一条线都没有`);
    }
    if (outs.length === 0 && !terminal) ctx.add('graph.dead_end', 'node', id, `节点 ${id} ${getStr(n, 'name') ?? ''}：没有去路，也不是终点节点`);
    if (!reach.has(id)) ctx.add('graph.unreachable_terminal', 'node', id, `节点 ${id} ${getStr(n, 'name') ?? ''}：沿任何线都走不到终点节点`);

    const status = getStr(n, 'status');
    const year = getInt(n, 'year');
    const pushIn = ins.some((e) => PUSH_RELATIONS.has(getStr(e, 'relation') ?? ''));
    if (status === UNSTARTED && !pushIn) {
      const onlyInhibit = outs.length > 0 && outs.every((e) => getStr(e, 'relation') === INHIBIT);
      ctx.add('node.unstarted_no_incoming', 'node', id, `节点 ${id} ${getStr(n, 'name') ?? ''}（${year ?? '?'}）${onlyInhibit ? '：只有抑制出线，按规矩可以不推' : ''}`);
    }
    if (status !== undefined && STARTED.has(status) && year !== undefined) {
      if (year > startedCutoff) {
        ctx.add('node.started_late', 'node', id, `节点 ${id} ${getStr(n, 'name') ?? ''}：${status}，${year}${pushIn ? '' : '（没有前提或促进来路）'}`);
        if (ins.length === 0) ctx.add('node.started_late_no_incoming', 'node', id, `节点 ${id}：${status}，${year}，没有任何来路`);
      }
      if (status === '已起步' && year >= strictStartedYear) {
        ctx.add('node.started_after_strict', 'node', id, `节点 ${id} ${getStr(n, 'name') ?? ''}：${year} 年却判为已起步`);
      }
    }
  }
}

/** 阶梯：所属门槛相同的节点（门槛节点本身是阶梯的顶）。 */
export function checkLadders(ctx: Ctx): void {
  const ladders = new Map<string, Rec[]>();
  for (const n of ctx.index.nodeById.values()) {
    const t = getStr(n, 'threshold');
    if (t === undefined) continue;
    const l = ladders.get(t);
    if (l) l.push(n);
    else ladders.set(t, [n]);
  }
  for (const [t, members] of [...ladders].sort((a, b) => compareIds(a[0], b[0]))) {
    const withStep = members.filter((m) => getInt(m, 'step') !== undefined).sort((a, b) => getInt(a, 'step')! - getInt(b, 'step')! || compareIds(getId(a), getId(b)));
    for (let i = 1; i < withStep.length; i++) {
      const a = withStep[i - 1]!;
      const b = withStep[i]!;
      const sa = getInt(a, 'step')!;
      const sb = getInt(b, 'step')!;
      if (sa === sb) ctx.add('ladder.step_collision', 'node', getId(b), `阶梯 ${t}：${getId(a)} 和 ${getId(b)} 的阶梯序号都是 ${sa}`);
      const ya = getInt(a, 'year');
      const yb = getInt(b, 'year');
      if (sb > sa && ya !== undefined && yb !== undefined && yb < ya) {
        ctx.add('ladder.year_order', 'node', getId(b), `阶梯 ${t}：第 ${sb} 级 ${getId(b)}（${yb}）早于第 ${sa} 级 ${getId(a)}（${ya}）`);
      }
    }
    const top = ctx.index.nodeById.get(t);
    const ty = top ? getInt(top, 'year') : undefined;
    if (ty !== undefined) {
      // 只看台阶（有阶梯序号的）；挂在门槛下面、没有序号的事件（如后果反弹）本来就可以晚于门槛。
      for (const m of withStep) {
        const y = getInt(m, 'year');
        if (y !== undefined && y > ty) ctx.add('ladder.after_threshold', 'node', getId(m), `节点 ${getId(m)}（${y}）晚于它所属的门槛 ${t}（${ty}）`);
      }
    }
  }
  // 阶梯线：两端是同一阶梯的台阶，或一端是台阶、另一端是它所属的门槛。
  const stepOf = (n: Rec) => (getInt(n, 'step') !== undefined ? getStr(n, 'threshold') : undefined);
  for (const e of ctx.index.edgeById.values()) {
    if (isExclusion(e)) continue; // 互斥线没有方向，不查颠倒
    const from = ctx.index.nodeById.get(getStr(e, 'from') ?? '');
    const to = ctx.index.nodeById.get(getStr(e, 'to') ?? '');
    if (!from || !to) continue;
    const tf = stepOf(from);
    const tt = stepOf(to);
    const sameLadder = (tf !== undefined && tf === tt) || (tf !== undefined && tf === getId(to)) || (tt !== undefined && tt === getId(from));
    if (!sameLadder) continue;
    const span = ctx.span(e);
    if (span !== undefined && span < 0) {
      ctx.add('ladder.reversed_edge', 'edge', getId(e), `连线 ${getId(e)}：阶梯内 ${getId(from)}（${getInt(from, 'year')}）→ ${getId(to)}（${getInt(to, 'year')}）年份颠倒`);
    }
  }
}
