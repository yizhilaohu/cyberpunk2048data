/**
 * 路径追踪（不依赖 React）：从一个节点沿前提和促进线走到终局的终点节点。
 *
 * 口径：
 * - 只沿前提和促进线，按线的方向走；步数是经过几条线。
 * - 终局的「终点」默认不含背景条件（见 derive.ts 的 backgroundConditions）；那个终局只有背景条件一个终点时仍用它。
 *   打开 includeBackground 后背景条件也当终点。
 * - 取最短的路。同样短时，每一步取编号最小的下一个节点（节点序号就是编号的自然顺序）；
 *   同一对节点之间有几条线时，先取前提、再取连线序号小的。
 * - 另一条路：不经过已给出的路上任何一个中间门槛的最短路，依次找，最多三条。已给出的路没有中间门槛时，避开它的全部中间节点；
 *   它是一步直达时，避开它到的那个终点节点。
 */
import { EDGE_FLAG } from './derive.ts';
import type { GraphModel } from './model.ts';
import { FORWARD_RELATIONS, THRESHOLD_TYPE } from './vocab.ts';

export interface PathOptions {
  /** 把背景条件也当作终点。默认不当。 */
  includeBackground?: boolean;
}

export interface TracedPath {
  /** 从起点到终点的节点序号。 */
  nodes: number[];
  /** 相邻两节点之间用的连线序号，比 nodes 少一个。 */
  edges: number[];
}

export interface ReachableEnding {
  /** 终局在 endings 里的位置。 */
  ending: number;
  /** 最少几步；起点本身就是终点时为 0。 */
  steps: number;
  /** 最近的那个终点节点。 */
  terminal: number;
}

/** 这次追踪把终局 di 的哪些节点当终点。 */
export function targetsOf(m: GraphModel, di: number, opts: PathOptions = {}): number[] {
  const all = [...new Set(m.bundle.endings[di]?.nodes ?? [])];
  if (opts.includeBackground) return all;
  const rest = all.filter((i) => !m.background.has(i));
  return rest.length ? rest : all;
}

const REL_RANK: Record<string, number> = { 前提: 0, 促进: 1 };

/** 沿前提促进线从 from 往前走，每个节点的最少步数；走不到为 -1。 */
function forwardDist(m: GraphModel, from: number): Int32Array {
  const dist = new Int32Array(m.n).fill(-1);
  dist[from] = 0;
  const queue = [from];
  const { relation, to } = m.bundle.edges;
  for (let q = 0; q < queue.length; q++) {
    const x = queue[q]!;
    for (const k of m.outEdges[x] ?? []) {
      if (!FORWARD_RELATIONS.has(relation[k]!)) continue;
      const y = to[k]!;
      if (dist[y] !== -1) continue;
      dist[y] = dist[x]! + 1;
      queue.push(y);
    }
  }
  return dist;
}

/** 从一组终点沿来线往回走，每个节点离终点的最少步数；avoid 里的节点不经过；走不到为 -1。 */
function distToTargets(m: GraphModel, targets: readonly number[], avoid: ReadonlySet<number>): Int32Array {
  const dist = new Int32Array(m.n).fill(-1);
  const queue: number[] = [];
  for (const t of targets) {
    if (avoid.has(t) || dist[t] !== -1) continue;
    dist[t] = 0;
    queue.push(t);
  }
  const { relation, from } = m.bundle.edges;
  for (let q = 0; q < queue.length; q++) {
    const x = queue[q]!;
    for (const k of m.inEdges[x] ?? []) {
      if (!FORWARD_RELATIONS.has(relation[k]!)) continue;
      const y = from[k]!;
      if (dist[y] !== -1 || avoid.has(y)) continue;
      dist[y] = dist[x]! + 1;
      queue.push(y);
    }
  }
  return dist;
}

/** 这个节点沿前提和促进线能走到的终局，按最少步数、再按终局的先后排。 */
export function reachableEndings(m: GraphModel, from: number, opts: PathOptions = {}): ReachableEnding[] {
  const dist = forwardDist(m, from);
  const out: ReachableEnding[] = [];
  m.bundle.endings.forEach((_, di) => {
    let best = -1;
    let terminal = -1;
    for (const t of targetsOf(m, di, opts)) {
      const d = dist[t]!;
      if (d >= 0 && (best < 0 || d < best || (d === best && t < terminal))) {
        best = d;
        terminal = t;
      }
    }
    if (best >= 0) out.push({ ending: di, steps: best, terminal });
  });
  return out.sort((a, b) => a.steps - b.steps || a.ending - b.ending);
}

/** 到终局 di 的最短路；走不到为 null。avoid 里的节点不经过（起点除外）。 */
export function shortestPath(m: GraphModel, from: number, di: number, opts: PathOptions & { avoid?: ReadonlySet<number> } = {}): TracedPath | null {
  const avoid = new Set(opts.avoid ?? []);
  avoid.delete(from);
  const dist = distToTargets(m, targetsOf(m, di, opts), avoid);
  if (dist[from]! < 0) return null;
  const { relation, to } = m.bundle.edges;
  const nodes = [from];
  const edges: number[] = [];
  let cur = from;
  while (dist[cur]! > 0) {
    let bestNode = -1;
    let bestEdge = -1;
    for (const k of m.outEdges[cur] ?? []) {
      const r = relation[k]!;
      if (!FORWARD_RELATIONS.has(r)) continue;
      const y = to[k]!;
      if (dist[y] !== dist[cur]! - 1) continue;
      if (
        bestNode < 0 ||
        y < bestNode ||
        (y === bestNode && ((REL_RANK[r] ?? 9) < (REL_RANK[relation[bestEdge]!] ?? 9) || ((REL_RANK[r] ?? 9) === (REL_RANK[relation[bestEdge]!] ?? 9) && k < bestEdge)))
      ) {
        bestNode = y;
        bestEdge = k;
      }
    }
    nodes.push(bestNode);
    edges.push(bestEdge);
    cur = bestNode;
  }
  return { nodes, edges };
}

/** 一条路上要避开的节点：中间的门槛；没有就避开全部中间节点；一步直达就避开它到的终点。 */
function avoidFor(m: GraphModel, p: TracedPath): number[] {
  const mid = p.nodes.slice(1, -1);
  const th = mid.filter((i) => m.bundle.nodes.type[i] === THRESHOLD_TYPE);
  if (th.length) return th;
  if (mid.length) return mid;
  return p.nodes.slice(-1);
}

/** 另一条路，最多 max 条，见文件开头的口径。 */
export function alternativePaths(m: GraphModel, from: number, di: number, main: TracedPath, opts: PathOptions = {}, max = 3): TracedPath[] {
  const avoid = new Set<number>(avoidFor(m, main));
  const out: TracedPath[] = [];
  while (out.length < max) {
    const p = shortestPath(m, from, di, { ...opts, avoid });
    if (!p) break;
    out.push(p);
    for (const i of avoidFor(m, p)) avoid.add(i);
  }
  return out;
}

export interface PathSummary {
  steps: number;
  /** 年份颠倒（终点早于起点）的那几步，按 edges 的位置；连向持续型节点的维持线不算。 */
  inverted: number[];
  /** 维持线的那几步（终点是持续型节点、起点更晚：作用在终点能否一直保持上），按 edges 的位置。 */
  maintenance: number[];
  /** 主方向换了几次。 */
  directionChanges: number;
  /** 经过的主方向，按先后，相邻相同的合并。 */
  directions: string[];
}

export function summarizePath(m: GraphModel, p: TracedPath): PathSummary {
  const b = m.bundle.nodes;
  const inverted: number[] = [];
  const maintenance: number[] = [];
  for (let k = 0; k < p.edges.length; k++) {
    if ((m.bundle.derived.edgeFlags[p.edges[k]!] ?? 0) & EDGE_FLAG.maintenance) {
      maintenance.push(k);
      continue;
    }
    const ya = b.year[p.nodes[k]!];
    const yb = b.year[p.nodes[k + 1]!];
    if (ya !== null && ya !== undefined && yb !== null && yb !== undefined && yb < ya) inverted.push(k);
  }
  const directions: string[] = [];
  for (const i of p.nodes) {
    const d = b.direction[i] ?? '';
    if (directions[directions.length - 1] !== d) directions.push(d);
  }
  return { steps: p.edges.length, inverted, maintenance, directionChanges: Math.max(0, directions.length - 1), directions };
}

export interface Hindrance {
  /** 被它抑制的节点。 */
  target: number;
  edge: number;
  /** 被抑制的节点能走到的终局。 */
  endings: ReachableEnding[];
}

/** 这个节点的抑制去路，以及被抑制的节点通向的终局（同一个被抑制节点只列一次，取连线序号小的那条）。 */
export function hindrances(m: GraphModel, node: number, opts: PathOptions = {}): Hindrance[] {
  const seen = new Set<number>();
  const out: Hindrance[] = [];
  for (const k of m.outEdges[node] ?? []) {
    if (m.bundle.edges.relation[k] !== '抑制') continue;
    const t = m.bundle.edges.to[k]!;
    if (seen.has(t)) continue;
    seen.add(t);
    out.push({ target: t, edge: k, endings: reachableEndings(m, t, opts) });
  }
  return out;
}
