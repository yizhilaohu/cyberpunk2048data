/**
 * 沿连线走（不依赖 React）：一个节点的来路和去路、从终局往回找门槛。
 */
import type { GraphModel } from './model.ts';
import { FORWARD_RELATIONS, isMutex, THRESHOLD_TYPE } from './vocab.ts';

export interface Link {
  /** 连线序号。 */
  edge: number;
  /** 另一端的节点序号。 */
  node: number;
  relation: string;
}

export function incoming(m: GraphModel, i: number): Link[] {
  const e = m.bundle.edges;
  return (m.inEdges[i] ?? []).map((k) => ({ edge: k, node: e.from[k]!, relation: e.relation[k]! }));
}

export function outgoing(m: GraphModel, i: number): Link[] {
  const e = m.bundle.edges;
  return (m.outEdges[i] ?? []).map((k) => ({ edge: k, node: e.to[k]!, relation: e.relation[k]! }));
}

/**
 * 一个节点的邻居分三组：来路（指向它的有向线）、去路（从它出发的有向线）、互斥（不分方向，两头的都算）。
 * 互斥不进来路和去路。
 */
export function linkGroups(m: GraphModel, i: number): { ins: Link[]; outs: Link[]; mutex: Link[] } {
  const ins: Link[] = [];
  const outs: Link[] = [];
  const mutex: Link[] = [];
  for (const l of incoming(m, i)) (isMutex(l.relation) ? mutex : ins).push(l);
  for (const l of outgoing(m, i)) (isMutex(l.relation) ? mutex : outs).push(l);
  return { ins, outs, mutex };
}

/** 关系的先后（前提、促进、抑制、其它），同关系按年份、再按编号。 */
export function sortLinks(m: GraphModel, links: Link[], relationOrder: readonly string[]): Link[] {
  const ord = (r: string) => {
    const k = relationOrder.indexOf(r);
    return k < 0 ? relationOrder.length : k;
  };
  const year = (i: number) => m.bundle.nodes.year[i] ?? 9999;
  return [...links].sort((a, b) => ord(a.relation) - ord(b.relation) || year(a.node) - year(b.node) || a.node - b.node);
}

export interface TraceOptions {
  /** 沿哪些关系往回走；默认前提和促进。 */
  relations?: ReadonlySet<string>;
  /** 只经过这样的节点（默认只经过门槛：门槛这层骨架）。 */
  through?: (i: number) => boolean;
}

/**
 * 从一组节点（终局的终点节点）沿来路往回走，返回走到的节点 → 步数（起点为 0）。
 * 默认只沿前提和促进线、只经过门槛节点，得到的是门槛这层骨架；
 * 每个门槛的阶梯和挂接的事件由界面按需展开。
 */
export function traceBack(m: GraphModel, start: readonly number[], opts: TraceOptions = {}): Map<number, number> {
  const relations = opts.relations ?? FORWARD_RELATIONS;
  const through = opts.through ?? ((i: number) => m.bundle.nodes.type[i] === THRESHOLD_TYPE);
  const dist = new Map<number, number>();
  const queue: number[] = [];
  for (const s of start) {
    if (!dist.has(s)) {
      dist.set(s, 0);
      queue.push(s);
    }
  }
  for (let q = 0; q < queue.length; q++) {
    const x = queue[q]!;
    const d = dist.get(x)!;
    for (const k of m.inEdges[x] ?? []) {
      if (!relations.has(m.bundle.edges.relation[k]!)) continue;
      const from = m.bundle.edges.from[k]!;
      if (dist.has(from) || !through(from)) continue;
      dist.set(from, d + 1);
      queue.push(from);
    }
  }
  return dist;
}

/** 按年份、再按编号排节点序号。 */
export function byYear(m: GraphModel, list: Iterable<number>): number[] {
  const y = m.bundle.nodes.year;
  return [...list].sort((a, b) => (y[a] ?? 9999) - (y[b] ?? 9999) || a - b);
}

/** 连线最多的节点（只看 keep 为真的），从多到少，同样多按编号。 */
export function topByDegree(m: GraphModel, keep: (i: number) => boolean, limit: number): number[] {
  const deg = m.bundle.stats.degree;
  const list: number[] = [];
  for (let i = 0; i < m.n; i++) if ((deg[i] ?? 0) > 0 && keep(i)) list.push(i);
  return list.sort((a, b) => (deg[b] ?? 0) - (deg[a] ?? 0) || a - b).slice(0, limit);
}
