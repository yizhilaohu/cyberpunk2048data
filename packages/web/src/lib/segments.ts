/**
 * 「逐段看」的段（不依赖 React）：都由前端从图里现算，不另造划分。
 *
 * - 门槛段 `T:<门槛编号>`：通向门槛的台阶（按阶梯序号）、门槛、它引出的事件（挂在门槛下、不是台阶的节点，按年份）。
 *   只有门槛自己、没有台阶也没有事件的门槛不成段。
 * - 方向时间线段 `L:<方向编号>:near|mid|far`：一条方向时间线按固定的三个阶段切开（2026–2030、2031–2040、2041–2055）。
 *   用固定年份界线而不是「每几个一段」，数据增减节点以后段的编号不变。没有节点的阶段没有段。
 *
 * 段的成员是现算的，数据变了成员会变；对一段的表态和评论会同时记下当时的成员快照和数据版本。
 */
import { directionInfo, type GraphModel } from './model.ts';
import { FORWARD_RELATIONS, THRESHOLD_TYPE } from './vocab.ts';

export type SegmentKind = 'threshold' | 'timeline';
export type Phase = 'near' | 'mid' | 'far';

export const PHASES: readonly { key: Phase; from: number; to: number; label: string }[] = [
  { key: 'near', from: 2026, to: 2030, label: '近期' },
  { key: 'mid', from: 2031, to: 2040, label: '中期' },
  { key: 'far', from: 2041, to: 2055, label: '远期' },
];

/** 门槛段成员超过这个数时，事件先显示年份最早的几个。 */
export const SEGMENT_FULL_LIMIT = 9;
export const SEGMENT_EVENTS_SHOWN = 5;
/** 时间线一个阶段超过这个数时先显示这么多。 */
export const TIMELINE_SHOWN = 8;
/** 两头各放几个相邻的门槛作背景。 */
export const NEIGHBORS_SHOWN = 3;

export interface Segment {
  id: string;
  kind: SegmentKind;
  /** 「门槛阶梯」或「方向时间线 · 中期」。 */
  kindLabel: string;
  /** 门槛的名称，或「方向名 · 2031–2040」。 */
  title: string;
  /** 门槛段：门槛节点；时间线段：-1。 */
  threshold: number;
  /** 门槛段的台阶（按阶梯序号）。 */
  steps: number[];
  /** 门槛段引出的事件（按年份）。 */
  events: number[];
  /** 时间线段：方向编号和阶段。 */
  direction?: string;
  phase?: Phase;
  /** 全部成员，按显示的先后：门槛段是台阶、门槛、事件；时间线段按年份。 */
  nodes: number[];
  /** 成员里最早和最晚的年份；都不详时为 null。 */
  years: [number, number] | null;
}

const PHASE_OF: Record<Phase, (typeof PHASES)[number]> = Object.fromEntries(PHASES.map((p) => [p.key, p])) as never;

export function phaseOfYear(y: number): Phase {
  if (y <= 2030) return 'near';
  if (y <= 2040) return 'mid';
  return 'far';
}

function yearsOf(m: GraphModel, nodes: readonly number[]): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const i of nodes) {
    const y = m.bundle.nodes.year[i];
    if (y === null || y === undefined) continue;
    lo = Math.min(lo, y);
    hi = Math.max(hi, y);
  }
  return lo === Infinity ? null : [lo, hi];
}

const byYear = (m: GraphModel) => (a: number, b: number) => (m.bundle.nodes.year[a] ?? 9999) - (m.bundle.nodes.year[b] ?? 9999) || a - b;

/** 门槛段；不是门槛、或只有门槛自己时为 null。 */
export function thresholdSegment(m: GraphModel, i: number): Segment | null {
  const b = m.bundle.nodes;
  if (b.type[i] !== THRESHOLD_TYPE) return null;
  const id = b.id[i]!;
  const lp = m.ladderPos[i];
  const ladder = lp ? m.bundle.ladders[lp.ladder] : undefined;
  const steps = ladder && ladder.threshold === i ? [...ladder.steps] : [];
  const events = [...(m.attached.get(id) ?? [])].filter((n) => n !== i && !steps.includes(n)).sort(byYear(m));
  if (steps.length === 0 && events.length === 0) return null;
  const nodes = [...steps, i, ...events];
  return { id: `T:${id}`, kind: 'threshold', kindLabel: '门槛阶梯', title: b.name[i] || id, threshold: i, steps, events, nodes, years: yearsOf(m, nodes) };
}

/** 时间线的一个阶段至少要几个节点才成段（只有 1 个节点时「整体表态」只有一个方框，不算一段）。 */
export const TIMELINE_MIN = 2;

/** 一条方向时间线在某个阶段里的节点（按年份）。 */
export function phaseNodes(m: GraphModel, ti: number, phase: Phase): number[] {
  const t = m.bundle.derived.timelines[ti];
  if (!t) return [];
  return t.nodes
    .filter((i) => {
      const y = m.bundle.nodes.year[i];
      return y !== null && y !== undefined && phaseOfYear(y) === phase;
    })
    .sort(byYear(m));
}

/** 一条方向时间线切成的段（少于 TIMELINE_MIN 个节点的阶段不成段，空的阶段也不出现）。 */
export function timelineSegments(m: GraphModel, ti: number): Segment[] {
  const t = m.bundle.derived.timelines[ti];
  if (!t) return [];
  const d = directionInfo(m, t.key);
  const dirName = d.known ? d.title : t.key;
  const out: Segment[] = [];
  for (const p of PHASES) {
    const nodes = phaseNodes(m, ti, p.key);
    if (nodes.length < TIMELINE_MIN) continue;
    out.push({
      id: `L:${t.key}:${p.key}`,
      kind: 'timeline',
      kindLabel: `方向时间线 · ${p.label}`,
      title: `${dirName} · ${p.from}–${p.to}`,
      threshold: -1,
      steps: [],
      events: [],
      direction: t.key,
      phase: p.key,
      nodes,
      years: yearsOf(m, nodes),
    });
  }
  return out;
}

const SEGMENT_ID = /^(?:T:([A-Za-z0-9_.-]{1,30})|L:([A-Za-z0-9_.-]{1,30}):(near|mid|far))$/;

/** 段编号的格式对不对（和数据库的约束一致）。 */
export function isSegmentId(id: string): boolean {
  return SEGMENT_ID.test(id);
}

/** 按编号找段；数据里已经没有这一段时为 null。 */
export function segmentById(m: GraphModel, id: string): Segment | null {
  const g = SEGMENT_ID.exec(id);
  if (!g) return null;
  if (g[1]) {
    const i = m.indexOf.get(g[1]);
    return i === undefined ? null : thresholdSegment(m, i);
  }
  const ti = m.timelineByKey.get(g[2]!);
  if (ti === undefined) return null;
  return timelineSegments(m, ti).find((s) => s.phase === g[3]) ?? null;
}

/** 节点所在的段：门槛、台阶、挂在门槛下的事件归门槛段；方向时间线上的节点归它那个阶段的段。 */
export function segmentOf(m: GraphModel, i: number): Segment | null {
  const b = m.bundle.nodes;
  const own = thresholdSegment(m, i);
  if (own) return own;
  const lp = m.ladderPos[i];
  if (lp) {
    const l = m.bundle.ladders[lp.ladder]!;
    if (l.threshold >= 0 && l.threshold !== i) {
      const s = thresholdSegment(m, l.threshold);
      if (s) return s;
    }
  }
  const t = b.threshold[i];
  if (t && b.step[i] === null) {
    const ti = m.indexOf.get(t);
    if (ti !== undefined) {
      const s = thresholdSegment(m, ti);
      if (s) return s;
    }
  }
  const tp = m.timelinePos[i];
  const y = b.year[i];
  if (tp && y !== null && y !== undefined) {
    const key = m.bundle.derived.timelines[tp.timeline]!.key;
    return segmentById(m, `L:${key}:${phaseOfYear(y)}`);
  }
  return null;
}

/** 段的阶段年份（时间线段），或成员的年份范围。 */
export function segmentYearsText(s: Segment): string {
  if (s.phase) {
    const p = PHASE_OF[s.phase];
    return `${p.from}–${p.to}`;
  }
  if (!s.years) return '年份不详';
  return s.years[0] === s.years[1] ? String(s.years[0]) : `${s.years[0]}–${s.years[1]}`;
}

/** 要画出来的成员：门槛段成员超过 9 个时，事件先放年份最早的 5 个；时间线一段超过 8 个时先放 8 个。 */
export function shownMembers(s: Segment, all = false): { nodes: number[]; hidden: number } {
  if (all) return { nodes: s.nodes, hidden: 0 };
  if (s.kind === 'threshold' && s.nodes.length > SEGMENT_FULL_LIMIT && s.events.length > SEGMENT_EVENTS_SHOWN) {
    const events = s.events.slice(0, SEGMENT_EVENTS_SHOWN);
    return { nodes: [...s.steps, s.threshold, ...events], hidden: s.events.length - events.length };
  }
  if (s.kind === 'timeline' && s.nodes.length > TIMELINE_SHOWN) return { nodes: s.nodes.slice(0, TIMELINE_SHOWN), hidden: s.nodes.length - TIMELINE_SHOWN };
  return { nodes: s.nodes, hidden: 0 };
}

export interface SegmentLink {
  edge: number;
  from: number;
  to: number;
  relation: string;
}

/** 两个成员之间的线（任何关系）。 */
export function segmentLinks(m: GraphModel, s: Segment): SegmentLink[] {
  const inSeg = new Set(s.nodes);
  const out: SegmentLink[] = [];
  for (const i of s.nodes) {
    for (const k of m.outEdges[i]!) {
      const to = m.bundle.edges.to[k]!;
      if (inSeg.has(to)) out.push({ edge: k, from: i, to, relation: m.bundle.edges.relation[k]! });
    }
  }
  return out;
}

/** 两个节点之间的线（任一方向，先找 a→b）。 */
export function linkBetween(links: readonly SegmentLink[], a: number, b: number): SegmentLink | null {
  return links.find((l) => l.from === a && l.to === b) ?? links.find((l) => l.from === b && l.to === a) ?? null;
}

/** 事件反过来抑制了哪些节点（段外也算），画的时候用抑制线型标出。 */
export function inhibitsOf(m: GraphModel, i: number): number[] {
  return m.outEdges[i]!.filter((k) => m.bundle.edges.relation[k] === '抑制').map((k) => m.bundle.edges.to[k]!);
}

export interface Neighbor {
  node: number;
  relation: string;
}

export interface Neighbors {
  up: Neighbor[];
  upMore: number;
  down: Neighbor[];
  downMore: number;
}

/**
 * 两头相邻的门槛（不属于这一段，只帮人看清它接在哪里）：上游是有线指向成员的门槛，下游是成员指向的门槛。
 * 前提线优先，其次年份离这一段最近，再按编号；各放最多 3 个。
 */
export function neighborThresholds(m: GraphModel, s: Segment, limit = NEIGHBORS_SHOWN): Neighbors {
  const b = m.bundle.nodes;
  const inSeg = new Set(s.nodes);
  const up = new Map<number, string>();
  const down = new Map<number, string>();
  const better = (cur: string | undefined, next: string) => (cur === '前提' ? cur : next === '前提' ? next : (cur ?? next));
  for (const i of s.nodes) {
    for (const k of m.inEdges[i]!) {
      const f = m.bundle.edges.from[k]!;
      const r = m.bundle.edges.relation[k]!;
      if (!inSeg.has(f) && b.type[f] === THRESHOLD_TYPE && FORWARD_RELATIONS.has(r)) up.set(f, better(up.get(f), r));
    }
    for (const k of m.outEdges[i]!) {
      const t = m.bundle.edges.to[k]!;
      const r = m.bundle.edges.relation[k]!;
      if (!inSeg.has(t) && b.type[t] === THRESHOLD_TYPE && FORWARD_RELATIONS.has(r)) down.set(t, better(down.get(t), r));
    }
  }
  const lo = s.years?.[0] ?? 2040;
  const hi = s.years?.[1] ?? 2040;
  const dist = (i: number) => {
    const y = b.year[i];
    if (y === null || y === undefined) return 999;
    return y < lo ? lo - y : y > hi ? y - hi : 0;
  };
  const pick = (map: Map<number, string>) =>
    [...map.entries()]
      .map(([node, relation]) => ({ node, relation }))
      .sort((a, c) => (a.relation === '前提' ? 0 : 1) - (c.relation === '前提' ? 0 : 1) || dist(a.node) - dist(c.node) || a.node - c.node);
  const ups = pick(up);
  const downs = pick(down);
  return { up: ups.slice(0, limit), upMore: Math.max(0, ups.length - limit), down: downs.slice(0, limit), downMore: Math.max(0, downs.length - limit) };
}

/** 段的主方向（成员的主方向，去重）。 */
export function segmentDirections(m: GraphModel, s: Segment): string[] {
  if (s.direction) return [s.direction];
  return [...new Set(s.nodes.map((i) => m.bundle.nodes.direction[i]!).filter(Boolean))];
}

const segOrder = (m: GraphModel) => (a: Segment, c: Segment) => {
  const ya = a.threshold >= 0 ? (m.bundle.nodes.year[a.threshold] ?? 9999) : (a.years?.[0] ?? 9999);
  const yc = c.threshold >= 0 ? (m.bundle.nodes.year[c.threshold] ?? 9999) : (c.years?.[0] ?? 9999);
  return ya - yc || (a.id < c.id ? -1 : a.id > c.id ? 1 : 0);
};

/**
 * 按专业方向的段队列：门槛或任何一个成员算进来（keep，和逐个节点的口径一样，默认只有直接相关）的门槛段，
 * 加上选的方向的时间线段；按门槛年份（时间线段按最早的成员）排。
 */
export function segmentsForSelection(m: GraphModel, keep: (i: number) => boolean, directions: readonly string[]): Segment[] {
  const out: Segment[] = [];
  for (let i = 0; i < m.n; i++) {
    if (m.bundle.nodes.type[i] !== THRESHOLD_TYPE) continue;
    const s = thresholdSegment(m, i);
    if (s && s.nodes.some(keep)) out.push(s);
  }
  for (const d of new Set(directions)) {
    const ti = m.timelineByKey.get(d);
    if (ti !== undefined) out.push(...timelineSegments(m, ti));
  }
  return out.sort(segOrder(m));
}

/** 按终局的段队列：这个终局的节点队列里出现的门槛各自的门槛段。 */
export function segmentsForEnding(m: GraphModel, deckNodes: readonly number[]): Segment[] {
  const out: Segment[] = [];
  const seen = new Set<string>();
  for (const i of deckNodes) {
    if (m.bundle.nodes.type[i] !== THRESHOLD_TYPE) continue;
    const s = thresholdSegment(m, i);
    if (s && !seen.has(s.id)) {
      seen.add(s.id);
      out.push(s);
    }
  }
  return out.sort(segOrder(m));
}
