/**
 * 评论接口的 Supabase 实现。只用公开的项目地址和 anon key（构建时从环境变量读）；
 * 读写的把关全在数据库的行级权限和触发器里（supabase/migrations/），这里只管把数据库的报错翻成人话。
 * 这个文件只在配置了后端时才按需载入，没配置时网站不会下载 Supabase 的代码。
 *
 * 评论服务在境外，内地网络常常连不上或很慢：每个请求最多等 TIMEOUT_MS；读（GET）和表态、拿游客身份
 * 这类重复做也无妨的请求，网络失败、服务器临时出错时自动再试一次；写评论不自动重试（免得发重），由界面上的「重试」来。
 *
 * 第二份迁移（20261214…）还没在库里执行时，网站也能用：写评论、表态先按新的写法发，库里还没有新栏或新参数时
 * 自动退回老写法（不带指纹、快照），段的原因统计取不到就当没有。
 * 第三份迁移（20261215…）加的来源和文献建议：网页写的不带，不受影响；经 MCP 接入工具写的要带，
 * 库里还没有这两栏时直接报「评论服务还没升级」，不退回老写法（不然「经由 AI 助手」的标记就丢了）。
 *
 * 这个文件网页和 MCP 服务共用（MCP 服务在 Node 里跑，身份存在用户主目录下，由它传 storage 进来）。
 */
import { createClient, type PostgrestError, type SupabaseClient, type SupabaseClientOptions, type User } from '@supabase/supabase-js';
import { again, isPassing, sleep } from '../lib/steady.ts';
import { asReference } from './reference.ts';
import {
  CommentsError,
  type Activity,
  type CommentRow,
  type CommentSource,
  type CommentsApi,
  type CommentStatus,
  type CommentType,
  type ListQuery,
  type AuthorAck,
  type MyComment,
  type MyReply,
  type NewComment,
  MSG,
  type ReactionDetail,
  type ReactionValue,
  type ReactMeta,
  type ReviewMarkRow,
  type ReviewState,
  type Session,
  type Stats,
  type TargetKind,
} from './types.ts';

interface DbRow {
  id: string;
  author_id: string;
  target_kind: TargetKind;
  target_ids: string[];
  target_key: string;
  target_directions: string[];
  parent_id: string | null;
  type: CommentType | null;
  body: string;
  nickname: string;
  author_directions: string[];
  data_version: string;
  status: CommentStatus;
  hidden: boolean;
  deleted: boolean;
  created_at: string;
  updated_at: string;
  edited_at: string | null;
  members?: string[] | null;
  tags?: string[] | null;
  flagged_ids?: string[] | null;
  by_admin?: boolean | null;
  target_fp?: string | null;
  source?: string | null;
  reference?: unknown;
  status_at?: string | null;
  resolved_commit?: string | null;
  resolved_focus?: string[] | null;
  author_ack?: string | null;
  author_ack_at?: string | null;
}

const ackOf = (s: string | null | undefined): AuthorAck => (s === 'confirmed' || s === 'disputed' ? s : '');

const sourceOf = (s: string | null | undefined): CommentSource => (s === 'agent' || s === 'web' ? s : '');

/** 一次取多少行（Supabase 默认的上限）。 */
const PAGE = 1000;
/** 一个请求最多等多久（毫秒）。 */
export const TIMEOUT_MS = 10_000;

/** 服务器那头临时出错时，隔多久再读一次（毫秒）。 */
const AGAIN_AFTER_MS = 600;

/**
 * 给 Supabase 用的 fetch：超时就放弃；网络失败统一报成 NetworkError（好认）；GET 没成（连不上，或者服务器临时出错）再试一次。
 * 调用方自己取消的请求原样报出去，不重试。
 */
export function robustFetch(base: typeof fetch, timeoutMs = TIMEOUT_MS): typeof fetch {
  const once = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const ctl = new AbortController();
    const outer = init?.signal;
    if (outer) {
      if (outer.aborted) ctl.abort();
      else outer.addEventListener('abort', () => ctl.abort(), { once: true });
    }
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      return await base(input, { ...init, signal: ctl.signal });
    } catch (e) {
      if (outer?.aborted) throw e;
      throw new TypeError(`NetworkError: ${ctl.signal.aborted ? `等了 ${timeoutMs / 1000} 秒没有回应` : ((e as Error)?.message ?? String(e))}`);
    } finally {
      clearTimeout(timer);
    }
  };
  return async (input, init) => {
    const method = (init?.method ?? (typeof Request !== 'undefined' && input instanceof Request ? input.method : 'GET')).toUpperCase();
    const read = method === 'GET' || method === 'HEAD';
    try {
      const res = await once(input, init);
      if (!read || !isPassing(res.status)) return res;
      await sleep(AGAIN_AFTER_MS);
    } catch (e) {
      if (!read || init?.signal?.aborted) throw e;
    }
    return once(input, init);
  };
}

/** 这台设备上次查到是管理员的账号编号。 */
const LAST_ADMIN = 'qidian.admin.v1';

const NETWORK = /NetworkError|Failed to fetch|Load failed|fetch failed|network/i;

/** 是不是网络本身的问题（连不上、超时），不是服务端拒绝。 */
function isNetwork(e: { message?: string; name?: string; status?: number; code?: string } | null | undefined): boolean {
  if (!e) return false;
  // 身份服务把网络失败（状态 0）和网关超时（502–504）都报成 AuthRetryableFetchError；服务端自己出错（500）不算网络问题。
  if (e.name === 'AuthRetryableFetchError') return !e.status || e.status === 502 || e.status === 503 || e.status === 504;
  return NETWORK.test(e.message ?? '') || NETWORK.test(e.name ?? '');
}

/** 拿游客身份失败 → 给人看的话；原文只进控制台。 */
export function guestError(e: { message?: string; name?: string; status?: number; code?: string } | null | undefined): CommentsError {
  console.warn('拿游客身份失败：', e?.status ?? '', e?.code ?? '', e?.message ?? e);
  if (isNetwork(e)) return new CommentsError('network', MSG.network);
  if (e?.status === 429 || e?.code === 'over_request_rate_limit' || /rate limit/i.test(e?.message ?? '')) return new CommentsError('rate', MSG.tooFast);
  if (e?.code === 'anonymous_provider_disabled' || /anonymous sign-?ins are disabled/i.test(e?.message ?? '')) {
    console.error('Supabase 项目还没打开匿名登录：在 Supabase 后台 Authentication → Sign In / Providers 里打开 Allow anonymous sign-ins。');
    return new CommentsError('auth', MSG.anonOff);
  }
  return new CommentsError('auth', MSG.guestFail);
}

function fromDb(r: DbRow): CommentRow {
  return {
    id: r.id,
    authorId: r.author_id,
    targetKind: r.target_kind,
    targetIds: r.target_ids,
    targetKey: r.target_key,
    targetDirections: r.target_directions ?? [],
    parentId: r.parent_id,
    type: r.type,
    body: r.body,
    nickname: r.nickname,
    authorDirections: r.author_directions ?? [],
    dataVersion: r.data_version,
    status: r.status,
    hidden: r.hidden,
    deleted: r.deleted,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    editedAt: r.edited_at,
    members: r.members ?? [],
    tags: r.tags ?? [],
    flaggedIds: r.flagged_ids ?? [],
    byAdmin: !!r.by_admin,
    targetFp: r.target_fp ?? '',
    source: sourceOf(r.source),
    reference: asReference(r.reference),
    statusAt: r.status_at ?? null,
    resolvedCommit: r.resolved_commit ?? '',
    resolvedFocus: r.resolved_focus ?? [],
    authorAck: ackOf(r.author_ack),
    authorAckAt: r.author_ack_at ?? null,
  };
}

interface DbMine {
  id: string;
  target_kind: TargetKind;
  target_ids: string[];
  target_key: string;
  type: CommentType | null;
  body: string;
  status: CommentStatus;
  status_at: string | null;
  author_ack: string;
  author_ack_at: string | null;
  resolved_commit: string;
  resolved_focus: string[];
  members: string[];
  nickname: string;
  created_at: string;
  reply_count: number;
  last_reply: { id: string; body: string; by_admin: boolean; nickname: string; created_at: string; mine?: boolean } | null;
  new_replies: { id: string; body: string; by_admin: boolean; nickname: string; created_at: string }[] | null;
  status_changed: boolean;
  last_activity: string;
}

const replyOf = (r: NonNullable<DbMine['last_reply']>): MyReply => ({ id: r.id, body: r.body, byAdmin: !!r.by_admin, nickname: r.nickname ?? '', createdAt: r.created_at, ...(r.mine === undefined ? {} : { mine: !!r.mine }) });

function fromMine(r: DbMine): MyComment {
  return {
    id: r.id,
    targetKind: r.target_kind,
    targetIds: r.target_ids ?? [],
    targetKey: r.target_key,
    type: r.type,
    body: r.body,
    status: r.status,
    statusAt: r.status_at,
    authorAck: ackOf(r.author_ack),
    authorAckAt: r.author_ack_at,
    resolvedCommit: r.resolved_commit ?? '',
    resolvedFocus: r.resolved_focus ?? [],
    members: r.members ?? [],
    nickname: r.nickname ?? '',
    createdAt: r.created_at,
    replyCount: r.reply_count ?? 0,
    lastReply: r.last_reply ? replyOf(r.last_reply) : null,
    newReplies: (r.new_replies ?? []).map(replyOf),
    statusChanged: !!r.status_changed,
    lastActivity: r.last_activity,
  };
}

/** 数据库的报错 → 给人看的话。自定义的错误码（QD…）本身带中文说明。status 是 HTTP 状态码（有的话）。 */
export function toCommentsError(e: PostgrestError | { message?: string; code?: string } | null | undefined, fallback: string = MSG.generic, status?: number): CommentsError {
  const code = e?.code ?? '';
  const msg = e?.message ?? '';
  if (isNetwork(e)) {
    console.warn('评论服务连不上：', msg);
    return new CommentsError('network', MSG.network);
  }
  if (status === 429) return new CommentsError('rate', MSG.tooFast);
  if (code === 'QD001') return new CommentsError('rate', msg);
  if (code === 'QD002') return new CommentsError('paused', msg);
  if (code === 'QD003' || code === 'QD004' || code === 'QD005' || code === 'QD006') return new CommentsError(code === 'QD003' ? 'forbidden' : 'invalid', msg);
  if (code === '42501' || code === 'PGRST116') return new CommentsError('forbidden', '没有权限做这件事。');
  if (code === '23514') return new CommentsError('invalid', '内容不合要求（可能太长或是空的）。');
  // 表或函数还没建（填了配置、还没在 SQL 编辑器里跑建表脚本）：给读者一句人话，原文只留在控制台。
  if (code === 'PGRST202' || code === 'PGRST205' || code === '42P01' || code === '42883') {
    console.warn('评论服务还没建好表：', code, msg);
    return new CommentsError('off', '评论服务还没准备好，请稍后再来。');
  }
  if (msg) console.warn('评论服务出错：', code, msg);
  return new CommentsError('network', fallback);
}

type RealtimeTransport = NonNullable<NonNullable<SupabaseClientOptions<'public'>['realtime']>['transport']>;

/**
 * 评论接口不用实时推送。Supabase 客户端一建就要找 WebSocket，Node 20 及以下没有自带的会直接报错；
 * 给它这个占位：不用就不报错，真有人要开实时连接时才说清楚。
 */
class NoRealtime {
  constructor() {
    throw new Error('评论接口不用实时推送（这里没有 WebSocket）。');
  }
}

/** 换掉网络请求和身份的存放处（测试和 MCP 服务用；网站上不传）。 */
export interface SupabaseApiOptions {
  fetch?: typeof fetch;
  /** 一个请求最多等多久（测试里调短）。 */
  timeoutMs?: number;
  storage?: { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void };
  /** 不建实时推送（没有 WebSocket 的地方用，例如 Node 20）。 */
  noRealtime?: boolean;
  /** 要不要在后台自动续期（默认：没换 fetch 时续）。 */
  autoRefresh?: boolean;
}

export function createSupabaseApi(url: string, anonKey: string, opts: SupabaseApiOptions = {}): CommentsApi {
  const base: typeof fetch = opts.fetch ?? ((input, init) => fetch(input, init));
  const sb: SupabaseClient = createClient(url, anonKey, {
    auth: { persistSession: true, autoRefreshToken: opts.autoRefresh ?? !opts.fetch, storageKey: 'qidian.auth', ...(opts.storage ? { storage: opts.storage } : {}) },
    global: { fetch: robustFetch(base, opts.timeoutMs) },
    // Supabase 自带的重试（网络失败时等 1、2、4 秒再试三次）关掉：重试由 robustFetch 管，只再试一次，免得读者干等。
    db: { retry: false },
    ...(opts.noRealtime ? { realtime: { transport: NoRealtime as unknown as RealtimeTransport } } : {}),
  });

  // 是不是管理员：每个账号在这次打开网页期间只查一次。游客（匿名身份）不查——管理员都是邮箱账号。
  // 网络抖动查不到时多试几次；一直连不上，就照这台设备上次查到的（只影响显示哪些按钮，真正的权限由数据库管）。
  const adminOf = new Map<string, Promise<boolean>>();
  const lastAdmin = {
    is: (id: string) => {
      try {
        return !opts.storage && localStorage.getItem(LAST_ADMIN) === id;
      } catch {
        return false;
      }
    },
    set: (id: string, yes: boolean) => {
      if (opts.storage) return; // 接入点、另开的会话有自己的存处，里面不放别的
      try {
        if (yes) localStorage.setItem(LAST_ADMIN, id);
        else if (localStorage.getItem(LAST_ADMIN) === id) localStorage.removeItem(LAST_ADMIN);
      } catch {
        /* 存不了就算了 */
      }
    },
  };
  function isAdminUser(user: User): Promise<boolean> {
    if (user.is_anonymous) return Promise.resolve(false);
    let p = adminOf.get(user.id);
    if (!p) {
      p = again(async () => {
        const { data, error } = await sb.from('admins').select('user_id').eq('user_id', user.id).maybeSingle();
        if (error) throw new Error(error.message);
        return !!data;
      }).then(
        (yes) => {
          lastAdmin.set(user.id, yes);
          return yes;
        },
        (e: Error) => {
          adminOf.delete(user.id); // 查失败了下次再查
          console.warn('查管理员身份失败：', e.message);
          return lastAdmin.is(user.id);
        },
      );
      adminOf.set(user.id, p);
    }
    return p;
  }

  async function sessionOf(user: User | null | undefined): Promise<Session | null> {
    if (!user) return null;
    return { userId: user.id, isAdmin: await isAdminUser(user), isAnonymous: !!user.is_anonymous, email: user.email ?? undefined };
  }

  async function one(q: PromiseLike<{ data: unknown; error: PostgrestError | null; status?: number }>): Promise<CommentRow> {
    const { data, error, status } = await q;
    if (error) throw toCommentsError(error, undefined, status);
    return fromDb(data as DbRow);
  }

  // 库里还没执行第二份迁移：写评论不带新栏，表态用老的三个参数。发现一次以后就一直用老写法。
  let oldSchema = false;
  const missingColumn = (e: PostgrestError | null) => e?.code === 'PGRST204' || e?.code === '42703';
  const missingFunction = (e: PostgrestError | null) => e?.code === 'PGRST202' || e?.code === '42883';
  const notReadyForAgent = () => new CommentsError('off', MSG.agentNotReady);

  /** 网络失败时再试一次（只给重复做也无妨的事用）。 */
  async function twice<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof CommentsError && e.code === 'network') return fn();
      throw e;
    }
  }

  return {
    kind: 'supabase',
    demo: false,
    async getSession() {
      const { data } = await sb.auth.getSession();
      return sessionOf(data.session?.user);
    },
    onSessionChange(cb) {
      const { data } = sb.auth.onAuthStateChange((_event, s) => {
        // 回调里不能直接 await 其它 Supabase 调用（会卡住鉴权的锁），放到下一轮。
        setTimeout(() => void sessionOf(s?.user).then(cb), 0);
      });
      return () => data.subscription.unsubscribe();
    },
    async ensureGuest() {
      const cur = await this.getSession();
      if (cur) return cur;
      const attempt = async () => {
        const { data, error } = await sb.auth.signInAnonymously();
        if (error || !data.user) throw guestError(error ?? { message: '没有拿到身份' });
        return (await sessionOf(data.user))!;
      };
      return twice(attempt);
    },
    async signInAdmin(email, password) {
      const { data, error } = await sb.auth.signInWithPassword({ email: email.trim(), password });
      if (error && isNetwork(error)) throw new CommentsError('network', MSG.network);
      if (error?.status === 429) throw new CommentsError('rate', MSG.tooFast);
      if (error || !data.user) throw new CommentsError('auth', '邮箱或密码不对。');
      adminOf.delete(data.user.id); // 登录时总是重新查一次
      const s = (await sessionOf(data.user))!;
      if (!s.isAdmin) {
        await sb.auth.signOut({ scope: 'local' });
        throw new CommentsError('auth', '这个账号不是管理员。');
      }
      return s;
    },
    async signOut() {
      // 只退出这里：默认的 global 会把这个账号在别处的登录（包括管理员钥匙里存的那份会话）一并作废。
      await sb.auth.signOut({ scope: 'local' });
    },
    async accessToken() {
      const { data } = await sb.auth.getSession();
      return data.session?.access_token ?? null;
    },
    async separateSession(email, password) {
      // 另建一个客户端，会话只存在内存里：拿到的是一份独立的登录（续期互不影响），交出去以后这里就不再用它。
      const items = new Map<string, string>();
      const store = { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v), removeItem: (k: string) => void items.delete(k) };
      // 不在后台续期：这份会话交给接入点以后由它续，这里再续一次会让它手上的那份作废。
      const other = createSupabaseApi(url, anonKey, { ...opts, storage: store, noRealtime: true, autoRefresh: false });
      await other.signInAdmin(email, password);
      return JSON.stringify(Object.fromEntries(items));
    },
    async getSettings() {
      const read = async (columns: string) => (await sb.from('site_settings').select(columns).eq('id', 1).maybeSingle()) as { data: { comments_paused?: boolean; invite_only?: boolean; rate_limited?: boolean } | null; error: PostgrestError | null };
      let { data, error } = await read('comments_paused, invite_only, rate_limited');
      if (missingColumn(error)) ({ data, error } = await read('comments_paused, invite_only')); // 第八份迁移还没执行：没有次数限制的开关
      if (error) throw toCommentsError(error);
      return { paused: !!data?.comments_paused, inviteOnly: !!data?.invite_only, rateLimited: data?.rate_limited ?? null };
    },
    async setRateLimited(on) {
      const { error, data } = await sb.from('site_settings').update({ rate_limited: on, updated_at: new Date().toISOString() }).eq('id', 1).select('id');
      if (error) throw toCommentsError(error);
      if (!data?.length) throw new CommentsError('forbidden', '只有管理员能改全站开关。');
    },
    async setPaused(paused) {
      const { error, data } = await sb.from('site_settings').update({ comments_paused: paused, updated_at: new Date().toISOString() }).eq('id', 1).select('id');
      if (error) throw toCommentsError(error);
      if (!data?.length) throw new CommentsError('forbidden', '只有管理员能改全站开关。');
    },
    async stats() {
      // 每个有评论或表态的对象一行；超过 1000 个对象时一页一页取（Supabase 默认一次最多回 1000 行）。
      // 评论数和段的原因同时取；原因的函数还没建（第二份迁移没跑）时当没有。
      const counts = async () => {
        const out: { target_key: string; comments: number; agree: number; doubt: number }[] = [];
        for (let from = 0; ; from += PAGE) {
          const { data, error, status } = await sb.rpc('comment_stats').order('target_key').range(from, from + PAGE - 1);
          if (error) throw toCommentsError(error, undefined, status);
          const rows = (data ?? []) as typeof out;
          out.push(...rows);
          if (rows.length < PAGE) return out;
        }
      };
      const reasons = async () => {
        const out: { target_key: string; tag: string; n: number }[] = [];
        for (let from = 0; ; from += PAGE) {
          const { data, error, status } = await sb.rpc('segment_reasons').order('target_key').order('tag').range(from, from + PAGE - 1);
          if (error) {
            if (missingFunction(error)) return out;
            throw toCommentsError(error, undefined, status);
          }
          const rows = (data ?? []) as typeof out;
          out.push(...rows);
          if (rows.length < PAGE) return out;
        }
      };
      const [cs, rs] = await Promise.all([counts(), reasons()]);
      const m = new Map<string, Stats>();
      for (const r of cs) m.set(r.target_key, { comments: Number(r.comments), agree: Number(r.agree), doubt: Number(r.doubt) });
      for (const r of rs) {
        const st = m.get(r.target_key) ?? { comments: 0, agree: 0, doubt: 0 };
        st.reasons = { ...(st.reasons ?? {}), [r.tag]: Number(r.n) };
        m.set(r.target_key, st);
      }
      return m;
    },
    async list(q: ListQuery) {
      // Supabase 默认一次最多回 1000 行，多了就一页一页取（按时间、编号排，翻页不重不漏）。
      const want = q.limit ?? 1000;
      const out: CommentRow[] = [];
      while (out.length < want) {
        const size = Math.min(PAGE, want - out.length);
        let query = sb.from('comments').select('*').order('created_at', { ascending: false }).order('id', { ascending: true });
        if (q.targetKey) query = query.eq('target_key', q.targetKey);
        if (q.targetKeys) query = query.in('target_key', q.targetKeys);
        if (q.inGroupWith) query = query.eq('target_kind', 'group').contains('target_ids', [q.inGroupWith]);
        const { data, error, status } = await query.range(out.length, out.length + size - 1);
        if (error) throw toCommentsError(error, MSG.readFail, status);
        const page = ((data ?? []) as DbRow[]).map(fromDb);
        out.push(...page);
        if (page.length < size) break;
      }
      return out;
    },
    async create(c: NewComment) {
      const row: Record<string, unknown> = {
        body: c.body.trim(),
        nickname: c.nickname.trim(),
        author_directions: c.authorDirections,
        data_version: c.dataVersion,
      };
      if (c.parentId) row.parent_id = c.parentId;
      else {
        row.target_kind = c.target!.kind;
        row.target_ids = [...c.target!.ids];
        row.target_directions = c.targetDirections;
        row.type = c.type;
        if (c.target!.kind === 'segment') {
          row.members = c.members ?? [];
          row.tags = c.tags ?? [];
          row.flagged_ids = c.flaggedIds ?? [];
        }
      }
      if (c.targetFp && !oldSchema) row.target_fp = c.targetFp;
      if (c.source) row.source = c.source;
      if (c.reference && !c.parentId) row.reference = c.reference;
      const res = await sb.from('comments').insert(row).select('*').single();
      if (res.error && missingColumn(res.error) && ('source' in row || 'reference' in row) && /source|reference/.test(res.error.message ?? '')) {
        console.warn('库里还没有第三份迁移的新栏（来源、文献建议）。');
        throw notReadyForAgent();
      }
      if (res.error && missingColumn(res.error) && 'target_fp' in row) {
        console.warn('库里还没有第二份迁移的新栏，这条评论先不带指纹。');
        oldSchema = true;
        delete row.target_fp;
        return one(sb.from('comments').insert(row).select('*').single());
      }
      return one(Promise.resolve(res));
    },
    async edit(id, body) {
      return one(sb.from('comments').update({ body: body.trim() }).eq('id', id).select('*').single());
    },
    async remove(id) {
      return one(sb.from('comments').update({ deleted: true }).eq('id', id).select('*').single());
    },
    async setStatus(id, status) {
      return one(sb.from('comments').update({ status }).eq('id', id).select('*').single());
    },
    async setHidden(id, hidden) {
      return one(sb.from('comments').update({ hidden }).eq('id', id).select('*').single());
    },
    async myReactions() {
      const m = new Map<string, ReactionValue>();
      // 还没有身份就不用问（问了也是两个 401）：当作没投过。
      const { data: cur } = await sb.auth.getSession();
      if (!cur.session) return m;
      for (let from = 0; ; from += PAGE) {
        const { data, error, status } = await sb.from('reactions').select('target_key, value').order('target_key').range(from, from + PAGE - 1);
        if (error) throw toCommentsError(error, undefined, status);
        const rows = (data ?? []) as { target_key: string; value: ReactionValue }[];
        for (const r of rows) m.set(r.target_key, r.value);
        if (rows.length < PAGE) break;
      }
      return m;
    },
    async react(target, value, meta?: ReactMeta) {
      const old: Record<string, unknown> = { p_kind: target.kind, p_ids: [...target.ids], p_value: value };
      const args: Record<string, unknown> = { ...old };
      if (target.kind === 'segment') args.p_members = meta?.members ?? [];
      if (meta?.dataVersion) args.p_version = meta.dataVersion;
      if (meta?.fp) args.p_fp = meta.fp;
      if (meta?.source) args.p_source = meta.source;
      const send = async () => {
        const plain = oldSchema && target.kind !== 'segment' && !('p_source' in args);
        const { error, status } = await sb.rpc('react', plain ? old : args);
        if (error && missingFunction(error) && 'p_source' in args) {
          console.warn('库里还没有第三份迁移的表态函数（带来源）。');
          throw notReadyForAgent();
        }
        if (error && !plain && target.kind !== 'segment' && missingFunction(error)) {
          console.warn('库里还没有第二份迁移的表态函数，先用老的三个参数。');
          oldSchema = true;
          const again = await sb.rpc('react', old);
          if (again.error) throw toCommentsError(again.error, undefined, again.status);
          return;
        }
        if (error) throw toCommentsError(error, undefined, status);
      };
      // 表态重复发也无妨（一人一票、按最后一次算），网络失败再试一次。
      await twice(send);
    },
    async reactionDetails() {
      const out: ReactionDetail[] = [];
      for (let from = 0; ; from += PAGE) {
        const { data, error, status } = await sb.rpc('reaction_details').order('seq').range(from, from + PAGE - 1);
        if (error) throw toCommentsError(error, undefined, status);
        const rows = (data ?? []) as { seq: number; target_key: string; target_kind: TargetKind; value: ReactionValue; voter: string; created_at: string; updated_at: string; data_version: string; target_fp: string; members: string[] | null; source?: string | null }[];
        for (const r of rows)
          out.push({ seq: Number(r.seq), targetKey: r.target_key, targetKind: r.target_kind, value: r.value, voter: r.voter, createdAt: r.created_at, updatedAt: r.updated_at, dataVersion: r.data_version ?? '', targetFp: r.target_fp ?? '', members: r.members ?? [], source: sourceOf(r.source) });
        if (rows.length < PAGE) return out;
      }
    },
    async myActivity(sinceIso): Promise<Activity> {
      // 只数得到评论和表态本身（写入记录读不到）：自己写的评论（含回复、删掉的），和最近改过的表态。只回个数，不取内容。
      const { data: cur } = await sb.auth.getSession();
      const uid = cur.session?.user.id;
      if (!uid) return { comments: 0, reactions: 0 };
      const count = async (q: PromiseLike<{ count: number | null; error: PostgrestError | null; status?: number }>) => {
        const { count: n, error, status } = await q;
        if (error) throw toCommentsError(error, undefined, status);
        return n ?? 0;
      };
      const [comments, reactions] = await Promise.all([
        count(sb.from('comments').select('id', { count: 'exact', head: true }).eq('author_id', uid).gte('created_at', sinceIso)),
        count(sb.from('reactions').select('target_key', { count: 'exact', head: true }).eq('user_id', uid).gte('updated_at', sinceIso)),
      ]);
      return { comments, reactions };
    },
    async getMany(ids) {
      const list = [...new Set(ids)].filter((x) => /^[0-9a-fA-F-]{36}$/.test(x));
      if (!list.length) return [];
      const out: CommentRow[] = [];
      for (let i = 0; i < list.length; i += 100) {
        const { data, error, status } = await sb.from('comments').select('*').in('id', list.slice(i, i + 100));
        if (error) throw toCommentsError(error, MSG.readFail, status);
        out.push(...((data ?? []) as DbRow[]).map(fromDb));
      }
      return out;
    },
    async resolve(id, r) {
      const res = await sb.from('comments').update({ status: r.status, resolved_commit: r.commit, resolved_focus: r.focus }).eq('id', id).select('*').single();
      if (res.error && missingColumn(res.error)) throw new CommentsError('off', MSG.loopNotReady);
      return one(Promise.resolve(res));
    },
    async ack(id, value) {
      const { data, error, status } = await sb.rpc('comment_ack', { p_id: id, p_ack: value });
      if (error) {
        if (missingFunction(error)) throw new CommentsError('off', MSG.loopNotReady);
        throw toCommentsError(error, undefined, status);
      }
      const d = data as { status: CommentStatus; author_ack: string; author_ack_at: string | null };
      return { status: d.status, authorAck: ackOf(d.author_ack), authorAckAt: d.author_ack_at };
    },
    async myComments(q = {}) {
      // 还没有身份就不用问：没有自己的评论。
      const { data: cur } = await sb.auth.getSession();
      if (!cur.session) return [];
      const { data, error, status } = await sb.rpc('my_comments', { p_since: q.since ?? null, p_only_changed: !!q.onlyChanged, p_limit: q.limit ?? 50 });
      if (error) {
        // 第六份迁移还没执行：当作没有动静（提醒不打扰人）。
        if (missingFunction(error)) return [];
        throw toCommentsError(error, MSG.readFail, status);
      }
      return ((data ?? []) as DbMine[]).map(fromMine);
    },
    async updatesSeen() {
      const { data, error, status } = await sb.rpc('my_updates_seen');
      if (error) {
        if (missingFunction(error)) return null;
        throw toCommentsError(error, undefined, status);
      }
      return (data as string | null) ?? null;
    },
    async markUpdatesSeen(at) {
      const { data, error, status } = await sb.rpc('my_updates_mark_seen', { p_at: at ?? null });
      if (error) {
        if (missingFunction(error)) throw new CommentsError('off', MSG.loopNotReady);
        throw toCommentsError(error, undefined, status);
      }
      return String(data);
    },
    async reviewGet(fps, records) {
      const { data, error, status } = await sb.rpc('review_get', { p_fps: [...fps], p_records: [...records] });
      if (error) {
        if (missingFunction(error)) throw new CommentsError('off', MSG.reviewNotReady);
        throw toCommentsError(error, undefined, status);
      }
      const d = (data ?? {}) as Partial<ReviewState>;
      return { me: String(d.me ?? ''), marks: d.marks ?? [], hints: d.hints ?? [], stale: d.stale ?? [] };
    },
    async reviewSave(marks) {
      const { data, error, status } = await sb.rpc('review_marks_save', { p_marks: marks.map((m) => ({ fingerprint: m.fingerprint, record: m.record, scope: m.scope, verdict: m.verdict, note: m.note, source_kind: m.source_kind, source_ref: m.source_ref, updated_at: m.updated_at })) });
      if (error) {
        if (missingFunction(error)) throw new CommentsError('off', MSG.reviewNotReady);
        throw toCommentsError(error, undefined, status);
      }
      return (data ?? []) as ReviewMarkRow[];
    },
  };
}
