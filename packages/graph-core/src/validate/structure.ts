/**
 * 结构检查与结构指标：只沿前提线和促进线（下称“推动线”）看图。
 *
 * 抑制线说的是“让终点更难或更晚”，不能把起点带到终点，所以这里不把它当路；互斥线没有方向，也不是路。
 * 原有的 graph.unreachable_terminal 沿任何线走（含抑制线），口径不变；这里另给只按推动线的口径。
 *
 * 终局的上游有两种口径：
 * - 全路径：从它的终点节点沿推动线一直反向走。终局之间“谁的终点节点推动谁”也算在内（规则 ending.same_upstream 用它）。
 * - 直接指向：走到别的终局的终点节点时，把那个节点算进来，但不再越过它往上走。一个终局的终点节点推动另一个终局时，
 *   前者的整个上游不会都算成后者的上游；区分度和重合度两种口径都给。
 *
 * 算一次，存在 ctx 上，检查和检查总览共用。
 */
import { compareIds } from '../ids.ts';
import { getId, getInt, getList, getStr, type Rec } from '../model.ts';
import { INHIBIT, PUSH_RELATIONS, type Ctx } from './context.ts';
import { fixed, median, num, pct } from './format.ts';
import type { Metric } from './types.ts';

export interface StructureInfo {
  /** 全部节点编号，按编号排序。 */
  ids: string[];
  /** 推动线的去路、来路：节点编号 → 节点编号（去重，按编号排序）。 */
  out: Map<string, string[]>;
  in: Map<string, string[]>;
  /** 推动线成环的强连通分量（分量内按编号排序；分量按第一个编号排序）。 */
  cycles: string[][];
  /** 终局编号 → 它的上游节点（全路径口径，含它自己的终点节点）。 */
  upstream: Map<string, Set<string>>;
  /** 节点编号 → 上游里有它的终局编号（全路径口径）。 */
  reach: Map<string, Set<string>>;
  /** 同上，直接指向口径（不越过别的终局的终点节点）。 */
  upstreamDirect: Map<string, Set<string>>;
  reachDirect: Map<string, Set<string>>;
  /** 串联节点：推动线只连着一个前驱、一个后继，没有抑制线和互斥线，也不是终点节点。收缩它们不改变图的分叉结构。 */
  beads: Set<string>;
}

const cache = new WeakMap<Ctx, StructureInfo>();

export function structureOf(ctx: Ctx): StructureInfo {
  let s = cache.get(ctx);
  if (!s) {
    s = analyze(ctx);
    cache.set(ctx, s);
  }
  return s;
}

function analyze(ctx: Ctx): StructureInfo {
  const { index } = ctx;
  const ids = [...index.nodeById.keys()].sort(compareIds);
  const outSet = new Map<string, Set<string>>();
  const inSet = new Map<string, Set<string>>();
  // 找环用的出线不含维持线：维持线作用在持续型节点成立以后能否一直保持上，不是它成立的原因，不构成循环论证。
  const cycleOutSet = new Map<string, Set<string>>();
  for (const id of ids) {
    outSet.set(id, new Set());
    inSet.set(id, new Set());
    cycleOutSet.set(id, new Set());
  }
  for (const e of index.edgeById.values()) {
    if (!PUSH_RELATIONS.has(getStr(e, 'relation') ?? '')) continue;
    const a = getStr(e, 'from') ?? '';
    const b = getStr(e, 'to') ?? '';
    if (a === b || !outSet.has(a) || !inSet.has(b)) continue;
    outSet.get(a)!.add(b);
    inSet.get(b)!.add(a);
    if (!ctx.isMaintenance(e)) cycleOutSet.get(a)!.add(b);
  }
  const sorted = (m: Map<string, Set<string>>) => new Map([...m].map(([k, v]) => [k, [...v].sort(compareIds)]));
  const out = sorted(outSet);
  const inn = sorted(inSet);
  const cycleOut = sorted(cycleOutSet);

  const endings = [...index.endingById.values()].sort((a, b) => compareIds(getId(a), getId(b)));
  const walk = (direct: boolean) => {
    const upstream = new Map<string, Set<string>>();
    const reach = new Map<string, Set<string>>();
    for (const id of ids) reach.set(id, new Set());
    for (const d of endings) {
      const eid = getId(d);
      const own = new Set(getList(d, 'nodes').filter((t) => index.nodeById.has(t)));
      const seen = new Set<string>(own);
      const stack = [...own];
      while (stack.length > 0) {
        const v = stack.pop()!;
        for (const u of inn.get(v) ?? []) {
          if (seen.has(u)) continue;
          seen.add(u);
          // 直接指向口径：别的终局的终点节点算进来，但不越过它往上走。
          if (direct && !own.has(u) && index.isTerminal(u)) continue;
          stack.push(u);
        }
      }
      upstream.set(eid, seen);
      for (const n of seen) reach.get(n)!.add(eid);
    }
    return { upstream, reach };
  };
  const full = walk(false);
  const direct = walk(true);

  const beads = new Set<string>();
  for (const id of ids) {
    if (index.isTerminal(id) || (inn.get(id)?.length ?? 0) !== 1 || (out.get(id)?.length ?? 0) !== 1) continue;
    const touchesInhibit = [...index.outEdges(id), ...index.inEdges(id)].some((e) => getStr(e, 'relation') === INHIBIT);
    if (touchesInhibit || (index.exclusions.get(id)?.length ?? 0) > 0) continue;
    beads.add(id);
  }

  return { ids, out, in: inn, cycles: stronglyConnected(ids, cycleOut), upstream: full.upstream, reach: full.reach, upstreamDirect: direct.upstream, reachDirect: direct.reach, beads };
}

/** Tarjan 强连通分量（迭代写法，避免深递归），只返回含两个及以上节点的分量。 */
function stronglyConnected(ids: string[], out: Map<string, string[]>): string[][] {
  let counter = 0;
  const num = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const result: string[][] = [];
  for (const root of ids) {
    if (num.has(root)) continue;
    const work: { v: string; i: number }[] = [{ v: root, i: 0 }];
    num.set(root, counter);
    low.set(root, counter);
    counter++;
    stack.push(root);
    onStack.add(root);
    while (work.length > 0) {
      const top = work[work.length - 1]!;
      const succ = out.get(top.v) ?? [];
      if (top.i < succ.length) {
        const w = succ[top.i++]!;
        if (!num.has(w)) {
          num.set(w, counter);
          low.set(w, counter);
          counter++;
          stack.push(w);
          onStack.add(w);
          work.push({ v: w, i: 0 });
        } else if (onStack.has(w)) {
          low.set(top.v, Math.min(low.get(top.v)!, num.get(w)!));
        }
        continue;
      }
      work.pop();
      if (work.length > 0) {
        const parent = work[work.length - 1]!.v;
        low.set(parent, Math.min(low.get(parent)!, low.get(top.v)!));
      }
      if (low.get(top.v) === num.get(top.v)) {
        const comp: string[] = [];
        let w: string;
        do {
          w = stack.pop()!;
          onStack.delete(w);
          comp.push(w);
        } while (w !== top.v);
        if (comp.length > 1) result.push(comp.sort(compareIds));
      }
    }
  }
  return result.sort((a, b) => compareIds(a[0]!, b[0]!));
}

const LISTED = 12;

function label(ctx: Ctx, id: string): string {
  return `${id}（${ctx.year(id) ?? '?'}）`;
}

function familyOf(d: Rec): string {
  return getStr(d, 'family') ?? getId(d).replace(/[0-9]+$/, '');
}

/** 只沿推动线的结构检查。 */
export function checkPushStructure(ctx: Ctx): void {
  const { index, opts } = ctx;
  const s = structureOf(ctx);
  for (const comp of s.cycles) {
    const members = new Set(comp);
    const shown = comp.slice(0, LISTED).map((id) => label(ctx, id)).join('、') + (comp.length > LISTED ? ` 等 ${comp.length} 个` : '');
    // 环里不向后走（终点年份不晚于起点）的推动线：要断环，多半从这些线下手。
    const cut: string[] = [];
    for (const a of comp) {
      for (const e of index.outEdges(a)) {
        const b = getStr(e, 'to') ?? '';
        if (!members.has(b) || !PUSH_RELATIONS.has(getStr(e, 'relation') ?? '') || ctx.isMaintenance(e)) continue;
        const span = ctx.span(e);
        if (span !== undefined && span <= 0) cut.push(`${getId(e)}（${a} → ${b}）`);
      }
    }
    cut.sort((x, y) => compareIds(x.split('（')[0]!, y.split('（')[0]!));
    const cutText = cut.length === 0 ? '' : `；环里不向后走的线：${cut.slice(0, 8).join('、')}${cut.length > 8 ? ` 等 ${cut.length} 条` : ''}`;
    ctx.add('graph.push_cycle', 'node', comp[0], `这些节点之间的前提线和促进线成环（${comp.length} 个）：${shown}${cutText}`);
  }
  for (const id of s.ids) {
    if ((s.reach.get(id)?.size ?? 0) > 0) continue;
    const n = index.nodeById.get(id)!;
    const outs = index.outEdges(id);
    const onlyInhibit = outs.length > 0 && outs.every((e) => getStr(e, 'relation') === INHIBIT);
    ctx.add('graph.unreachable_push', 'node', id, `节点 ${id} ${getStr(n, 'name') ?? ''}（${getInt(n, 'year') ?? '?'}）${onlyInhibit ? '：只有抑制出线' : outs.length === 0 ? '：没有去路' : ''}`);
  }
  for (const id of s.ids) {
    const ends = index.endingsOfNode.get(id);
    const n = index.nodeById.get(id)!;
    const y = getInt(n, 'year');
    if (!ends || ends.length === 0 || y === undefined || y >= opts.terminalMinYear) continue;
    ctx.add('ending.early_terminal', 'node', id, `节点 ${id} ${getStr(n, 'name') ?? ''}（${y}）是终局 ${ends.map((d) => `${getId(d)} ${getStr(d, 'name') ?? ''}`).join('、')} 的终点节点，早于 ${opts.terminalMinYear} 年`);
  }
  const ends = [...s.upstream].filter(([, set]) => set.size > 0);
  const endingName = (id: string) => getStr(index.endingById.get(id)!, 'name') ?? '';
  for (let i = 0; i < ends.length; i++) {
    for (let j = i + 1; j < ends.length; j++) {
      const [a, sa] = ends[i]!;
      const [b, sb] = ends[j]!;
      if (sa.size !== sb.size || [...sa].some((x) => !sb.has(x))) continue;
      const termA = new Set(getList(index.endingById.get(a)!, 'nodes'));
      const shared = getList(index.endingById.get(b)!, 'nodes').filter((t) => termA.has(t));
      ctx.add('ending.same_upstream', 'ending', a, `终局 ${a} ${endingName(a)} 和 ${b} ${endingName(b)} 的上游完全相同：沿前提促进线，通向其中一个的节点也都通向另一个${shared.length > 0 ? `（共用终点节点 ${shared.join('、')}）` : ''}`);
    }
  }
  for (const id of s.ids) {
    const n = index.nodeById.get(id)!;
    const y = getInt(n, 'year');
    if (getStr(n, 'status') === '已达成' && y !== undefined && y > opts.now) ctx.add('node.achieved_after_now', 'node', id, `节点 ${id} ${getStr(n, 'name') ?? ''}：已达成，${y}`);
  }
}

function minMedMax(xs: number[]): string {
  return xs.length === 0 ? '0 / 0 / 0' : `${num(Math.min(...xs))} / ${num(median(xs))} / ${num(Math.max(...xs))}`;
}

/** 检查总览里的结构指标（只沿推动线）。项目名是新加的，团队原表里没有对照值。 */
export function structureMetrics(ctx: Ctx): Metric[] {
  const { index, opts: o } = ctx;
  const s = structureOf(ctx);
  const m: Metric[] = [];
  const add = (item: string, value: string | number, note?: string) => m.push({ item, value: String(value), note });
  const [y0, y1] = o.yearRange;
  const nodes = s.ids.map((id) => index.nodeById.get(id)!);
  const N = nodes.length;

  const biggest = s.cycles.reduce((a, c) => Math.max(a, c.length), 0);
  add('前提线和促进线成环', s.cycles.length, s.cycles.length === 0 ? '0 表示没有环' : `成环的强连通分量个数；最大的有 ${biggest} 个节点`);

  const unreachable = nodes.filter((n) => (s.reach.get(getId(n))?.size ?? 0) === 0);
  const onlyInhibit = unreachable.filter((n) => {
    const outs = index.outEdges(getId(n));
    return outs.length > 0 && outs.every((e) => getStr(e, 'relation') === INHIBIT);
  }).length;
  add('沿前提或促进线走不到终点节点的节点', `${unreachable.length}（${pct(unreachable.length, N)}）`, `抑制线不算路；其中只有抑制出线的 ${onlyInhibit} 个`);

  const effective = nodes.filter((n) => !s.beads.has(getId(n)));
  add('有效节点数（收缩串联节点后）', `${effective.length}（${pct(effective.length, N)}）`, `串联节点 ${s.beads.size} 个：推动线只连着一个前驱、一个后继，没有抑制线和互斥线，也不是终点节点；收缩后前驱直接连到后继`);
  const perYear = (list: Rec[]) => {
    const c = new Map<number, number>();
    for (let y = y0; y <= y1; y++) c.set(y, 0);
    for (const n of list) {
      const y = getInt(n, 'year');
      if (y !== undefined && c.has(y)) c.set(y, c.get(y)! + 1);
    }
    return c;
  };
  const effYear = perYear(effective);
  // 后 15 年：图的最后 15 年（默认 2041–2055），看靠后年份的密度。
  const lateFrom = Math.max(y0, y1 - 14);
  const late = [...effYear].filter(([y]) => y >= lateFrom).map(([, c]) => c);
  add('每年有效节点数：最少 / 中位 / 最多', minMedMax([...effYear.values()]), `${y0}–${y1}；其中后 15 年（${lateFrom}–${y1}）：${minMedMax(late)}`);

  const spread = new Map<number, number>();
  for (let y = y0; y <= y1; y++) spread.set(y, 0);
  for (const n of nodes) {
    const y = getInt(n, 'year');
    let lo = getInt(n, 'year_min') ?? y;
    let hi = getInt(n, 'year_max') ?? y;
    if (lo === undefined || hi === undefined) continue;
    if (lo > hi) [lo, hi] = [hi, lo];
    lo = Math.max(lo, y0);
    hi = Math.min(hi, y1);
    if (lo > hi) continue;
    const w = 1 / (hi - lo + 1);
    for (let k = lo; k <= hi; k++) spread.set(k, spread.get(k)! + w);
  }
  add('每年节点数（按年份区间摊开）：最少 / 中位 / 最多', minMedMax([...spread.values()].map((x) => Math.round(x))), '每个节点平均分到年份下限至上限的各年；没填区间的按粗略年份');

  const point = perYear(nodes);
  const ratios = (c: Map<number, number>) => {
    const r: number[] = [];
    for (let y = y0 + 1; y < y1; y++) {
      if (y % 5 !== 0) continue;
      const den = ((c.get(y - 1) ?? 0) + (c.get(y + 1) ?? 0)) / 2;
      if (den > 0) r.push((c.get(y) ?? 0) / den);
    }
    return r;
  };
  const range = (r: number[]) => (r.length === 0 ? '—' : `${fixed(Math.min(...r), 2)}–${fixed(Math.max(...r), 2)}`);
  add('逢五逢十年份与相邻两年平均之比：按粗略年份 / 按区间摊开', `${range(ratios(point))} / ${range(ratios(spread))}`, '远低于 1 说明年份被刻意推离逢五逢十年份；按区间摊开后应接近 1');

  const terminals = nodes.filter((n) => index.isTerminal(getId(n)));
  const earlyTerm = terminals.filter((n) => {
    const y = getInt(n, 'year');
    return y !== undefined && y < o.terminalMinYear;
  }).length;
  add(`终点节点早于 ${o.terminalMinYear} 年的个数`, `${earlyTerm} / ${terminals.length}`);
  let upstreamOfOthers = 0;
  for (const t of terminals) {
    const tid = getId(t);
    const own = new Set((index.endingsOfNode.get(tid) ?? []).map(getId));
    if ([...(s.reach.get(tid) ?? [])].some((e) => !own.has(e))) upstreamOfOthers++;
  }
  add('终点节点又通向别的终局的个数', `${upstreamOfOthers} / ${terminals.length}`, '沿前提或促进线能走到别的终局的终点节点');

  const [e0, e1] = o.earlyWindow;
  const endingRecs = [...index.endingById.values()].filter((d) => (s.upstream.get(getId(d))?.size ?? 0) > 0).sort((a, b) => compareIds(getId(a), getId(b)));
  const fam = new Map(endingRecs.map((d) => [getId(d), familyOf(d)]));
  const withSiblings = endingRecs.filter((d) => endingRecs.some((x) => getId(x) !== getId(d) && fam.get(getId(x)) === fam.get(getId(d)))).length;
  const distinct = (up: Map<string, Set<string>>, reach: Map<string, Set<string>>) => {
    let noSignal = 0;
    let noFamilyOwn = 0;
    for (const d of endingRecs) {
      const eid = getId(d);
      const ownTerminals = new Set(getList(d, 'nodes'));
      const siblings = endingRecs.map(getId).filter((x) => x !== eid && fam.get(x) === fam.get(eid));
      let signal = 0;
      let own = 0;
      for (const n of up.get(eid)!) {
        if (ownTerminals.has(n)) continue;
        const y = ctx.year(n);
        if (y === undefined || y < e0 || y > e1) continue;
        const r = reach.get(n)!;
        if (r.size <= o.distinctReach) signal++;
        if (!siblings.some((x) => r.has(x))) own++;
      }
      if (signal === 0) noSignal++;
      if (own === 0 && siblings.length > 0) noFamilyOwn++;
    }
    return { noSignal, noFamilyOwn };
  };
  const df = distinct(s.upstream, s.reach);
  const dd = distinct(s.upstreamDirect, s.reachDirect);
  add('终局区分度：早期没有区分信号的终局数', `${df.noSignal} / ${endingRecs.length}`, `早期 = ${e0}–${e1} 年；区分信号 = 沿前提或促进线最多通向 ${o.distinctReach} 个终局的节点（不算终局自己的终点节点）；按全路径算。只看直接指向（不越过别的终局的终点节点）时为 ${dd.noSignal} / ${endingRecs.length}`);
  add('终局区分度：早期没有同族独有节点的终局数', `${df.noFamilyOwn} / ${withSiblings}`, `同族独有 = 同一家族其它终局都走不到的节点；分母是同族还有别的终局的终局数；按全路径算。只看直接指向时为 ${dd.noFamilyOwn} / ${withSiblings}`);

  const overlap = (up: Map<string, Set<string>>) => {
    const js: number[] = [];
    let identical = 0;
    let contained = 0;
    let best = { a: '', b: '', j: -1 };
    for (let i = 0; i < endingRecs.length; i++) {
      for (let k = i + 1; k < endingRecs.length; k++) {
        const a = getId(endingRecs[i]!);
        const b = getId(endingRecs[k]!);
        const sa = up.get(a)!;
        const sb = up.get(b)!;
        let inter = 0;
        const [small, large] = sa.size <= sb.size ? [sa, sb] : [sb, sa];
        for (const x of small) if (large.has(x)) inter++;
        const j = inter / (sa.size + sb.size - inter);
        js.push(j);
        if (j === 1) identical++;
        else if (inter === small.size) contained++;
        if (j > best.j) best = { a, b, j };
      }
    }
    return { text: `${identical} / ${contained} / ${fixed(median(js), 2)}`, best };
  };
  const of = overlap(s.upstream);
  const od = overlap(s.upstreamDirect);
  add('终局上游重合：完全相同的对数 / 一方被另一方完全包含的对数 / 重合度中位数', of.text, of.best.j < 0 ? '' : `重合度 = 两个终局上游节点集合的 Jaccard 系数；按全路径算，最高的一对：${of.best.a} 和 ${of.best.b}（${fixed(of.best.j, 2)}）。只看直接指向时为 ${od.text}`);

  const indeg = s.ids.map((id) => ({ id, k: s.in.get(id)?.length ?? 0 })).sort((a, b) => b.k - a.k || compareIds(a.id, b.id));
  const totalPush = indeg.reduce((a, x) => a + x.k, 0);
  const topN = Math.max(1, Math.floor(N / 100));
  const topShare = indeg.slice(0, topN).reduce((a, x) => a + x.k, 0);
  add('前提促进入线最多的节点', indeg.slice(0, 3).map((x) => `${x.id}（${x.k}）`).join('、'), `前 1% 的节点（${topN} 个）收到全部前提促进线的 ${pct(topShare, totalPush)}`);

  add('已达成却晚于现在的节点', nodes.filter((n) => getStr(n, 'status') === '已达成' && (getInt(n, 'year') ?? o.now) > o.now).length, `现在 = ${o.now}`);
  return m;
}
