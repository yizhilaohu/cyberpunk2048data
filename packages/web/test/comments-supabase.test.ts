// @vitest-environment happy-dom
/**
 * Supabase 实现发出的请求对不对（不连网：把 fetch 换成假的服务器）：
 * 只往数据库送允许的栏、超过 1000 行时一页一页取、数据库的错误码变成给人看的话、匿名登录和管理员判断。
 */
import { describe, expect, it, vi } from 'vitest';
import { createSupabaseApi, guestError, robustFetch, toCommentsError } from '../src/comments/supabase.ts';
import { CommentsError, MSG } from '../src/comments/types.ts';
import { steadyDefaults } from '../src/lib/steady.ts';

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

type Handler = (r: Req) => { status?: number; json: unknown; headers?: Record<string, string> } | undefined;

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
    const headers = { 'content-type': 'application/json', ...(res.headers ?? {}) };
    return new Response(req.method === 'HEAD' || res.status === 204 ? null : JSON.stringify(res.json), { status: res.status ?? 200, headers });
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
      if (r.path === '/rest/v1/rpc/segment_reasons') return { json: [{ target_key: 'segment:T:N1', tag: '因果牵强', n: 2 }, { target_key: 'node:N3', tag: '先后顺序不对', n: '1' }] };
      if (r.path === '/auth/v1/signup') return { json: session(true) };
      return undefined;
    });
    const api = createSupabaseApi(URL_, KEY, { fetch: fetchImpl, storage: memStorage() });
    // 还没有身份：不问我的表态（问了也是 401），当作没投过
    expect((await api.myReactions()).size).toBe(0);
    expect(log.some((r) => r.path === '/rest/v1/reactions')).toBe(false);
    await api.ensureGuest();
    const stats = await api.stats();
    expect(stats.size).toBe(1004); // 1003 个对象，加上只有原因的那一段
    expect(stats.get('node:N1002')).toEqual({ comments: 1, agree: 2, doubt: 3 });
    // 一段被选的原因并进同一张表
    expect(stats.get('segment:T:N1')).toEqual({ comments: 0, agree: 0, doubt: 0, reasons: { 因果牵强: 2 } });
    expect(stats.get('node:N3')!.reasons).toEqual({ 先后顺序不对: 1 });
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
    // 对一段的评论：带成员快照、原因、点出的节点；选了原因可以不写内容
    await api.create({ target: { kind: 'segment', ids: ['T:N1'] }, type: '质疑', body: '', nickname: '', authorDirections: [], targetDirections: ['D1'], dataVersion: 'abc', members: ['N2', 'N3', 'N1'], tags: ['先后顺序不对'], flaggedIds: ['N3'] });
    expect(log.at(-1)!.body).toEqual({ target_kind: 'segment', target_ids: ['T:N1'], target_directions: ['D1'], type: '质疑', body: '', nickname: '', author_directions: [], data_version: 'abc', members: ['N2', 'N3', 'N1'], tags: ['先后顺序不对'], flagged_ids: ['N3'] });
    // 带指纹的评论：多送一栏 target_fp
    await api.create({ target: { kind: 'node', ids: ['N3'] }, type: '质疑', body: 'x', nickname: '', authorDirections: [], targetDirections: [], dataVersion: 'abc', targetFp: 'a1b2c3' });
    expect((log.at(-1)!.body as Record<string, unknown>).target_fp).toBe('a1b2c3');
    // 对一段表态：带成员和数据版本
    await api.react({ kind: 'segment', ids: ['T:N1'] }, '存疑', { members: ['N2', 'N3', 'N1'], dataVersion: 'abc' });
    expect(log.at(-1)!.body).toEqual({ p_kind: 'segment', p_ids: ['T:N1'], p_value: '存疑', p_members: ['N2', 'N3', 'N1'], p_version: 'abc' });
    await api.react({ kind: 'group', ids: ['N3', 'N1'] }, '存疑');
    expect(log.at(-1)!.body).toEqual({ p_kind: 'group', p_ids: ['N3', 'N1'], p_value: '存疑' });
    await api.react({ kind: 'node', ids: ['N3'] }, null);
    expect(log.at(-1)!.body).toEqual({ p_kind: 'node', p_ids: ['N3'], p_value: null });
    // 节点的表态带数据版本和指纹
    await api.react({ kind: 'node', ids: ['N3'] }, '合理', { dataVersion: 'abc', fp: 'a1b2c3' });
    expect(log.at(-1)!.body).toEqual({ p_kind: 'node', p_ids: ['N3'], p_value: '合理', p_version: 'abc', p_fp: 'a1b2c3' });
  });

  it('库里还没执行第二份迁移时也能用：评论不带指纹重发、表态退回三个参数、段的原因当没有；之后一直用老写法', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { fetchImpl, log } = fakeServer((r) => {
        if (r.path === '/rest/v1/comments' && r.method === 'POST') {
          if ('target_fp' in (r.body as object)) return { status: 400, json: { code: 'PGRST204', message: "Could not find the 'target_fp' column of 'comments' in the schema cache" } };
          return { status: 201, json: { ...dbRow(1), ...(r.body as object) } };
        }
        if (r.path === '/rest/v1/rpc/react') {
          const b = r.body as Record<string, unknown>;
          if ('p_version' in b || 'p_fp' in b || 'p_members' in b) return { status: 404, json: { code: 'PGRST202', message: 'Could not find the function public.react(p_fp, p_ids, p_kind, p_value, p_version)' } };
          return { status: 204, json: null };
        }
        if (r.path === '/rest/v1/rpc/comment_stats') return { json: [{ target_key: 'node:N3', comments: 2, agree: 1, doubt: 0 }] };
        if (r.path === '/rest/v1/rpc/segment_reasons') return { status: 404, json: { code: 'PGRST202', message: 'Could not find the function public.segment_reasons' } };
        return undefined;
      });
      const api = createSupabaseApi(URL_, KEY, { fetch: fetchImpl, storage: memStorage() });
      const row = await api.create({ target: { kind: 'node', ids: ['N3'] }, type: '质疑', body: 'x', nickname: '', authorDirections: [], targetDirections: [], dataVersion: 'abc', targetFp: 'a1b2c3' });
      expect(row.body).toBe('x');
      expect(log.filter((r) => r.path === '/rest/v1/comments').map((r) => 'target_fp' in (r.body as object))).toEqual([true, false]);
      await api.react({ kind: 'node', ids: ['N3'] }, '合理', { dataVersion: 'abc', fp: 'a1b2c3' });
      expect(log.at(-1)!.body).toEqual({ p_kind: 'node', p_ids: ['N3'], p_value: '合理' });
      // 之后直接用老写法，不再先试新的
      const n = log.length;
      await api.react({ kind: 'node', ids: ['N3'] }, '存疑', { dataVersion: 'abc', fp: 'a1b2c3' });
      expect(log.length).toBe(n + 1);
      await api.create({ target: { kind: 'node', ids: ['N3'] }, type: '质疑', body: 'y', nickname: '', authorDirections: [], targetDirections: [], dataVersion: 'abc', targetFp: 'a1b2c3' });
      expect('target_fp' in (log.at(-1)!.body as object)).toBe(false);
      expect((await api.stats()).get('node:N3')).toEqual({ comments: 2, agree: 1, doubt: 0 });
    } finally {
      warn.mockRestore();
    }
  });

  it('读回来的评论带「管理员写的」和指纹；表态明细一页一页取，投票人只有短代号', async () => {
    const { fetchImpl } = fakeServer((r) => {
      if (r.path === '/rest/v1/comments') return { json: [{ ...dbRow(1), by_admin: true, target_fp: 'a1b2c3' }, dbRow(2)] };
      if (r.path === '/rest/v1/rpc/reaction_details') {
        const off = Number(r.query.get('offset'));
        return { json: Array.from({ length: off === 0 ? 1000 : 2 }, (_, k) => ({ seq: off + k + 1, target_key: 'node:N3', target_kind: 'node', value: '合理', voter: '游客-BEEF', created_at: 't1', updated_at: 't2', data_version: 'abc', target_fp: 'a1b2c3', members: null })) };
      }
      return undefined;
    });
    const api = createSupabaseApi(URL_, KEY, { fetch: fetchImpl, storage: memStorage() });
    const rows = await api.list({ targetKey: 'node:N3' });
    expect(rows.map((r) => [r.byAdmin, r.targetFp])).toEqual([
      [true, 'a1b2c3'],
      [false, ''],
    ]);
    const d = await api.reactionDetails();
    expect(d).toHaveLength(1002);
    expect(d[0]).toEqual({ seq: 1, targetKey: 'node:N3', targetKind: 'node', value: '合理', voter: '游客-BEEF', createdAt: 't1', updatedAt: 't2', dataVersion: 'abc', targetFp: 'a1b2c3', members: [], source: '' });
  });

  it('网络不好：读失败自动再试一次；超时算网络失败；给读者的话说明评论服务在境外、可能要开代理', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      let fails = 1;
      const { fetchImpl, log } = fakeServer((r) => {
        if (r.path === '/rest/v1/comments') return { json: [dbRow(1)] };
        return undefined;
      });
      const flaky = (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (fails-- > 0) throw new TypeError('Failed to fetch');
        return fetchImpl(input, init);
      }) as typeof fetch;
      const api = createSupabaseApi(URL_, KEY, { fetch: flaky, storage: memStorage() });
      expect(await api.list({ targetKey: 'node:N3' })).toHaveLength(1); // 第一次失败，自动再试成功
      expect(log).toHaveLength(1);
      fails = 2; // 两次都失败
      const e = await api.list({ targetKey: 'node:N3' }).catch((x: CommentsError) => x);
      expect([(e as CommentsError).code, (e as CommentsError).message]).toEqual(['network', MSG.network]);
      // 写评论（POST）不自动再试，免得发重
      fails = 1;
      const w = await api.create({ target: { kind: 'node', ids: ['N3'] }, type: '其他', body: 'x', nickname: '', authorDirections: [], targetDirections: [], dataVersion: '' }).catch((x: CommentsError) => x);
      expect((w as CommentsError).code).toBe('network');
      expect(fails).toBe(0);
      // 超时：一直不回应的服务器，等到时限就放弃
      const hang = (() => new Promise<Response>(() => undefined)) as unknown as typeof fetch;
      const slow = robustFetch((input, init) => new Promise((resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        void hang(input, init).then(resolve);
      }), 30);
      const t = await slow('https://example.supabase.co/rest/v1/comments').catch((x: Error) => x);
      expect(String(t)).toContain('NetworkError');
      expect(toCommentsError({ message: String(t) }).message).toBe(MSG.network);
      expect(toCommentsError({ message: 'x' }, undefined, 429).message).toBe(MSG.tooFast);
    } finally {
      warn.mockRestore();
    }
  });

  it('服务器那头临时 503：读自动再试一次就好，不用人点「重试」；写评论不自动重发', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      let faults = 1;
      const { fetchImpl, log } = fakeServer((r) => {
        if (r.path !== '/rest/v1/comments') return undefined;
        return faults-- > 0 ? { status: 503, json: { message: 'Service Unavailable' } } : { json: [dbRow(1)] };
      });
      const api = createSupabaseApi(URL_, KEY, { fetch: fetchImpl, storage: memStorage() });
      expect(await api.list({ targetKey: 'node:N3' })).toHaveLength(1);
      expect(log.map((r) => r.method)).toEqual(['GET', 'GET']);
      log.length = 0;
      faults = 5; // 一直不好：只再试一次，就告诉用户
      const e = await api.list({ targetKey: 'node:N3' }).catch((x: CommentsError) => x);
      expect((e as CommentsError).message).toBe(MSG.readFail);
      expect(log).toHaveLength(2);
      log.length = 0;
      const w = await api.create({ target: { kind: 'node', ids: ['N3'] }, type: '其他', body: 'x', nickname: '', authorDirections: [], targetDirections: [], dataVersion: '' }).catch((x: CommentsError) => x);
      expect(w).toBeInstanceOf(CommentsError);
      expect(log.map((r) => r.method)).toEqual(['POST']);
    } finally {
      warn.mockRestore();
    }
  });

  it('拿游客身份失败时说清楚原因：网络（自动再试一次）、太频繁、项目没开匿名登录（控制台也记一笔）、别的原因；英文原文只进控制台', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      let mode: 'net' | '429' | 'off' | 'other' | 'ok' = 'net';
      let signups = 0;
      const { fetchImpl } = fakeServer((r) => {
        if (r.path !== '/auth/v1/signup') return undefined;
        signups++;
        if (mode === '429') return { status: 429, json: { code: 'over_request_rate_limit', msg: 'Request rate limit reached' } };
        if (mode === 'off') return { status: 422, json: { code: 'anonymous_provider_disabled', msg: 'Anonymous sign-ins are disabled' } };
        if (mode === 'other') return { status: 500, json: { code: 'unexpected_failure', msg: 'Database error creating anonymous user' } };
        return { json: session(true) };
      });
      let netFails = 0;
      const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (mode === 'net' && netFails-- > 0) throw new TypeError('Failed to fetch');
        return fetchImpl(input, init);
      }) as typeof fetch;
      const msgOf = async () => {
        const api = createSupabaseApi(URL_, KEY, { fetch: f, storage: memStorage() });
        try {
          await api.ensureGuest();
          return 'ok';
        } catch (e) {
          return (e as CommentsError).message;
        }
      };
      netFails = 10;
      expect(await msgOf()).toBe(MSG.network);
      netFails = 1; // 第一次网络失败，自动再试一次就成了
      expect(await msgOf()).toBe('ok');
      mode = '429';
      expect(await msgOf()).toBe(MSG.tooFast);
      mode = 'off';
      expect(await msgOf()).toBe(MSG.anonOff);
      expect(error.mock.calls.some((c) => String(c[0]).includes('匿名登录'))).toBe(true);
      mode = 'other';
      expect(await msgOf()).toBe(MSG.guestFail);
      expect(signups).toBeGreaterThan(0);
      expect(guestError({ name: 'AuthRetryableFetchError', message: '', status: 0 }).message).toBe(MSG.network);
    } finally {
      warn.mockRestore();
      error.mockRestore();
    }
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
      expect(await api.getSettings()).toEqual({ paused: false, inviteOnly: false, rateLimited: null });
      expect(log[0]!.headers.get('apikey')).toBe('sb_publishable_TESTONLY');
      expect(warn.mock.calls.some((c) => String(c[0]).includes('Unrecognized Supabase API key'))).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });

  it('次数限制的开关：读得到开没开；数据库还没升级（没有这一栏）时退回老写法，算「一直限着、没有开关」；改开关只送这一栏', async () => {
    let upgraded = false;
    const { fetchImpl, log } = fakeServer((r) => {
      if (r.path !== '/rest/v1/site_settings') return undefined;
      if (r.method === 'PATCH') return { json: [{ id: 1 }] };
      const wants = r.query.get('select')!.includes('rate_limited');
      if (wants && !upgraded) return { status: 400, json: { code: '42703', message: 'column site_settings.rate_limited does not exist' } };
      return { json: [{ comments_paused: true, invite_only: false, ...(wants ? { rate_limited: false } : {}) }] };
    });
    const api = createSupabaseApi(URL_, KEY, { fetch: fetchImpl, storage: memStorage() });
    expect(await api.getSettings()).toEqual({ paused: true, inviteOnly: false, rateLimited: null });
    upgraded = true;
    expect(await api.getSettings()).toEqual({ paused: true, inviteOnly: false, rateLimited: false });
    await api.setRateLimited(true);
    const patch = log.find((r) => r.method === 'PATCH')!;
    expect(Object.keys(patch.body as object).sort()).toEqual(['rate_limited', 'updated_at']);
    expect(patch.body).toMatchObject({ rate_limited: true });
  });

  it('查管理员身份碰上网络抖动：自己再试；一直连不上就照这台设备上次查到的，不会突然变成「不是管理员」', async () => {
    const waits = steadyDefaults.waits;
    steadyDefaults.waits = [0, 0];
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    localStorage.clear();
    try {
      let bad = 0;
      const { fetchImpl, log } = fakeServer((r) => {
        if (r.path === '/auth/v1/token') return { json: session(false) };
        if (r.path === '/rest/v1/admins') return bad-- > 0 ? { status: 503, json: { message: 'upstream' } } : { json: [{ user_id: UID }] };
        return undefined;
      });
      const asked = () => log.filter((r) => r.path === '/rest/v1/admins').length;
      // 第一次抖了两下：第三次查到了
      bad = 2;
      const api = createSupabaseApi(URL_, KEY, { fetch: fetchImpl });
      expect(await api.signInAdmin('boss@example.org', 'pw')).toMatchObject({ isAdmin: true });
      expect(asked()).toBe(3);
      // 重新打开网页，这回一直连不上：照上次的
      bad = 99;
      const next = createSupabaseApi(URL_, KEY, { fetch: fetchImpl });
      expect(await next.getSession()).toMatchObject({ isAdmin: true });
      // 连上以后查到已经不是管理员了：就不是了，下次也不再当成是
      bad = 0;
      const gone = createSupabaseApi(URL_, KEY, { fetch: fakeServer((r) => (r.path === '/rest/v1/admins' ? { json: [] } : undefined)).fetchImpl });
      expect(await gone.getSession()).toMatchObject({ isAdmin: false });
      bad = 99;
      expect(await createSupabaseApi(URL_, KEY, { fetch: fetchImpl }).getSession()).toMatchObject({ isAdmin: false });
    } finally {
      steadyDefaults.waits = waits;
      warn.mockRestore();
      localStorage.clear();
    }
  });

  it('游客身份：没有时匿名登录拿一个（游客不查管理员表）；邮箱账号登录时查管理员表，查过的这次打开网页期间不再查；不是管理员的账号登录后马上退出', async () => {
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
    expect(log.some((r) => r.path === '/rest/v1/admins')).toBe(false);
    expect(storage.getItem('qidian.auth')).toContain('header.payload.sig'); // 身份存在本机
    expect(await api.ensureGuest()).toMatchObject({ userId: UID }); // 再要一次不再登录
    expect(log.filter((r) => r.path === '/auth/v1/signup')).toHaveLength(1);
    // 不是管理员的账号
    const err = await api.signInAdmin('boss@example.org', 'pw').catch((e: CommentsError) => e);
    expect((err as CommentsError).code).toBe('auth');
    expect((err as CommentsError).message).toContain('不是管理员');
    expect(log.some((r) => r.path === '/auth/v1/logout')).toBe(true);
    expect(log.find((r) => r.path === '/rest/v1/admins')!.query.get('user_id')).toBe(`eq.${UID}`);
    // 是管理员（登录时总是重新查）
    admin = true;
    expect(await api.signInAdmin('boss@example.org', 'pw')).toMatchObject({ isAdmin: true, isAnonymous: false, email: 'boss@example.org' });
    // 之后再问身份，不再查管理员表
    const n = log.filter((r) => r.path === '/rest/v1/admins').length;
    expect(await api.getSession()).toMatchObject({ isAdmin: true });
    expect(await api.getSession()).toMatchObject({ isAdmin: true });
    expect(log.filter((r) => r.path === '/rest/v1/admins').length).toBe(n);
  });
  it('经 MCP 接入工具写的：评论和表态带来源，文献建议放在结构化栏里；读回来带来源和文献建议（样子不对的文献建议当没有）', async () => {
    const ref = { kind: '证据' as const, title: 'Scaling Laws', claim: '算力增长带来能力提升', url: 'https://arxiv.org/abs/2001.08361', year: 2020 };
    const { fetchImpl, log } = fakeServer((r) => {
      if (r.path === '/rest/v1/comments' && r.method === 'POST') return { status: 201, json: { ...dbRow(1), ...(r.body as object) } };
      if (r.path === '/rest/v1/rpc/react') return { status: 204, json: null };
      if (r.path === '/rest/v1/comments' && r.method === 'GET') return { json: [{ ...dbRow(2), source: 'agent', type: '补充文献', reference: ref }, { ...dbRow(3), source: 'robot', reference: { kind: '乱写' } }, dbRow(4)] };
      return undefined;
    });
    const api = createSupabaseApi(URL_, KEY, { fetch: fetchImpl, storage: memStorage() });
    const row = await api.create({ target: { kind: 'node', ids: ['N3'] }, type: '补充文献', body: '文献建议（证据）', nickname: '', authorDirections: [], targetDirections: [], dataVersion: 'abc', source: 'agent', reference: ref });
    const sent = log.at(-1)!.body as Record<string, unknown>;
    expect(sent.source).toBe('agent');
    expect(sent.reference).toEqual(ref);
    expect(row).toMatchObject({ source: 'agent', reference: ref });
    // 回复不送文献建议
    await api.create({ parentId: 'c1', body: '回复', nickname: '', authorDirections: [], targetDirections: [], dataVersion: 'abc', source: 'agent', reference: ref });
    expect(log.at(-1)!.body).toEqual({ parent_id: 'c1', body: '回复', nickname: '', author_directions: [], data_version: 'abc', source: 'agent' });
    // 网页写的不带来源（库里是空串）
    await api.create({ target: { kind: 'node', ids: ['N3'] }, type: '质疑', body: 'x', nickname: '', authorDirections: [], targetDirections: [], dataVersion: 'abc' });
    expect('source' in (log.at(-1)!.body as object)).toBe(false);
    await api.react({ kind: 'node', ids: ['N3'] }, '存疑', { dataVersion: 'abc', source: 'agent' });
    expect(log.at(-1)!.body).toEqual({ p_kind: 'node', p_ids: ['N3'], p_value: '存疑', p_version: 'abc', p_source: 'agent' });
    const rows = await api.list({ targetKey: 'node:N3' });
    expect(rows.map((r) => [r.source, r.reference?.title ?? null])).toEqual([
      ['agent', 'Scaling Laws'],
      ['', null],
      ['', null],
    ]);
  });

  it('库里还没执行第三份迁移时：经 AI 助手写的评论和表态明说「评论服务还没升级」，不悄悄去掉来源重发；网页写的照常', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { fetchImpl, log } = fakeServer((r) => {
        if (r.path === '/rest/v1/comments' && r.method === 'POST') {
          const b = r.body as object;
          if ('source' in b || 'reference' in b) return { status: 400, json: { code: 'PGRST204', message: "Could not find the 'source' column of 'comments' in the schema cache" } };
          return { status: 201, json: { ...dbRow(1), ...b } };
        }
        if (r.path === '/rest/v1/rpc/react') {
          if ('p_source' in (r.body as object)) return { status: 404, json: { code: 'PGRST202', message: 'Could not find the function public.react(p_ids, p_kind, p_source, p_value)' } };
          return { status: 204, json: null };
        }
        return undefined;
      });
      const api = createSupabaseApi(URL_, KEY, { fetch: fetchImpl, storage: memStorage() });
      const agentWrite = api.create({ target: { kind: 'node', ids: ['N3'] }, type: '质疑', body: 'x', nickname: '', authorDirections: [], targetDirections: [], dataVersion: 'abc', source: 'agent' });
      await expect(agentWrite).rejects.toMatchObject({ code: 'off', message: MSG.agentNotReady });
      expect(log.filter((r) => r.path === '/rest/v1/comments')).toHaveLength(1); // 没有去掉来源重发
      await expect(api.react({ kind: 'node', ids: ['N3'] }, '合理', { source: 'agent' })).rejects.toMatchObject({ code: 'off', message: MSG.agentNotReady });
      expect(log.filter((r) => r.path === '/rest/v1/rpc/react').map((r) => 'p_source' in (r.body as object))).toEqual([true]);
      // 网页写的不受影响
      expect((await api.create({ target: { kind: 'node', ids: ['N3'] }, type: '质疑', body: 'y', nickname: '', authorDirections: [], targetDirections: [], dataVersion: 'abc' })).body).toBe('y');
      await api.react({ kind: 'node', ids: ['N3'] }, '合理');
      expect(log.at(-1)!.body).toEqual({ p_kind: 'node', p_ids: ['N3'], p_value: '合理' });
    } finally {
      warn.mockRestore();
    }
  });

  it('自己最近写了多少：没有身份时不发请求、都是 0；有身份时只要个数（HEAD 请求），按作者和时间筛', async () => {
    const { fetchImpl, log } = fakeServer((r) => {
      if (r.path === '/auth/v1/signup') return { json: session(true) };
      if (r.path === '/rest/v1/comments' && r.method === 'HEAD') return { status: 200, json: null, headers: { 'content-range': '*/7' } };
      if (r.path === '/rest/v1/reactions' && r.method === 'HEAD') return { status: 200, json: null, headers: { 'content-range': '*/12' } };
      return undefined;
    });
    const api = createSupabaseApi(URL_, KEY, { fetch: fetchImpl, storage: memStorage() });
    const since = '2026-12-15T00:00:00.000Z';
    expect(await api.myActivity(since)).toEqual({ comments: 0, reactions: 0 });
    expect(log).toHaveLength(0);
    await api.ensureGuest();
    expect(await api.myActivity(since)).toEqual({ comments: 7, reactions: 12 });
    const c = log.find((r) => r.path === '/rest/v1/comments')!;
    expect(c.method).toBe('HEAD');
    expect(c.query.get('author_id')).toBe(`eq.${UID}`);
    expect(c.query.get('created_at')).toBe(`gte.${since}`);
    expect(c.headers.get('prefer')).toContain('count=exact');
    const re = log.find((r) => r.path === '/rest/v1/reactions')!;
    expect(re.query.get('user_id')).toBe(`eq.${UID}`);
    expect(re.query.get('updated_at')).toBe(`gte.${since}`);
  });
  it('没有自带 WebSocket 的 Node（20 及以下）：不加 noRealtime 时客户端一建就报错；加了就能建、能拿游客身份（MCP 服务就这样用）', async () => {
    const { fetchImpl } = fakeServer((r) => (r.path === '/auth/v1/signup' ? { json: session(true) } : undefined));
    vi.stubGlobal('WebSocket', undefined);
    try {
      expect(() => createSupabaseApi(URL_, KEY, { fetch: fetchImpl, storage: memStorage() })).toThrow(/WebSocket/);
      const api = createSupabaseApi(URL_, KEY, { fetch: fetchImpl, storage: memStorage(), noRealtime: true });
      expect(await api.ensureGuest()).toMatchObject({ userId: UID, isAnonymous: true });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
