/**
 * 评论的数据接口（不依赖 React）。界面只依赖这里的 CommentsApi；有两个实现：
 * Supabase 的（supabase.ts，真后端）和内存的（memory.ts，测试和本地演示用）。
 * 规则的取值和数据库（supabase/migrations/）里的一致；真正的把关在数据库里，这里只是为了先给提示。
 */
import { checkReference, type Reference } from './reference.ts';

export type { Reference, ReferenceKind } from './reference.ts';

export const COMMENT_TYPES = ['修改建议', '质疑', '年份偏早', '年份偏晚', '疑似重复', '建议新增', '补充文献', '其他'] as const;
export type CommentType = (typeof COMMENT_TYPES)[number];

export const COMMENT_STATUSES = ['待处理', '已采纳', '不采纳', '已解决'] as const;
export type CommentStatus = (typeof COMMENT_STATUSES)[number];

export const REACTIONS = ['合理', '存疑'] as const;
export type ReactionValue = (typeof REACTIONS)[number];

export type TargetKind = 'node' | 'edge' | 'ending' | 'direction' | 'group' | 'segment';

/**
 * 从哪里写的：空串是网页（老数据和网页写的都是空串），'agent' 是访客自己的 AI 助手经 MCP 接入工具写的。
 * 由写的一方自己声明，方便筛选和统计，不是防伪。
 */
export type CommentSource = '' | 'web' | 'agent';
export const isAgentSource = (s: string | null | undefined) => s === 'agent';

/** 对一段点了「存疑」以后能选的原因（和数据库的约束一致）。 */
export const SEGMENT_REASONS = ['缺了关键一步', '先后顺序不对', '年份整体偏早', '年份整体偏晚', '因果牵强', '有重复的节点'] as const;
export type SegmentReason = (typeof SEGMENT_REASONS)[number];

const SEGMENT_ID = /^(?:T:[A-Za-z0-9_.-]{1,30}|L:[A-Za-z0-9_.-]{1,30}:(?:near|mid|far))$/;

/** 评论挂的对象：永远是编号，不是屏幕上的位置。 */
export interface Target {
  kind: TargetKind;
  ids: readonly string[];
}

/** 长度和个数的上限（和数据库的约束一致）。 */
export const LIMITS = {
  body: 2000,
  nickname: 24,
  authorDirections: 30,
  targetDirections: 50,
  groupMin: 2,
  groupMax: 50,
  id: 40,
  /** 一段的成员快照最多几个。 */
  members: 60,
} as const;

/** 游客写的次数限制打开时的数（和数据库的 check_rate 一致）：每 10 分钟、每天最多几次。平时关着，不限次数。 */
export const RATE = {
  comment: { per10: 10, perDay: 60, what: '评论' },
  reaction: { per10: 60, perDay: 300, what: '表态' },
  edit: { per10: 30, perDay: 100, what: '修改' },
} as const;
export type RateKind = keyof typeof RATE;
export const RATE_TEXT = `评论每 10 分钟 ${RATE.comment.per10} 条、每天 ${RATE.comment.perDay} 条；表态每 10 分钟 ${RATE.reaction.per10} 次、每天 ${RATE.reaction.perDay} 次；修改每 10 分钟 ${RATE.edit.per10} 次、每天 ${RATE.edit.perDay} 次`;

/** 对象的规范写法，和数据库的 app_private.target_key_of 一样：一组节点去重、按编号排序。 */
export function targetKey(t: Target): string {
  const ids = t.kind === 'group' ? [...new Set(t.ids)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)) : [...t.ids];
  return `${t.kind}:${ids.join(',')}`;
}

export function parseTargetKey(key: string): Target | null {
  const i = key.indexOf(':');
  if (i < 0) return null;
  const kind = key.slice(0, i) as TargetKind;
  if (!['node', 'edge', 'ending', 'direction', 'group', 'segment'].includes(kind)) return null;
  return { kind, ids: key.slice(i + 1).split(',').filter(Boolean) };
}

export interface CommentRow {
  id: string;
  authorId: string;
  targetKind: TargetKind;
  targetIds: string[];
  targetKey: string;
  targetDirections: string[];
  parentId: string | null;
  type: CommentType | null;
  body: string;
  nickname: string;
  authorDirections: string[];
  dataVersion: string;
  status: CommentStatus;
  hidden: boolean;
  deleted: boolean;
  createdAt: string;
  updatedAt: string;
  editedAt: string | null;
  /** 对一段的评论：当时这一段的成员、选的原因、在小图上点出的节点。别的对象都是空的。 */
  members: string[];
  tags: string[];
  flaggedIds: string[];
  /** 写的人当时是不是管理员（数据库按管理员表标上，网页改不了）。 */
  byAdmin: boolean;
  /** 写的时候对象内容的短指纹；老数据是空串。 */
  targetFp: string;
  /** 从哪里写的（见 CommentSource）。 */
  source: CommentSource;
  /** 文献建议的结构化内容：只有类型是「补充文献」的顶层评论可能有。 */
  reference: Reference | null;
  /** 状态最后一次变的时间（第六份迁移以前的老数据为 null）。 */
  statusAt?: string | null;
  /** 管理员发布草稿后记下的回应：哪个提交、差异页标出哪些编号（没有就是空）。 */
  resolvedCommit?: string;
  resolvedFocus?: string[];
  /** 作者本人对回应的确认：confirmed 确认没问题、disputed 还有问题、空串是还没回应。 */
  authorAck?: AuthorAck;
  authorAckAt?: string | null;
  /** 只在本机：还在发送、保存，或发送失败（不是从后端来的）。 */
  local?: LocalState;
}

export type AuthorAck = '' | 'confirmed' | 'disputed';
export const ACK_TEXT: Record<Exclude<AuthorAck, ''>, string> = { confirmed: '作者已确认', disputed: '作者认为还有问题' };
/** 能让作者确认的状态。 */
export const ACKABLE: readonly CommentStatus[] = ['已采纳', '已解决'];

/** 发布草稿后对一条评论的回应：改成什么状态、记下哪个提交和差异页标出的编号。 */
export interface Resolution {
  status: '已采纳' | '已解决';
  commit: string;
  focus: string[];
}

/** 自己写的一条顶层评论和它的动静（my_comments() 回的一行）。 */
export interface MyComment {
  id: string;
  targetKind: TargetKind;
  targetIds: string[];
  targetKey: string;
  type: CommentType | null;
  /** 正文摘要（最多 300 字）。 */
  body: string;
  status: CommentStatus;
  statusAt: string | null;
  authorAck: AuthorAck;
  authorAckAt: string | null;
  resolvedCommit: string;
  resolvedFocus: string[];
  members: string[];
  nickname: string;
  createdAt: string;
  replyCount: number;
  lastReply: MyReply | null;
  /** since 以后别人的回复（最多 10 条，新的在前）。 */
  newReplies: MyReply[];
  /** since 以后状态变过（自己点「还有问题」改的不算）。 */
  statusChanged: boolean;
  lastActivity: string;
}

export interface MyReply {
  id: string;
  body: string;
  byAdmin: boolean;
  nickname: string;
  createdAt: string;
  /** 是不是自己写的（只有 lastReply 带）。 */
  mine?: boolean;
}

export interface LocalState {
  state: 'sending' | 'saving' | 'failed';
  error?: string;
}

export interface Stats {
  comments: number;
  agree: number;
  doubt: number;
  /** 一段被选的原因 → 几个人选了（只有段有）。 */
  reasons?: Record<string, number>;
}

/** 对一段表态或评论时带上的快照：当时的成员（按显示的先后）和数据版本。 */
export interface SegmentSnapshot {
  members: string[];
  dataVersion: string;
}

/** 表态时一起记下的：数据版本、对象内容的指纹；对一段表态还要带成员。 */
export interface ReactMeta {
  members?: string[];
  dataVersion?: string;
  fp?: string;
  /** 从哪里投的（网页不给）。 */
  source?: CommentSource;
}

/** 表态明细的一行（只有管理员拿得到）：投票人只有短代号。 */
export interface ReactionDetail {
  seq: number;
  targetKey: string;
  targetKind: TargetKind;
  value: ReactionValue;
  voter: string;
  createdAt: string;
  updatedAt: string;
  dataVersion: string;
  targetFp: string;
  members: string[];
  /** 从哪里投的（最后一次）。 */
  source: CommentSource;
}

export interface Session {
  userId: string;
  isAdmin: boolean;
  isAnonymous: boolean;
  email?: string;
}

export interface Settings {
  paused: boolean;
  inviteOnly: boolean;
  /** 限不限游客写的次数（见 RATE）。null 是数据库还没升级（第八份迁移没执行）：老规则一直限着，没有开关。没有这一项：还没读到。 */
  rateLimited?: boolean | null;
}

export interface NewComment {
  /** 顶层评论给对象；回复给 parentId（对象跟随原评论）。 */
  target?: Target;
  parentId?: string;
  type?: CommentType;
  body: string;
  nickname: string;
  authorDirections: string[];
  targetDirections: string[];
  dataVersion: string;
  /** 对一段的顶层评论：成员快照（必须有）、原因、点出的节点。 */
  members?: string[];
  tags?: string[];
  flaggedIds?: string[];
  /** 对象内容的短指纹（取不到就不给）。 */
  targetFp?: string;
  /** 从哪里写的（网页不给）。 */
  source?: CommentSource;
  /** 文献建议：只有类型是「补充文献」的顶层评论能带。 */
  reference?: Reference;
}

/** 自己最近写了多少（估今天还能写多少用；数不到写入记录，只按评论和表态本身数）。 */
export interface Activity {
  comments: number;
  reactions: number;
}

export interface ListQuery {
  /** 某个对象的评论（含回复）。 */
  targetKey?: string;
  /** 几个对象的评论（并入的节点和它并到的节点一起看）。 */
  targetKeys?: string[];
  /** 含有这个节点的「一组节点」的评论。 */
  inGroupWith?: string;
  /** 最多几条，按时间从新到旧。 */
  limit?: number;
}

export type ErrorCode = 'rate' | 'paused' | 'forbidden' | 'invalid' | 'auth' | 'network' | 'off';

export class CommentsError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'CommentsError';
  }
}

export interface CommentsApi {
  readonly kind: 'supabase' | 'memory';
  /** 演示模式（内存实现，数据只在这个标签页里）。 */
  readonly demo: boolean;
  getSession(): Promise<Session | null>;
  onSessionChange(cb: (s: Session | null) => void): () => void;
  /** 没有身份时用匿名登录拿一个。 */
  ensureGuest(): Promise<Session>;
  signInAdmin(email: string, password: string): Promise<Session>;
  /** 只退出这个浏览器里的登录（不连带作废别处的登录，例如管理员钥匙里存的那份会话）。 */
  signOut(): Promise<void>;
  /** 当前登录的令牌（网站管理页带着它去调接入点的管理地址）；没有登录、或演示模式时为 null。 */
  accessToken(): Promise<string | null>;
  /**
   * 用管理员的邮箱和密码另登录一次，拿一份独立的会话（和这个浏览器里的登录互不影响），回它的存放内容（加密后交给接入点）。
   * 生成管理员钥匙时用；演示模式没有。
   */
  separateSession?(email: string, password: string): Promise<string>;
  getSettings(): Promise<Settings>;
  setPaused(paused: boolean): Promise<void>;
  /** 开、关游客写的次数限制（只有管理员能改）。 */
  setRateLimited(on: boolean): Promise<void>;
  stats(): Promise<Map<string, Stats>>;
  list(q: ListQuery): Promise<CommentRow[]>;
  create(c: NewComment): Promise<CommentRow>;
  edit(id: string, body: string): Promise<CommentRow>;
  remove(id: string): Promise<CommentRow>;
  setStatus(id: string, status: CommentStatus): Promise<CommentRow>;
  setHidden(id: string, hidden: boolean): Promise<CommentRow>;
  myReactions(): Promise<Map<string, ReactionValue>>;
  /** 对一段表态时 meta 里要有成员；数据版本和指纹都可以不给（老网页就不给）。 */
  react(target: Target, value: ReactionValue | null, meta?: ReactMeta): Promise<void>;
  /** 全部表态的明细，只有管理员能取。 */
  reactionDetails(): Promise<ReactionDetail[]>;
  /** 自己从某个时刻起写了几条评论（含回复）、对几个对象表过态；没有身份时都是 0。 */
  myActivity(sinceIso: string): Promise<Activity>;
  /** 按编号取几条评论（看得到的才回）。 */
  getMany(ids: readonly string[]): Promise<CommentRow[]>;
  /** 管理员发布草稿后回应一条评论：改状态、记下提交和差异页标出的编号。 */
  resolve(id: string, r: Resolution): Promise<CommentRow>;
  /** 作者本人确认或说还有问题（还有问题会把状态改回待处理）。 */
  ack(id: string, value: Exclude<AuthorAck, ''>): Promise<{ status: CommentStatus; authorAck: AuthorAck; authorAckAt: string | null }>;
  /** 自己写的顶层评论和动静；since 给了就算出这以后的新回复和状态变化，onlyChanged 只回有动静的。没有身份时是空的。 */
  myComments(q?: { since?: string | null; onlyChanged?: boolean; limit?: number }): Promise<MyComment[]>;
  /** 自己上次标记看过动静的时刻（没标过是 null）；标记看过（回记下的时刻）。MCP 用；网站按设备自己记。 */
  updatesSeen(): Promise<string | null>;
  markUpdatesSeen(at?: string): Promise<string>;
  /**
   * 审核台（第七份迁移）：读一批指纹上的全部标记和抽查意见（records 给了的话，另回我在这些记录上指纹对不上的旧标记）。
   * 只有管理员能用。数据库还没升级时抛 CommentsError，code 为 'off'（审核台就只存本机）。
   */
  reviewGet?(fps: readonly string[], records: readonly string[]): Promise<ReviewState>;
  /** 存一批自己的标记（不标也没说明的就是删掉）；库里那条更新的不盖。回存完以后这些指纹上我的标记。 */
  reviewSave?(marks: readonly ReviewMarkRow[]): Promise<ReviewMarkRow[]>;
}

/** 审核台的一条标记（数据库里的样子）。 */
export interface ReviewMarkRow {
  fingerprint: string;
  record: string;
  scope: 'card' | 'record';
  verdict: 'ok' | 'problem' | 'unsure' | null;
  note: string;
  source_kind: 'draft' | 'pr' | 'version' | 'file';
  source_ref: string;
  updated_at: string;
  reviewer?: string;
  reviewer_label?: string;
  mine?: boolean;
}

/** 数据库里的抽查意见。 */
export interface ReviewHintRow {
  id: number;
  fingerprint: string;
  record: string;
  grade: 'invalid' | 'weak';
  reason: string;
  issue: string;
  source_kind: string;
  source_ref: string;
  created_at: string;
}

export interface ReviewState {
  me: string;
  marks: ReviewMarkRow[];
  hints: ReviewHintRow[];
  /** 我在这些记录上标过、指纹却对不上的（内容后来又改了）。 */
  stale: ReviewMarkRow[];
}

/** 给读者看的几句话（和后端无关的部分）。 */
export const MSG = {
  network: '连不上评论服务。评论服务在境外，内地网络可能需要开启代理后再试。',
  readFail: '评论暂时读不出来。评论服务在境外，内地网络可能需要开启代理。',
  readFailNote: '图谱的其它内容照常可以看。',
  tooFast: '操作太频繁，请过一会儿再试。',
  anonOff: '没能拿到游客身份：项目可能还没打开匿名登录。',
  guestFail: '没能拿到游客身份，请稍后再试。',
  generic: '没能完成，请稍后再试。',
  nickReserved: '称呼里不能有「管理员」「官方」「admin」这类字样。',
  agentNotReady: '评论服务还没升级到能接收 AI 助手写的内容，请稍后再来。',
  loopNotReady: '评论服务还没升级到能确认回应（第六份迁移还没执行），请稍后再来。',
  reviewNotReady: '数据库还没升级（第七份迁移还没执行）：审核标记先存在这台电脑上，升级以后第一次打开时自动传上去。',
} as const;

/** 称呼里有没有冒充管理员的字样（和数据库的 app_private.nickname_reserved 一样：先统一全角半角、去掉空白和点线，再不分大小写地找）。 */
export function nicknameReserved(nick: string): boolean {
  const s = nick
    .normalize('NFKC')
    .replace(/[\s·._-]/g, '')
    .toLowerCase();
  return /(管理员|管理員|官方|admin|版主|站长|站長|moderator)/.test(s);
}

/** 段编号的格式对不对。 */
export function isSegmentKey(id: string): boolean {
  return SEGMENT_ID.test(id);
}

/** 没填称呼时的显示：游客-身份编号的后四位（大写）；管理员写的没填称呼就是「管理员」；本机刚发、还没有身份的是「我」。 */
export function displayName(row: Pick<CommentRow, 'nickname' | 'authorId'> & { byAdmin?: boolean }): string {
  const nick = row.nickname.trim();
  if (nick) return nick;
  if (row.byAdmin) return '管理员';
  if (!row.authorId) return '我';
  return `游客-${row.authorId.replace(/-/g, '').slice(-4).toUpperCase()}`;
}

/** 发出前先在本地检查一遍（数据库会再查一遍）。返回错误说明，没问题返回 null。 */
export function checkNewComment(c: NewComment): string | null {
  const body = c.body.trim();
  const segTop = !c.parentId && c.target?.kind === 'segment';
  const tags = c.tags ?? [];
  const flagged = c.flaggedIds ?? [];
  if (!body && !(segTop && (tags.length || flagged.length))) return '内容不能为空。';
  if (body.length > LIMITS.body) return `内容最多 ${LIMITS.body} 个字，现在 ${body.length} 个。`;
  if (c.nickname.trim().length > LIMITS.nickname) return `称呼最多 ${LIMITS.nickname} 个字。`;
  if (c.authorDirections.length > LIMITS.authorDirections) return `专业方向最多带 ${LIMITS.authorDirections} 个。`;
  if (!c.parentId) {
    if (!c.target) return '没有评论的对象。';
    if (!c.type) return '请选一个类型。';
    const n = new Set(c.target.ids).size;
    if (c.target.kind === 'group' ? n < LIMITS.groupMin || n > LIMITS.groupMax : n !== 1) return c.target.kind === 'group' ? `一组节点要有 ${LIMITS.groupMin}–${LIMITS.groupMax} 个。` : '对象编号不对。';
    if (segTop) {
      if (!SEGMENT_ID.test(c.target.ids[0] ?? '')) return '段的编号不对。';
      const members = c.members ?? [];
      if (members.length < 1 || members.length > LIMITS.members) return '对一段的评论要带上这一段的成员。';
      if (tags.some((t) => !(SEGMENT_REASONS as readonly string[]).includes(t))) return '原因只能从给出的几个里选。';
      if (flagged.some((f) => !members.includes(f))) return '点出的节点要在这一段里。';
    }
  }
  if (!segTop && (c.members?.length || tags.length || flagged.length)) return '只有对一段的评论能带原因和点出的节点。';
  // 回复带的文献建议不送、不存（和数据库一样），所以只查顶层评论的。
  if (c.reference && !c.parentId) {
    if (c.type !== '补充文献') return '只有类型是「补充文献」的顶层评论能带文献建议。';
    const bad = checkReference(c.reference);
    if (bad) return bad;
  }
  if (c.source !== undefined && !['', 'web', 'agent'].includes(c.source)) return '来源只能是 web 或 agent。';
  return null;
}
