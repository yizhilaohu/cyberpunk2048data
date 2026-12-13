/**
 * 评论接口的 Supabase 实现。只用公开的项目地址和 anon key（构建时从环境变量读）；
 * 读写的把关全在数据库的行级权限和触发器里（supabase/migrations/），这里只管把数据库的报错翻成人话。
 * 这个文件只在配置了后端时才按需载入，没配置时网站不会下载 Supabase 的代码。
 */
import { createClient, type PostgrestError, type SupabaseClient, type User } from '@supabase/supabase-js';
import {
  CommentsError,
  type CommentRow,
  type CommentsApi,
  type CommentStatus,
  type CommentType,
  type ListQuery,
  type NewComment,
  type ReactionValue,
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
}

/** 一次取多少行（Supabase 默认的上限）。 */
const PAGE = 1000;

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
  };
}

/** 数据库的报错 → 给人看的话。自定义的错误码（QD…）本身带中文说明。 */
export function toCommentsError(e: PostgrestError | { message?: string; code?: string } | null | undefined, fallback = '没能完成，请稍后再试。'): CommentsError {
  const code = e?.code ?? '';
  const msg = e?.message ?? '';
  if (code === 'QD001') return new CommentsError('rate', msg);
  if (code === 'QD002') return new CommentsError('paused', msg);
  if (code === 'QD003' || code === 'QD004' || code === 'QD005' || code === 'QD006') return new CommentsError(code === 'QD003' ? 'forbidden' : 'invalid', msg);
  if (code === '42501' || code === 'PGRST116') return new CommentsError('forbidden', '没有权限做这件事。');
  if (code === '23514') return new CommentsError('invalid', '内容不合要求（可能太长或是空的）。');
  if (/fetch|network/i.test(msg)) return new CommentsError('network', '连不上评论服务，请检查网络。');
  // 表或函数还没建（填了配置、还没在 SQL 编辑器里跑建表脚本）：给读者一句人话，原文只留在控制台。
  if (code === 'PGRST202' || code === 'PGRST205' || code === '42P01' || code === '42883') {
    console.warn('评论服务还没建好表：', code, msg);
    return new CommentsError('off', '评论服务还没准备好，请稍后再来。');
  }
  if (msg) console.warn('评论服务出错：', code, msg);
  return new CommentsError('network', fallback);
}

/** 测试用：换掉网络请求和身份的存放处（网站上不传）。 */
export interface SupabaseApiOptions {
  fetch?: typeof fetch;
  storage?: { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void };
}

export function createSupabaseApi(url: string, anonKey: string, opts: SupabaseApiOptions = {}): CommentsApi {
  const sb: SupabaseClient = createClient(url, anonKey, {
    auth: { persistSession: true, autoRefreshToken: !opts.fetch, storageKey: 'qidian.auth', ...(opts.storage ? { storage: opts.storage } : {}) },
    ...(opts.fetch ? { global: { fetch: opts.fetch } } : {}),
  });

  async function sessionOf(user: User | null | undefined): Promise<Session | null> {
    if (!user) return null;
    const { data } = await sb.from('admins').select('user_id').eq('user_id', user.id).maybeSingle();
    return { userId: user.id, isAdmin: !!data, isAnonymous: !!user.is_anonymous, email: user.email ?? undefined };
  }

  async function one(q: PromiseLike<{ data: unknown; error: PostgrestError | null }>): Promise<CommentRow> {
    const { data, error } = await q;
    if (error) throw toCommentsError(error);
    return fromDb(data as DbRow);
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
      const { data, error } = await sb.auth.signInAnonymously();
      if (error || !data.user) throw new CommentsError('auth', '没能拿到游客身份：项目可能还没打开匿名登录。');
      return (await sessionOf(data.user))!;
    },
    async signInAdmin(email, password) {
      const { data, error } = await sb.auth.signInWithPassword({ email: email.trim(), password });
      if (error || !data.user) throw new CommentsError('auth', '邮箱或密码不对。');
      const s = (await sessionOf(data.user))!;
      if (!s.isAdmin) {
        await sb.auth.signOut();
        throw new CommentsError('auth', '这个账号不是管理员。');
      }
      return s;
    },
    async signOut() {
      await sb.auth.signOut();
    },
    async getSettings() {
      const { data, error } = await sb.from('site_settings').select('comments_paused, invite_only').eq('id', 1).maybeSingle();
      if (error) throw toCommentsError(error);
      return { paused: !!data?.comments_paused, inviteOnly: !!data?.invite_only };
    },
    async setPaused(paused) {
      const { error, data } = await sb.from('site_settings').update({ comments_paused: paused, updated_at: new Date().toISOString() }).eq('id', 1).select('id');
      if (error) throw toCommentsError(error);
      if (!data?.length) throw new CommentsError('forbidden', '只有管理员能改全站开关。');
    },
    async stats() {
      // 每个有评论或表态的对象一行；超过 1000 个对象时一页一页取（Supabase 默认一次最多回 1000 行）。
      const m = new Map<string, Stats>();
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await sb.rpc('comment_stats').order('target_key').range(from, from + PAGE - 1);
        if (error) throw toCommentsError(error);
        const rows = (data ?? []) as { target_key: string; comments: number; agree: number; doubt: number }[];
        for (const r of rows) m.set(r.target_key, { comments: Number(r.comments), agree: Number(r.agree), doubt: Number(r.doubt) });
        if (rows.length < PAGE) break;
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
        if (q.inGroupWith) query = query.eq('target_kind', 'group').contains('target_ids', [q.inGroupWith]);
        const { data, error } = await query.range(out.length, out.length + size - 1);
        if (error) throw toCommentsError(error);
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
      }
      return one(sb.from('comments').insert(row).select('*').single());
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
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await sb.from('reactions').select('target_key, value').order('target_key').range(from, from + PAGE - 1);
        if (error) throw toCommentsError(error);
        const rows = (data ?? []) as { target_key: string; value: ReactionValue }[];
        for (const r of rows) m.set(r.target_key, r.value);
        if (rows.length < PAGE) break;
      }
      return m;
    },
    async react(target, value) {
      const { error } = await sb.rpc('react', { p_kind: target.kind, p_ids: [...target.ids], p_value: value });
      if (error) throw toCommentsError(error);
    },
  };
}
