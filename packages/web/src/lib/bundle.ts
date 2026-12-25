/**
 * 网站用的静态数据格式。打包脚本（scripts/build-data.ts）写，浏览器读。
 *
 * 分三层：
 * - index.json：首屏要的精简索引（节点的编号、名字、年份、类型、现状、分类、阶梯，连线的两端和关系，
 *   分类表，方向×技能关联表，预先算好的统计）。列式存放：同一个字段的值放在一个数组里，按节点序号对齐。
 * - search.json：搜索要的长一点的文字（达成标准），首屏之后在后台取。
 * - detail/NN.json：节点的全部长文本和它连线的理由，按编号的散列分片，打开节点时才取。
 *
 * 节点序号就是节点在 index.json 里的位置；节点已按编号的自然顺序排好，所以按序号排就是按编号排。
 */

export const BUNDLE_FORMAT = 2;

export interface DataVersion {
  /** 提交短编号；取不到时为空串。 */
  commit: string;
  /** 提交日期；取不到时为空串。 */
  date: string;
  /** 显示用：「a1b2c3d（2026-12-12）」，取不到就是「本地」。 */
  label: string;
}

export interface TaxLine {
  id: string;
  title: string;
  level1: string;
  level2: string;
}

export interface TaxSector {
  id: string;
  title: string;
  titleEn: string;
  line: string;
}

export interface TaxDirection {
  id: string;
  title: string;
  titleEn: string;
  sector: string;
  line: string;
  scope: string;
}

export interface TaxDiscipline {
  id: string;
  title: string;
}

export interface TaxSkill {
  id: string;
  title: string;
  discipline: string;
  scope: string;
}

/** 旧编号（Z01–Z12）的去向。节点上可能还挂着它们。 */
export interface TaxLegacy {
  id: string;
  to: string[];
  rule: string;
}

export interface Taxonomy {
  lines: TaxLine[];
  sectors: TaxSector[];
  directions: TaxDirection[];
  disciplines: TaxDiscipline[];
  skills: TaxSkill[];
  legacy: TaxLegacy[];
  /** 出处和授权，原样显示在页脚。 */
  credits: string[];
}

export interface AffinitySkill {
  skill: string;
  /** 共现次数；分类表规定的技能没有次数，为 null。 */
  count: number | null;
  /** 该技能在这个方向全部技能标签里的占比；分类表规定的技能为 null（补充技能）或平均分配的值（社会议题）。 */
  weight: number | null;
  /** 分类表规定的技能（社会议题的相关技能、合并 Z 类时补的技能），不是统计出来的。 */
  curated: boolean;
}

export interface AffinityEntry {
  /** 统计用的历史事件数；分类表规定的为 null。 */
  events: number | null;
  skills: AffinitySkill[];
}

export type Affinity = Record<string, AffinityEntry>;

export interface NodeColumns {
  id: string[];
  name: string[];
  year: (number | null)[];
  yearMin: (number | null)[];
  yearMax: (number | null)[];
  type: string[];
  status: string[];
  category: string[];
  group: string[];
  direction: string[];
  secondary: string[][];
  skills: string[][];
  threshold: (string | null)[];
  step: (number | null)[];
  /** 思想视角的编号，没有为 0。 */
  perspective: number[];
}

export interface EdgeColumns {
  id: string[];
  from: number[];
  to: number[];
  relation: string[];
}

export interface EndingRec {
  id: string;
  name: string;
  family: string;
  /** 终点节点的序号。 */
  nodes: number[];
}

/**
 * 一条阶梯：同一个「所属门槛」下、有阶梯序号的节点，按序号排；门槛节点排在最后。
 * index.json 里只放挂在门槛节点下的阶梯；「所属门槛」写方向编号的是方向时间线（见 Timeline），不在这里。
 */
export interface Ladder {
  /** 所属门槛的原值：门槛节点的编号。 */
  key: string;
  /** 门槛节点的序号；门槛节点不存在时为 -1（index.json 里不会出现）。 */
  threshold: number;
  /** 台阶的序号，按阶梯序号从小到大。 */
  steps: number[];
}

/** 方向时间线：「所属门槛」写的是方向编号的节点，按年份排。不是阶梯，相邻节点之间不暗示递进。 */
export interface Timeline {
  /** 方向编号（也可能是旧编号）。 */
  key: string;
  /** 节点序号：按年份、阶梯序号、节点序号排。 */
  nodes: number[];
}

/** 背景条件：被两个及以上终局共用、今天已经成立或正在成立的终点节点。 */
export interface BackgroundCondition {
  node: number;
  /** 共用它的终局在 endings 里的位置。 */
  endings: number[];
}

/** 全景图的一行轨道。 */
export interface OrbitRow {
  /** th：门槛轨道（门槛、阶梯台阶、挂接事件）；tl：方向时间线。 */
  kind: 'th' | 'tl';
  /** 门槛节点的序号；时间线为 -1。 */
  anchor: number;
  /** 时间线在 derived.timelines 里的位置；门槛轨道为 -1。 */
  timeline: number;
  /** 这一行的全部节点，按年份、节点序号排。 */
  nodes: number[];
}

/** 一种分带方式：带的列表，和每一行（按 rows 的先后）落在哪个带。 */
export interface OrbitBanding {
  id: 'group' | 'sector' | 'discipline';
  label: string;
  bands: { key: string; title: string }[];
  /** 行 → 带在 bands 里的位置。 */
  of: number[];
}

/** 打包时算好的读图信息，口径见 src/lib/derive.ts。 */
export interface Derived {
  /** 节点标记的位：1 草稿取值，2 阻力节点，4 背景条件。 */
  nodeFlags: number[];
  /** 挂接角色：0 不是挂接节点，1 后果，2 信号，3 反弹，4 未连。 */
  attachRole: number[];
  /** 连线标记的位：1 年份颠倒，2 骨架线（两端都是门槛），4 用途为空的骨架旧线（按主干显示），8 维持线（连向持续型节点、起点更晚）。 */
  edgeFlags: number[];
  timelines: Timeline[];
  background: BackgroundCondition[];
  orbits: { rows: OrbitRow[]; banding: OrbitBanding[] };
}

export interface Perspective {
  num: number;
  title: string;
  count: number;
}

export interface FieldLabel {
  key: string;
  label: string;
  type: string;
}

export interface VocabInfo {
  label: string;
  values: string[];
  notes: Record<string, string>;
}

export interface BundleStats {
  /** 方向 → 以它为主方向、为副方向的节点数。也包括分类表里没有的旧编号。 */
  directionCounts: Record<string, { primary: number; secondary: number }>;
  /** 技能 → 节点上直接标了它的节点数。 */
  skillCounts: Record<string, number>;
  /** 年份 → 节点数。 */
  yearCounts: Record<string, number>;
  /** 每个节点的连线数（来路加去路）。 */
  degree: number[];
  /** 连线最多的节点，从多到少。 */
  hubs: number[];
  /** 「现状的依据」为空或只写了占位词的节点。 */
  missingBasis: number[];
  perspectives: Perspective[];
}

/** 仓库根目录 LICENSE 里读出的许可证，页脚显示一行。 */
export interface LicenseInfo {
  /** SPDX 编号，例如 CC-BY-NC-4.0。 */
  spdx: string;
  /** 显示用的短名，例如 CC BY-NC 4.0。 */
  name: string;
  /** 版权行里的年份和权利人，例如「2026 cyberpunk2048 team」；没写时为空串。 */
  holder: string;
  /** 许可证正文的网址；没写时为空串。 */
  url: string;
}

export interface IndexBundle {
  format: number;
  version: DataVersion;
  /** 没有 LICENSE 文件或认不出许可证时不写。 */
  license?: LicenseInfo;
  /** 数据内容的短散列，用来让浏览器缓存跟着数据走。 */
  hash: string;
  /** 详情分片的个数。 */
  shards: number;
  fields: { node: FieldLabel[]; edge: FieldLabel[] };
  vocab: Record<string, VocabInfo>;
  taxonomy: Taxonomy;
  affinity: Affinity;
  nodes: NodeColumns;
  edges: EdgeColumns;
  endings: EndingRec[];
  ladders: Ladder[];
  derived: Derived;
  stats: BundleStats;
}

export interface SearchBundle {
  hash: string;
  /** 按节点序号对齐的达成标准。 */
  criteria: string[];
}

export type DetailValue = string | number | string[];

/** 一个节点的全部存盘字段（键是字段表里的 key），空值不写。 */
export type NodeDetail = Record<string, DetailValue>;

/** 一条连线的文字字段（理由、依据等），空值不写。 */
export type EdgeDetail = Record<string, DetailValue>;

export interface DetailShard {
  nodes: Record<string, NodeDetail>;
  /** 碰到本分片里任一节点的连线。一条线最多出现在两个分片里。 */
  edges: Record<string, EdgeDetail>;
}

/**
 * history.json：评论要用的「对象现状」，有评论的地方才取。
 * - 指纹：每个节点、连线、终局自己内容的短散列（6 位十六进制），按 index.json 里的顺序首尾相接。
 *   评论和表态写入时记下当时的指纹，之后指纹变了，才标「写这条评论之后，这个节点改过」。
 * - 墓碑：已经不在数据里的节点、连线、终局（删除的、并入别的节点的），来自 data/graph/tombstones.jsonl；
 *   同一个编号有几条时取最后一条，编号又被重新用上的不收。
 */
export const FP_LEN = 6;

export interface TombstoneRec {
  kind: 'node' | 'edge' | 'ending';
  id: string;
  action: '删除' | '合并';
  /** 并入了哪个节点（合并时才有）。 */
  to?: string;
  /** 删除前的名字或内容。 */
  name: string;
  /** 为什么删、为什么并（数据的变更记录）。 */
  why: string;
}

export interface HistoryBundle {
  hash: string;
  fp: { node: string; edge: string; ending: string };
  tombstones: TombstoneRec[];
}
