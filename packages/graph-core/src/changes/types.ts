/**
 * 修改清单的格式：不管数据是怎么改的（改图草稿、GitHub 上的 PR、已发布的版本、命令行出的清单文件），
 * 都由同一个生成器（build.ts）从「改前、改后」两份数据算出这样一份清单，审核台照着它一张卡一张卡地审。
 *
 * - 一处改动一张卡；每条改动过的记录（节点、连线、终局、墓碑、文献、引用）至少有一张卡盖到。
 * - 卡片自带要显示的东西：记录本身、相连节点的名字年份现状（nodes、edges 两张表），审核台不必再加载整张图。
 * - 指纹：每条改动按内容算一个（fingerprint.ts），卡片的指纹由它盖到的全部记录合成。审核标记按指纹认，不按来源认。
 * - 提示（hints）和标记是两回事：提示写明是谁说的，只供参考；标记标的是改动本身。
 *
 * 清单里的文字（说明、理由、标题）都可能是外人写的：显示时一律当纯文字，链接只认 http 和 https（parse.ts 会再查一遍）。
 */

export const CHANGES_FORMAT = 'qidian-changes';
export const CHANGES_VERSION = 1;

export type SourceKind = 'draft' | 'pr' | 'version' | 'file';
export const SOURCE_KINDS: readonly SourceKind[] = ['draft', 'pr', 'version', 'file'];

export interface ChangeSource {
  kind: SourceKind;
  /** 草稿编号、PR 编号、提交号、文件名。 */
  ref: string;
  title: string;
  /** 说明（草稿说明、PR 说明、提交说明的正文）。卡片上找不到「为什么这样改」时用它。 */
  note?: string;
  /** 来源的网页（PR 的地址等），只认 http、https。 */
  url?: string;
  before: { label: string; commit?: string };
  after: { label: string; commit?: string };
  /** 一摞 PR 一起审时：每个阶段（按先后），卡片上记的是最后动它的那个。 */
  stages?: { ref: string; title: string }[];
  /** PR 的两种看法：只看这个 PR（和合并基点比），或连同它下面的 PR 和现在的图比。 */
  mode?: 'single' | 'stack';
}

export type RecordKind = 'node' | 'edge' | 'ending' | 'tombstone' | 'source' | 'citation';
export type ChangeState = 'added' | 'removed' | 'modified';

/** 卡片盖到的一条记录。 */
export interface CardRecord {
  kind: RecordKind;
  /** 记录的编号；墓碑是它记的那条记录的编号。 */
  id: string;
  state: ChangeState;
  /** 这一处改动的指纹。 */
  fp: string;
  /** 墓碑：这次新加（或少了）的第几条（墓碑的编号可以重复，靠它区分）。 */
  n?: number;
  /** 草稿里新加的记录的临时编号（+N1）；id 是这次重放暂定的正式编号，发布时可能变。 */
  temp?: string;
  /** 一摞 PR 一起审时，最后动它的那个阶段。 */
  owner?: string;
  /** main 在合并基点以后也动过这条记录（并入时可能冲突）。 */
  main?: boolean;
}

/** 谁说的：rule 按规则算出来的「提醒」；check AI 抽查的；ask 改动记录里写着请负责人确认的；drafter 起草它的 AI 自己写的。 */
export type HintBy = 'rule' | 'check' | 'ask' | 'drafter';

export interface Hint {
  by: HintBy;
  /** 哪一种提示（ending-terminal、evidence-cut……），筛选和计数用。 */
  code: string;
  text: string;
  /** 提示点名的那条记录（卡片里的一条线等）：界面上给「同意，只把它标成有问题」。 */
  ref?: string;
  /** 提示说到的、但不在卡片里的节点（断了去路的节点等）。 */
  about?: string;
  /** 抽查意见：不成立还是偏弱。 */
  grade?: 'invalid' | 'weak';
}

export type CardType =
  | 'node-added'
  | 'node-removed'
  | 'node-year'
  | 'node-fields'
  | 'edge-removed'
  | 'edge-modified'
  | 'edge-added'
  | 'ending'
  | 'refs'
  | 'sources'
  | 'tombstone';

export const CARD_TYPES: readonly CardType[] = ['node-added', 'node-removed', 'node-year', 'node-fields', 'edge-removed', 'edge-modified', 'edge-added', 'ending', 'refs', 'sources', 'tombstone'];

export interface FieldDiff {
  field: string;
  label: string;
  before?: unknown;
  after?: unknown;
}

/** 「为什么这样改」：从墓碑的改动记录、改动记录新接上的那一段、AI 的理由里取；都没有就看来源的说明（note 为真）。 */
export interface Why {
  /** 做了什么（改动记录里写的，去掉了阶段名、日期和「未经独立复核」）。 */
  text?: string;
  /** 改动记录里「代理判断：」后面的话，或 agent_reason。 */
  ai?: string;
  /** 改动记录开头的阶段名（「时间顺序修正」等）。 */
  stage?: string;
  /** 都没有，看来源的说明。 */
  note?: boolean;
}

export interface Card {
  /** 清单里唯一、地址里用：节点和连线就是编号，其余带前缀（ending:C6、refs:N123、sources:时间线事件:2018、tomb:+0）。 */
  key: string;
  type: CardType;
  fp: string;
  /** 卡片的主记录（记录编号）。 */
  anchor: string;
  title: string;
  summary: string;
  /** 所属组（节点、连线的），筛选用。 */
  group?: string;
  year?: number;
  /** 所属终局（节点的）或终局编号（终局卡）。 */
  ending?: string;
  records: CardRecord[];
  hints: Hint[];
  /** 一摞 PR 一起审时，最后动主记录的阶段。 */
  owner?: string;
  why?: Why;
  /** 主记录的整条内容（新加、改过的是改后，删掉的是改前）。连线的在 edges 表里也有。 */
  record?: Record<string, unknown>;
  /** 改过的记录：逐字段的改前改后。 */
  fields?: FieldDiff[];
  /** 节点卡：来路、去路（连线编号，见 edges 表；互斥线放在去路里）。 */
  links?: { in: string[]; out: string[] };
  /** 改过的旧节点：原来连着它、这次改接到别的节点去的线（不在 links 里）。 */
  moved?: string[];
  /** 并掉的节点：并进了谁。 */
  mergedInto?: string;
  /** 删掉的线：换成了哪几条新线（新线的 refined_from 写着它）。 */
  replaced?: string[];
  /** 删掉的线：删后两头四步以内还走得通的一条路（连线编号）；null 是走不通，undefined 是两头有一头不在了。 */
  path?: string[] | null;
  /** 旧节点之间新加的线：由哪条还在的旧线细化而来。 */
  refined?: string;
  /** 终局卡：改前、改后的终点节点。 */
  terminals?: { before: string[]; after: string[] };
  /** 卡片里的引用（citations 表）和文献（sources 表）。 */
  cites?: string[];
  sources?: string[];
  /** 墓碑卡：墓碑记录本身。 */
  tombs?: Record<string, unknown>[];
}

/** 节点表的一行：卡片上要显示的那一点。 */
export interface NodeLite {
  name: string;
  year?: number;
  type?: string;
  status?: string;
  group?: string;
  /** 0 没改、1 新加、2 改过、3 删掉。 */
  st: 0 | 1 | 2 | 3;
  /** 改过年份的：原来的年份。 */
  y0?: number;
  criteria?: string;
  home?: string;
  /** 持续型（注意栏以它开头，见 order.ts）：改后的；删掉的节点是改前的。轻量清单里看不出时不写。 */
  keep?: boolean;
  /** 改前是不是持续型，和改后不一样时才写。 */
  keep0?: boolean;
  /** 草稿里新加节点的临时编号。 */
  temp?: string;
}

/** 连线表的一行。改动过的线带上理由、依据这些要看的内容。 */
export interface EdgeLite {
  from: string;
  rel: string;
  to: string;
  st: 0 | 1 | 2 | 3;
  /** 改过的线：原来的起点、关系、终点，变了的才写。 */
  from0?: string;
  rel0?: string;
  to0?: string;
  reason?: string;
  basis_type?: string;
  basis?: string;
  counterexample?: string;
  note?: string;
  purpose?: string;
  agent_reason?: string;
  owner?: string;
  temp?: string;
}

export interface SourceLite {
  title: string;
  year?: number;
  type?: string;
  author?: string;
  url?: string;
  event?: string;
  note?: string;
  st: 0 | 1 | 2 | 3;
}

export interface CitationLite {
  source: string;
  target: string;
  use?: string;
  locator?: string;
  quote?: string;
  status?: string;
  added_by?: string;
  st: 0 | 1 | 2 | 3;
}

export interface EntityCounts {
  before: number;
  after: number;
  added: number;
  modified: number;
  removed: number;
}

export interface ChangeAlert {
  level: 'error' | 'warning' | 'info';
  code: string;
  text: string;
}

export interface ChangeIssue {
  level: 'error' | 'warning' | 'info';
  rule: string;
  id?: string;
  message: string;
}

export interface ChangeList {
  format: typeof CHANGES_FORMAT;
  version: number;
  generatedAt: string;
  source: ChangeSource;
  counts: {
    nodes: EntityCounts;
    edges: EntityCounts;
    endings: EntityCounts;
    sources: EntityCounts;
    citations: EntityCounts;
    tombstones: { before: number; after: number; added: number; removed: number };
  };
  /** 要在总览最上面报的：编号重复、墓碑记录变少（报红），字段表、词表、分类表也改了（写明）。 */
  alerts: ChangeAlert[];
  /** 改动里不是数据的文件（PR、命令行比两个提交时才知道）。 */
  files: string[];
  /** 每组每年的节点数：groups 是组名，before / after / added / modified 是 [组][年] 的个数。 */
  years: { from: number; to: number; groups: string[]; before: number[][]; after: number[][]; added: number[][]; modified: number[][] };
  /** 这次新带来的体检问题（改后有、改前没有的；最多列 500 条）。 */
  issues: ChangeIssue[];
  issuesTotal: number;
  /** 体检没跑（例如调用方没给）时为假。 */
  checked: boolean;
  /** 连带影响：自己没改、却因此走不到所属终局的节点。 */
  cutoff: { node: string; ending: string }[];
  /** 新写的文字里写着「未经独立复核」的节点和连线有几条（几乎每条都有，只在总览里写一句）。 */
  unreviewed: number;
  /** 改动过的记录一共几条（卡片盖到的全部记录，去重）。 */
  changed: number;
  /** 由按记录列的改前改后拼的轻量清单（老的版本差异文件等）：没有前后总数、体检、连带影响、引用和文献。 */
  partial?: boolean;
  nodes: Record<string, NodeLite>;
  edges: Record<string, EdgeLite>;
  endings: Record<string, string>;
  sources: Record<string, SourceLite>;
  citations: Record<string, CitationLite>;
  cards: Card[];
}

/** 外来的抽查意见（命令行的 --hints 文件、第 8 节的 add_review_hints）：说的是哪条记录、不成立还是偏弱、一句理由。 */
export interface CheckHint {
  record: string;
  grade: 'invalid' | 'weak';
  reason: string;
  /** 问题的种类（可不填），例如「年份不对」。 */
  issue?: string;
  /** 只认这个指纹（数据库里存的抽查意见按指纹挂；内容改过就不再显示）。 */
  fp?: string;
}
