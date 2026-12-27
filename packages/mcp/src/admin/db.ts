/**
 * 接入点里和管理员有关的数据库调用（都走 Supabase 的 /rest/v1/rpc，只调第五份迁移里的函数）：
 * - 凭管理员钥匙（服务端密钥 + 钥匙的散列）：查钥匙的主人和会话缓存、存回续期后的会话、读写丢弃草稿。
 *   函数里每次都现查「钥匙没作废、主人还在 public.admins 里」。
 * - 凭管理员在网站上登录的令牌（公开密钥 + 用户令牌）：读写草稿、标记发布、管理员钥匙的生成列出作废。
 *   函数里先查 is_admin()，草稿表另有行级权限。
 * 令牌、密钥、钥匙不进日志。
 */
import type { DraftMeta } from '@cyberpunk2048data/web/lib/graph-edit.ts';
import type { ResponseSetting } from '@cyberpunk2048data/web/lib/comment-loop.ts';
import type { ReviewHintRow, ReviewMarkRow } from '@cyberpunk2048data/web/comments/types.ts';
import { parseOps, type DraftOp } from '@cyberpunk2048data/graph-core';
import { log } from '../log.ts';
import { ToolError } from '../tools.ts';

export interface DraftRecord extends DraftMeta {
  ops: DraftOp[];
}

export interface DraftSave {
  base_commit: string;
  ops: DraftOp[];
  note: string;
  responds_to: string[];
}

/** 读写进行中的草稿。两种身份（管理员钥匙、网站登录）各一个实现，工具和网站的路由都只认这个。 */
export interface DraftAccess {
  current(): Promise<DraftRecord | null>;
  /** expectedRev 为 null 表示新建（已有进行中的会报冲突）。 */
  save(d: DraftSave, expectedRev: number | null): Promise<DraftRecord>;
  discard(expectedRev: number): Promise<DraftRecord>;
}

export class DbError extends ToolError {
  constructor(
    message: string,
    status: number,
    readonly code: string,
  ) {
    super(message, status);
  }
}

const DB_DOWN = '评论服务（数据库）暂时连不上，请稍后再试。';
const NOT_READY = '数据库还没升级（第五份迁移还没执行），改图的功能暂时不能用。';

/** 数据库函数报的错 → 给人看的话。我们自己的错误码写在消息开头（draft_conflict: …）。 */
function dbError(status: number, body: { code?: string; message?: string } | null): DbError {
  const msg = body?.message ?? '';
  const code = body?.code ?? '';
  const ours = /^(draft_conflict|admin_key_invalid|admin_key_limit|not_admin|draft_bad_status):\s*(.*)$/s.exec(msg);
  if (ours) {
    const [, kind, text] = ours;
    const status = kind === 'draft_conflict' ? 409 : kind === 'admin_key_limit' ? 400 : 403;
    return new DbError(text || msg, status, kind!);
  }
  if (status === 404 || code === 'PGRST202' || code === '42883' || code === 'PGRST205' || code === '42P01') return new DbError(NOT_READY, 503, 'not_ready');
  if (code === '42501' || status === 401 || status === 403) return new DbError('没有权限做这件事（要管理员）。', 403, 'forbidden');
  if (code === '23514' || code === '22023' || code === '22P02') return new DbError(`草稿的内容不合要求：${msg.slice(0, 200)}`, 400, 'invalid');
  return new DbError(DB_DOWN, 503, 'down');
}

export type Rpc = (name: string, args: Record<string, unknown>) => Promise<unknown>;

/** 一个调数据库函数的小工具：headers 里放哪把密钥、哪个令牌由调用方定。 */
export function rpcClient(url: string, headers: Record<string, string>, get: typeof fetch): Rpc {
  const base = url.replace(/\/+$/, '');
  return async (name, args) => {
    let res: Response;
    try {
      res = await get(`${base}/rest/v1/rpc/${name}`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(args) });
    } catch (e) {
      log(`数据库函数 ${name} 连不上：`, (e as Error).message);
      throw new DbError(DB_DOWN, 503, 'down');
    }
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    if (!res.ok) {
      const b = body as { code?: string; message?: string } | null;
      log(`数据库函数 ${name} 出错：`, res.status, b?.code ?? '');
      throw dbError(res.status, b);
    }
    return body;
  };
}

export interface CommentTarget {
  id: string;
  targetKind: 'node' | 'edge' | 'ending' | 'direction' | 'group' | 'segment';
  targetIds: string[];
  members: string[];
  flaggedIds: string[];
  parentId: string | null;
}

/** 凭网站登录的令牌读几条评论的对象（行级权限照常：隐藏的读不到就算了）。发布后算差异页标出哪些编号用。 */
export async function userCommentTargets(url: string, publishableKey: string, jwt: string, get: typeof fetch, ids: readonly string[]): Promise<CommentTarget[]> {
  const want = ids.filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  const base = url.replace(/\/+$/, '');
  const out: CommentTarget[] = [];
  const arr = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
  for (let i = 0; i < want.length; i += 100) {
    const q = `id=in.(${want.slice(i, i + 100).join(',')})&select=id,target_kind,target_ids,members,flagged_ids,parent_id`;
    let res: Response;
    try {
      res = await get(`${base}/rest/v1/comments?${q}`, { headers: { apikey: publishableKey, authorization: `Bearer ${jwt}` } });
    } catch {
      throw new DbError(DB_DOWN, 503, 'down');
    }
    if (!res.ok) throw dbError(res.status, (await res.json().catch(() => null)) as { code?: string; message?: string } | null);
    for (const r of (await res.json()) as Record<string, unknown>[]) {
      out.push({ id: String(r.id), targetKind: String(r.target_kind ?? '') as CommentTarget['targetKind'], targetIds: arr(r.target_ids), members: arr(r.members), flaggedIds: arr(r.flagged_ids), parentId: r.parent_id ? String(r.parent_id) : null });
    }
  }
  return out;
}

/** 服务端密钥调的（只给管理员钥匙那几个函数用）。 */
export const serviceRpc = (url: string, secretKey: string, get: typeof fetch): Rpc => rpcClient(url, { apikey: secretKey, authorization: `Bearer ${secretKey}` }, get);

/** 管理员在网站上登录的令牌调的。 */
export const userRpc = (url: string, publishableKey: string, jwt: string, get: typeof fetch): Rpc => rpcClient(url, { apikey: publishableKey, authorization: `Bearer ${jwt}` }, get);

/** 数据库回的草稿 JSON → 草稿；ops 格式不对（不该发生）就报出来，不悄悄丢。 */
export function asDraft(x: unknown): DraftRecord | null {
  const o = (Array.isArray(x) ? x[0] : x) as Record<string, unknown> | null | undefined;
  if (!o || typeof o !== 'object' || typeof o.id !== 'number') return null;
  let ops: DraftOp[];
  try {
    ops = parseOps(o.ops);
  } catch (e) {
    throw new ToolError(`草稿的内容坏了：${(e as Error).message}。请到网站管理页丢弃这份草稿。`, 500);
  }
  return {
    id: o.id,
    rev: Number(o.rev ?? 0),
    status: (o.status as DraftMeta['status']) ?? 'open',
    base_commit: String(o.base_commit ?? ''),
    note: String(o.note ?? ''),
    responds_to: Array.isArray(o.responds_to) ? o.responds_to.map(String) : [],
    responses: asResponses(o.responses),
    published_commit: typeof o.published_commit === 'string' ? o.published_commit : null,
    created_at: String(o.created_at ?? ''),
    updated_at: String(o.updated_at ?? ''),
    ops,
  };
}

/** 草稿里的回应设置：只留认得的键（数据库已经校验过，这里只防老数据和意外）。 */
export function asResponses(x: unknown): Record<string, ResponseSetting> {
  const out: Record<string, ResponseSetting> = {};
  if (!x || typeof x !== 'object' || Array.isArray(x)) return out;
  for (const [id, v] of Object.entries(x as Record<string, unknown>)) {
    if (!v || typeof v !== 'object') continue;
    const o = v as Record<string, unknown>;
    out[id] = {
      ...(o.status === '已采纳' || o.status === '已解决' ? { status: o.status } : {}),
      ...(typeof o.text === 'string' ? { text: o.text } : {}),
      ...(Array.isArray(o.focus) ? { focus: o.focus.map(String) } : {}),
    };
  }
  return out;
}

function mustDraft(x: unknown): DraftRecord {
  const d = asDraft(x);
  if (!d) throw new DbError(DB_DOWN, 503, 'down');
  return d;
}

const saveArgs = (d: DraftSave, rev: number | null) => ({ p_base_commit: d.base_commit, p_ops: d.ops, p_note: d.note, p_responds_to: d.responds_to, p_expected_rev: rev });

/** 凭管理员钥匙读写草稿（服务端密钥；函数里核对钥匙）。 */
export function keyDrafts(rpc: Rpc, keyHash: string): DraftAccess {
  return {
    current: async () => asDraft(await rpc('admin_draft_get', { p_key_hash: keyHash })),
    save: async (d, rev) => mustDraft(await rpc('admin_draft_save', { p_key_hash: keyHash, ...saveArgs(d, rev) })),
    discard: async (rev) => mustDraft(await rpc('admin_draft_discard', { p_key_hash: keyHash, p_expected_rev: rev })),
  };
}

/** 凭网站登录的令牌读写草稿（行级权限 + 函数里的 is_admin()）。另能标记发布。 */
export function userDrafts(rpc: Rpc): DraftAccess & { markPublished(rev: number, commit: string): Promise<DraftRecord>; setResponses(rev: number, responses: Record<string, ResponseSetting>): Promise<DraftRecord> } {
  return {
    setResponses: async (rev, responses) => mustDraft(await rpc('graph_draft_set_responses', { p_expected_rev: rev, p_responses: responses })),
    current: async () => asDraft(await rpc('graph_draft_current', {})),
    save: async (d, rev) => mustDraft(await rpc('graph_draft_save', saveArgs(d, rev))),
    discard: async (rev) => mustDraft(await rpc('graph_draft_close', { p_status: 'discarded', p_expected_rev: rev, p_commit: null })),
    markPublished: async (rev, commit) => mustDraft(await rpc('graph_draft_close', { p_status: 'published', p_expected_rev: rev, p_commit: commit })),
  };
}

/** 审核意见（第七份迁移）：读一批指纹上的标记和抽查意见，加抽查意见。没有写标记的函数：AI 可以提意见，不能替人审。 */
export interface ReviewAccess {
  get(fps: readonly string[]): Promise<{ marks: ReviewMarkRow[]; hints: ReviewHintRow[] }>;
  /** 按标记时记下的来源读：有问题、拿不准、只写了说明的，和给这些来源附的抽查意见（各最多 2000 条，另有总数）。 */
  bySource(kind: 'pr', refs: readonly string[]): Promise<SourceMarks>;
  addHints(hints: readonly NewReviewHint[]): Promise<number>;
}

export interface SourceMarks {
  marks: ReviewMarkRow[];
  hints: ReviewHintRow[];
  marks_total: number;
  hints_total: number;
}

export interface NewReviewHint {
  fingerprint: string;
  record: string;
  grade: 'invalid' | 'weak';
  reason: string;
  issue?: string;
  source_kind: 'draft' | 'pr' | 'version';
  source_ref: string;
}

/** 一次最多读多少个指纹（数据库函数的上限）。 */
const REVIEW_FPS_MAX = 20_000;

export function keyReview(rpc: Rpc, keyHash: string): ReviewAccess {
  const seventh = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (e) {
      if (e instanceof DbError && e.code === 'not_ready') throw new DbError('数据库还没升级（第七份迁移还没执行）：审核标记还只存在审核员自己的电脑上，这里读不到，也加不了抽查意见。请用户在审核台「导出意见」，把文字发给你。', 503, 'not_ready');
      throw e;
    }
  };
  return {
    get: (fps) =>
      seventh(async () => {
        const marks: ReviewMarkRow[] = [];
        const hints: ReviewHintRow[] = [];
        for (let i = 0; i < fps.length; i += REVIEW_FPS_MAX) {
          const r = (await rpc('admin_review_get', { p_key_hash: keyHash, p_fps: fps.slice(i, i + REVIEW_FPS_MAX) })) as { marks?: ReviewMarkRow[]; hints?: ReviewHintRow[] } | null;
          marks.push(...(r?.marks ?? []));
          hints.push(...(r?.hints ?? []));
        }
        return { marks, hints };
      }),
    bySource: (kind, refs) =>
      seventh(async () => {
        const r = (await rpc('admin_review_by_source', { p_key_hash: keyHash, p_kind: kind, p_refs: refs })) as Partial<SourceMarks> | null;
        const marks = r?.marks ?? [];
        const hints = r?.hints ?? [];
        return { marks, hints, marks_total: r?.marks_total ?? marks.length, hints_total: r?.hints_total ?? hints.length };
      }),
    addHints: (hints) => seventh(async () => Number(await rpc('admin_review_hints_add', { p_key_hash: keyHash, p_hints: hints }))),
  };
}

/** 管理员钥匙：凭散列查主人和会话缓存（无效回 null）、存回会话。 */
export interface AdminKeys {
  check(keyHash: string): Promise<{ userId: string; box: string } | null>;
  putSession(keyHash: string, box: string): Promise<boolean>;
}

export function adminKeys(rpc: Rpc): AdminKeys {
  return {
    async check(keyHash) {
      const r = await rpc('admin_key_check', { p_key_hash: keyHash });
      const row = (Array.isArray(r) ? r[0] : r) as { user_id?: string; session_box?: string } | null | undefined;
      return row?.user_id ? { userId: row.user_id, box: row.session_box ?? '' } : null;
    },
    async putSession(keyHash, box) {
      return (await rpc('admin_key_put_session', { p_key_hash: keyHash, p_session_box: box })) === true;
    },
  };
}
