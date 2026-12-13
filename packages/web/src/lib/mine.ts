/**
 * 「我的方向」页的分组（不依赖 React）。
 *
 * - 相关节点（在开着的档位里、在选的年份段里）按自己的**主方向**分组，每个方向一张卡片。
 * - 卡片里的「门槛」：门槛自己在这一组里，或者它的阶梯台阶、挂接事件里有这一组的节点；按年份、编号排。
 *   一个门槛可能出现在几个方向的卡片里（它的阶梯里有不同方向的节点）。
 *   不挂在任何门槛下的相关节点（多半在方向时间线上）也单独成卡，和门槛排在同一行里，免得展开后看不到它们。
 * - 卡片里的「时间线」：这个方向自己的方向时间线（有的话）。方向时间线上的节点不挂在门槛下，只在这里能看到。
 * - 方向卡片按相关节点数从多到少排，同样多按方向编号排。
 * - 方向多于 SECTION_MIN 个时，按方向所属的产业主线或议题大类分段（旧编号按它并入的第一个方向算，认不出的放「其它」），
 *   段按分类表的先后，段内仍按节点数排。
 */
import type { GraphModel } from './model.ts';
import { THRESHOLD_TYPE } from './vocab.ts';

export const SECTION_MIN = 8;

export interface DirectionGroup {
  direction: string;
  /** 这一组的相关节点，按年份、编号排。 */
  nodes: number[];
  /** 各档的个数。 */
  counts: Record<1 | 2 | 3, number>;
  /** 相关节点的最早、最晚年份。 */
  span: [number, number] | null;
  /** 相关的门槛，按年份、编号排。 */
  thresholds: number[];
  /** 不挂在门槛下的相关节点（不是门槛、也没有所属门槛），按年份、编号排。 */
  loose: number[];
  /** 展开后那一行卡片：门槛加上不挂在门槛下的节点，按年份、编号排。 */
  cards: number[];
  /** 这个方向的方向时间线在 derived.timelines 里的位置；没有为 -1。 */
  timeline: number;
}

export interface GroupSection {
  key: string;
  title: string;
  groups: DirectionGroup[];
}

/** 年份段：[起, 止]，含两头。 */
export type YearRange = [number, number];

export function parseYearRange(raw: string | null | undefined): YearRange | null {
  const m = /^(\d{4})-(\d{4})$/.exec(raw ?? '');
  if (!m) return null;
  const a = Number(m[1]);
  const b = Number(m[2]);
  return a <= b ? [a, b] : null;
}

/** 2026–2030 算一段，之后每五年一段（和诊断报告的五年段一致）。 */
export function fiveYearSegments(lo: number, hi: number): YearRange[] {
  const out: YearRange[] = [];
  let a = lo;
  while (a <= hi) {
    const b = Math.min(hi, a === lo ? Math.max(a, Math.ceil((a + 1) / 5) * 5) : a + 4);
    out.push([a, b]);
    a = b + 1;
  }
  return out;
}

export function groupByDirection(m: GraphModel, keep: (i: number) => boolean, tierOf: (i: number) => number, years: YearRange | null = null): DirectionGroup[] {
  const b = m.bundle.nodes;
  const groups = new Map<string, DirectionGroup>();
  const thresholdSets = new Map<string, Set<number>>();
  for (let i = 0; i < m.n; i++) {
    if (!keep(i)) continue;
    const y = b.year[i];
    if (years && (y === null || y === undefined || y < years[0] || y > years[1])) continue;
    const d = b.direction[i] ?? '';
    let g = groups.get(d);
    if (!g) {
      g = { direction: d, nodes: [], counts: { 1: 0, 2: 0, 3: 0 }, span: null, thresholds: [], loose: [], cards: [], timeline: m.timelineByKey.get(d) ?? -1 };
      groups.set(d, g);
      thresholdSets.set(d, new Set());
    }
    g.nodes.push(i);
    const t = tierOf(i);
    if (t === 1 || t === 2 || t === 3) g.counts[t]++;
    if (y !== null && y !== undefined) g.span = g.span ? [Math.min(g.span[0], y), Math.max(g.span[1], y)] : [y, y];
    // 它属于哪个门槛：门槛自己；挂在门槛节点下的台阶或事件，归到那个门槛。
    const set = thresholdSets.get(d)!;
    if (b.type[i] === THRESHOLD_TYPE) set.add(i);
    else {
      const key = b.threshold[i];
      const th = key ? m.indexOf.get(key) : undefined;
      if (th !== undefined) set.add(th);
      else g.loose.push(i);
    }
  }
  const year = (i: number) => b.year[i] ?? 9999;
  const out = [...groups.values()];
  const byYearId = (a: number, c: number) => year(a) - year(c) || a - c;
  for (const g of out) {
    g.thresholds = [...thresholdSets.get(g.direction)!].sort(byYearId);
    g.loose.sort(byYearId);
    g.cards = [...g.thresholds, ...g.loose].sort(byYearId);
  }
  return out.sort((a, c) => c.nodes.length - a.nodes.length || (a.direction < c.direction ? -1 : a.direction > c.direction ? 1 : 0));
}

/** 方向多时按主线或议题大类分段；少时只有一段（title 为空）。 */
export function sectionGroups(m: GraphModel, groups: DirectionGroup[], min = SECTION_MIN): GroupSection[] {
  if (groups.length <= min) return [{ key: '', title: '', groups }];
  const sectorOf = (d: string) => {
    const dir = m.directionById.get(d) ?? m.directionById.get(m.legacyById.get(d)?.to[0] ?? '');
    return dir?.sector ?? '';
  };
  const order = m.bundle.taxonomy.sectors.map((s) => s.id);
  const by = new Map<string, DirectionGroup[]>();
  for (const g of groups) {
    const k = sectorOf(g.direction);
    let list = by.get(k);
    if (!list) by.set(k, (list = []));
    list.push(g);
  }
  return [...by.entries()]
    .sort((a, c) => (order.indexOf(a[0]) < 0 ? 999 : order.indexOf(a[0])) - (order.indexOf(c[0]) < 0 ? 999 : order.indexOf(c[0])))
    .map(([k, list]) => ({ key: k, title: m.sectorById.get(k)?.title ?? '其它', groups: list }));
}
