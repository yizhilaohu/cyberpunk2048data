/**
 * 读图用的派生信息（不依赖 React）。打包脚本调用这些函数，把结果写进 index.json 的 derived 一节；
 * 浏览器只读结果，不重算。全部只靠现有字段推出，不改数据格式、不造字段。口径见各函数的说明。
 */
import type { BackgroundCondition, OrbitBanding, OrbitRow, Timeline } from './bundle.ts';
import { isMutex } from './vocab.ts';

/* ---------- 小工具 ---------- */

/** 只由竖线和空白组成的字段值（例如「|」）当作空值，不显示。 */
export function isBlankValue(v: string | null | undefined): boolean {
  return v === null || v === undefined || /^[\s|｜]*$/.test(v);
}

/** 达成标准里注明了「草稿取值」。 */
export function isDraftCriteria(text: string | null | undefined): boolean {
  return !!text && text.includes('草稿取值');
}

/* ---------- 节点和连线的标记 ---------- */

/** 节点标记的位。 */
export const NODE_FLAG = {
  /** 达成标准里有「草稿取值」。 */
  draft: 1,
  /** 阻力节点：有去路，而且去路全是抑制线。 */
  resist: 2,
  /** 背景条件：见 backgroundConditions。 */
  background: 4,
} as const;

/** 连线标记的位。 */
export const EDGE_FLAG = {
  /** 年份颠倒：终点的粗略年份早于起点。 */
  inverted: 1,
  /** 骨架线：两端都是门槛。 */
  skeleton: 2,
  /** 「线的用途」为空、两端都是门槛的旧线：展示时按「主干」显示。 */
  trunkLike: 4,
  /** 维持线：终点是持续型节点、起点更晚的促进线或抑制线，作用在终点能否一直保持上；不算年份颠倒。 */
  maintenance: 8,
} as const;

export interface EdgeInput {
  from: readonly number[];
  to: readonly number[];
  relation: readonly string[];
}

/**
 * 阻力节点：至少有一条去路，而且全部去路都是抑制线。只看去路，不看来路。
 * 互斥线没有方向，不算去路（只有互斥线的节点不是阻力节点，抑制线加互斥线的仍是）。
 */
export function resistNodes(n: number, edges: EdgeInput): number[] {
  const out = new Array<number>(n).fill(0);
  const inh = new Array<number>(n).fill(0);
  for (let k = 0; k < edges.from.length; k++) {
    if (isMutex(edges.relation[k]!)) continue;
    const f = edges.from[k]!;
    out[f]!++;
    if (edges.relation[k] === '抑制') inh[f]!++;
  }
  const list: number[] = [];
  for (let i = 0; i < n; i++) if (out[i]! > 0 && out[i] === inh[i]) list.push(i);
  return list;
}

export interface EdgeFlagInput extends EdgeInput {
  year: readonly (number | null)[];
  type: readonly string[];
  /** 「线的用途」，按连线序号对齐；空串表示没写。 */
  purpose: readonly string[];
  /** 持续型节点（注意栏以「持续型」开头），按节点序号对齐；不给时都不算。 */
  persistent?: readonly boolean[];
}

/** 互斥线不分方向：不标「年份倒挂」，也不算门槛之间的骨架线。连向持续型节点的维持线标「维持」，不标「年份颠倒」。 */
export function edgeFlags(input: EdgeFlagInput, thresholdType = '门槛'): number[] {
  const flags: number[] = [];
  for (let k = 0; k < input.from.length; k++) {
    if (isMutex(input.relation[k]!)) {
      flags.push(0);
      continue;
    }
    const a = input.from[k]!;
    const b = input.to[k]!;
    let f = 0;
    const ya = input.year[a];
    const yb = input.year[b];
    if (ya !== null && ya !== undefined && yb !== null && yb !== undefined && yb < ya) {
      const rel = input.relation[k];
      f |= (rel === '促进' || rel === '抑制') && input.persistent?.[b] ? EDGE_FLAG.maintenance : EDGE_FLAG.inverted;
    }
    if (input.type[a] === thresholdType && input.type[b] === thresholdType) {
      f |= EDGE_FLAG.skeleton;
      if ((input.purpose[k] ?? '').trim() === '') f |= EDGE_FLAG.trunkLike;
    }
    flags.push(f);
  }
  return flags;
}

/* ---------- 事件的挂接角色 ---------- */

/** 挂接角色：0 不是挂接节点；1 后果；2 信号；3 反弹；4 未连。 */
export type AttachRole = 0 | 1 | 2 | 3 | 4;
export const ATTACH_ROLE = { none: 0, consequence: 1, signal: 2, backlash: 3, unlinked: 4 } as const;
export const ROLE_LABEL: Record<1 | 2 | 3 | 4, string> = { 1: '后果', 2: '信号', 3: '反弹', 4: '未连' };
export const ROLE_NOTE: Record<1 | 2 | 3 | 4, string> = {
  1: '门槛达成以后的后果（门槛 → 它，前提或促进）',
  2: '通向门槛的信号（它 → 门槛，前提或促进）',
  3: '对门槛的反弹或阻力（它 → 门槛，抑制）',
  4: '和所属门槛之间没有连线',
};

export interface AttachInput {
  id: readonly string[];
  threshold: readonly (string | null)[];
  step: readonly (number | null)[];
}

/**
 * 挂在门槛节点下、没有阶梯序号的节点，按它和所属门槛之间的连线分角色：
 * 后果（门槛 → 它，前提或促进）、信号（它 → 门槛，前提或促进）、反弹（它 → 门槛，抑制）、未连（两者之间没有这几种线）。
 * 两个方向都有线时，按后果、信号、反弹的先后取第一种。门槛 → 它的抑制线不在三种之内，只有它时算未连。
 * 挂在方向编号下的节点（方向时间线）和台阶不算挂接，记 0。
 */
export function attachRoles(nodes: AttachInput, edges: EdgeInput): AttachRole[] {
  const indexOf = new Map<string, number>();
  nodes.id.forEach((id, i) => {
    if (!indexOf.has(id)) indexOf.set(id, i);
  });
  // 两端 → 关系的集合。键用 a*n+b，n 是节点数。
  const n = nodes.id.length;
  const rel = new Map<number, Set<string>>();
  for (let k = 0; k < edges.from.length; k++) {
    const key = edges.from[k]! * n + edges.to[k]!;
    let s = rel.get(key);
    if (!s) rel.set(key, (s = new Set()));
    s.add(edges.relation[k]!);
  }
  const forward = (s: Set<string> | undefined) => !!s && (s.has('前提') || s.has('促进'));
  const out: AttachRole[] = new Array<AttachRole>(n).fill(0);
  for (let i = 0; i < n; i++) {
    const t = nodes.threshold[i];
    if (t === null || t === undefined || t === '' || nodes.step[i] !== null) continue;
    const th = indexOf.get(t);
    if (th === undefined || th === i) continue;
    const down = rel.get(th * n + i);
    const up = rel.get(i * n + th);
    if (forward(down)) out[i] = 1;
    else if (forward(up)) out[i] = 2;
    else if (up?.has('抑制')) out[i] = 3;
    else out[i] = 4;
  }
  return out;
}

/* ---------- 方向时间线 ---------- */

/**
 * 方向时间线：「所属门槛」写的不是节点编号（是方向编号）的节点，按这个值分组。
 * 有阶梯序号的台阶和没有序号的挂接事件都算进去；按年份、再按阶梯序号（没有的排后）、再按节点序号排。
 * 时间线之间按编号排。它们不是阶梯：相邻两张卡片之间不暗示递进。
 */
export function deriveTimelines(nodes: AttachInput & { year: readonly (number | null)[] }): Timeline[] {
  const ids = new Set(nodes.id);
  const byKey = new Map<string, number[]>();
  for (let i = 0; i < nodes.id.length; i++) {
    const t = nodes.threshold[i];
    if (t === null || t === undefined || t === '' || ids.has(t)) continue;
    let list = byKey.get(t);
    if (!list) byKey.set(t, (list = []));
    list.push(i);
  }
  const y = (i: number) => nodes.year[i] ?? 9999;
  const s = (i: number) => nodes.step[i] ?? 9999;
  return [...byKey.entries()]
    .map(([key, list]) => ({ key, nodes: list.sort((a, b) => y(a) - y(b) || s(a) - s(b) || a - b) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/* ---------- 背景条件 ---------- */

/** 现状是这两种之一，说明今天已经成立或正在成立。 */
export const PRESENT_STATUSES: ReadonlySet<string> = new Set(['已达成', '已起步']);

/**
 * 背景条件：同时是两个及以上终局的终点节点，而且现状已达成或已起步的节点。
 * 它在今天已经成立或正在成立，又被几个终局共用，所以分不出这几种未来，只是背景；
 * 现状为「尚无迹象」的共用终点节点（例如几个终局共同的核心目标）不算。
 * endings 是每个终局的终点节点序号；返回的 endings 是终局在列表里的位置。
 */
export function backgroundConditions(endings: readonly { nodes: readonly number[] }[], status: readonly string[]): BackgroundCondition[] {
  const of = new Map<number, number[]>();
  endings.forEach((d, di) => {
    for (const i of new Set(d.nodes)) {
      let list = of.get(i);
      if (!list) of.set(i, (list = []));
      list.push(di);
    }
  });
  return [...of.entries()]
    .filter(([i, list]) => list.length >= 2 && PRESENT_STATUSES.has(status[i] ?? ''))
    .map(([node, list]) => ({ node, endings: list }))
    .sort((a, b) => a.node - b.node);
}

export function nodeFlags(n: number, draft: readonly boolean[], resist: readonly number[], background: readonly BackgroundCondition[]): number[] {
  const f = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) if (draft[i]) f[i]! |= NODE_FLAG.draft;
  for (const i of resist) f[i]! |= NODE_FLAG.resist;
  for (const b of background) f[b.node]! |= NODE_FLAG.background;
  return f;
}

/* ---------- 全景图的轨道和分带 ---------- */

export interface OrbitInput {
  id: readonly string[];
  year: readonly (number | null)[];
  type: readonly string[];
  group: readonly string[];
  direction: readonly string[];
  skills: readonly (readonly string[])[];
  threshold: readonly (string | null)[];
  step: readonly (number | null)[];
}

export interface OrbitTaxonomy {
  /** 方向编号 → 产业主线或议题大类的编号。 */
  sectorOfDirection: ReadonlyMap<string, string>;
  /** 旧编号 → 它并入的方向（取第一个）。 */
  legacyTarget: ReadonlyMap<string, string>;
  /** 产业主线和议题大类，按分类表的先后。 */
  sectors: readonly { id: string; title: string }[];
  /** 技能编号 → 学科编号。 */
  disciplineOfSkill: ReadonlyMap<string, string>;
  disciplines: readonly { id: string; title: string }[];
}

export const NO_BAND = '';

/** 「1 经济与分配」「10 太空」这样以数字开头的组名，按数字排。 */
function groupOrder(a: string, b: string): number {
  const na = /^\s*(\d+)/.exec(a);
  const nb = /^\s*(\d+)/.exec(b);
  if (na && nb && na[1] !== nb[1]) return Number(na[1]) - Number(nb[1]);
  if (na && !nb) return -1;
  if (!na && nb) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * 轨道：每个门槛一行（门槛、它的阶梯台阶、挂接在它下面的事件），每条方向时间线一行。
 * 没有阶梯也没有挂接事件的门槛也占一行。「所属门槛」指向的节点不是门槛类型时，也给那个节点开一行，保证每个节点恰好在一行里。
 * 行内节点按年份、再按节点序号排。
 *
 * 分带三种：
 * - 按组：门槛轨道取门槛的「所属组」；时间线取它的节点里最多的组（同样多取排在前面的组）。
 * - 按产业主线（含社会议题）：取方向所属的产业主线或议题大类。门槛轨道看门槛的主方向，时间线看时间线自己的方向编号；
 *   旧编号（Z01 一类）按它并入的第一个方向算。
 * - 按学科：门槛轨道取门槛第一个技能所属的学科；时间线取第一个有技能的节点（按时间线的先后）的第一个技能。
 * 认不出的放进最后一个带「未归类」。带内的行按这一行的起始年份（门槛轨道看门槛的年份，时间线看最早的节点）、再按门槛轨道在前、再按序号排。
 */
export function deriveOrbits(input: OrbitInput, timelines: readonly Timeline[], tax: OrbitTaxonomy, thresholdType = '门槛'): { rows: OrbitRow[]; banding: OrbitBanding[] } {
  const n = input.id.length;
  const indexOf = new Map<string, number>();
  input.id.forEach((id, i) => {
    if (!indexOf.has(id)) indexOf.set(id, i);
  });
  // 哪些节点是轨道的锚：门槛类型，或被别的节点当作所属门槛。
  const isAnchor = new Array<boolean>(n).fill(false);
  for (let i = 0; i < n; i++) if (input.type[i] === thresholdType) isAnchor[i] = true;
  for (let i = 0; i < n; i++) {
    const t = input.threshold[i];
    const a = t ? indexOf.get(t) : undefined;
    if (a !== undefined && a !== i) isAnchor[a] = true;
  }
  const members = new Map<number, number[]>();
  for (let i = 0; i < n; i++) if (isAnchor[i]) members.set(i, [i]);
  for (let i = 0; i < n; i++) {
    if (isAnchor[i]) continue;
    const t = input.threshold[i];
    const a = t ? indexOf.get(t) : undefined;
    if (a !== undefined) members.get(a)!.push(i);
  }
  const yr = (i: number) => input.year[i] ?? 9999;
  const byYear = (a: number, b: number) => yr(a) - yr(b) || a - b;

  const rows: OrbitRow[] = [];
  for (const [anchor, list] of members) rows.push({ kind: 'th', anchor, timeline: -1, nodes: [...list].sort(byYear) });
  timelines.forEach((t, ti) => rows.push({ kind: 'tl', anchor: -1, timeline: ti, nodes: [...t.nodes].sort(byYear) }));

  const startYear = (r: OrbitRow) => (r.kind === 'th' ? yr(r.anchor) : Math.min(...r.nodes.map(yr)));
  const sectorOf = (dir: string): string => {
    const s = tax.sectorOfDirection.get(dir);
    if (s) return s;
    const to = tax.legacyTarget.get(dir);
    return (to && tax.sectorOfDirection.get(to)) || NO_BAND;
  };
  const firstSkillDiscipline = (list: readonly number[]): string => {
    for (const i of list) {
      const k = input.skills[i]?.[0];
      if (k) return tax.disciplineOfSkill.get(k) ?? NO_BAND;
    }
    return NO_BAND;
  };

  // 每行在三种分带下的带键。
  const groupKey = rows.map((r) => {
    if (r.kind === 'th') return input.group[r.anchor] ?? NO_BAND;
    const c = new Map<string, number>();
    for (const i of r.nodes) if (input.group[i]) c.set(input.group[i]!, (c.get(input.group[i]!) ?? 0) + 1);
    return [...c.entries()].sort((a, b) => b[1] - a[1] || groupOrder(a[0], b[0]))[0]?.[0] ?? NO_BAND;
  });
  const sectorKey = rows.map((r) => sectorOf(r.kind === 'th' ? (input.direction[r.anchor] ?? '') : timelines[r.timeline]!.key));
  const discKey = rows.map((r) => {
    if (r.kind === 'th') return firstSkillDiscipline([r.anchor]);
    // 时间线的先后是 deriveTimelines 排好的（年份、阶梯序号）。
    return firstSkillDiscipline(timelines[r.timeline]!.nodes);
  });

  // 行的先后：起始年份、门槛轨道在前、锚或时间线的序号。分带时再按带分组（稳定排序保留这个先后）。
  const order = rows.map((_, k) => k);
  order.sort((a, b) => {
    const ra = rows[a]!;
    const rb = rows[b]!;
    return startYear(ra) - startYear(rb) || (ra.kind === rb.kind ? 0 : ra.kind === 'th' ? -1 : 1) || (ra.kind === 'th' ? ra.anchor - rb.anchor : ra.timeline - rb.timeline);
  });
  const sorted = order.map((k) => rows[k]!);
  const gk = order.map((k) => groupKey[k]!);
  const sk = order.map((k) => sectorKey[k]!);
  const dk = order.map((k) => discKey[k]!);

  const band = (id: OrbitBanding['id'], label: string, keys: string[], known: readonly { id: string; title: string }[]): OrbitBanding => {
    const present = new Set(keys);
    const bands = known.filter((b) => present.has(b.id)).map((b) => ({ key: b.id, title: b.title }));
    const extra = [...present].filter((k) => k !== NO_BAND && !known.some((b) => b.id === k)).sort(groupOrder);
    for (const k of extra) bands.push({ key: k, title: k });
    if (present.has(NO_BAND)) bands.push({ key: NO_BAND, title: '未归类' });
    const pos = new Map(bands.map((b, i) => [b.key, i]));
    return { id, label, bands, of: keys.map((k) => pos.get(k)!) };
  };
  const groups = [...new Set(gk.filter((k) => k !== NO_BAND))].sort(groupOrder).map((g) => ({ id: g, title: g }));
  return {
    rows: sorted,
    banding: [band('group', '按组', gk, groups), band('sector', '按产业主线', sk, tax.sectors), band('discipline', '按学科', dk, tax.disciplines)],
  };
}
