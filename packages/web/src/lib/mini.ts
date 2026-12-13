/**
 * 逐张看卡片上的关联小图（不依赖 React）：每边最多几条，挑哪几条。
 *
 * - 来路、去路各挑最多 MINI_PER_SIDE 条：先按关系（前提、促进、抑制，认不出的关系排最后），同关系按另一头的年份、再按编号。
 *   这样最要紧的「不先发生就不会发生」排在最前面。
 * - 互斥另成一组（不分方向），同样挑最多 MINI_PER_SIDE 条。
 * - 其余的只给个数（「还有 N 条」）。
 */
import { linkGroups, sortLinks, type Link } from './graph.ts';
import type { GraphModel } from './model.ts';
import { RELATIONS } from './vocab.ts';

export const MINI_PER_SIDE = 3;

export interface MiniSide {
  /** 要画出来的几条。 */
  shown: Link[];
  /** 这一边一共几条。 */
  total: number;
  /** 没画出来的条数。 */
  hidden: number;
  /** 这一边全部的线，排好序（展开「还有 N 条」时用）。 */
  all: Link[];
}

export function pickSide(m: GraphModel, links: readonly Link[], limit = MINI_PER_SIDE): MiniSide {
  const all = sortLinks(m, [...links], RELATIONS);
  const shown = all.slice(0, limit);
  return { shown, total: all.length, hidden: all.length - shown.length, all };
}

export interface MiniGraphData {
  ins: MiniSide;
  outs: MiniSide;
  mutex: MiniSide;
}

export function miniGraph(m: GraphModel, i: number, limit = MINI_PER_SIDE): MiniGraphData {
  const g = linkGroups(m, i);
  return { ins: pickSide(m, g.ins, limit), outs: pickSide(m, g.outs, limit), mutex: pickSide(m, g.mutex, limit) };
}
