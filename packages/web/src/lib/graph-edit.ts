/**
 * 改图（草稿、审阅、发布、版本）在网站和接入点之间的约定，不依赖 React：
 * - 原始数据快照：网站构建时把仓库里的数据文件原样放一份在 data/raw/ 下（路径和仓库里一样），外加一份清单记下来自哪个提交。
 *   接入点开草稿、重放草稿、算审阅都用它，不用 GitHub 令牌；发布时才用令牌从 GitHub 读 main 上最新的同一批文件。
 * - 审阅：接入点算好的一份 JSON（按节点分组的改前改后、校验、局部图），管理页和 get_draft 工具都用它。
 * - 版本：main 上改过 data/graph/ 或 data/refs/ 的提交；网站构建时由 git 历史算出列表和每个版本的 diff（各自一个文件，用到才取）。
 */

import type { GraphContext } from './change-graph.ts';
import type { ResponseSetting } from './comment-loop.ts';

// ---------------------------------------------------------------- 原始数据快照

export const RAW_DIR = 'data/raw/';
export const RAW_MANIFEST = `${RAW_DIR}manifest.json`;
export const RAW_FORMAT = 1;

/** 快照里放哪些仓库文件：图和文献的全部数据文件，外加字段表、词表、体检设置、分类表和工作簿布局（只用到里面的「不认识的栏」的先后）。 */
export const RAW_FIXED = ['schema/fields.json', 'schema/vocab.json', 'schema/validate.json', 'data/taxonomy/taxonomy.json', 'data/archive/workbook.json'] as const;
export const isRawDataPath = (p: string): boolean => /^data\/(graph|refs)\/[A-Za-z0-9_./-]+\.jsonl?$/.test(p) && !p.includes('..');

export interface RawManifest {
  format: number;
  /** 构建时 main 的完整提交号（本机没有 git 时为空）。 */
  commit: string;
  /** 仓库里的相对路径，按字典序。 */
  files: string[];
}

export function parseRawManifest(x: unknown): RawManifest | null {
  const o = (x && typeof x === 'object' ? x : null) as Record<string, unknown> | null;
  if (!o || o.format !== RAW_FORMAT || !Array.isArray(o.files)) return null;
  const files = o.files.filter((f): f is string => typeof f === 'string' && (isRawDataPath(f) || (RAW_FIXED as readonly string[]).includes(f)));
  const commit = typeof o.commit === 'string' && /^([0-9a-f]{40})?$/.test(o.commit) ? o.commit : '';
  return { format: RAW_FORMAT, commit, files };
}

// ---------------------------------------------------------------- 审阅

export type ChangeState = 'added' | 'removed' | 'modified' | 'merged';

export interface ReviewField {
  key: string;
  label: string;
  before: unknown;
  after: unknown;
}

export interface ReviewRecord {
  /** 正式编号（新加的是这次重放暂定的编号）。 */
  id: string;
  /** 新加的记录在草稿里的临时编号（+N1）。 */
  temp?: string;
  name: string;
  state: ChangeState;
  /** 合并的：并进了哪个。 */
  mergedInto?: string;
  /** 删除、合并的理由。 */
  reason?: string;
  /** 连线的起点、终点（改后的；删掉的是改前的）。 */
  from?: string;
  to?: string;
  fields: ReviewField[];
}

export interface ReviewIssue {
  level: 'error' | 'warning' | 'info';
  rule: string;
  id?: string;
  message: string;
}

export interface ReviewGraphNode {
  id: string;
  name: string;
  year: number | null;
  state: ChangeState | 'context';
}

export interface ReviewGraphEdge {
  id: string;
  from: string;
  to: string;
  relation: string;
  state: 'added' | 'removed' | 'modified' | 'context';
}

export interface DraftMeta {
  id: number;
  rev: number;
  status: 'open' | 'published' | 'discarded';
  base_commit: string;
  note: string;
  responds_to: string[];
  /** 管理员给每条关联评论的回应设置（状态、回复文字；发布时接入点补上差异页标出的编号）。第六份迁移以前没有。 */
  responses?: Record<string, ResponseSetting>;
  /** 发布成的提交（已发布的才有）。 */
  published_commit?: string | null;
  created_at: string;
  updated_at: string;
}

export interface DraftReview {
  /** 没有进行中的草稿时为 null（其余各项为空）。 */
  draft: DraftMeta | null;
  /** 这次重放用的底图来自哪个提交（网站的原始数据快照）。 */
  snapshot: string;
  ops: { index: number; text: string }[];
  summary: { nodes: Counts; edges: Counts; endings: Counts; tombstones: number };
  nodes: ReviewRecord[];
  edges: ReviewRecord[];
  endings: ReviewRecord[];
  /** 这次追加的墓碑记录。 */
  tombstones: Record<string, unknown>[];
  /** 临时编号 → 暂定的正式编号（发布时按那时的 main 重新给）。 */
  ids: Record<string, string>;
  conflicts: { index: number; message: string }[];
  effects: { index: number; message: string }[];
  /** 只列这份草稿新带来的问题（底图本来就有的不列）。 */
  validation: { errors: ReviewIssue[]; warnings: ReviewIssue[]; infos: number };
  /**
   * 局部图。nodes、edges 是老的简单形状（老网站用）；context 是和版本差异页同样的上下文（change-graph.ts），
   * 新网站用它画同一个部件。老接入点没有 context，网站就用 nodes、edges 拼一份。
   */
  graph: { nodes: ReviewGraphNode[]; edges: ReviewGraphEdge[]; truncated: boolean; context?: GraphContext };
  /** 能不能发布：有进行中的草稿、有改动、没有冲突、没有新的错误。 */
  publishable: boolean;
  /** 不能发布时的原因。 */
  blockers: string[];
}

export interface Counts {
  added: number;
  removed: number;
  modified: number;
}

// ---------------------------------------------------------------- 版本

export const VERSIONS_DIR = 'data/versions/';
export const VERSIONS_INDEX = `${VERSIONS_DIR}index.json`;
export const versionFile = (commit: string): string => `${VERSIONS_DIR}${commit}.json`;
/** 第一次导入的提交：整张图从无到有，不算一个版本的 diff。 */
export const INITIAL_IMPORT = 'eeb7343';

export interface VersionEntry {
  /** 完整提交号。 */
  commit: string;
  short: string;
  /** 提交时间（ISO）。 */
  date: string;
  /** 提交说明的第一行。 */
  title: string;
  /** 提交说明第一行以下的部分（管理员的说明）。 */
  body: string;
  /** 是不是第一次导入（没有 diff 文件）。 */
  initial: boolean;
  counts: { nodes: Counts; edges: Counts; endings: Counts; tombstones: number };
  /** 这个版本动过的节点（新加、删掉、改过）：节点的版本线用。 */
  nodes: string[];
}

export interface VersionsFile {
  format: number;
  versions: VersionEntry[];
}

type Rec = Record<string, unknown>;
export interface FieldChangeJson {
  field: string;
  label: string;
  before?: unknown;
  after?: unknown;
}
export interface EntityDiffJson {
  added: Rec[];
  removed: Rec[];
  modified: { id: string; changes: FieldChangeJson[] }[];
}

/** 一个版本的 diff（和 graph-core 的 diffGraphs 同样的形状，只是不带重复编号那一栏）：撤销这个版本时由它生成反向的操作。 */
export interface VersionDiffFile {
  format: number;
  commit: string;
  /** 和哪个提交比（上一个版本；main 上的前一个提交）。 */
  parent: string;
  nodes: EntityDiffJson;
  edges: EntityDiffJson;
  endings: EntityDiffJson;
  tombstones: { added: Rec[] };
  /** 涉及的节点编号 → 名字（改前改后都在的取改后的），给页面显示用。 */
  names: Record<string, string>;
  /** 涉及的连线编号 → [起点, 关系, 终点]（改后的；删掉的取改前的）：页面上写「N1 促进 N3」、按节点标出用。 */
  ends?: Record<string, [string, string, string]>;
  /** 画局部图要的上下文：改动的记录、改动的线的两端和它们的一跳邻居（change-graph.ts）。老文件没有。 */
  graph?: GraphContext;
}

export const VERSIONS_FORMAT = 1;
