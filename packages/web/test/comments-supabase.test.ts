// @vitest-environment happy-dom
/**
 * Supabase 实现发出的请求对不对（不连网：把 fetch 换成假的服务器）：
 * 只往数据库送允许的栏、超过 1000 行时一页一页取、数据库的错误码变成给人看的话、匿名登录和管理员判断。
 */
import { describe, expect, it, vi } from 'vitest';
import { createSupabaseApi, toCommentsError } from '../src/comments/supabase.ts';
import { CommentsError } from '../src/comments/types.ts';

const URL_ = 'https://example.supabase.co';
const KEY = 'test-anon-key';
const UID = '3f2a9c1e-0000-4000-8000-00000000beef';

interface Req {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: Headers;
  body: unknown;
}

type Handler = (r: Req) => { status?: number; json: unknown } | undefined;

function fakeServer(handler: Handler) {
  const log: Req[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const raw = init?.body;
    const req: Req = {
      method: (init?.method ?? 'GET').toUpperCase(),
      path: u.pathname,
      query: u.searchParams,
      headers: new Headers(init?.headers),
      body: typeof raw === 'string' && raw ? JSON.parse(raw) : undefined,
    };
    log.push(req);
    const res = handler(req) ?? { status: 404, json: { message: `没写这个接口：${req.method} ${req.path}` } };
    return new Response(JSON.stringify(res.json), { status: res.status ?? 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { fetchImpl, log };
}

function memStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
}

function dbRow(i: number) {
  return {
    id: `c${i}`,
    author_id: UID,
    target_kind: 'node',
    target_ids: ['N3'],
    target_key: 'node:N3',
    target_directions: ['D2'],
    parent_id: null,
    type: '质疑',
    body: `第 ${i} 条`,
    nickname: '',
    author_directions: ['D3'],
    data_version: 'abc',
    status: '待处理',
    hidden: false,
    deleted: false,
    created_at: '2026-12-13T10:00:00Z',
    updated_at: '2026-12-13T10:00:00Z',
    edited_at: null,
  };
}

const session = (anon: boolean) => ({
  access_token: 'header.payload.sig',
  refresh_token: 'refresh',
  expires_in: 3600,
  expires_at: Math.floor(Date.now() / 1000) + 3600,
  token_type: 'bearer',
  user: { id: UID, aud: 'authenticated', role: 'authenticated', is_anonymous: anon, email: anon ? '' : 'boss@example.org', app_metadata: {}, user_metadata: {}, created_at: '2026-12-13T10:00:00Z' },
});

describe('Supabase 实现（假的服务器）', () => {
  it('列评论：按对象筛、按时间和编号排；超过 1000 条时一页一页取，取到不满一页为止；栏名换成前端的写法', async () => {
    const total = 2300;
    const { fetchImpl, log } = fakeServer((r) => {
      if (r.path === '/rest/v1/comments' && r.method === 'GET') {
        const off = Number(r.query.get('offset'));
        const lim = Number(r.query.get('limit'));
        return { json: Array.from({ length: Math.max(0, Math.min(lim, total - off)) }, (_, k) => dbRow(off + k)) };
      }
      return undefined;
    });
    const api = createSupabaseApi(URL_, KEY, { fetch: fetchImpl, storage: memStorage() });
    const rows = await api.list({ targetKey: 'node:N3', limit: 5000 });
    expect(rows).toHaveLength(total);
    expect(rows[0]).toMatchObject({ id: 'c0', authorId: UID, targetKind: 'node', targetIds: ['N3'], targetKey: 'node:N3', authorDirections: ['D3'], dataVersion: 'abc', parentId: null, editedAt: null });
    const gets = log.filter((r) => r.path === '/rest/v1/comments');
    expect(gets.map((r) => [r.query.get('offset'), r.query.get('limit')])).toEqual([
      ['0', '1000'],
      ['1000', '1000'],
      ['2000', '1000'],
    ]);
    expect(gets[0]!.query.get('target_key')).toBe('eq.node:N3');
    expect(gets[0]!.query.get('order')).toBe('created_at.desc,id.asc');
    expect(gets[0]!.headers.get('apikey')).toBe(KEY);
    // 一组节点里含某个节点
    await api.list({ inGroupWith: 'N3', limit: 50 });
    const g = log.at(-1)!;
    expect(g.query.get('target_kind')).toBe('eq.group');
    expect(g.query.get('target_ids')).toBe('cs.{N3}');
    expect(g.query.get('limit')).toBe('50');
  });

  it('汇总和我的表态也一页一页取（超过 1000 个对象时不会少）', async () => {
    const { fetchImpl, log } = fakeServer((r) => {
      if (r.path === '/rest/v1/rpc/comment_stats') {
        const off = Number(r.query.get('offset'));
        const n = off === 0 ? 1000 : 3;
        return { json: Array.from({ length: n }, (_, k) => ({ target_key: `node:N${off + k}`, comments: 1, agree: 2, doubt: '3' })) };
      }
      if (r.path === '/rest/v1/reactions') return { json: [{ target_key: 'node:N1', value: '合理' }] };
      return undefined;
    });
    const api = createSupabaseApi(URL_, KEY, { fetch: fetchImpl, storage: memStorage() });
    const stats = await api.stats();
    expect(stats.size).toBe(1003);
    expect(stats.get('node:N1002')).toEqual({ comments: 1, agree: 2, doubt: 3 });
    expect(log.filter((r) => r.path === '/rest/v1/rpc/comment_stats').map((r) => r.query.get('offset'))).toEqual(['0', '1000']);
    expect((await api.myReactions()).get('node:N1')).toBe('合理');
  });

  it('写评论只送允许的栏（作者、状态、隐藏由数据库定），回复不送对象和类型；表态走 react 函数', async () => {
    const { fetchImpl, log } = fakeServer((r) => {
      if (r.path === '/rest/v1/comments' && r.method === 'POST') return { status: 201, json: { ...dbRow(1), ...(r.body as object) } };
      if (r.path === '/rest/v1/rpc/react') return { status: 204, json: null };
      return undefined;
    });
    const api = createSupabaseApi(URL_, KEY, { fetch: fetchImpl, storage: memStorage() });
    await api.create({ target: { kind: 'node', ids: ['N3'] }, type: '质疑', body: '  内容  ', nickname: ' 李工 ', authorDirections: ['D3'], targetDirections: ['D2'], dataVersion: 'abc' });
    const allowed = ['target_kind', 'target_ids', 'target_directions', 'parent_id', 'type', 'body', 'nickname', 'author_directions', 'data_version'];
    const top = log.at(-1)!.body as Record<string, unknown>;
    expect(Object.keys(top).every((k) => allowed.includes(k))).toBe(true);
    expect(top).toEqual({ target_kind: 'node', target_ids: ['N3'], target_directions: ['D2'], type: '质疑', body: '内容', nickname: '李工', author_directions: ['D3'], data_version: 'abc' });
    await api.create({ parentId: 'c1', body: '回复', nickname: '', authorDirections: [], targetDirections: [], dataVersion: 'abc' });
    expect(log.at(-1)!.body).toEqual({ parent_id: 'c1', body: '回复', nickname: '', author_directions: [], data_version: 'abc' });
    await api.react({ kind: 'group', ids: ['N3', 'N1'] }, '存疑');
    expect(log.at(-1)!.body).toEqual({ p_kind: 'group', p_ids: ['N3', 'N1'], p_value: '存疑' });
    await api.react({ kind: 'node', ids: ['N3'] }, null);
    expect(log.at(-1)!.body).toEqual({ p_kind: 'node', p_ids: ['N3'], p_value: null });
  });

  it('数据库的错误码变成给人看的话：限频、暂停、没权限、内容不合要求', async () => {
    let next: { code: string; message: string } = { code: 'QD001', message: '评论太频繁了：每 10 分钟最多 10 次，请过一会儿再试。' };
    const { fetchImpl } = fakeServer((r) => (r.path === '/rest/v1/comments' ? { status: 400, json: { ...next, details: null, hint: null } } : undefined));
    const api = createSupabaseApi(URL_, KEY, { fetch: fetchImpl, storage: memStorage() });
    const tryCreate = async () => {
      try {
        await api.create({ target: { kind: 'node', ids: ['N3'] }, type: '其他', body: 'x', nickname: '', authorDirections: [], targetDirections: [], dataVersion: '' });
        return null;
      } catch (e) {
        return e as CommentsError;
      }
    };
    let e = await tryCreate();
    expect([e?.code, e?.message]).toEqual(['rate', next.message]);
    next = { code: 'QD002', message: '评论现在暂停了，过一阵再来。' };
    expect((await tryCreate())?.code).toBe('paused');
    next = { code: '42501', message: 'new row violates row-level security policy' };
    e = await tryCreate();
    expect([e?.code, e?.message]).toEqual(['forbidden', '没有权限做这件事。']);
    next = { code: '23514', message: 'violates check constraint "comments_body_len"' };
    expect((await tryCreate())?.code).toBe('invalid');
    expect(toCommentsError({ message: 'TypeError: Failed to fetch' }).code).toBe('network');
    expect(toCommentsError({ code: 'QD004', message: '只能回复一条评论' }).code).toBe('invalid');
    // 填了配置但还没跑建表脚本：不把英文原文给读者看
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      next = { code: 'PGRST205', message: "Could not find the table 'public.comments' in the schema cache" };
      e = await tryCreate();
      expect([e?.code, e?.message]).toEqual(['off', '评论服务还没准备好，请稍后再来。']);
      expect(toCommentsError({ code: 'XX000', message: 'internal error with English details' }).message).toBe('没能完成，请稍后再试。');
    } finally {
      warn.mockRestore();
    }
  });

  it('新式公开密钥（sb_publishable_ 开头）照常可用：放在 apikey 请求头里，不报「认不出的密钥」', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { fetchImpl, log } = fakeServer((r) => (r.path === '/rest/v1/site_settings' ? { json: [{ comments_paused: false, invite_only: false }] } : undefined));
      const api = createSupabaseApi(URL_, 'sb_publishable_TESTONLY', { fetch: fetchImpl, storage: memStorage() });
      expect(await api.getSettings()).toEqual({ paused: false, inviteOnly: false });
      expect(log[0]!.headers.get('apikey')).toBe('sb_publishable_TESTONLY');
      expect(warn.mock.calls.some((c) => String(c[0]).includes('Unrecognized Supabase API key'))).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });

  it('游客身份：没有时匿名登录拿一个，并查管理员表；不是管理员的账号登录后马上退出', async () => {
    let admin = false;
    const { fetchImpl, log } = fakeServer((r) => {
      if (r.path === '/auth/v1/signup') return { json: session(true) };
      if (r.path === '/auth/v1/token') return { json: session(false) };
      if (r.path === '/auth/v1/logout') return { status: 204, json: null };
      if (r.path === '/rest/v1/admins') return { json: admin ? [{ user_id: UID }] : [] };
      return undefined;
    });
    const storage = memStorage();
    const api = createSupabaseApi(URL_, KEY, { fetch: fetchImpl, storage });
    expect(await api.getSession()).toBeNull();
    const s = await api.ensureGuest();
    expect(s).toMatchObject({ userId: UID, isAnonymous: true, isAdmin: false });
    expect(log.filter((r) => r.path === '/auth/v1/signup')).toHaveLength(1);
    expect(log.find((r) => r.path === '/rest/v1/admins')!.query.get('user_id')).toBe(`eq.${UID}`);
    expect(storage.getItem('qidian.auth')).toContain('header.payload.sig'); // 身份存在本机
    expect(await api.ensureGuest()).toMatchObject({ userId: UID }); // 再要一次不再登录
    expect(log.filter((r) => r.path === '/auth/v1/signup')).toHaveLength(1);
    // 不是管理员的账号
    const err = await api.signInAdmin('boss@example.org', 'pw').catch((e: CommentsError) => e);
    expect((err as CommentsError).code).toBe('auth');
    expect((err as CommentsError).message).toContain('不是管理员');
    expect(log.some((r) => r.path === '/auth/v1/logout')).toBe(true);
    // 是管理员
    admin = true;
    expect(await api.signInAdmin('boss@example.org', 'pw')).toMatchObject({ isAdmin: true, isAnonymous: false, email: 'boss@example.org' });
  });
});
