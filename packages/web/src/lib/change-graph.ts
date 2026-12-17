/**
 * 改动的局部图（版本差异页和管理页的草稿审阅共用），不依赖 React：
 * - 上下文：改动的节点、改动的线的两端，加上它们的一跳邻居（名字、年份、类型、现状、组、方向）和碰到它们的线。
 *   网站构建时给每个版本的 diff 文件算一份，接入点审阅草稿时也算一份，形状一样（buildGraphContext）。
 * - 改动的记录 + 上下文 → 图（toChangeGraph）：每个节点、每条线的改动状态，改前、改后各在不在。
 * - 挑要画的（pickChangeGraph）：改前 / 改后 / 叠加；带 focus 时只画这些编号和一跳邻居；最多约 60 个节点，其余折叠；按组、按方向筛。
 * - 摆放（layoutChangeGraph）：三栏——中间是改动的节点，左边是连进来的邻居，右边是连出去的（互斥也放右边）。
 */
import type { ChangeState, ReviewField } from './graph-edit.ts';
import { relationKey } from './vocab.ts';

type Rec = Record<string, unknown>;

/** 节点的一行：[名字, 年份, 类型, 现状, 组, 方向]。 */
export type ContextNode = [string, number | null, string, string, string, string];
/** 1 只在改前、2 只在改后、3 两边都有。 */
export type Side = 1 | 2 | 3;
/** 线的一行：[编号, 起点, 关系, 终点, 在哪边]。改动的线两端或关系变了时，改前改后各一行（编号相同）。 */
export type ContextEdge = [string, string, string, string, Side];

/** 画局部图要的那一点上下文。 */
export interface GraphContext {
  nodes: Record<string, ContextNode>;
  edges: ContextEdge[];
  /** 改动太多或邻居太多，只取了一部分。 */
  truncated?: boolean;
}

/** 上下文里最多几个「中心」（改动的节点和改动的线的两端）；再多就不带邻居。 */
export const CONTEXT_CENTER_MAX = 400;
/** 上下文里最多几个节点（含邻居）。 */
export const CONTEXT_NODE_MAX = 3000;

const str = (r: Rec | undefined, k: string): string => (r && typeof r[k] === 'string' ? (r[k] as string) : '');
const int = (r: Rec | undefined, k: string): number | null => (r && typeof r[k] === 'number' && Number.isFinite(r[k]) ? (r[k] as number) : null);
const nodeRow = (r: Rec | undefined, id: string): ContextNode => [str(r, 'name') || id, int(r, 'year'), str(r, 'node_type'), str(r, 'status'), str(r, 'group'), str(r, 'direction')];

/**
 * 由改前、改后两份数据和改动的编号算上下文。
 * 中心 = 改动的节点 + 改动的线（改前改后）的两端；线 = 碰到中心的全部线（改前、改后）；节点 = 中心 + 这些线的另一头。
 */
export function buildGraphContext(
  before: { nodes: readonly Rec[]; edges: readonly Rec[] },
  after: { nodes: readonly Rec[]; edges: readonly Rec[] },
  changedNodes: Iterable<string>,
  changedEdges: Iterable<string>,
  limits: { center?: number; nodes?: number } = {},
): GraphContext {
  const centerMax = limits.center ?? CONTEXT_CENTER_MAX;
  const nodeMax = limits.nodes ?? CONTEXT_NODE_MAX;
  const id = (r: Rec) => str(r, 'id');
  const bEdges = new Map(before.edges.map((e) => [id(e), e]));
  const aEdges = new Map(after.edges.map((e) => [id(e), e]));
  const center = new Set<string>(changedNodes);
  const changedE = new Set(changedEdges);
  for (const e of changedE) for (const r of [bEdges.get(e), aEdges.get(e)]) for (const k of ['from', 'to']) if (str(r, k)) center.add(str(r, k));
  let truncated = false;
  const withNeighbours = center.size <= centerMax;
  if (!withNeighbours) truncated = true;
  // 线：按「编号|起点|关系|终点」合并改前改后。
  const rows = new Map<string, ContextEdge>();
  const take = (e: Rec, side: 1 | 2) => {
    const key = `${id(e)}|${str(e, 'from')}|${str(e, 'relation')}|${str(e, 'to')}`;
    const old = rows.get(key);
    if (old) old[4] = (old[4] | side) as Side;
    else rows.set(key, [id(e), str(e, 'from'), str(e, 'relation'), str(e, 'to'), side]);
  };
  const touches = (e: Rec) => (withNeighbours ? center.has(str(e, 'from')) || center.has(str(e, 'to')) : changedE.has(id(e)));
  for (const e of before.edges) if (touches(e)) take(e, 1);
  for (const e of after.edges) if (touches(e)) take(e, 2);
  // 节点：中心先放，邻居按出现的先后放到上限为止；两头不都在的线不要。
  const keep = new Set(center);
  for (const [, a, , b] of rows.values()) {
    for (const x of [a, b]) {
      if (!x || keep.has(x)) continue;
      if (keep.size >= nodeMax) {
        truncated = true;
        continue;
      }
      keep.add(x);
    }
  }
  const bNodes = new Map(before.nodes.map((n) => [id(n), n]));
  const aNodes = new Map(after.nodes.map((n) => [id(n), n]));
  const nodes: Record<string, ContextNode> = {};
  for (const x of keep) {
    const r = aNodes.get(x) ?? bNodes.get(x);
    if (r) nodes[x] = nodeRow(r, x);
  }
  const edges = [...rows.values()].filter(([, a, , b]) => keep.has(a) && keep.has(b));
  return { nodes, edges, ...(truncated ? { truncated } : {}) };
}

/**
 * 没有上下文的老 diff 文件（或老接入点的审阅）：只用改动的记录本身拼一份（没有年份、类型，也没有邻居）。
 * names：编号 → 名字；ends：线的编号 → [起点, 关系, 终点]。
 */
export function contextFromRecords(records: readonly ChangeRec[], names: Record<string, string>, ends: Record<string, [string, string, string]> = {}): GraphContext {
  const nodes: Record<string, ContextNode> = {};
  const edges: ContextEdge[] = [];
  const node = (x: string) => {
    if (x && !nodes[x]) nodes[x] = [names[x] || x, null, '', '', '', ''];
  };
  for (const r of records) {
    if (r.kind === 'nodes') node(r.id);
    if (r.kind !== 'edges') continue;
    const e = ends[r.id] ?? (r.from && r.to ? [r.from, r.relation ?? '', r.to] : null);
    if (!e) continue;
    node(e[0]);
    node(e[2]);
    edges.push([r.id, e[0], e[1], e[2], r.state === 'added' ? 2 : r.state === 'removed' || r.state === 'merged' ? 1 : 3]);
  }
  return { nodes, edges };
}

/** 几个相邻版本（旧的在前）的上下文合成一份：线在不在改前看最早提到它的那份，在不在改后看最晚的那份；节点信息取最晚的。 */
export function mergeContexts(list: readonly GraphContext[]): GraphContext {
  if (list.length === 1) return list[0]!;
  const nodes: Record<string, ContextNode> = {};
  const row = new Map<string, ContextEdge>();
  const keysOf = new Map<string, Set<string>>();
  const first = new Map<string, number>();
  const last = new Map<string, number>();
  const keyOf = (e: ContextEdge) => `${e[0]}|${e[1]}|${e[2]}|${e[3]}`;
  for (const c of list) {
    Object.assign(nodes, c.nodes);
    const here = new Map<string, Map<string, ContextEdge>>();
    for (const e of c.edges) {
      if (!here.has(e[0])) here.set(e[0], new Map());
      here.get(e[0])!.set(keyOf(e), e);
    }
    for (const [eid, rows] of here) {
      const seen = keysOf.get(eid);
      const keys = seen ?? new Set<string>();
      for (const [key, e] of rows) {
        row.set(key, e);
        // 更早的一份提到过这条线、却没有这一行：这一行在最早的改前不在。
        if (!keys.has(key) && seen) first.set(key, 0);
        keys.add(key);
      }
      keysOf.set(eid, keys);
      // 这份提到了这条线：它的每一行在改前、改后在不在都以这份为准（这份里没有的行就是不在）。
      for (const key of keys) {
        const side = rows.get(key)?.[4] ?? 0;
        if (!first.has(key)) first.set(key, side & 1);
        last.set(key, side & 2);
      }
    }
  }
  const edges: ContextEdge[] = [];
  for (const [key, e] of row) {
    const side = ((first.get(key) ?? 0) | (last.get(key) ?? 0)) as Side | 0;
    if (side) edges.push([e[0], e[1], e[2], e[3], side]);
  }
  return { nodes, edges, ...(list.some((c) => c.truncated) ? { truncated: true } : {}) };
}

// ---------------------------------------------------------------- 图

/** 改动的一条记录（版本差异和草稿审阅都能给出这个形状）。 */
export interface ChangeRec {
  kind: 'nodes' | 'edges' | 'endings';
  id: string;
  name?: string;
  state: ChangeState;
  fields: ReviewField[];
  mergedInto?: string;
  from?: string;
  to?: string;
  relation?: string;
}

export type NodeState = ChangeState | 'context';
export type EdgeState = 'added' | 'removed' | 'modified' | 'context';

export interface CgNode {
  id: string;
  name: string;
  year: number | null;
  type: string;
  status: string;
  group: string;
  direction: string;
  state: NodeState;
  inBefore: boolean;
  inAfter: boolean;
  /** 本身没改、但连着它的线改了。 */
  touched: boolean;
  /** 改了的字段（修改的）；新加的是改后的全部字段，删掉的是删前的全部字段。 */
  fields: ReviewField[];
  mergedInto?: string;
}

export interface CgEnds {
  from: string;
  relation: string;
  to: string;
}

export interface CgEdge {
  id: string;
  state: EdgeState;
  before?: CgEnds;
  after?: CgEnds;
  /** 同节点：修改的是改了的字段，新加、删除的是全部字段。 */
  fields: ReviewField[];
}

export interface ChangeGraph {
  nodes: Map<string, CgNode>;
  edges: Map<string, CgEdge>;
  /** 有改动、但不是节点也不是线的记录（终局）的个数：图上不画，列表里有。 */
  others: number;
  truncated: boolean;
}

const edgeState = (s: ChangeState): EdgeState => (s === 'merged' ? 'removed' : s);

export function toChangeGraph(records: readonly ChangeRec[], ctx: GraphContext): ChangeGraph {
  const nodes = new Map<string, CgNode>();
  const recOf = new Map(records.filter((r) => r.kind === 'nodes').map((r) => [r.id, r]));
  for (const [id, [name, year, type, status, group, direction]] of Object.entries(ctx.nodes)) {
    const r = recOf.get(id);
    const state: NodeState = r ? (r.mergedInto ? 'merged' : r.state) : 'context';
    nodes.set(id, {
      id,
      name: r?.name || name,
      year,
      type,
      status,
      group,
      direction,
      state,
      inBefore: state !== 'added',
      inAfter: state !== 'removed' && state !== 'merged',
      touched: false,
      fields: r?.fields ?? [],
      ...(r?.mergedInto ? { mergedInto: r.mergedInto } : {}),
    });
  }
  // 改动的节点上下文里没有（极少见：上下文截断了）也要有一个点。
  for (const r of recOf.values()) {
    if (nodes.has(r.id)) continue;
    const state: NodeState = r.mergedInto ? 'merged' : r.state;
    nodes.set(r.id, { id: r.id, name: r.name || r.id, year: null, type: '', status: '', group: '', direction: '', state, inBefore: state !== 'added', inAfter: state !== 'removed' && state !== 'merged', touched: false, fields: r.fields, ...(r.mergedInto ? { mergedInto: r.mergedInto } : {}) });
  }
  const edgeRec = new Map(records.filter((r) => r.kind === 'edges').map((r) => [r.id, r]));
  const edges = new Map<string, CgEdge>();
  for (const [id, from, relation, to, side] of ctx.edges) {
    const r = edgeRec.get(id);
    let e = edges.get(id);
    if (!e) edges.set(id, (e = { id, state: r ? edgeState(r.state) : 'context', fields: r?.fields ?? [] }));
    const ends = { from, relation, to };
    if (side & 1) e.before = ends;
    if (side & 2) e.after = ends;
  }
  for (const e of edges.values()) {
    if (e.state === 'context') continue;
    for (const end of [e.before, e.after]) {
      for (const x of end ? [end.from, end.to] : []) {
        const n = nodes.get(x);
        if (n && n.state === 'context') n.touched = true;
      }
    }
  }
  return { nodes, edges, others: records.filter((r) => r.kind === 'endings').length, truncated: !!ctx.truncated };
}

// ---------------------------------------------------------------- 挑要画的

export type CgView = 'before' | 'after' | 'overlay';
export const CG_VIEW_TEXT: Record<CgView, string> = { before: '改前', after: '改后', overlay: '叠加' };

/** 图上最多画几个节点。 */
export const CG_MAX = 60;
/** 中间一栏（改动的节点）最多几个。 */
export const CG_CORE_MAX = 24;
/** 每边先画几个邻居。 */
export const CG_SIDE_MAX = 12;

/** 图上的一段线（叠加看法里两端变了的线画两段：改前的一段按删除画，改后的一段按新加画）。 */
export interface CgSegment {
  key: string;
  edge: CgEdge;
  from: string;
  to: string;
  relation: string;
  /** 这一段的颜色。 */
  state: EdgeState;
}

export interface CgPick {
  core: CgNode[];
  left: CgNode[];
  right: CgNode[];
  segments: CgSegment[];
  /** 中间一栏没画的改动节点个数。 */
  hiddenCore: number;
  hiddenLeft: number;
  hiddenRight: number;
  /** 能用来筛的组、方向（来自全部的改动节点，不受筛选影响）。 */
  groups: string[];
  directions: string[];
  /** 带 focus 时，focus 里图上找不到的编号（这一版没有动到）。 */
  missing: string[];
  /** 筛之前一共几个改动的节点（含线改了的两端）。 */
  coreTotal: number;
}

export interface CgPickOptions {
  view: CgView;
  focus?: ReadonlySet<string>;
  group?: string;
  direction?: string;
  max?: number;
  coreMax?: number;
  /** 每边先画几个邻居（和节点页的局部图一样先出 12 个，展开后到总数的上限为止）。 */
  sideMax?: number;
}

const STATE_ORDER: Record<NodeState, number> = { removed: 0, merged: 1, added: 2, modified: 3, context: 4 };
const REL_ORDER = { pre: 0, pro: 1, inh: 2, mut: 3, other: 4 } as const;
const byYear = (a: CgNode, b: CgNode) => (a.year ?? 9999) - (b.year ?? 9999) || num(a.id) - num(b.id) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const num = (id: string) => Number(/(\d+)/.exec(id)?.[1] ?? 0);

/** 一条线在这种看法下画哪几段。 */
export function segmentsOf(e: CgEdge, view: CgView): CgSegment[] {
  const seg = (end: CgEnds, state: EdgeState, tag: string): CgSegment => ({ key: `${e.id}${tag}`, edge: e, from: end.from, to: end.to, relation: end.relation, state });
  if (view === 'before') return e.before ? [seg(e.before, e.state === 'added' ? 'context' : e.state, '')] : [];
  if (view === 'after') return e.after ? [seg(e.after, e.state === 'removed' ? 'context' : e.state, '')] : [];
  const { before: b, after: a } = e;
  if (a && b && (a.from !== b.from || a.to !== b.to || a.relation !== b.relation)) return [seg(b, 'removed', ':b'), seg(a, e.state === 'context' ? 'modified' : 'added', ':a')];
  const end = a ?? b;
  return end ? [seg(end, e.state, '')] : [];
}

export function pickChangeGraph(g: ChangeGraph, o: CgPickOptions): CgPick {
  const max = o.max ?? CG_MAX;
  const coreMax = Math.min(o.coreMax ?? CG_CORE_MAX, max);
  const focus = o.focus ?? new Set<string>();
  const visible = (n: CgNode) => o.view === 'overlay' || (o.view === 'before' ? n.inBefore : n.inAfter);
  // 中心：带 focus 时是 focus 里的节点和 focus 里的线的两端；不带时是全部改动的节点和改动的线的两端。
  const coreIds = new Set<string>();
  const missing: string[] = [];
  if (focus.size) {
    for (const id of focus) {
      const n = g.nodes.get(id);
      const e = g.edges.get(id);
      if (n) coreIds.add(id);
      if (e) for (const end of [e.before, e.after]) if (end) for (const x of [end.from, end.to]) if (g.nodes.has(x)) coreIds.add(x);
      if (!n && !e) missing.push(id);
    }
  } else {
    for (const n of g.nodes.values()) if (n.state !== 'context' || n.touched) coreIds.add(n.id);
  }
  const allCore = [...coreIds].map((id) => g.nodes.get(id)!);
  const groups = [...new Set(allCore.map((n) => n.group).filter(Boolean))].sort();
  const directions = [...new Set(allCore.map((n) => n.direction).filter(Boolean))].sort();
  const passes = (n: CgNode) => (!o.group || n.group === o.group) && (!o.direction || n.direction === o.direction);
  const coreList = allCore
    .filter((n) => visible(n) && passes(n))
    .sort((a, b) => Number(focus.has(b.id)) - Number(focus.has(a.id)) || STATE_ORDER[a.state] - STATE_ORDER[b.state] || Number(a.touched) - Number(b.touched) || byYear(a, b));
  const core = coreList.slice(0, coreMax);
  const coreSet = new Set(core.map((n) => n.id));
  // 线：碰到画出来的中心、两头在这种看法下都在。
  const segs: CgSegment[] = [];
  for (const e of g.edges.values()) {
    for (const s of segmentsOf(e, o.view)) {
      const a = g.nodes.get(s.from);
      const b = g.nodes.get(s.to);
      if (!a || !b || !visible(a) || !visible(b)) continue;
      if (!coreSet.has(s.from) && !coreSet.has(s.to)) continue;
      segs.push(s);
    }
  }
  // 邻居：分左右（连进中心的放左边，其余放右边），改动的线连着的排最前，再按关系、年份。
  const rank = new Map<string, { side: 'left' | 'right'; changed: boolean; rel: number }>();
  for (const s of segs) {
    const inward = coreSet.has(s.to) && !coreSet.has(s.from);
    const other = inward ? s.from : coreSet.has(s.from) && !coreSet.has(s.to) ? s.to : null;
    if (!other) continue;
    const mut = relationKey(s.relation) === 'mut';
    const side = inward && !mut ? 'left' : 'right';
    const r = { side, changed: s.state !== 'context', rel: REL_ORDER[relationKey(s.relation)] } as const;
    const old = rank.get(other);
    if (!old) rank.set(other, { ...r });
    else rank.set(other, { side: old.side === 'left' || side === 'left' ? 'left' : 'right', changed: old.changed || r.changed, rel: Math.min(old.rel, r.rel) });
  }
  const order = (a: CgNode, b: CgNode) => {
    const x = rank.get(a.id)!;
    const y = rank.get(b.id)!;
    return Number(y.changed) - Number(x.changed) || STATE_ORDER[a.state] - STATE_ORDER[b.state] || x.rel - y.rel || byYear(a, b);
  };
  const sideAll = (s: 'left' | 'right') => [...rank].filter(([, r]) => r.side === s).map(([id]) => g.nodes.get(id)!).sort(order);
  const leftAll = sideAll('left');
  const rightAll = sideAll('right');
  const budget = Math.max(0, max - core.length);
  let lb = Math.ceil(budget / 2);
  let rb = budget - lb;
  if (leftAll.length < lb) {
    rb += lb - leftAll.length;
    lb = leftAll.length;
  } else if (rightAll.length < rb) {
    lb += rb - rightAll.length;
    rb = rightAll.length;
  }
  const sideMax = o.sideMax ?? CG_SIDE_MAX;
  const left = leftAll.slice(0, Math.min(lb, sideMax)).sort(byYear);
  const right = rightAll.slice(0, Math.min(rb, sideMax)).sort(byYear);
  const drawn = new Set([...coreSet, ...left.map((n) => n.id), ...right.map((n) => n.id)]);
  return {
    core: core.sort((a, b) => Number(focus.has(b.id)) - Number(focus.has(a.id)) || byYear(a, b)),
    left,
    right,
    segments: segs.filter((s) => drawn.has(s.from) && drawn.has(s.to)),
    hiddenCore: coreList.length - core.length,
    hiddenLeft: leftAll.length - left.length,
    hiddenRight: rightAll.length - right.length,
    groups,
    directions,
    missing,
    coreTotal: allCore.length,
  };
}

// ---------------------------------------------------------------- 摆放

export type CgCol = 'left' | 'mid' | 'right';
export const CG_CARD = { w: 204, h: 44, gap: 8 } as const;
const COL_GAP = 116;
const TOP = 30;

export interface CgLayout {
  width: number;
  height: number;
  pos: Map<string, { x: number; y: number; col: CgCol }>;
  colX: Record<CgCol, number>;
  /** 每栏最下面一张卡片的下沿（放「还有 N 个」用）。 */
  bottom: Record<CgCol, number>;
}

export function layoutChangeGraph(p: Pick<CgPick, 'core' | 'left' | 'right' | 'hiddenLeft' | 'hiddenRight' | 'hiddenCore'>): CgLayout {
  const { w, h, gap } = CG_CARD;
  const colX: Record<CgCol, number> = { left: 0, mid: w + COL_GAP, right: 2 * (w + COL_GAP) };
  const rowH = h + gap;
  const extra = (n: number) => (n ? 1 : 0);
  const rows = Math.max(p.core.length + extra(p.hiddenCore), p.left.length + extra(p.hiddenLeft), p.right.length + extra(p.hiddenRight), 1);
  const pos = new Map<string, { x: number; y: number; col: CgCol }>();
  const bottom: Record<CgCol, number> = { left: TOP, mid: TOP, right: TOP };
  const place = (list: CgNode[], col: CgCol, more: number) => {
    const n = list.length + extra(more);
    const offset = ((rows - n) * rowH) / 2;
    list.forEach((node, i) => pos.set(node.id, { x: colX[col], y: TOP + offset + i * rowH, col }));
    bottom[col] = TOP + offset + list.length * rowH;
  };
  place(p.left, 'left', p.hiddenLeft);
  place(p.core, 'mid', p.hiddenCore);
  place(p.right, 'right', p.hiddenRight);
  return { width: 3 * w + 2 * COL_GAP, height: TOP + rows * rowH + 4, pos, colX, bottom };
}

/**
 * 同一栏里的线（中间一栏里两个改动的节点之间）往右绕出去的宽度：按上下跨度从小到大一条比一条宽，免得弯和字叠在一起。
 * 返回 线段的 key → 宽度。
 */
export function loopWidths(segs: readonly CgSegment[], pos: CgLayout['pos']): Map<string, number> {
  const loops = segs
    .map((s) => ({ s, a: pos.get(s.from), b: pos.get(s.to) }))
    .filter((x) => x.a && x.b && x.a.col === x.b.col)
    .sort((x, y) => Math.abs(x.a!.y - x.b!.y) - Math.abs(y.a!.y - y.b!.y));
  const out = new Map<string, number>();
  const step = loops.length > 1 ? Math.min(14, 70 / (loops.length - 1)) : 0;
  loops.forEach((x, i) => out.set(x.s.key, 34 + i * step));
  return out;
}

/** 一段线的路径和中点：不同栏之间从相对的两边连；同一栏（中间一栏里两个改动的节点）从右边绕出去（loop 是绕出去的宽度）。 */
export function segmentPath(a: { x: number; y: number; col: CgCol }, b: { x: number; y: number; col: CgCol }, loop?: number): { d: string; mx: number; my: number } {
  const { w, h } = CG_CARD;
  const ay = a.y + h / 2;
  const by = b.y + h / 2;
  const ord = { left: 0, mid: 1, right: 2 } as const;
  if (ord[a.col] === ord[b.col]) {
    const x = a.x + w;
    const bulge = loop ?? 46 + Math.min(60, Math.abs(by - ay) * 0.15);
    return { d: `M${x},${ay} C${x + bulge},${ay} ${x + bulge},${by} ${x},${by}`, mx: x + bulge * 0.75, my: (ay + by) / 2 };
  }
  const forward = ord[a.col] < ord[b.col];
  const ax = forward ? a.x + w : a.x;
  const bx = forward ? b.x : b.x + w;
  const c = (bx - ax) / 2;
  return { d: `M${ax},${ay} C${ax + c},${ay} ${bx - c},${by} ${bx},${by}`, mx: (ax + bx) / 2, my: (ay + by) / 2 };
}

/** 从版本差异的记录（versions.ts 的 VersionRecord）或审阅的记录拼 ChangeRec。 */
export function changeRecs(list: readonly { kind: ChangeRec['kind']; id: string; name?: string; state: ChangeState; fields: ReviewField[]; mergedInto?: string; from?: string; to?: string }[]): ChangeRec[] {
  return list.map((r) => ({ kind: r.kind, id: r.id, ...(r.name ? { name: r.name } : {}), state: r.state, fields: r.fields, ...(r.mergedInto ? { mergedInto: r.mergedInto } : {}), ...(r.from ? { from: r.from } : {}), ...(r.to ? { to: r.to } : {}) }));
}

/** 卡片上名字太长时截短（按字符算，中文一个字算一个）。 */
export function clip(s: string, n: number): string {
  const chars = [...s];
  return chars.length > n ? `${chars.slice(0, n - 1).join('')}…` : s;
}

/** 老接入点的审阅只有简单的 nodes、edges（没有 context）：拼成上下文（没有类型、现状，删掉的线算改前、新加的算改后）。 */
export function contextFromReviewGraph(g: { nodes: readonly { id: string; name: string; year: number | null }[]; edges: readonly { id: string; from: string; to: string; relation: string; state: string }[] }): GraphContext {
  const nodes: Record<string, ContextNode> = {};
  for (const n of g.nodes) nodes[n.id] = [n.name || n.id, n.year, '', '', '', ''];
  const edges: ContextEdge[] = g.edges.map((e) => [e.id, e.from, e.relation, e.to, e.state === 'added' ? 2 : e.state === 'removed' ? 1 : 3]);
  return { nodes, edges };
}

/** 草稿审阅 → 图。 */
export function reviewChangeGraph(r: {
  nodes: readonly { id: string; name: string; state: ChangeState; fields: ReviewField[]; mergedInto?: string; from?: string; to?: string }[];
  edges: readonly { id: string; name: string; state: ChangeState; fields: ReviewField[]; mergedInto?: string; from?: string; to?: string }[];
  endings: readonly { id: string; name: string; state: ChangeState; fields: ReviewField[] }[];
  graph: { nodes: readonly { id: string; name: string; year: number | null }[]; edges: readonly { id: string; from: string; to: string; relation: string; state: string }[]; context?: GraphContext };
}): ChangeGraph {
  const recs = changeRecs([...r.nodes.map((x) => ({ ...x, kind: 'nodes' as const })), ...r.edges.map((x) => ({ ...x, kind: 'edges' as const })), ...r.endings.map((x) => ({ ...x, kind: 'endings' as const }))]);
  return toChangeGraph(recs, r.graph.context ?? contextFromReviewGraph(r.graph));
}
