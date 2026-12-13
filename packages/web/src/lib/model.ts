/**
 * 把 index.json 变成运行时要用的索引：按编号查节点、节点的来路去路、分类表的查找表。不依赖 React。
 */
import type { IndexBundle, TaxDirection, TaxDiscipline, TaxLegacy, TaxSector, TaxSkill } from './bundle.ts';
import { NODE_FLAG } from './derive.ts';
import { attachedNodes, ladderPositions, type LadderPosition } from './ladder.ts';

export interface TimelinePosition {
  /** 时间线在 derived.timelines 里的位置。 */
  timeline: number;
  /** 在时间线里的位置（0 起）。 */
  pos: number;
}

export interface GraphModel {
  bundle: IndexBundle;
  /** 节点个数。 */
  n: number;
  indexOf: ReadonlyMap<string, number>;
  /** 节点 → 以它为起点的连线序号（按连线编号）。 */
  outEdges: number[][];
  /** 节点 → 以它为终点的连线序号（按连线编号）。 */
  inEdges: number[][];
  ladderPos: (LadderPosition | null)[];
  /** 节点 → 它在哪条方向时间线的第几张。 */
  timelinePos: (TimelinePosition | null)[];
  /** 方向编号 → 时间线在 derived.timelines 里的位置。 */
  timelineByKey: ReadonlyMap<string, number>;
  /** 门槛节点的编号 → 挂在下面、不是台阶的节点（方向时间线上的不在这里）。 */
  attached: ReadonlyMap<string, number[]>;
  /** 节点 → 它在全景图的哪一行（derived.orbits.rows 里的位置）。 */
  orbitRowOf: number[];
  /** 背景条件节点的序号。 */
  background: ReadonlySet<number>;
  /** 节点 → 它是哪些终局的终点（终局在 endings 里的位置）。 */
  endingsOf: number[][];
  endingIndex: ReadonlyMap<string, number>;
  directionById: ReadonlyMap<string, TaxDirection>;
  sectorById: ReadonlyMap<string, TaxSector>;
  skillById: ReadonlyMap<string, TaxSkill>;
  disciplineById: ReadonlyMap<string, TaxDiscipline>;
  legacyById: ReadonlyMap<string, TaxLegacy>;
  fieldLabel: ReadonlyMap<string, string>;
  edgeFieldLabel: ReadonlyMap<string, string>;
}

function byId<T extends { id: string }>(list: readonly T[]): Map<string, T> {
  const m = new Map<string, T>();
  for (const x of list) if (!m.has(x.id)) m.set(x.id, x);
  return m;
}

export function buildModel(bundle: IndexBundle): GraphModel {
  const n = bundle.nodes.id.length;
  const indexOf = new Map<string, number>();
  bundle.nodes.id.forEach((id, i) => indexOf.set(id, i));
  const outEdges: number[][] = Array.from({ length: n }, () => []);
  const inEdges: number[][] = Array.from({ length: n }, () => []);
  for (let k = 0; k < bundle.edges.id.length; k++) {
    outEdges[bundle.edges.from[k]!]!.push(k);
    inEdges[bundle.edges.to[k]!]!.push(k);
  }
  const endingsOf: number[][] = Array.from({ length: n }, () => []);
  const endingIndex = new Map<string, number>();
  bundle.endings.forEach((d, di) => {
    endingIndex.set(d.id, di);
    for (const i of new Set(d.nodes)) endingsOf[i]!.push(di);
  });
  const t = bundle.taxonomy;
  const timelinePos: (TimelinePosition | null)[] = new Array<TimelinePosition | null>(n).fill(null);
  const timelineByKey = new Map<string, number>();
  bundle.derived.timelines.forEach((tl, ti) => {
    timelineByKey.set(tl.key, ti);
    tl.nodes.forEach((i, pos) => {
      if (timelinePos[i] === null) timelinePos[i] = { timeline: ti, pos };
    });
  });
  const attached = new Map([...attachedNodes(bundle.nodes)].filter(([k]) => indexOf.has(k)));
  const orbitRowOf = new Array<number>(n).fill(-1);
  bundle.derived.orbits.rows.forEach((r, ri) => {
    for (const i of r.nodes) if (orbitRowOf[i] === -1) orbitRowOf[i] = ri;
  });
  return {
    bundle,
    n,
    indexOf,
    outEdges,
    inEdges,
    ladderPos: ladderPositions(bundle.ladders, n),
    timelinePos,
    timelineByKey,
    attached,
    orbitRowOf,
    background: new Set(bundle.derived.background.map((b) => b.node)),
    endingsOf,
    endingIndex,
    directionById: byId(t.directions),
    sectorById: byId(t.sectors),
    skillById: byId(t.skills),
    disciplineById: byId(t.disciplines),
    legacyById: byId(t.legacy),
    fieldLabel: new Map(bundle.fields.node.map((f) => [f.key, f.label])),
    edgeFieldLabel: new Map(bundle.fields.edge.map((f) => [f.key, f.label])),
  };
}

export interface DirectionInfo {
  id: string;
  title: string;
  /** 分类表里有这个方向。 */
  known: boolean;
  /** 是旧编号（Z01–Z12 一类）时，它的去向。 */
  legacy: TaxLegacy | undefined;
}

/** 方向编号 → 显示用的信息。分类表里没有的编号照样返回，不抛错。 */
export function directionInfo(m: GraphModel, id: string): DirectionInfo {
  const d = m.directionById.get(id);
  if (d) return { id, title: d.title, known: true, legacy: undefined };
  const legacy = m.legacyById.get(id);
  return { id, title: legacy ? '旧编号，待重新归类' : '分类表里没有这个编号', known: false, legacy };
}

export function skillTitle(m: GraphModel, id: string): string {
  return m.skillById.get(id)?.title ?? '分类表里没有这个编号';
}

/** 所属门槛的显示名：门槛节点的名字，或「某某方向的时间线」。 */
export function thresholdTitle(m: GraphModel, key: string): string {
  const i = m.indexOf.get(key);
  if (i !== undefined) return m.bundle.nodes.name[i] ?? key;
  return `${timelineTitle(m, key)}（方向时间线）`;
}

/** 方向时间线的显示名：方向名，认不出的编号原样。 */
export function timelineTitle(m: GraphModel, key: string): string {
  const d = directionInfo(m, key);
  return d.known ? d.title : key;
}

export const isDraft = (m: GraphModel, i: number) => ((m.bundle.derived.nodeFlags[i] ?? 0) & NODE_FLAG.draft) !== 0;
export const isResist = (m: GraphModel, i: number) => ((m.bundle.derived.nodeFlags[i] ?? 0) & NODE_FLAG.resist) !== 0;
export const isBackground = (m: GraphModel, i: number) => ((m.bundle.derived.nodeFlags[i] ?? 0) & NODE_FLAG.background) !== 0;

/** 节点在年份轴上占的区间：有上下限时是区间，否则是那一年；年份不详时为 null。 */
export function yearSpan(m: GraphModel, i: number): [number, number] | null {
  const b = m.bundle.nodes;
  const y = b.year[i];
  const lo = b.yearMin[i];
  const hi = b.yearMax[i];
  if (lo !== null && lo !== undefined && hi !== null && hi !== undefined && hi >= lo) return [lo, hi];
  if (y === null || y === undefined) return null;
  return [y, y];
}

/** 年份的显示：「2032」或「2032（2030–2035）」。 */
export function yearText(m: GraphModel, i: number, withRange = false): string {
  const y = m.bundle.nodes.year[i];
  const base = y === null || y === undefined ? '年份不详' : String(y);
  if (!withRange) return base;
  const lo = m.bundle.nodes.yearMin[i];
  const hi = m.bundle.nodes.yearMax[i];
  if (lo === null || hi === null || lo === undefined || hi === undefined) return base;
  // 区间只有一年、就是粗略年份本身时不再重复写一遍。
  if (lo === hi && lo === y) return base;
  return `${base}（${lo}–${hi}）`;
}

export interface SequenceInfo {
  /** ladder：门槛阶梯（有递进）；timeline：方向时间线（按年份，不暗示递进）。 */
  kind: 'ladder' | 'timeline';
  /** 阶梯的所属门槛（节点编号）或时间线的方向编号。 */
  key: string;
  title: string;
  /** 从头到尾的节点序号。 */
  nodes: number[];
  /** 当前节点的位置（0 起）。 */
  at: number;
  prev: number | null;
  next: number | null;
}

/** 节点所在的阶梯或方向时间线，以及前后一级（一张）。都不在时为 null。 */
export function sequenceOf(m: GraphModel, i: number): SequenceInfo | null {
  const lp = m.ladderPos[i];
  if (lp) {
    const l = m.bundle.ladders[lp.ladder]!;
    const nodes = l.threshold >= 0 ? [...l.steps, l.threshold] : [...l.steps];
    if (nodes.length < 2) return null;
    const at = nodes.indexOf(i);
    return { kind: 'ladder', key: l.key, title: thresholdTitle(m, l.key), nodes, at, prev: nodes[at - 1] ?? null, next: nodes[at + 1] ?? null };
  }
  const tp = m.timelinePos[i];
  if (tp) {
    const t = m.bundle.derived.timelines[tp.timeline]!;
    const at = tp.pos;
    return { kind: 'timeline', key: t.key, title: timelineTitle(m, t.key), nodes: t.nodes, at, prev: t.nodes[at - 1] ?? null, next: t.nodes[at + 1] ?? null };
  }
  return null;
}

/** 方向所属的产业主线或议题大类的名字（旧编号按它并入的第一个方向算）；认不出为空串。 */
export function sectorTitleOf(m: GraphModel, direction: string): string {
  const d = m.directionById.get(direction) ?? m.directionById.get(m.legacyById.get(direction)?.to[0] ?? '');
  return d ? (m.sectorById.get(d.sector)?.title ?? '') : '';
}
