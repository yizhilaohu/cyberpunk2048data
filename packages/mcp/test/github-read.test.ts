/**
 * 接入点给审核台读 PR 的只读转发（假 GitHub，不联网）：只转要用的字段；带令牌被拒就不带令牌再读；
 * 令牌只在请求头里、不进返回；参数不对、次数用完明白说；要网站管理员登录的令牌。
 */
import { describe, expect, it } from 'vitest';
import { githubReadRoute } from '../src/remote/github-read.ts';
import { adminRoute } from '../src/remote/admin-routes.ts';

const TOKEN = 'ghp_test_token_never_returned';
const SHA = 'a'.repeat(40);
const SHA2 = 'b'.repeat(40);

function fakeGitHub(opts: { rejectToken?: number; rateLimited?: boolean } = {}) {
  const seen: { url: string; token: boolean }[] = [];
  const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const token = !!new Headers(init?.headers).get('authorization');
    seen.push({ url, token });
    const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
    if (opts.rateLimited) return json({ message: 'API rate limit exceeded for 1.2.3.4.' }, 403);
    if (token && opts.rejectToken) return json({ message: 'Resource not accessible by personal access token' }, opts.rejectToken);
    const p = new URL(url).pathname.replace('/repos/o/r', '');
    if (p === '/pulls') return json([{ number: 10, title: '早期信号', user: { login: 'a', email: 'secret@example.com' }, head: { ref: 'x', sha: SHA }, base: { ref: 'main', sha: SHA2 }, html_url: 'https://github.com/o/r/pull/10', updated_at: '2026-12-26T00:00:00Z', node_id: 'should-not-pass' }]);
    if (p === '/pulls/10') return json({ number: 10, title: '早期信号', body: '说明', state: 'open', merged: false, head: { ref: 'x', sha: SHA }, base: { ref: 'main', sha: SHA2 }, html_url: 'javascript:alert(1)' });
    if (p.startsWith('/compare/')) return json({ merge_base_commit: { sha: SHA2 }, ahead_by: 3, behind_by: 1, files: [{ filename: 'huge' }] });
    if (p === '/git/ref/heads/main') return json({ object: { sha: SHA2 } });
    if (p === `/git/trees/${SHA}`) return json({ sha: SHA, truncated: false, tree: [{ path: 'data/graph/nodes/01.jsonl', type: 'blob', sha: SHA2, size: 10 }, { path: 'data', type: 'tree', sha: SHA }] });
    return json({ message: 'Not Found' }, 404);
  }) as typeof globalThis.fetch;
  return { fetch: fakeFetch, seen };
}

const deps = (f: typeof fetch, token?: string) => ({ fetch: f, token, repo: 'o/r', userAgent: 'test' });

describe('读 PR 的只读转发', () => {
  it('只转要用的字段；坏链接去掉；文件树只留文件', async () => {
    const gh = fakeGitHub();
    const pulls = await githubReadRoute(deps(gh.fetch, TOKEN), '/admin/github/pulls');
    expect(pulls).toEqual({
      status: 200,
      body: { repo: 'o/r', via: 'token', pulls: [{ number: 10, title: '早期信号', user: 'a', draft: false, head: { ref: 'x', sha: SHA }, base: { ref: 'main', sha: SHA2 }, updatedAt: '2026-12-26T00:00:00Z', url: 'https://github.com/o/r/pull/10' }] },
    });
    const one = (await githubReadRoute(deps(gh.fetch, TOKEN), '/admin/github/pulls/10')).body as { pull: { url: string; body: string } };
    expect(one.pull.url).toBe('');
    expect(one.pull.body).toBe('说明');
    expect((await githubReadRoute(deps(gh.fetch), `/admin/github/compare/main...${SHA}`)).body).toEqual({ repo: 'o/r', via: 'public', compare: { mergeBase: SHA2, aheadBy: 3, behindBy: 1 } });
    expect((await githubReadRoute(deps(gh.fetch), '/admin/github/ref/main')).body).toMatchObject({ sha: SHA2 });
    expect((await githubReadRoute(deps(gh.fetch), `/admin/github/tree/${SHA}`)).body).toMatchObject({ tree: { sha: SHA, files: [{ path: 'data/graph/nodes/01.jsonl', sha: SHA2, size: 10 }] } });
  });

  it('带令牌被拒（403）：不带令牌再读一次，成功；令牌不进任何返回', async () => {
    const gh = fakeGitHub({ rejectToken: 403 });
    const r = await githubReadRoute(deps(gh.fetch, TOKEN), '/admin/github/pulls/10');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ via: 'public', pull: { number: 10 } });
    expect(gh.seen.map((x) => x.token)).toEqual([true, false]);
    expect(JSON.stringify(r.body)).not.toContain(TOKEN);
  });

  it('参数不对、没有这个、次数用完：明白说', async () => {
    const gh = fakeGitHub();
    expect((await githubReadRoute(deps(gh.fetch), '/admin/github/compare/main...a..b')).status).toBe(400);
    expect((await githubReadRoute(deps(gh.fetch), '/admin/github/ref/-x')).status).toBe(400);
    expect((await githubReadRoute(deps(gh.fetch), '/admin/github/tree/not-a-sha')).status).toBe(404);
    expect((await githubReadRoute(deps(gh.fetch), '/admin/github/pulls/99')).body).toEqual({ error: 'GitHub 上没有这个（PR、分支或提交）。' });
    const limited = await githubReadRoute(deps(fakeGitHub({ rateLimited: true }).fetch), '/admin/github/pulls');
    expect(limited.status).toBe(429);
    expect((limited.body as { error: string }).error).toContain('每小时 60 次');
    expect(gh.seen.every((x) => x.url.startsWith('https://api.github.com/repos/o/r/'))).toBe(true);
  });

  it('要网站管理员登录的令牌：不带不行；数据库说不是管理员就 403，什么也不去 GitHub 读', async () => {
    const gh = fakeGitHub();
    const db = (async () => new Response(JSON.stringify({ code: '42501', message: '只有管理员能做这件事' }), { status: 403, headers: { 'content-type': 'application/json' } })) as typeof fetch;
    const d = { site: 'https://site.test/', supabaseUrl: 'https://db.test', publishableKey: 'pk', fetch: db, bases: {} as never, github: null, githubRead: deps(gh.fetch, TOKEN) };
    expect((await adminRoute(d, new Request('https://x/agent/admin/github/pulls'), '/admin/github/pulls')).status).toBe(401);
    const r = await adminRoute(d, new Request('https://x/agent/admin/github/pulls', { headers: { authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.sig' } }), '/admin/github/pulls');
    expect(r.status).toBe(403);
    expect(gh.seen).toEqual([]);
  });
});
