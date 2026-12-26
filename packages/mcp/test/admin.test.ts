/**
 * 管理员钥匙、改图草稿、网站上审阅发布：整条路走一遍（假后端 + 假 GitHub，不连网）。
 *   1. 管理员在网站上登录，生成管理员钥匙（网站的客户端：浏览器里生成钥匙、另登录一份会话、加密后交给接入点）；
 *   2. 带管理员钥匙的助手看得到改图的工具，访客钥匙和只读网址看不到；
 *   3. 改字段、新加节点、新加连线、合并节点；4. 看草稿和校验；
 *   5. 网站上发布；6. 假 GitHub 只收到变了的文件，按规范写法，新节点拿到正式编号，墓碑对，提交说明是英文的；
 *   另有：草稿有校验错误不能发布；同一个字段两边都改了就停；作废钥匙、移出管理员立刻没有改图的工具；没配令牌时说「发布还没配置」。
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadSchema, readDataset, writeDataset, type FileMap } from '@cyberpunk2048data/graph-core';
import { createAdminClient, AdminError, type AdminClient } from '@cyberpunk2048data/web/admin/client.ts';
import { createSupabaseApi } from '@cyberpunk2048data/web/comments/supabase.ts';
import { makeKey } from '@cyberpunk2048data/web/lib/agent-remote.ts';
import { diffGraphs } from '@cyberpunk2048data/graph-core';
import { mkdirSync, writeFileSync } from 'node:fs';
import { buildVersions } from '../../web/scripts/versions.ts';
import { createAgentHandler } from '../src/remote/handler.ts';
import { readAgentEnv } from '../src/remote/env.ts';
import { unseal } from '../src/remote/secure.ts';
import { ADMIN_EMAIL, ADMIN_ID, ADMIN_PASSWORD, fakeGitHub, SECRET_KEY, smallRepo, startFakeSupabase, startStatic, writeRawSnapshot, writeSite } from './helpers.ts';

const ENDPOINT = 'https://example.supabase.co/functions/v1/agent';
const PUBLISHABLE = 'sb_publishable_test_admin';
const GH_TOKEN = 'github_pat_FAKE_TOKEN_FOR_TESTS_ONLY_0123456789';

let dir = '';
let site: Awaited<ReturnType<typeof startStatic>>;
let sb: Awaited<ReturnType<typeof startFakeSupabase>>;
let gh: ReturnType<typeof fakeGitHub>;
let handle: (req: Request) => Promise<Response>;
let handleNoToken: (req: Request) => Promise<Response>;
const repo = smallRepo();
const logs: string[] = [];
const bodies: string[] = [];
const origins = new Set<string>();

const toHandler = (h: () => (req: Request) => Promise<Response>) => async (input: string | URL | Request, init?: RequestInit) => {
  const req = new Request(input, init);
  if (!req.headers.has('x-forwarded-for')) req.headers.set('x-forwarded-for', '203.0.113.30');
  const res = await h()(req);
  bodies.push(await res.clone().text());
  return res;
};

async function send(path: string, init: RequestInit = {}) {
  const res = await toHandler(() => handle)(`${ENDPOINT}${path}`, init);
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    // 文字
  }
  return { status: res.status, text, json };
}
const call = (tool: string, key: string | null, args: unknown = {}) =>
  send(`/call/${tool}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) }, body: JSON.stringify(args) });

async function mcp(key: string | null): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL(`${ENDPOINT}/mcp`), { fetch: toHandler(() => handle), requestInit: { headers: key ? { authorization: `Bearer ${key}` } : {} } });
  const c = new Client({ name: 'admin-test', version: '0' });
  await c.connect(transport);
  return c;
}

/** 网站上的管理员：在网站上登录（会话存在内存里），管理页用的客户端。 */
async function adminOnSite(h: () => (req: Request) => Promise<Response> = () => handle) {
  const items = new Map<string, string>();
  const storage = { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v), removeItem: (k: string) => void items.delete(k) };
  const api = createSupabaseApi(sb.url.replace(/\/$/, ''), PUBLISHABLE, { fetch: (i, init) => fetch(i, init), storage, noRealtime: true });
  await api.signInAdmin(ADMIN_EMAIL, ADMIN_PASSWORD);
  const client = createAdminClient({ endpoint: ENDPOINT, token: () => api.accessToken(), fetch: toHandler(h) });
  return { api, client };
}

const schema = loadSchema(JSON.parse(repo.get('schema/fields.json')!), JSON.parse(repo.get('schema/vocab.json')!));
const datasetOf = (files: ReadonlyMap<string, string>) => {
  const rel: FileMap = new Map();
  for (const [p, t] of files) if (p.startsWith('data/graph/') || p.startsWith('data/refs/')) rel.set(p.slice(5), t);
  return readDataset(rel, schema);
};

beforeAll(async () => {
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, level).mockImplementation((...a: unknown[]) => void logs.push(a.map(String).join(' ')));
  dir = mkdtempSync(join(tmpdir(), 'qd-admin-'));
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
  const fetchVia = async (input: RequestInfo | URL, init?: RequestInit) => {
    origins.add(new URL(input instanceof Request ? input.url : String(input)).origin);
    return (await gh.handle(input, init)) ?? fetch(input, init);
  };
  handle = createAgentHandler({ ...env, endpoint: ENDPOINT, fetch: fetchVia });
  const { githubToken: _t, ...noToken } = env;
  void _t;
  handleNoToken = createAgentHandler({ ...noToken, endpoint: ENDPOINT, fetch: fetchVia });
});

afterAll(async () => {
  vi.restoreAllMocks();
  await site?.close();
  await sb?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

let adminKey = '';
let web: AdminClient;
/** 第一次发布的提交（版本和撤销用）。 */
let published1 = '';

describe('管理员钥匙', () => {
  it('网站上生成：钥匙 qa_ 开头、256 位；库里只有散列和加密的会话；列得出来', async () => {
    const { api, client } = await adminOnSite();
    web = client;
    const dump = await api.separateSession!(ADMIN_EMAIL, ADMIN_PASSWORD);
    adminKey = await client.createKey('测试用', dump);
    expect(adminKey).toMatch(/^qa_[A-Za-z0-9_-]{43}$/);
    expect(sb.adminKeys).toHaveLength(1);
    const row = sb.adminKeys[0]!;
    expect(row.key_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.session_box.startsWith('v1.')).toBe(true);
    // 库里只有散列和密文：钥匙、会话里的两个令牌都找不到原文；带钥匙才解得开，解开来正好是那份会话
    const sess = JSON.parse(JSON.parse(dump)['qidian.auth'] as string) as { access_token: string; refresh_token: string };
    expect(sess.access_token).toMatch(/^eyJ/);
    expect(sess.refresh_token).toMatch(/\S{8,}/);
    for (const secret of [adminKey, sess.access_token, sess.refresh_token]) expect(JSON.stringify(sb.adminKeys)).not.toContain(secret);
    expect(await unseal(adminKey, row.session_box)).toBe(dump);
    expect(await unseal(`${adminKey}x`, row.session_box)).toBeNull(); // 真的加密过：钥匙不对就解不开（光做 base64 的话这条会挂）
    // 加密的会话里是另登录的那一份（和网站上这次登录的令牌不同）
    const siteToken = await api.accessToken();
    expect(siteToken).toMatch(/^eyJ/);
    expect(sess.access_token).not.toBe(siteToken);
    const keys = await client.keys();
    expect(keys).toEqual([expect.objectContaining({ id: 1, label: '测试用', last_used_at: null, revoked_at: null })]);
    // 密码不对：生成不了
    await expect(api.separateSession!(ADMIN_EMAIL, 'wrong')).rejects.toThrow('邮箱或密码不对');
  });

  it('带管理员钥匙才看得到改图的工具：MCP 和 /tools 都是；访客钥匙、只读网址看不到也调不了', async () => {
    const names = async (key: string | null) => (await (await mcp(key)).listTools()).tools.map((t) => t.name);
    const asAdmin = await names(adminKey);
    for (const t of ['get_draft', 'draft_set_node_fields', 'draft_add_node', 'draft_delete_node', 'draft_merge_node', 'draft_add_edge', 'draft_set_edge_fields', 'draft_delete_edge', 'draft_set_note', 'draft_mark_responded', 'draft_undo', 'draft_discard']) expect(asAdmin).toContain(t);
    expect(asAdmin.some((n) => /publish/.test(n))).toBe(false);
    const visitor = makeKey((b) => crypto.getRandomValues(b));
    for (const k of [visitor, null]) {
      const list = await names(k);
      expect(list).toHaveLength(22);
      expect(list.some((n) => n.startsWith('draft_') || n === 'get_draft')).toBe(false);
    }
    const tools = async (key: string | null) => (await send('/tools', key ? { headers: { authorization: `Bearer ${key}` } } : {})).json.tools.map((t: { name: string }) => t.name);
    expect(await tools(adminKey)).toContain('draft_merge_node');
    expect(await tools(visitor)).not.toContain('draft_merge_node');
    expect(await tools(null)).not.toContain('get_draft');
    const r = await call('get_draft', visitor);
    expect(r.status).toBe(403);
    expect(r.json.error).toContain('管理员钥匙');
    // 说明页：管理员钥匙多一段
    const g = await send('', { headers: { authorization: `Bearer ${adminKey}` } });
    expect(g.text).toContain('你用的是管理员钥匙');
    expect(g.text).toContain('以管理员本人的身份写评论');
    // 按钥匙种类写：不再说「以游客身份」「只提议，不改图」
    expect(g.text).not.toContain('以游客身份');
    expect(g.text).not.toContain('只提议，不改图');
    expect(g.text).not.toContain(adminKey);
    // 最后使用时间记上了
    expect(sb.adminKeys[0]!.last_used_at).not.toBeNull();
  });

  it('经管理员钥匙写的评论算管理员本人的（by_admin），不新建游客身份', async () => {
    const signups = sb.counts().signups;
    const r = await call('add_comment', adminKey, { target_kind: 'node', target_id: 'N3', type: '质疑', body: '管理员经 AI 助手写的一条评论。' });
    expect(r.status, r.text).toBe(200);
    const row = sb.rows.at(-1)!;
    expect(row.author_id).toBe(ADMIN_ID);
    expect(row.by_admin).toBe(true);
    expect(row.source).toBe('agent');
    expect(sb.counts().signups).toBe(signups);
    const who = await call('whoami', adminKey);
    expect(who.json.access ?? JSON.stringify(who.json)).toContain('管理员钥匙');
    expect(who.json.identity).toEqual({ display: '管理员', kind: '管理员' });
    expect(who.json.quota.limits).toContain('管理员不受限频');
  });
});

describe('草稿：改图的工具', () => {
  it('改字段（按显示名）、新加节点、新加连线（用临时编号）、合并节点；每一步回校验', async () => {
    const a = await call('draft_set_node_fields', adminKey, { id: 'N1', fields: { 名字: '富国普遍建成分享渠道', 注意: '管理员改的' } });
    expect(a.status).toBe(200);
    expect(a.json.step).toBe(1);
    expect(a.json.next).toContain('网站管理页审阅发布');
    const b = await call('draft_add_node', adminKey, {
      fields: { 名字: '新的门槛', 达成标准: '新的达成标准', 类别: '规则', 范围: '全球', 现状: '尚无迹象', 粗略年份: 2045, 主方向: 'A01', 所属组: '1 经济与分配', 节点类型: '门槛' },
    });
    expect(b.status).toBe(200);
    expect(b.json.temp_id).toBe('+N1');
    // 现有最大的号是 N20（墓碑里），新节点暂定 N21
    expect(b.json.provisional_id).toBe('N21');
    const c = await call('draft_add_edge', adminKey, { from: 'N3', relation: '促进', to: '+N1', reason: 'N3 让新的门槛更可能', fields: { 依据种类: '无依据' } });
    expect(c.status).toBe(200);
    expect(c.json.temp_id).toBe('+E1');
    const d = await call('draft_merge_node', adminKey, { id: 'N4', into: 'N2', reason: '两个台阶说的是同一件事' });
    expect(d.status).toBe(200);
    expect(d.json.step).toBe(4);
    expect(sb.drafts).toHaveLength(1);
    expect(sb.drafts[0]!.base_commit).toBe(gh.head());
  });

  it('字段名、值不对：明说并列出能用的；改不存在的节点：明说；什么也没存', async () => {
    const before = sb.drafts[0]!.rev;
    const e1 = await call('draft_set_node_fields', adminKey, { id: 'N1', fields: { 颜色: '红' } });
    expect(e1.status).toBe(400);
    expect(e1.json.error).toContain('没有「颜色」');
    expect(e1.json.error).toContain('达成标准');
    const e2 = await call('draft_set_node_fields', adminKey, { id: 'N1', fields: { 现状: '快了' } });
    expect(e2.json.error).toContain('已达成');
    const e3 = await call('draft_set_node_fields', adminKey, { id: 'N99', fields: { 名字: 'x' } });
    expect(e3.status).toBe(404);
    const e4 = await call('draft_add_node', adminKey, { fields: { 名字: '缺东西的' } });
    expect(e4.json.error).toContain('必填');
    const e5 = await call('draft_merge_node', adminKey, { id: 'N4', into: 'N2', reason: '再并一次' });
    expect(e5.status).toBe(404);
    expect(sb.drafts[0]!.rev).toBe(before);
  });

  it('看草稿：每一步的说明、按记录的改动、暂定编号、没有新错误、能发布', async () => {
    const r = await call('get_draft', adminKey, { detail: 'full' });
    expect(r.status).toBe(200);
    const v = r.json;
    expect(v.ops.map((o: { text: string }) => o.text)).toEqual([
      expect.stringContaining('改节点 N1'),
      expect.stringContaining('新加节点 +N1（暂定编号 N21）'),
      expect.stringContaining('新加连线 +E1'),
      expect.stringContaining('把节点 N4 并进 N2'),
    ]);
    expect(v.summary.nodes).toEqual({ added: 1, removed: 1, modified: 1 });
    expect(v.nodes.find((n: { id: string }) => n.id === 'N4')).toMatchObject({ state: 'merged', mergedInto: 'N2', reason: '两个台阶说的是同一件事' });
    expect(v.validation.errors).toEqual([]);
    expect(v.publishable).toBe(true);
    const s = await call('get_draft', adminKey);
    expect(s.json.records.nodes).toContain('added N21（+N1） 新的门槛');
  });

  it('网站上审阅：同一份审阅，外加局部图（按新加、删除、修改上色）和发布配好了没有', async () => {
    const r = await web.review();
    expect(r.draft?.rev).toBe(sb.drafts[0]!.rev);
    expect(r.publish.configured).toBe(true);
    const states = Object.fromEntries(r.graph.nodes.map((n) => [n.id, n.state]));
    expect(states).toMatchObject({ N1: 'modified', N21: 'added', N4: 'merged' });
    expect(r.graph.edges.some((e) => e.state === 'added' && e.from === 'N3' && e.to === 'N21')).toBe(true);
    // 和版本差异页同样的上下文（网站用同一个部件画）：新加的节点、新加的线只在改后，合并掉的节点在，邻居也在。
    const ctx = r.graph.context!;
    expect(Object.keys(ctx.nodes)).toEqual(expect.arrayContaining(['N1', 'N21', 'N4', 'N3']));
    expect(ctx.edges.find((e) => e[1] === 'N3' && e[3] === 'N21')![4]).toBe(2);
  });
});

describe('发布', () => {
  it('草稿有校验错误：网站上审阅说不能发布，点了也被拒，什么也没推', async () => {
    const head = gh.head();
    const bad = await call('draft_add_edge', adminKey, { from: 'N1', relation: '促进', to: 'N1', reason: '自己连自己' });
    expect(bad.status).toBe(200);
    expect(bad.json.check.publishable).toBe(false);
    expect(bad.json.check.errors.join()).toContain('起点终点都是 N1');
    const r = await web.review();
    expect(r.publishable).toBe(false);
    const e = await web.publish(r.draft!.rev).catch((x: unknown) => x as AdminError);
    expect(e).toBeInstanceOf(AdminError);
    expect((e as AdminError).code).toBe('invalid');
    expect(gh.head()).toBe(head);
    // 撤掉这一步（网站上）
    await web.undo(r.draft!.rev);
    expect((await web.review()).publishable).toBe(true);
  });

  it('发布：只提交变了的文件，按规范写法；新节点拿到正式编号；合并的墓碑；英文提交说明；草稿标成已发布', async () => {
    await call('draft_set_note', adminKey, { note: '整理收入分配一组：合并重复的台阶，补一个新门槛。' });
    const before = gh.files();
    const r = await web.review();
    const out = await web.publish(r.draft!.rev).catch((e: AdminError) => {
      throw new Error(`${e.message} ${e.messages.join('；')}`);
    });
    expect(out.published).toBe(true);
    published1 = out.commit;
    expect(out.ids).toEqual({ '+N1': 'N21', '+E1': 'E6' });
    expect(gh.head()).toBe(out.commit);
    expect(gh.parents()).toEqual([r.draft!.base_commit]);
    const msg = gh.message();
    expect(msg.split('\n')[0]).toBe('Update graph: 1 node changed, 1 added, 1 removed, 1 edge added, 2 removed, 1 ending changed');
    expect(msg).toContain('整理收入分配一组');
    expect(msg).toMatch(/draft #1/);
    // 只建了变了的文件的 blob：01 组的节点和连线、终局、墓碑；能源组（08）的文件和 meta 没动
    const blobs = gh.requests.filter((q) => q.method === 'POST' && q.path === 'blobs');
    expect(out.files.sort()).toEqual(['data/graph/edges/01.jsonl', 'data/graph/endings.jsonl', 'data/graph/nodes/01.jsonl', 'data/graph/tombstones.jsonl']);
    expect(blobs).toHaveLength(4);
    const after = gh.files();
    for (const p of ['data/graph/nodes/08.jsonl', 'data/graph/edges/08.jsonl', 'data/graph/meta.json', 'schema/fields.json']) expect(after.get(p)).toBe(before.get(p));
    // 规范写法：读回来再写，逐字节相同
    const ds = datasetOf(after);
    for (const [p, t] of writeDataset(ds, schema, { parts: ['graph'] })) expect(after.get(`data/${p}`)).toBe(t);
    expect(ds.nodes.find((n) => n.id === 'N21')).toMatchObject({ name: '新的门槛', year: 2045 });
    expect(ds.nodes.find((n) => n.id === 'N1')).toMatchObject({ name: '富国普遍建成分享渠道', note: '管理员改的' });
    expect(ds.nodes.some((n) => n.id === 'N4')).toBe(false);
    expect(ds.edges.find((e) => e.id === 'E6')).toMatchObject({ from: 'N3', to: 'N21', relation: '促进' });
    expect(ds.endings[0]!.nodes).toEqual(['N2', 'N3']);
    const tombs = ds.tombstones.slice(1);
    expect(tombs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: '节点', id: 'N4', action: '合并', merged_into: 'N2', change_log: '两个台阶说的是同一件事' }),
        expect.objectContaining({ kind: '连线', id: 'E3', action: '合并', merged_into: 'E1' }),
        expect.objectContaining({ kind: '连线', id: 'E4', action: '合并', merged_into: 'E2' }),
      ]),
    );
    expect(sb.drafts[0]).toMatchObject({ status: 'published', published_commit: out.commit });
    // 令牌只在请求头里
    expect(gh.requests.every((q) => q.auth === `Bearer ${GH_TOKEN}`)).toBe(true);
  });

  it('同一个字段两边都改了：停下来报冲突，不推', async () => {
    // 新开一份草稿：改 N3 的名字；然后「别人」在 main 上也改了 N3 的名字
    expect((await call('draft_set_node_fields', adminKey, { id: 'N3', fields: { 名字: '草稿里的名字' } })).status).toBe(200);
    const files = gh.files();
    const ds = datasetOf(files);
    ds.nodes.find((n) => n.id === 'N3')!.name = '别人改的名字';
    const next = new Map(files);
    for (const [p, t] of writeDataset(ds, schema, { parts: ['graph'] })) next.set(`data/${p}`, t);
    const theirs = gh.push(next, 'Someone else changed N3');
    const r = await web.review();
    const e = (await web.publish(r.draft!.rev).catch((x: unknown) => x)) as AdminError;
    expect(e.code).toBe('conflict');
    expect(e.messages.join()).toContain('「名字」两边都改了');
    expect(e.messages.join()).toContain('别人改的名字');
    expect(gh.head()).toBe(theirs);
    await web.discard(r.draft!.rev);
    expect(sb.drafts.at(-1)).toMatchObject({ status: 'discarded' });
  });

  it('main 在草稿开始以后变了、但不是同一个字段：按编号重放上去照样发布，父提交是 main 现在的样子', async () => {
    expect((await call('draft_set_node_fields', adminKey, { id: 'N10', fields: { 注意: '能源组的注意' } })).status).toBe(200);
    const files = gh.files();
    const ds = datasetOf(files);
    ds.nodes.find((n) => n.id === 'N2')!.note = '别人加的注意';
    const next = new Map(files);
    for (const [p, t] of writeDataset(ds, schema, { parts: ['graph'] })) next.set(`data/${p}`, t);
    const theirs = gh.push(next, 'Someone else noted N2');
    const r = await web.review();
    const out = await web.publish(r.draft!.rev);
    expect(gh.parents(out.commit)).toEqual([theirs]);
    expect(out.files).toEqual(['data/graph/nodes/08.jsonl']);
    const now = datasetOf(gh.files());
    expect(now.nodes.find((n) => n.id === 'N2')!.note).toBe('别人加的注意');
    expect(now.nodes.find((n) => n.id === 'N10')!.note).toBe('能源组的注意');
    expect(gh.message(out.commit).split('\n')[0]).toBe('Update graph: 1 node changed');
  });

  it('没配 GitHub 令牌：审阅照常，发布说「发布还没配置」', async () => {
    const { client } = await adminOnSite(() => handleNoToken);
    expect((await call('draft_set_note', adminKey, { note: '只写个说明' })).status).toBe(200);
    const r = await client.review();
    expect(r.publish).toEqual({ configured: false, message: expect.stringContaining('发布还没配置') });
    const e = (await client.publish(r.draft!.rev).catch((x: unknown) => x)) as AdminError;
    expect(e.status).toBe(503);
    expect(e.message).toContain('发布还没配置');
    await client.discard(r.draft!.rev);
  });

  it('管理地址要网站管理员登录的令牌：不带、带钥匙、带游客的令牌都被拒', async () => {
    expect((await send('/admin/draft')).status).toBe(401);
    expect((await send('/admin/draft', { headers: { authorization: `Bearer ${adminKey}` } })).status).toBe(401);
    // 游客的令牌：数据库函数里 is_admin() 不过
    const guest = createSupabaseApi(sb.url.replace(/\/$/, ''), PUBLISHABLE, { fetch: (i, init) => fetch(i, init), storage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }, noRealtime: true });
    void guest;
    const g = await send('/admin/draft', { headers: { authorization: 'Bearer eyJub3QiOiJhZG1pbiJ9.eyJndWVzdCI6MX0.sig' } });
    expect(g.status).toBe(403);
  });
});

describe('版本和撤销', () => {
  it('版本列表和每个版本的 diff：新的在前；第一次导入只列不算 diff；计数、动过的节点、名字都对', () => {
    const v = buildVersions(gh.gitReader(), schema);
    expect(v.index.versions.map((x) => x.title)).toEqual(['Update graph: 1 node changed', 'Someone else noted N2', 'Someone else changed N3', 'Update graph: 1 node changed, 1 added, 1 removed, 1 edge added, 2 removed, 1 ending changed', 'initial import']);
    expect(v.index.versions.at(-1)).toMatchObject({ initial: true, nodes: [] });
    expect(v.diffs).toHaveLength(4);
    const p1 = v.index.versions.find((x) => x.commit === published1)!;
    expect(p1.counts).toEqual({ nodes: { added: 1, removed: 1, modified: 1 }, edges: { added: 1, removed: 2, modified: 0 }, endings: { added: 0, removed: 0, modified: 1 }, tombstones: 3 });
    expect(p1.nodes.sort()).toEqual(['N1', 'N21', 'N4']);
    expect(p1.body).toContain('整理收入分配一组');
    const d1 = v.diffs.find((x) => x.commit === published1)!;
    expect(d1.nodes.added.map((r) => r.id)).toEqual(['N21']);
    expect(d1.nodes.modified[0]).toMatchObject({ id: 'N1', changes: expect.arrayContaining([expect.objectContaining({ field: 'name', before: '富国建成分享渠道', after: '富国普遍建成分享渠道' })]) });
    expect(d1.names).toMatchObject({ N21: '新的门槛', N4: '全民基本收入试点铺开' });
    // 放到网站上（构建时写的就是这两样）
    mkdirSync(join(dir, 'data', 'versions'), { recursive: true });
    writeFileSync(join(dir, 'data', 'versions', 'index.json'), JSON.stringify(v.index));
    for (const d of v.diffs) writeFileSync(join(dir, 'data', 'versions', `${d.commit}.json`), JSON.stringify(d));
  });

  it('撤销一个版本：生成反向的草稿，照常审阅、发布；图回到那个版本之前的样子，后来别人的改动留着，墓碑只追加', async () => {
    const before = datasetOf(gh.filesAt(gh.parents(published1)[0]!));
    const r0 = await web.revert(published1);
    expect(r0.steps).toBeGreaterThan(0);
    const r = await web.review();
    expect(r.draft?.note).toBe(`撤销版本 ${published1.slice(0, 7)}`);
    expect(r.conflicts).toEqual([]);
    expect(r.publishable).toBe(true);
    // 已经有进行中的草稿：不能再撤销别的版本
    const again = (await web.revert(published1).catch((x: unknown) => x)) as AdminError;
    expect(again.status).toBe(409);
    const out = await web.publish(r.draft!.rev);
    const now = datasetOf(gh.files());
    const d = diffGraphs(before, now, schema);
    expect(d.nodes.added).toEqual([]);
    expect(d.nodes.removed).toEqual([]);
    expect(d.nodes.modified.map((m) => m.id).sort()).toEqual(['N10', 'N2', 'N3']);
    expect(d.edges).toMatchObject({ added: [], removed: [], modified: [] });
    expect(d.endings).toMatchObject({ added: [], removed: [], modified: [] });
    expect(d.tombstones.removed).toEqual([]);
    expect(d.tombstones.added.map((t) => t.id).sort()).toEqual(['E3', 'E4', 'E6', 'N21', 'N4']);
    expect(gh.message(out.commit).split('\n')[0]).toMatch(/^Update graph: /);
  });
});

describe('钥匙失效', () => {
  it('主人被移出管理员：立刻没有改图的工具（当作没带钥匙）；放回来又有', async () => {
    sb.admins.delete(ADMIN_ID);
    const t = (await send('/tools', { headers: { authorization: `Bearer ${adminKey}` } })).json.tools.map((x: { name: string }) => x.name);
    expect(t).not.toContain('get_draft');
    const r = await call('get_draft', adminKey);
    expect(r.status).toBe(403);
    // 写的工具：当作没带钥匙
    const w = await call('react', adminKey, { target_kind: 'node', target_id: 'N3', value: 'agree' });
    expect(w.status).toBe(401);
    sb.admins.add(ADMIN_ID);
    expect((await call('get_draft', adminKey)).status).toBe(200);
  });

  it('作废钥匙：立刻没有改图的工具；钥匙列表里标着作废', async () => {
    await web.revokeKey(1);
    const names = (await (await mcp(adminKey)).listTools()).tools.map((x) => x.name);
    expect(names).toHaveLength(22);
    expect((await call('draft_undo', adminKey)).status).toBe(403);
    expect((await web.keys())[0]!.revoked_at).not.toBeNull();
  });
});

describe('什么都没泄露', () => {
  it('日志和返回里没有钥匙、GitHub 令牌、服务端密钥；只连了网站、评论服务和 GitHub', () => {
    const all = [...logs, ...bodies].join('\n');
    expect(all).not.toContain(adminKey);
    expect(all).not.toContain(GH_TOKEN);
    expect(all).not.toContain(SECRET_KEY);
    expect([...origins].sort()).toEqual([new URL(sb.url).origin, new URL(site.url).origin, 'https://api.github.com'].sort());
  });
});
