/**
 * 全景轨道图的排版（不依赖 React、不碰画布）。位置完全由数据决定：同样的数据、同样的分带，每次排出来一样。
 *
 * 纵向的单位是「道」：每行轨道占若干道，行内同一年份（或相邻得太近）的节点分到不同的道上；
 * 带之间留一道空，带头占两道写带名。横向是年份。
 */
import type { OrbitBanding, OrbitRow } from './bundle.ts';

export const YEAR_MIN = 2026;
export const YEAR_MAX = 2055;
/** 带头占的道数。 */
export const BAND_HEAD = 2;
/** 带之间的空道数。 */
export const BAND_GAP = 1;

export interface OrbitBand {
  /** 带在 banding.bands 里的位置。 */
  index: number;
  title: string;
  /** 带头的上沿（道）。 */
  top: number;
  /** 最后一行的下沿（道）。 */
  bottom: number;
  /** 这个带里的行（rows 里的位置），按显示的先后。 */
  rows: number[];
}

export interface OrbitLayout {
  /** 总道数。 */
  lanes: number;
  /** 行 → 上沿（道）；行的位置对应 rows。 */
  rowTop: number[];
  /** 行 → 占几道。 */
  rowLanes: number[];
  /** 行 → 落在哪个带（bands 里的位置）。 */
  rowBand: number[];
  /** 节点 → 中心所在的道（可以是小数）；不在任何行里为 -1。 */
  nodeLane: number[];
  bands: OrbitBand[];
}

/**
 * 排版。year(i) 给节点的粗略年份；行内按 rows 里已排好的先后（年份、编号）分道：
 * 依次放进第一条「上一个节点的年份比它早」的道，没有就开新道。
 */
export function layoutOrbits(rows: readonly OrbitRow[], banding: OrbitBanding, nodeCount: number, year: (i: number) => number): OrbitLayout {
  const nodeLane = new Array<number>(nodeCount).fill(-1);
  const rowTop = new Array<number>(rows.length).fill(0);
  const rowLanes = new Array<number>(rows.length).fill(1);
  const rowBand = banding.of.slice();
  const byBand: number[][] = banding.bands.map(() => []);
  rows.forEach((_, r) => byBand[banding.of[r] ?? 0]?.push(r));

  // 每行内分道。
  const laneInRow: number[] = new Array<number>(nodeCount).fill(0);
  rows.forEach((row, r) => {
    const last: number[] = [];
    for (const i of row.nodes) {
      const y = year(i);
      let lane = last.findIndex((ly) => ly < y);
      if (lane < 0) {
        lane = last.length;
        last.push(y);
      } else last[lane] = y;
      laneInRow[i] = lane;
    }
    rowLanes[r] = Math.max(1, last.length);
  });

  const bands: OrbitBand[] = [];
  let y = 0;
  byBand.forEach((list, bi) => {
    if (list.length === 0) return;
    if (bands.length) y += BAND_GAP;
    const top = y;
    y += BAND_HEAD;
    for (const r of list) {
      rowTop[r] = y;
      for (const i of rows[r]!.nodes) nodeLane[i] = y + laneInRow[i]! + 0.5;
      y += rowLanes[r]!;
    }
    bands.push({ index: bi, title: banding.bands[bi]!.title, top, bottom: y, rows: list });
  });
  return { lanes: y, rowTop, rowLanes, rowBand, nodeLane, bands };
}

/** 视图：横向每年多少像素、纵向每道多少像素，以及左上角对应的年份和道。 */
export interface OrbitView {
  /** 每年的像素。 */
  kx: number;
  /** 每道的像素。 */
  ky: number;
  /** 画布左沿（去掉带名栏之后）对应的年份。 */
  x0: number;
  /** 画布上沿（去掉年份轴之后）对应的道。 */
  y0: number;
}

/** 刚好放下全部年份和全部道的视图。 */
export function fitView(layout: OrbitLayout, width: number, height: number): OrbitView {
  const span = YEAR_MAX - YEAR_MIN + 1;
  return { kx: width / span, ky: height / Math.max(1, layout.lanes), x0: YEAR_MIN - 0.5, y0: 0 };
}

/**
 * 缩放：以屏幕上的点 (px, py) 为中心，纵向放大 f 倍，横向放大 √f 倍（横向放得慢一些，放大后仍能看到前后几年）。
 * 不小于刚好放下全部的视图，也不大于 maxKy。
 */
export function zoomView(v: OrbitView, f: number, px: number, py: number, fit: OrbitView, maxKy = 48): OrbitView {
  const ky = Math.max(fit.ky, Math.min(maxKy, v.ky * f));
  const realF = ky / v.ky;
  const kx = Math.max(fit.kx, Math.min(fit.kx * Math.sqrt(maxKy / fit.ky), v.kx * Math.sqrt(realF)));
  const yearAt = v.x0 + px / v.kx;
  const laneAt = v.y0 + py / v.ky;
  return { kx, ky, x0: yearAt - px / kx, y0: laneAt - py / ky };
}

/** 平移后不让内容整个跑出视野：左右最多露出半年空白，上下最多露出半屏。 */
export function clampView(v: OrbitView, layout: OrbitLayout, width: number, height: number): OrbitView {
  const minX = YEAR_MIN - 0.5;
  const maxX = YEAR_MAX + 0.5 - width / v.kx;
  const x0 = maxX < minX ? (minX + maxX) / 2 : Math.max(minX, Math.min(maxX, v.x0));
  const half = height / v.ky / 2;
  const minY = -half;
  const maxY = layout.lanes - height / v.ky + half;
  const y0 = maxY < minY ? (layout.lanes - height / v.ky) / 2 : Math.max(minY, Math.min(maxY, v.y0));
  return { ...v, x0, y0 };
}
