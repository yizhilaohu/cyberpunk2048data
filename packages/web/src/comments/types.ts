/**
 * 评论的数据接口（不依赖 React）。界面只依赖这里的 CommentsApi；有两个实现：
 * Supabase 的（supabase.ts，真后端）和内存的（memory.ts，测试和本地演示用）。
 * 规则的取值和数据库（supabase/migrations/）里的一致；真正的把关在数据库里，这里只是为了先给提示。
 */

export const COMMENT_TYPES = ['修改建议', '质疑', '年份偏早', '年份偏晚', '疑似重复', '建议新增', '补充文献', '其他'] as const;
export type CommentType = (typeof COMMENT_TYPES)[number];

export const COMMENT_STATUSES = ['待处理', '已采纳', '不采纳', '已解决'] as const;
export type CommentStatus = (typeof COMMENT_STATUSES)[number];

export const REACTIONS = ['合理', '存疑'] as const;
export type ReactionValue = (typeof REACTIONS)[number];

export type TargetKind = 'node' | 'edge' | 'ending' | 'direction' | 'group';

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
} as const;

/** 限频（和数据库的触发器一致）：每 10 分钟、每天的次数。 */
export const RATE = {
  comment: { per10: 10, perDay: 60, what: '评论' },
  reaction: { per10: 60, perDay: 300, what: '表态' },
  edit: { per10: 30, perDay: 100, what: '修改' },
} as const;
export type RateKind = keyof typeof RATE;

/** 对象的规范写法，和数据库的 app_private.target_key_of 一样：一组节点去重、按编号排序。 */
export function targetKey(t: Target): string {
  const ids = t.kind === 'group' ? [...new Set(t.ids)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)) : [...t.ids];
  return `${t.kind}:${ids.join(',')}`;
}

export function parseTargetKey(key: string): Target | null {
  const i = key.indexOf(':');
  if (i < 0) return null;
  const kind = key.slice(0, i) as TargetKind;
  if (!['node', 'edge', 'ending', 'direction', 'group'].includes(kind)) return null;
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
}

export interface Stats {
  comments: number;
  agree: number;
  doubt: number;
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
}

export interface ListQuery {
  /** 某个对象的评论（含回复）。 */
  targetKey?: string;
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
  signOut(): Promise<void>;
  getSettings(): Promise<Settings>;
  setPaused(paused: boolean): Promise<void>;
  stats(): Promise<Map<string, Stats>>;
  list(q: ListQuery): Promise<CommentRow[]>;
  create(c: NewComment): Promise<CommentRow>;
  edit(id: string, body: string): Promise<CommentRow>;
  remove(id: string): Promise<CommentRow>;
  setStatus(id: string, status: CommentStatus): Promise<CommentRow>;
  setHidden(id: string, hidden: boolean): Promise<CommentRow>;
  myReactions(): Promise<Map<string, ReactionValue>>;
  react(target: Target, value: ReactionValue | null): Promise<void>;
}

/** 没填称呼时的显示：游客-身份编号的后四位（大写）。 */
export function displayName(row: Pick<CommentRow, 'nickname' | 'authorId'>): string {
  return row.nickname.trim() || `游客-${row.authorId.replace(/-/g, '').slice(-4).toUpperCase()}`;
}

/** 发出前先在本地检查一遍（数据库会再查一遍）。返回错误说明，没问题返回 null。 */
export function checkNewComment(c: NewComment): string | null {
  const body = c.body.trim();
  if (!body) return '内容不能为空。';
  if (body.length > LIMITS.body) return `内容最多 ${LIMITS.body} 个字，现在 ${body.length} 个。`;
  if (c.nickname.trim().length > LIMITS.nickname) return `称呼最多 ${LIMITS.nickname} 个字。`;
  if (c.authorDirections.length > LIMITS.authorDirections) return `专业方向最多带 ${LIMITS.authorDirections} 个。`;
  if (!c.parentId) {
    if (!c.target) return '没有评论的对象。';
    if (!c.type) return '请选一个类型。';
    const n = new Set(c.target.ids).size;
    if (c.target.kind === 'group' ? n < LIMITS.groupMin || n > LIMITS.groupMax : n !== 1) return c.target.kind === 'group' ? `一组节点要有 ${LIMITS.groupMin}–${LIMITS.groupMax} 个。` : '对象编号不对。';
  }
  return null;
}
