/**
 * 评论闭环：整条路走一遍（假后端 + 假 GitHub，不连网）。
 *   1. 网站上的游客 W 和经 AI 助手的游客 M 各写一条评论（另有一条 X 不进草稿、一条 Y 进草稿后又被管理员去掉）；
 *   2. 管理员的助手改图、把评论关联到草稿；3. 管理页看到关联的评论，改状态和回复文字、去掉一条；
 *   4. 发布：接入点算好每条的差异页标出的编号，网站以管理员的登录身份改状态、发回复（带 ?focus=）；
 *   5. W 在网站上看到提醒；M 的助手用 my_updates 看到动静；6. W 点「还有问题」→ 回到待处理；
 *   7. 再改一次再发布（这次回应先失败、再补做，回复不重发）→ W 确认 → 管理页筛「已确认」筛得出来。
 *   另有：非作者、管理员都不能替作者点；不允许的状态被拒绝；暂停时游客点不了；管理员钥匙也能用这几个工具。
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createAdminClient, type AdminClient } from '@cyberpunk2048data/web/admin/client.ts';
import { ackText } from '@cyberpunk2048data/web/comments/export.ts';
import { createSupabaseApi } from '@cyberpunk2048data/web/comments/supabase.ts';
import type { CommentsApi } from '@cyberpunk2048data/web/comments/types.ts';
import { makeKey } from '@cyberpunk2048data/web/lib/agent-remote.ts';
import { DEFAULT_REPLY, jobsFromHistory, runJob, type ResponseJob } from '@cyberpunk2048data/web/lib/comment-loop.ts';
import { createAgentHandler } from '../src/remote/handler.ts';
import { readAgentEnv } from '../src/remote/env.ts';
import { ADMIN_EMAIL, ADMIN_ID, ADMIN_PASSWORD, fakeGitHub, SECRET_KEY, smallRepo, startFakeSupabase, startStatic, writeRawSnapshot, writeSite } from './helpers.ts';

const ENDPOINT = 'https://example.supabase.co/functions/v1/agent';
const PUBLISHABLE = 'sb_publishable_test_loop';
const GH_TOKEN = 'github_pat_FAKE_TOKEN_FOR_TESTS_ONLY_loop0123456789';

let dir = '';
let site: Awaited<ReturnType<typeof startStatic>>;
let sb: Awaited<ReturnType<typeof startFakeSupabase>>;
let gh: ReturnType<typeof fakeGitHub>;
let handle: (req: Request) => Promise<Response>;
const repo = smallRepo();

const viaHandler = async (input: string | URL | Request, init?: RequestInit) => {
  const req = new Request(input, init);
  if (!req.headers.has('x-forwarded-for')) req.headers.set('x-forwarded-for', '203.0.113.40');
  return handle(req);
};

async function call(tool: string, key: string | null, args: unknown = {}) {
  const res = await viaHandler(`${ENDPOINT}/call/${tool}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) }, body: JSON.stringify(args) });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    // 文字
  }
  return { status: res.status, text, json };
}

async function mcp(key: string): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL(`${ENDPOINT}/mcp`), { fetch: viaHandler, requestInit: { headers: { authorization: `Bearer ${key}` } } });
  const c = new Client({ name: 'loop-test', version: '0' });
  await c.connect(transport);
  return c;
}
const mcpCall = async (c: Client, name: string, args: Record<string, unknown>) => {
  const r = await c.callTool({ name, arguments: args });
  const text = (r.content as { type: string; text: string }[])[0]!.text;
  return { isError: !!r.isError, text, json: r.isError ? null : JSON.parse(text) };
};

/** 一个浏览器（会话存在内存里）。 */
function browser(): CommentsApi {
  const items = new Map<string, string>();
  const storage = { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v), removeItem: (k: string) => void items.delete(k) };
  return createSupabaseApi(sb.url.replace(/\/$/, ''), PUBLISHABLE, { fetch: (i, init) => fetch(i, init), storage, noRealtime: true });
}

beforeAll(async () => {
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, level).mockImplementation(() => undefined);
  dir = mkdtempSync(join(tmpdir(), 'qd-loop-'));
  sb = await startFakeSupabase();
  gh = fakeGitHub(repo, { token: GH_TOKEN });
  writeSite(dir, null);
  writeRawSnapshot(dir, repo, gh.head());
  site = await startStatic(dir, (p) => (existsSync(p) && statSync(p).isFile() ? readFileSync(p) : null));
  const env = readAgentEnv(
    (k) =>
      ({
        SUPABASE_URL: sb.url.replace(/\/$/, ''),
        SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: PUBLISHABLE }),
        SUPABASE_SECRET_KEYS: JSON.stringify({ default: SECRET_KEY }),
        QIDIAN_SITE: site.url,
        QIDIAN_GITHUB_TOKEN: GH_TOKEN,
      })[k],
  );
  handle = createAgentHandler({ ...env, endpoint: ENDPOINT, fetch: async (input, init) => (await gh.handle(input, init)) ?? fetch(input, init) });
});

afterAll(async () => {
  vi.restoreAllMocks();
  await site?.close();
  await sb?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

let admin: CommentsApi;
let web: AdminClient;
let adminKey = '';
let visitor: CommentsApi;
const mKey = makeKey((b) => crypto.getRandomValues(b));
const otherKey = makeKey((b) => crypto.getRandomValues(b));
const ids = { W: '', M: '', X: '', Y: '' };
let commit1 = '';
let commit2 = '';
const row = (id: string) => sb.rows.find((r) => r.id === id)!;
const adminReplies = (id: string) => sb.rows.filter((r) => r.parent_id === id && r.by_admin);
const vid = 'N1';

describe('评论闭环', () => {
  it('1. 准备：管理员在网站上登录、生成钥匙；W 在网站上、M 经 AI 助手各写一条评论，另有 X、Y', async () => {
    admin = browser();
    await admin.signInAdmin(ADMIN_EMAIL, ADMIN_PASSWORD);
    web = createAdminClient({ endpoint: ENDPOINT, token: () => admin.accessToken(), fetch: viaHandler });
    adminKey = await web.createKey('闭环', await admin.separateSession!(ADMIN_EMAIL, ADMIN_PASSWORD));

    visitor = browser();
    await visitor.ensureGuest();
    const base = { nickname: '小王', authorDirections: [], targetDirections: [], dataVersion: 'abc1234' };
    ids.W = (await visitor.create({ ...base, target: { kind: 'node', ids: [vid] }, type: '质疑', body: 'N1 的名字不准确。' })).id;
    const m = await call('add_comment', mKey, { target_kind: 'node', target_id: 'N3', type: '质疑', body: 'N3 的名字应该写清楚是立法。' });
    expect(m.status, m.text).toBe(200);
    ids.M = m.json.written.id;
    ids.X = (await visitor.create({ ...base, target: { kind: 'node', ids: ['N2'] }, type: '质疑', body: '这条不进草稿。' })).id;
    ids.Y = (await visitor.create({ ...base, target: { kind: 'node', ids: ['N4'] }, type: '质疑', body: '这条先进草稿、又被去掉。' })).id;
    for (const id of Object.values(ids)) expect(row(id).status).toBe('待处理');
  });

  it('2. 管理员的助手改图、把三条评论关联到草稿', async () => {
    expect((await call('draft_set_node_fields', adminKey, { id: 'N1', fields: { 名字: '富国普遍建成分享渠道' } })).status).toBe(200);
    expect((await call('draft_set_node_fields', adminKey, { id: 'N3', fields: { 名字: '全民基本收入立法正式通过' } })).status).toBe(200);
    const r = await call('draft_mark_responded', adminKey, { comment_ids: [ids.W, ids.M, ids.Y] });
    expect(r.status, r.text).toBe(200);
    expect(sb.drafts[0]!.responds_to).toEqual([ids.W, ids.M, ids.Y]);
  });

  it('3. 管理页看到关联的评论；改 W 的状态和回复文字、去掉 Y；草稿里存下了', async () => {
    let r = await web.review();
    expect(r.draft!.responds_to).toEqual([ids.W, ids.M, ids.Y]);
    expect(r.draft!.responses).toEqual({});
    const rev = await web.setResponses(r.draft!.rev, { [ids.W]: { status: '已解决', text: '名字改好了：{链接} 你看看对不对。' } });
    // 去掉 Y：只能去掉，评论本身不动
    await web.setRespondsTo(rev, [ids.W, ids.M]);
    r = await web.review();
    expect(r.draft!.responds_to).toEqual([ids.W, ids.M]);
    expect(r.draft!.responses![ids.W]).toEqual({ status: '已解决', text: '名字改好了：{链接} 你看看对不对。' });
    // 不在关联里的评论设了也不收
    const rev2 = await web.setResponses(r.draft!.rev, { ...r.draft!.responses, [ids.X]: { status: '已采纳' } });
    r = await web.review();
    expect(r.draft!.rev).toBe(rev2);
    expect(Object.keys(r.draft!.responses!)).toEqual([ids.W]);
    // 网站给的差异页编号不收（发布时由接入点算）
    await web.setResponses(r.draft!.rev, { [ids.W]: { status: '已解决', text: '名字改好了：{链接} 你看看对不对。', focus: ['N99'] } as never });
    expect((await web.review()).draft!.responses![ids.W]!.focus).toBeUndefined();
  });

  it('4. 发布：接入点算好每条的 focus 存进草稿；网站以管理员身份改状态、发回复（带链接），没关联的不动', async () => {
    const r = await web.review();
    const out = await web.publish(r.draft!.rev);
    commit1 = out.commit;
    expect(out.marked).toBe(true);
    expect(out.responses_saved).toBe(true);
    expect(out.responds_to).toEqual([ids.W, ids.M]);
    expect(out.changed!.map((c) => c.id).sort()).toEqual(['N1', 'N3']);
    expect(out.responses![ids.W]).toEqual({ status: '已解决', text: '名字改好了：{链接} 你看看对不对。', focus: ['N1'] });
    expect(out.responses![ids.M]).toEqual({ status: '已采纳', text: DEFAULT_REPLY, focus: ['N3'] });
    // 已发布的草稿里也有（补做用）
    expect(sb.drafts[0]!.status).toBe('published');
    expect((sb.drafts[0]!.responses as Record<string, unknown>)[ids.M]).toEqual(out.responses![ids.M]);

    const job: ResponseJob = { draftId: out.draft_id!, commit: out.commit, respondsTo: out.responds_to!, responses: out.responses! };
    const done = await runJob(admin, job, site.url);
    expect(done.results.map((x) => [x.id, x.ok, x.replied])).toEqual([
      [ids.W, true, true],
      [ids.M, true, true],
    ]);
    expect(row(ids.W)).toMatchObject({ status: '已解决', resolved_commit: commit1, resolved_focus: ['N1'], author_ack: '' });
    expect(row(ids.M)).toMatchObject({ status: '已采纳', resolved_commit: commit1, resolved_focus: ['N3'] });
    const wReply = adminReplies(ids.W);
    expect(wReply).toHaveLength(1);
    expect(wReply[0]!.author_id).toBe(ADMIN_ID);
    expect(wReply[0]!.body).toBe(`名字改好了：${site.url}#/version/${commit1}?focus=N1 你看看对不对。`);
    expect(adminReplies(ids.M)[0]!.body).toContain(`${site.url}#/version/${commit1}?focus=N3`);
    expect(adminReplies(ids.M)[0]!.body).toContain('「确认，没问题」或「还有问题」');
    // 没关联的、被去掉的：不动
    for (const id of [ids.X, ids.Y]) {
      expect(row(id)).toMatchObject({ status: '待处理', resolved_commit: '' });
      expect(adminReplies(id)).toHaveLength(0);
    }
    // 再做一次：都已经回应过，什么也不做
    const again = await runJob(admin, job, site.url);
    expect(again.results).toEqual([]);
    expect(adminReplies(ids.W)).toHaveLength(1);
  });

  it('5. W 在网站上看到提醒（新回复 + 状态变了，带差异页）；M 的助手用 my_updates 看到动静', async () => {
    const mine = await visitor.myComments({ since: '1970-01-01T00:00:00Z', onlyChanged: true });
    expect(mine.map((c) => c.id)).toEqual([ids.W]);
    expect(mine[0]).toMatchObject({ status: '已解决', statusChanged: true, resolvedCommit: commit1, resolvedFocus: ['N1'] });
    expect(mine[0]!.newReplies[0]!.byAdmin).toBe(true);

    const c = await mcp(mKey);
    const u = await mcpCall(c, 'my_updates', {});
    expect(u.isError, u.text).toBe(false);
    expect(u.json.count).toBe(1);
    expect(u.json.updates[0]).toMatchObject({ id: ids.M, status: '已采纳', status_changed: true, can_respond: true, diff_link: `${site.url}#/version/${commit1}?focus=N3` });
    expect(u.json.updates[0].new_replies[0]).toMatchObject({ by: '管理员', by_admin: true });
    expect(u.json.note).toContain('不要替用户做决定');
    expect(u.json.marked_seen).toContain('没有记下');
    const list = await mcpCall(c, 'list_my_comments', {});
    expect(list.json.comments.map((x: { id: string }) => x.id)).toEqual([ids.M]);
    await c.close();
  });

  it('非作者、管理员都不能替作者点；不允许的状态被拒绝；暂停时游客点不了', async () => {
    const other = await call('respond_to_resolution', otherKey, { comment_id: ids.M, choice: 'confirmed' });
    expect(other.status).toBe(400);
    expect(other.json.error).toContain('只有评论的作者本人');
    const asAdmin = await call('respond_to_resolution', adminKey, { comment_id: ids.M, choice: 'confirmed' });
    expect(asAdmin.json.error).toContain('只有评论的作者本人');
    await expect(admin.ack(ids.W, 'confirmed')).rejects.toThrow('只有评论的作者本人');
    // X 还是待处理：不能确认
    await expect(visitor.ack(ids.X, 'confirmed')).rejects.toThrow('只有「已采纳」或「已解决」');
    // note 只在 disputed 时带
    expect((await call('respond_to_resolution', mKey, { comment_id: ids.M, choice: 'confirmed', note: '好' })).json.error).toContain('只在选「还有问题」');
    sb.opts.paused = true;
    await expect(visitor.ack(ids.W, 'confirmed')).rejects.toThrow('暂停');
    sb.opts.paused = false;
    expect(row(ids.W).author_ack).toBe('');
    expect(row(ids.M).author_ack).toBe('');
  });

  it('6. W 点「还有问题」→ 回到待处理，记下时间；自己点的不算新的状态变化', async () => {
    const r = await visitor.ack(ids.W, 'disputed');
    expect(r).toMatchObject({ status: '待处理', authorAck: 'disputed' });
    expect(row(ids.W)).toMatchObject({ status: '待处理', author_ack: 'disputed' });
    expect(row(ids.W).author_ack_at).toBeTruthy();
    // 接着在网站上回复一句（网站上点了「还有问题」会打开回复框）
    await visitor.create({ parentId: ids.W, body: '「普遍」不对，应该是「部分」。', nickname: '小王', authorDirections: [], targetDirections: [], dataVersion: '' });
    const [w] = await visitor.myComments({ since: String(row(ids.W).author_ack_at), onlyChanged: false });
    expect(w!.statusChanged).toBe(false);
  });

  it('M 的助手按用户的意思确认（MCP），状态不变；mark_seen 以后不再列', async () => {
    const c = await mcp(mKey);
    const r = await mcpCall(c, 'respond_to_resolution', { comment_id: ids.M, choice: 'confirmed' });
    expect(r.isError, r.text).toBe(false);
    expect(r.json.written).toMatchObject({ what: '确认没问题', status: '已采纳', author_ack: '已确认没问题' });
    expect(row(ids.M)).toMatchObject({ status: '已采纳', author_ack: 'confirmed' });
    // 别人经 list_comments 读这条评论也看得到作者的确认、回应它的版本和差异链接（写法和 list_my_comments 一样）
    const listed = await call('list_comments', null, { target_kind: 'node', target_id: 'N3' });
    const top = (listed.json.comments as { id: string; author_ack?: string; author_ack_at?: string; resolved_commit?: string; diff_link?: string; status_at?: string }[]).find((x) => x.id === ids.M)!;
    expect(top).toMatchObject({ author_ack: '已确认没问题', resolved_commit: commit1 });
    expect(top.author_ack_at).toBeTruthy();
    expect(top.status_at).toBeTruthy();
    expect(top.diff_link).toBe((await mcpCall(c, 'list_my_comments', {})).json.comments.find((x: { id: string }) => x.id === ids.M).diff_link);
    expect(top.diff_link).toContain(`#/version/${commit1}?focus=`);
    const seen = await mcpCall(c, 'my_updates', { mark_seen: true });
    expect(seen.json.count).toBe(1);
    expect(seen.json.marked_seen).toContain('已记下');
    expect((await mcpCall(c, 'my_updates', {})).json.count).toBe(0);
    await c.close();
  });

  it('7. 再改一次再发布：回应先失败（发布不回滚、列出来）、补做成功、回复不重发；W 确认 → 管理页筛「已确认」', async () => {
    expect((await call('draft_set_node_fields', adminKey, { id: 'N1', fields: { 名字: '富国部分建成分享渠道' } })).status).toBe(200);
    expect((await call('draft_mark_responded', adminKey, { comment_ids: [ids.W] })).status).toBe(200);
    const out = await web.publish((await web.review()).draft!.rev);
    commit2 = out.commit;
    expect(commit2).not.toBe(commit1);
    sb.opts.failResolve = 1;
    const job: ResponseJob = { draftId: out.draft_id!, commit: out.commit, respondsTo: out.responds_to!, responses: out.responses! };
    const first = await runJob(admin, job, site.url);
    expect(first.results).toEqual([expect.objectContaining({ id: ids.W, ok: false })]);
    expect(first.results[0]!.error).toBeTruthy();
    // 回复发出去了，状态没改成：从最近的草稿里认得出还没做完（刷新页面以后也认得出）
    expect(adminReplies(ids.W).filter((r) => String(r.body).includes(commit2))).toHaveLength(1);
    expect(row(ids.W).status).toBe('待处理');
    const jobs = jobsFromHistory(await web.drafts());
    expect(jobs.map((j) => [j.commit, j.respondsTo, j.newer])).toEqual([
      [commit2, [ids.W], []],
      [commit1, [ids.W, ids.M], [commit2]],
    ]);
    // 补做（用草稿列表里存的设置）：只改状态、记下回应，不重发回复
    const retry = await runJob(admin, jobs[0]!, site.url);
    expect(retry.results).toEqual([{ id: ids.W, ok: true, replied: false }]);
    expect(adminReplies(ids.W).filter((r) => String(r.body).includes(commit2))).toHaveLength(1);
    // 新的提交：作者的确认清空，重新等作者回应
    expect(row(ids.W)).toMatchObject({ status: '已采纳', resolved_commit: commit2, author_ack: '' });
    expect(ackText((await admin.getMany([ids.W]))[0]!)).toBe('没回应');
    // 第一次的那份：W 之后又按第二次回应过，算做完了（不会把它改回第一次的提交）
    expect((await runJob(admin, jobs[1]!, site.url)).results).toEqual([]);
    expect(row(ids.W).resolved_commit).toBe(commit2);

    await visitor.ack(ids.W, 'confirmed');
    const [w] = await admin.getMany([ids.W]);
    expect(w).toMatchObject({ status: '已采纳', authorAck: 'confirmed' });
    expect(ackText(w!)).toBe('已确认');
    expect(ackText((await admin.getMany([ids.M]))[0]!)).toBe('已确认');
    expect(ackText((await admin.getMany([ids.X]))[0]!)).toBe('');
  });

  it('管理员钥匙也能用这几个工具（看的是管理员自己写的评论）', async () => {
    const own = await call('add_comment', adminKey, { target_kind: 'node', target_id: 'N3', type: '质疑', body: '管理员自己的评论。' });
    expect(own.status).toBe(200);
    const list = await call('list_my_comments', adminKey);
    expect(list.status, list.text).toBe(200);
    expect(list.json.comments.map((x: { id: string }) => x.id)).toEqual([own.json.written.id]);
    const u = await call('my_updates', adminKey, {});
    expect(u.status, u.text).toBe(200);
    expect(u.json.count).toBe(0);
    // 不带钥匙：list_my_comments 是空的并指路；my_updates 要钥匙
    expect((await call('list_my_comments', null)).json.returned).toBe(0);
    expect((await call('my_updates', null)).status).toBe(401);
  });

  it('第六份迁移还没执行：回应失败时说清楚原因；提醒什么都不显示', async () => {
    sb.opts.migration6 = false;
    try {
      const fresh = await visitor.create({ target: { kind: 'node', ids: ['N2'] }, type: '质疑', body: '迁移前的评论。', nickname: '', authorDirections: [], targetDirections: [], dataVersion: '' });
      const r = await runJob(admin, { draftId: 99, commit: 'c'.repeat(40), respondsTo: [fresh.id], responses: {} }, site.url);
      expect(r.results[0]!.ok).toBe(false);
      expect(r.results[0]!.error).toContain('第六份迁移');
      expect(await visitor.myComments({ since: '1970-01-01T00:00:00Z', onlyChanged: true })).toEqual([]);
      await expect(visitor.ack(ids.W, 'confirmed')).rejects.toThrow('第六份迁移');
    } finally {
      sb.opts.migration6 = true;
    }
  });
});
