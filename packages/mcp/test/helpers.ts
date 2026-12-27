/**
 * MCP 测试用的两样本机服务（都只在 127.0.0.1 上、用完就关）：
 * - 静态网站：放一份小的测试数据（和网页测试同一张小图，经同一个打包函数编出来），带 ETag，能回 304；
 * - 假的评论后端：照 Supabase 的接口（匿名登录、评论表、表态函数、汇总、计数）回话，把收到的每个请求记下来，方便检查发出去的是什么。
 */
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { emptyDataset, loadSchema, writeDataset } from '@cyberpunk2048data/graph-core';
import type { AddressInfo } from 'node:net';
import { shardFileName } from '@cyberpunk2048data/web/lib/shard.ts';
import { SITE_FORMAT, type SiteFile } from '@cyberpunk2048data/web/lib/site.ts';
import { fixtureBundle, NODES } from '../../web/test/fixtures.ts';

export const HASH = 'fixturehash1';

export const TOMBS = [
  { kind: '节点', id: 'N90', content: '旧的台阶', action: '合并', merged_into: 'N3', change_log: '和 N3 是同一步' },
  { kind: '节点', id: 'N92', content: '删掉的节点', action: '删除', change_log: '审阅：现状已达成，删除' },
];

/** 把测试数据写成网站的 data/ 目录（和 build-data.ts 写的同样几种文件），外加 site.json。 */
export function writeSite(dir: string, comments: SiteFile['comments']): void {
  // 加一个名字里有「机器人」的节点，搜索时用。
  const out = fixtureBundle({ nodes: [...NODES, { ...NODES[11]!, id: 'N13', name: '家用机器人进入普通家庭', year: 2038, direction: 'D2' }], tombstones: TOMBS });
  out.index.hash = HASH;
  out.search.hash = HASH;
  out.history.hash = HASH;
  mkdirSync(join(dir, 'data', 'detail'), { recursive: true });
  writeFileSync(join(dir, 'data', 'index.json'), JSON.stringify(out.index));
  writeFileSync(join(dir, 'data', 'search.json'), JSON.stringify(out.search));
  out.details.forEach((d, i) => writeFileSync(join(dir, 'data', shardFileName(i)), JSON.stringify(d)));
  writeFileSync(join(dir, 'data', 'history.json'), JSON.stringify(out.history));
  const site: SiteFile = { format: SITE_FORMAT, comments, data: { commit: '', date: '', label: '本地', hash: HASH }, mcp: null, agent: null };
  writeFileSync(join(dir, 'data', 'site.json'), JSON.stringify(site));
}

export interface Seen {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: IncomingMessage['headers'];
  body: unknown;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

function listen(handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>, port = 0): Promise<{ server: Server; url: string }> {
  const server = createServer((req, res) => {
    Promise.resolve(handler(req, res)).catch((e) => {
      res.statusCode = 500;
      res.end(String(e));
    });
  });
  return new Promise((ok) => server.listen(port, '127.0.0.1', () => ok({ server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/` })));
}

/** 静态网站：按路径读目录里的文件，带 ETag。 */
export async function startStatic(dir: string, read: (path: string) => Buffer | null, port = 0) {
  const seen: Seen[] = [];
  const { server, url } = await listen(async (req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    seen.push({ method: req.method ?? 'GET', path: u.pathname, query: u.searchParams, headers: req.headers, body: undefined });
    const buf = read(join(dir, decodeURIComponent(u.pathname)));
    if (!buf) {
      res.writeHead(404).end('not found');
      return;
    }
    const etag = `"${buf.length.toString(16)}-${[...buf.subarray(0, 64)].reduce((a, b) => (a * 31 + b) >>> 0, 7).toString(16)}"`;
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, { etag }).end();
      return;
    }
    const ext = /\.[a-z0-9]+$/i.exec(u.pathname.endsWith('/') ? 'index.html' : u.pathname)?.[0] ?? '';
    const TYPES: Record<string, string> = { '.json': 'application/json', '.tgz': 'application/gzip', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
    const type = TYPES[ext] ?? 'application/octet-stream';
    res.writeHead(200, { 'content-type': type, etag }).end(buf);
  }, port);
  return { url, seen, close: () => new Promise<void>((ok) => server.close(() => ok())) };
}

export const ACCESS_TOKEN = 'header.payload.secret-access-token';
export const REFRESH_TOKEN = 'secret-refresh-token';
export const GUEST = '3f2a9c1e-0000-4000-8000-00000000beef';
/** 假后端里的管理员账号（邮箱密码登录）。 */
export const ADMIN_ID = 'a0000000-0000-4000-8000-0000000000ad';
export const ADMIN_EMAIL = 'admin@example.com';
export const ADMIN_PASSWORD = 'correct horse battery staple';

type Row = Record<string, unknown>;

/** 远程接入点的服务端密钥（假的；只在测试里）。 */
export const SECRET_KEY = 'sb_secret_fake_for_tests_only';

/**
 * 假的评论后端：只实现接入工具和网页读评论用得到的那几个接口（带 CORS，本机浏览器里的网页也能连）。
 * 每次匿名登录发一个新游客（第一个是 GUEST，令牌是 ACCESS_TOKEN、REFRESH_TOKEN）；能续期；
 * 还有远程接入点用的「钥匙 ↔ 身份」账本和新建身份的限频（照第四份迁移的语义，数在内存里）。
 */
export async function startFakeSupabase(port = 0) {
  const seen: Seen[] = [];
  const rows: Row[] = [];
  let n = 0;
  const opts = {
    sessionSeconds: 3600,
    paused: false,
    limits: { perIpHour: 5, perIpDay: 20, globalDay: 300 },
    /** 第六份迁移执行了没有（没执行：新函数 404、新栏写不进）。 */
    migration6: true,
    /** 第八份迁移的次数限制开关；undefined 是还没执行，没有这一栏。 */
    rateLimited: undefined as boolean | undefined,
    /** 接下来几次记下回应（PATCH 带 resolved_commit）要失败（模拟回应失败、要补做）。 */
    failResolve: 0,
  };
  /** 第六份迁移：每个身份在评论服务里记下的「看过」时间。 */
  const seenAt = new Map<string, string>();
  /** 令牌 → 游客编号。 */
  const users = new Map<string, string>();
  const refreshes = new Map<string, string>();
  let signups = 0;
  let refreshCount = 0;
  /** 管理员账号的登录：每次登录一份新会话（令牌长得像 JWT，管理地址要认）。 */
  let adminLogins = 0;
  const session = (userId: string, k: number) => {
    const admin = userId === ADMIN_ID;
    const access = admin ? `eyJhbGciOiJub25lIn0.eyJhZG1pbiI6${k}.sig-admin-${k}` : k === 0 ? ACCESS_TOKEN : `${ACCESS_TOKEN}-${k}`;
    const refresh = admin ? `admin-refresh-${k}` : k === 0 ? REFRESH_TOKEN : `${REFRESH_TOKEN}-${k}`;
    users.set(access, userId);
    refreshes.set(refresh, userId);
    return {
      access_token: access,
      refresh_token: refresh,
      expires_in: opts.sessionSeconds,
      expires_at: Math.floor(Date.now() / 1000) + opts.sessionSeconds,
      token_type: 'bearer',
      user: { id: userId, aud: 'authenticated', role: 'authenticated', is_anonymous: !admin, email: admin ? ADMIN_EMAIL : '', app_metadata: {}, user_metadata: {}, created_at: '2026-12-15T00:00:00Z' },
    };
  };
  /** 谁是管理员（public.admins）。 */
  const admins = new Set<string>([ADMIN_ID]);
  /** 管理员钥匙（app_private.admin_keys）和草稿（public.graph_drafts），照第五份迁移的语义。 */
  const adminKeys: { id: number; key_hash: string; user_id: string; label: string; session_box: string; created_at: string; last_used_at: string | null; revoked_at: string | null }[] = [];
  const drafts: Row[] = [];
  /** 审核标记和抽查意见（第七份迁移）；marks 由测试直接放。migration7 关掉就当还没执行。 */
  const review = { migration7: true, marks: [] as Row[], hints: [] as Row[] };
  let draftSeq = 0;
  const keyOwner = (hash: string) => {
    const k = adminKeys.find((x) => x.key_hash === hash && !x.revoked_at);
    return k && admins.has(k.user_id) ? k : null;
  };
  const openDraft = () => drafts.find((d) => d.status === 'open') ?? null;
  const raise = (res: ServerResponse, msg: string, code = 'P0001') => json(res, code === '42501' ? 403 : 400, { code, message: msg });
  function draftSave(res: ServerResponse, user: string, b: Record<string, unknown>) {
    const cur = openDraft();
    const now = new Date().toISOString();
    if (b.p_expected_rev === null || b.p_expected_rev === undefined) {
      if (cur) return raise(res, `draft_conflict: 已经有一份进行中的草稿（版本 ${String(cur.rev)}），请重新读一遍再改。`);
      const d: Row = { id: ++draftSeq, status: 'open', base_commit: b.p_base_commit ?? '', ops: b.p_ops ?? [], note: b.p_note ?? '', responds_to: b.p_responds_to ?? [], responses: {}, rev: 1, created_by: user, created_at: now, updated_at: now, closed_at: null, published_commit: null };
      drafts.push(d);
      return json(res, 200, d);
    }
    if (!cur) return raise(res, 'draft_conflict: 进行中的草稿已经不在了（可能刚被发布或丢弃）。');
    if (cur.rev !== b.p_expected_rev) return raise(res, `draft_conflict: 草稿刚被别处改过（版本 ${String(cur.rev)} ，你手上的是 ${String(b.p_expected_rev)}），请重新读一遍再改。`);
    Object.assign(cur, { base_commit: b.p_base_commit ?? cur.base_commit, ops: b.p_ops, note: b.p_note ?? '', responds_to: b.p_responds_to ?? [], rev: Number(cur.rev) + 1, updated_at: now });
    return json(res, 200, cur);
  }
  function draftClose(res: ServerResponse, status: string, rev: unknown, commit: unknown) {
    const cur = openDraft();
    if (!cur) return raise(res, 'draft_conflict: 没有进行中的草稿。');
    if (cur.rev !== rev) return raise(res, `draft_conflict: 草稿刚被别处改过（版本 ${String(cur.rev)} ，你手上的是 ${String(rev)}），请重新读一遍。`);
    Object.assign(cur, { status, rev: Number(cur.rev) + 1, closed_at: new Date().toISOString(), published_commit: status === 'published' ? commit : null });
    return json(res, 200, cur);
  }
  const userOf = (headers: IncomingMessage['headers']) => users.get(String(headers.authorization ?? '').replace(/^Bearer /, '')) ?? GUEST;
  /** 账本：钥匙散列 → { 游客, 会话密文 }；新建身份的记录：[IP, 时间]。 */
  const identities = new Map<string, { user_id: string; session_box: string }>();
  const claims: { ip: string; at: number }[] = [];
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, PATCH, HEAD, OPTIONS', 'access-control-expose-headers': 'content-range' };
  const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', ...cors, ...headers }).end(body === null ? '' : JSON.stringify(body));
  };
  const matches = (r: Row, q: URLSearchParams) => {
    for (const [k, v] of q) {
      if (['select', 'order', 'offset', 'limit'].includes(k)) continue;
      const [op, ...rest] = v.split('.');
      const val = rest.join('.');
      if (op === 'eq' && String(r[k]) !== val) return false;
      if (op === 'gte' && String(r[k]) < val) return false;
      if (op === 'in' && !val.replace(/^\(|\)$/g, '').split(',').map((x) => x.replace(/^"|"$/g, '')).includes(String(r[k]))) return false;
    }
    return true;
  };
  const { server, url } = await listen(async (req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    const raw = await readBody(req);
    const body = raw ? (JSON.parse(raw) as unknown) : undefined;
    seen.push({ method: req.method ?? 'GET', path: u.pathname, query: u.searchParams, headers: req.headers, body });
    const p = u.pathname;
    if (req.method === 'OPTIONS') return json(res, 204, null);
    if (p === '/auth/v1/signup' && req.method === 'POST') {
      const k = signups++;
      const id = k === 0 ? GUEST : `3f2a9c1e-0000-4000-8000-${String(k).padStart(12, '0')}`;
      return json(res, 200, session(id, k));
    }
    if (p === '/auth/v1/token' && u.searchParams.get('grant_type') === 'password') {
      const b = (body ?? {}) as Row;
      if (b.email !== ADMIN_EMAIL || b.password !== ADMIN_PASSWORD) return json(res, 400, { code: 'invalid_credentials', message: 'Invalid login credentials' });
      return json(res, 200, session(ADMIN_ID, ++adminLogins));
    }
    if (p === '/rest/v1/admins' && req.method === 'GET') {
      const id = (u.searchParams.get('user_id') ?? '').replace(/^eq\./, '');
      return json(res, 200, admins.has(id) ? [{ user_id: id }] : []);
    }
    if (p === '/auth/v1/token' && u.searchParams.get('grant_type') === 'refresh_token') {
      const id = refreshes.get(String((body as Row | undefined)?.refresh_token ?? ''));
      if (!id) return json(res, 400, { code: 'refresh_token_not_found', message: 'Invalid Refresh Token' });
      refreshCount++;
      return json(res, 200, session(id, 1000 + refreshCount));
    }
    const secret = req.headers.apikey === SECRET_KEY;
    if (p.startsWith('/rest/v1/rpc/agent_')) {
      if (!secret) return json(res, 401, { code: '42501', message: 'permission denied' });
      const b = (body ?? {}) as Record<string, string>;
      if (p === '/rest/v1/rpc/agent_identity_get') {
        const r = identities.get(b.p_key_hash ?? '');
        return json(res, 200, r ? [r] : []);
      }
      if (p === '/rest/v1/rpc/agent_signup_claim') {
        const now = Date.now();
        const day = claims.filter((c) => c.at > now - 86_400_000);
        const ip = (b.p_ip ?? '').trim();
        if (day.length >= opts.limits.globalDay) return json(res, 200, 'global_day');
        if (day.filter((c) => c.ip === ip).length >= opts.limits.perIpDay) return json(res, 200, 'ip_day');
        if (day.filter((c) => c.ip === ip && c.at > now - 3_600_000).length >= opts.limits.perIpHour) return json(res, 200, 'ip_hour');
        claims.push({ ip, at: now });
        return json(res, 200, 'ok');
      }
      if (p === '/rest/v1/rpc/agent_identity_put') {
        const cur = identities.get(b.p_key_hash!);
        if (!cur) {
          identities.set(b.p_key_hash!, { user_id: b.p_user_id!, session_box: b.p_session_box! });
          return json(res, 200, [{ user_id: b.p_user_id, session_box: b.p_session_box, created: true }]);
        }
        if (cur.user_id === b.p_user_id) cur.session_box = b.p_session_box!;
        return json(res, 200, [{ ...cur, created: false }]);
      }
    }
    // ---- 第七份迁移：审核意见（接入点用的三个函数）
    if (p === '/rest/v1/rpc/admin_review_get' || p === '/rest/v1/rpc/admin_review_by_source' || p === '/rest/v1/rpc/admin_review_hints_add') {
      if (!review.migration7) return json(res, 404, { code: 'PGRST202', message: 'Could not find the function' });
      if (!secret) return json(res, 401, { code: '42501', message: 'permission denied for function' });
      const b7 = (body ?? {}) as Record<string, any>;
      const owner = keyOwner(String(b7.p_key_hash ?? ''));
      if (!owner) return raise(res, 'admin_key_invalid: 管理员钥匙无效（作废了，或主人已不是管理员）。', '42501');
      if (p.endsWith('_get')) {
        const fps = new Set(b7.p_fps as string[]);
        return json(res, 200, { me: owner.user_id, marks: review.marks.filter((m) => fps.has(String(m.fingerprint))), hints: review.hints.filter((h) => fps.has(String(h.fingerprint))) });
      }
      if (p.endsWith('_by_source')) {
        const here = (x: Row) => x.source_kind === b7.p_kind && (b7.p_refs as string[]).includes(String(x.source_ref));
        const marks = review.marks.filter((m) => here(m) && (m.verdict !== 'ok' || m.note));
        const hints = review.hints.filter(here);
        return json(res, 200, { me: owner.user_id, marks, hints, marks_total: marks.length, hints_total: hints.length });
      }
      for (const h of b7.p_hints as Row[]) review.hints.push({ id: review.hints.length + 1, issue: '', created_at: new Date().toISOString(), ...h, author: owner.user_id });
      return json(res, 200, (b7.p_hints as Row[]).length);
    }
    // ---- 第五份迁移：管理员钥匙和草稿
    const caller = users.get(String(req.headers.authorization ?? '').replace(/^Bearer /, ''));
    const isAdminCaller = !!caller && admins.has(caller);
    const b5 = (body ?? {}) as Record<string, unknown>;
    if (p.startsWith('/rest/v1/rpc/admin_key_check') || p.startsWith('/rest/v1/rpc/admin_key_put_session') || p.startsWith('/rest/v1/rpc/admin_draft_')) {
      if (!secret) return json(res, 401, { code: '42501', message: 'permission denied for function' });
      const hash = String(b5.p_key_hash ?? '');
      if (p === '/rest/v1/rpc/admin_key_check') {
        const k = keyOwner(hash);
        if (!k) return json(res, 200, []);
        k.last_used_at = new Date().toISOString();
        return json(res, 200, [{ user_id: k.user_id, session_box: k.session_box }]);
      }
      if (p === '/rest/v1/rpc/admin_key_put_session') {
        const k = keyOwner(hash);
        if (!k) return json(res, 200, false);
        k.session_box = String(b5.p_session_box);
        return json(res, 200, true);
      }
      const owner = keyOwner(hash);
      if (!owner) return raise(res, 'admin_key_invalid: 管理员钥匙无效（作废了，或主人已不是管理员）。', '42501');
      if (p === '/rest/v1/rpc/admin_draft_get') return json(res, 200, openDraft());
      if (p === '/rest/v1/rpc/admin_draft_save') return draftSave(res, owner.user_id, b5);
      if (p === '/rest/v1/rpc/admin_draft_discard') return draftClose(res, 'discarded', b5.p_expected_rev, null);
    }
    if (p.startsWith('/rest/v1/rpc/admin_key_') || p.startsWith('/rest/v1/rpc/graph_draft_')) {
      if (!isAdminCaller) return raise(res, 'not_admin: 只有管理员能做这件事。', '42501');
      if (p === '/rest/v1/rpc/admin_key_create') {
        if (adminKeys.filter((k) => k.user_id === caller && !k.revoked_at).length >= 5) return raise(res, 'admin_key_limit: 有效的管理员钥匙最多 5 把，先作废不用的。');
        const id = adminKeys.length + 1;
        adminKeys.push({ id, key_hash: String(b5.p_key_hash), user_id: caller!, label: String(b5.p_label ?? ''), session_box: String(b5.p_session_box), created_at: new Date().toISOString(), last_used_at: null, revoked_at: null });
        return json(res, 200, id);
      }
      if (p === '/rest/v1/rpc/admin_key_list') return json(res, 200, adminKeys.filter((k) => k.user_id === caller).map(({ id, label, created_at, last_used_at, revoked_at }) => ({ id, label, created_at, last_used_at, revoked_at })));
      if (p === '/rest/v1/rpc/admin_key_revoke') {
        const k = adminKeys.find((x) => x.id === b5.p_id && x.user_id === caller && !x.revoked_at);
        if (k) Object.assign(k, { revoked_at: new Date().toISOString(), session_box: 'revoked' });
        return json(res, 200, !!k);
      }
      if (p === '/rest/v1/rpc/graph_draft_current') return json(res, 200, openDraft());
      if (p === '/rest/v1/rpc/graph_draft_save') return draftSave(res, caller!, b5);
      if (p === '/rest/v1/rpc/graph_draft_close') return draftClose(res, String(b5.p_status), b5.p_expected_rev, b5.p_commit);
      if (p === '/rest/v1/rpc/graph_draft_set_responses') {
        if (!opts.migration6) return json(res, 404, { code: 'PGRST202', message: 'Could not find the function' });
        const cur = openDraft();
        if (!cur) return raise(res, 'draft_conflict: 没有进行中的草稿。');
        if (cur.rev !== b5.p_expected_rev) return raise(res, `draft_conflict: 草稿刚被别处改过（版本 ${String(cur.rev)} ，你手上的是 ${String(b5.p_expected_rev)}），请重新读一遍。`);
        const r = b5.p_responses as Record<string, Record<string, unknown>>;
        for (const [k, v] of Object.entries(r ?? {})) {
          if (!/^[0-9a-f-]{36}$/.test(k) || !v || typeof v !== 'object' || Object.keys(v).some((x) => !['status', 'text', 'focus'].includes(x)) || (v.status !== undefined && !['已采纳', '已解决'].includes(String(v.status)))) return raise(res, `回应的设置不对：${k}`, '22023');
        }
        Object.assign(cur, { responses: r ?? {}, rev: Number(cur.rev) + 1, updated_at: new Date().toISOString() });
        return json(res, 200, cur);
      }
      if (p === '/rest/v1/rpc/graph_draft_list') return json(res, 200, [...drafts].reverse().map(({ ops, ...d }) => ({ ...d, op_count: (ops as unknown[]).length })));
    }
    if (p === '/rest/v1/site_settings') return json(res, 200, [{ comments_paused: false, invite_only: false, ...(opts.rateLimited === undefined ? {} : { rate_limited: opts.rateLimited }) }]);
    // ---- 第六份迁移：作者确认、自己的评论、看过的时间
    if (p === '/rest/v1/rpc/comment_ack' || p === '/rest/v1/rpc/my_comments' || p === '/rest/v1/rpc/my_updates_seen' || p === '/rest/v1/rpc/my_updates_mark_seen') {
      if (!opts.migration6) return json(res, 404, { code: 'PGRST202', message: 'Could not find the function' });
      const me = users.get(String(req.headers.authorization ?? '').replace(/^Bearer /, ''));
      if (!me) return json(res, 401, { code: '42501', message: '要先有身份。' });
      const b6 = (body ?? {}) as Record<string, unknown>;
      if (p === '/rest/v1/rpc/comment_ack') {
        const ack = String(b6.p_ack ?? '');
        if (!['confirmed', 'disputed'].includes(ack)) return json(res, 400, { code: 'QD005', message: '只能是「确认没问题」或「还有问题」。' });
        const r = rows.find((x) => x.id === b6.p_id && !x.hidden);
        if (!r) return json(res, 400, { code: 'QD003', message: '找不到这条评论。' });
        if (r.author_id !== me) return json(res, 400, { code: 'QD003', message: '只有评论的作者本人能确认。' });
        if (r.parent_id) return json(res, 400, { code: 'QD005', message: '回复不用确认。' });
        if (r.deleted) return json(res, 400, { code: 'QD003', message: '这条评论已经删除了。' });
        if (!['已采纳', '已解决'].includes(String(r.status))) return json(res, 400, { code: 'QD005', message: '只有「已采纳」或「已解决」的评论才能确认。' });
        if (opts.paused && !admins.has(me)) return json(res, 400, { code: 'QD002', message: '评论现在暂停了，过一阵再来。' });
        const at = new Date(Date.now() + ++n).toISOString();
        Object.assign(r, { author_ack: ack, author_ack_at: at }, ack === 'disputed' ? { status: '待处理', status_at: at } : {});
        return json(res, 200, { id: r.id, status: r.status, author_ack: r.author_ack, author_ack_at: r.author_ack_at });
      }
      if (p === '/rest/v1/rpc/my_updates_seen') return json(res, 200, seenAt.get(me) ?? null);
      if (p === '/rest/v1/rpc/my_updates_mark_seen') {
        const want = b6.p_at ? String(b6.p_at) : new Date().toISOString();
        const at = Date.parse(want) > Date.now() ? new Date().toISOString() : want;
        const cur = seenAt.get(me);
        if (!cur || Date.parse(at) > Date.parse(cur)) seenAt.set(me, at);
        return json(res, 200, seenAt.get(me));
      }
      // my_comments
      const since = b6.p_since ? Date.parse(String(b6.p_since)) : null;
      const out = rows
        .filter((c) => c.author_id === me && !c.parent_id && !c.deleted)
        .map((c) => {
          const replies = rows.filter((r) => r.parent_id === c.id && !r.deleted).sort((a, b) => (String(a.created_at) < String(b.created_at) ? 1 : -1));
          const brief = (r: Row) => ({ id: r.id, body: String(r.body).slice(0, 300), by_admin: r.by_admin, nickname: r.nickname, created_at: r.created_at });
          const fresh = since === null ? [] : replies.filter((r) => r.author_id !== me && Date.parse(String(r.created_at)) > since).slice(0, 10);
          const changed = since !== null && !!c.status_at && Date.parse(String(c.status_at)) > since && c.status_at !== c.author_ack_at;
          const last = replies[0];
          const activity = [c.created_at, c.status_at, last?.created_at].filter(Boolean).map(String).sort().at(-1);
          return {
            id: c.id, target_kind: c.target_kind, target_ids: c.target_ids, target_key: c.target_key, type: c.type, body: String(c.body).slice(0, 300), status: c.status, status_at: c.status_at ?? null,
            author_ack: c.author_ack ?? '', author_ack_at: c.author_ack_at ?? null, resolved_commit: c.resolved_commit ?? '', resolved_focus: c.resolved_focus ?? [], members: c.members, nickname: c.nickname, created_at: c.created_at,
            reply_count: replies.length, last_reply: last ? { ...brief(last), mine: last.author_id === me } : null, new_replies: fresh.map(brief), status_changed: changed, last_activity: activity,
          };
        })
        .filter((c) => !b6.p_only_changed || c.new_replies.length > 0 || c.status_changed)
        .sort((a, b) => (String(a.last_activity) < String(b.last_activity) ? 1 : -1))
        .slice(0, Math.min(Number(b6.p_limit ?? 50), 200));
      return json(res, 200, out);
    }
    if (p === '/rest/v1/rpc/comment_stats') {
      const m = new Map<string, number>();
      for (const r of rows) if (!r.deleted) m.set(String(r.target_key), (m.get(String(r.target_key)) ?? 0) + 1);
      return json(res, 200, [...m].map(([target_key, comments]) => ({ target_key, comments, agree: 0, doubt: 0 })));
    }
    if (p === '/rest/v1/rpc/segment_reasons') return json(res, 200, []);
    if (p === '/rest/v1/rpc/react') return json(res, 204, null);
    if (p === '/rest/v1/reactions' && req.method === 'HEAD') return json(res, 200, null, { 'content-range': '*/2' });
    if (p === '/rest/v1/comments') {
      if (req.method === 'HEAD') return json(res, 200, null, { 'content-range': `*/${rows.filter((r) => matches(r, u.searchParams)).length}` });
      if (req.method === 'GET') {
        const off = Number(u.searchParams.get('offset') ?? 0);
        const lim = Number(u.searchParams.get('limit') ?? 1000);
        return json(res, 200, rows.filter((r) => matches(r, u.searchParams)).reverse().slice(off, off + lim));
      }
      if (req.method === 'POST') {
        if (opts.paused) return json(res, 400, { code: 'QD002', message: '评论现在暂停了，过一阵再来。' });
        const b = body as Row;
        const parent = b.parent_id ? rows.find((r) => r.id === b.parent_id) : undefined;
        if (b.parent_id && !parent) return json(res, 400, { code: 'QD004', message: '只能回复一条评论，回复不能再被回复。' });
        const kind = parent ? parent.target_kind : b.target_kind;
        const ids = (parent ? parent.target_ids : b.target_ids) as string[];
        const sorted = kind === 'group' ? [...new Set(ids)].sort() : ids;
        const row: Row = {
          id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
          author_id: userOf(req.headers),
          target_kind: kind,
          target_ids: sorted,
          target_key: `${kind}:${sorted.join(',')}`,
          target_directions: b.target_directions ?? [],
          parent_id: b.parent_id ?? null,
          type: parent ? null : b.type,
          body: b.body,
          nickname: b.nickname ?? '',
          author_directions: b.author_directions ?? [],
          data_version: b.data_version ?? '',
          status: '待处理',
          hidden: false,
          deleted: false,
          created_at: new Date(Date.now() + n).toISOString(),
          updated_at: new Date().toISOString(),
          edited_at: null,
          members: b.members ?? [],
          tags: b.tags ?? [],
          flagged_ids: b.flagged_ids ?? [],
          by_admin: admins.has(userOf(req.headers)),
          target_fp: b.target_fp ?? '',
          source: b.source ?? '',
          reference: parent ? null : (b.reference ?? null),
          ...(opts.migration6 ? { status_at: null, resolved_commit: '', resolved_focus: [], author_ack: '', author_ack_at: null } : {}),
        };
        rows.push(row);
        return json(res, 201, row);
      }
      if (req.method === 'PATCH') {
        const id = (u.searchParams.get('id') ?? '').replace(/^eq\./, '');
        const r = rows.find((x) => x.id === id);
        if (!r) return json(res, 406, { code: 'PGRST116', message: 'no rows' });
        const patch = body as Row;
        if ('resolved_commit' in patch || 'resolved_focus' in patch) {
          if (!opts.migration6) return json(res, 400, { code: 'PGRST204', message: "Could not find the 'resolved_commit' column of 'comments' in the schema cache" });
          if (!admins.has(userOf(req.headers))) return json(res, 403, { code: '42501', message: '只有管理员能记下回应。' });
          if (opts.failResolve > 0) {
            opts.failResolve--;
            return json(res, 503, { code: 'XX000', message: '评论服务出错了（假后端模拟的）' });
          }
          if (patch.resolved_commit && patch.resolved_commit !== r.resolved_commit) Object.assign(r, { author_ack: '', author_ack_at: null });
        }
        if ('status' in patch && patch.status !== r.status && opts.migration6) r.status_at = new Date(Date.now() + ++n).toISOString();
        Object.assign(r, patch, { updated_at: new Date().toISOString() });
        if (r.deleted) Object.assign(r, { body: '', reference: null });
        return json(res, 200, r);
      }
    }
    return json(res, 404, { message: `假后端没写这个接口：${req.method} ${p}` });
  }, port);
  return {
    url,
    seen,
    rows,
    opts,
    identities,
    claims,
    admins,
    adminKeys,
    drafts,
    review,
    counts: () => ({ signups, refreshes: refreshCount }),
    close: () => new Promise<void>((ok) => server.close(() => ok())),
  };
}

// ---------------------------------------------------------------- 改图：小仓库、原始数据快照、假 GitHub

/** 一张小图写成仓库里的文件（路径和仓库里一样）：字段表、词表、分类表用仓库里真的那几份，数据文件由核心库按规范写法写出。 */
export function smallRepo(): Map<string, string> {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const schemaText = { fields: readFileSync(join(root, 'schema/fields.json'), 'utf8'), vocab: readFileSync(join(root, 'schema/vocab.json'), 'utf8') };
  const schema = loadSchema(JSON.parse(schemaText.fields), JSON.parse(schemaText.vocab));
  const node = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    name: `节点${id}`,
    criteria: `节点${id}的达成标准`,
    category: '能力',
    scope: '全球',
    status: '尚无迹象',
    year: 2035,
    direction: 'A01',
    group: '1 经济与分配',
    node_type: '门槛',
    direction_original: 'A01',
    ...extra,
  });
  const edge = (id: string, from: string, to: string, extra: Record<string, unknown> = {}) => ({ id, from, relation: '促进', to, reason: `${from} 推动 ${to}`, basis_type: '无依据', group: '1 经济与分配', ...extra });
  const ds = emptyDataset();
  ds.nodes = [
    node('N1', { name: '富国建成分享渠道', year: 2026, status: '已达成' }),
    node('N2', { name: '机器人进入千家万户', node_type: '里程碑', threshold: 'N3', step: 1, year: 2035 }),
    node('N3', { name: '全民基本收入立法通过', year: 2040 }),
    node('N4', { name: '全民基本收入试点铺开', node_type: '里程碑', threshold: 'N3', step: 2, year: 2038 }),
    node('N10', { name: '能源组的节点', group: '8 能源、算力与环境', year: 2033 }),
  ];
  ds.edges = [edge('E1', 'N1', 'N2'), edge('E2', 'N2', 'N3', { relation: '前提', basis_type: '按定义' }), edge('E3', 'N1', 'N4'), edge('E4', 'N4', 'N3', { relation: '前提', basis_type: '按定义' }), edge('E5', 'N10', 'N3', { group: '8 能源、算力与环境' })];
  ds.endings = [{ id: 'D1', name: '共同繁荣', family: 'D', nodes: ['N3', 'N4'] }];
  ds.tombstones = [{ kind: '节点', id: 'N20', content: '早就删了的', action: '删除', change_log: '很早以前', source: '主表' }];
  const out = new Map<string, string>();
  out.set('schema/fields.json', schemaText.fields);
  out.set('schema/vocab.json', schemaText.vocab);
  out.set('data/taxonomy/taxonomy.json', readFileSync(join(root, 'data/taxonomy/taxonomy.json'), 'utf8'));
  for (const [p, t] of writeDataset(ds, schema, { parts: ['graph', 'refs'] })) out.set(`data/${p}`, t);
  return out;
}

/** 把仓库文件写成网站的原始数据快照（data/raw/ 下，和 build-data.ts 写的一样）。 */
export function writeRawSnapshot(dir: string, repo: ReadonlyMap<string, string>, commit: string): void {
  for (const [p, t] of repo) {
    const f = join(dir, 'data', 'raw', p);
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, t);
  }
  writeFileSync(join(dir, 'data', 'raw', 'manifest.json'), JSON.stringify({ format: 1, commit, files: [...repo.keys()].filter((p) => p.startsWith('data/graph/') || p.startsWith('data/refs/')).sort() }));
}

const gitSha = (kind: string, text: string) => createHash('sha1').update(`${kind} ${Buffer.byteLength(text)}\0${text}`).digest('hex');

/**
 * 假的 GitHub（只有发布用到的 git data API）：对象存在内存里，main 指向最新的提交。
 * 不连网：接在接入点的 fetch 上，只认 https://api.github.com/repos/<repo>/…；每个请求记下来（检查只提交了变了的文件）。
 */
export function fakeGitHub(initial: ReadonlyMap<string, string>, opts: { repo?: string; token?: string } = {}) {
  const repo = opts.repo ?? 'yizhilaohu/cyberpunk2048data';
  const blobs = new Map<string, string>();
  const trees = new Map<string, Map<string, string>>();
  const commits = new Map<string, { tree: string; parents: string[]; message: string }>();
  const requests: { method: string; path: string; body: unknown; auth: string }[] = [];
  let head = '';
  const putTree = (files: Map<string, string>) => {
    const sha = gitSha('tree', JSON.stringify([...files].sort()));
    trees.set(sha, files);
    return sha;
  };
  const putBlob = (text: string) => {
    const sha = gitSha('blob', text);
    blobs.set(sha, text);
    return sha;
  };
  const commit = (files: ReadonlyMap<string, string>, message: string, parents: string[]) => {
    const tree = putTree(new Map([...files].map(([p, t]) => [p, putBlob(t)])));
    const sha = gitSha('commit', `${tree}${parents.join()}${message}${commits.size}`);
    commits.set(sha, { tree, parents, message });
    return sha;
  };
  head = commit(initial, 'initial import', []);
  const filesAt = (sha: string) => new Map([...trees.get(commits.get(sha)!.tree)!].map(([p, b]) => [p, blobs.get(b)!]));
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  async function handle(input: RequestInfo | URL, init?: RequestInit): Promise<Response | null> {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== 'https://api.github.com') return null;
    const prefix = `/repos/${repo}/git/`;
    const method = (init?.method ?? 'GET').toUpperCase();
    const auth = new Headers(init?.headers).get('authorization') ?? '';
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, any>) : undefined;
    const path = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : url.pathname;
    requests.push({ method, path, body, auth });
    if (!url.pathname.startsWith(prefix)) return reply(404, { message: 'Not Found' });
    if (opts.token && auth !== `Bearer ${opts.token}`) return reply(401, { message: 'Bad credentials' });
    let m: RegExpExecArray | null;
    if (method === 'GET' && path === 'ref/heads/main') return reply(200, { ref: 'refs/heads/main', object: { sha: head, type: 'commit' } });
    if (method === 'GET' && (m = /^commits\/([0-9a-f]{40})$/.exec(path))) {
      const c = commits.get(m[1]!);
      return c ? reply(200, { sha: m[1], tree: { sha: c.tree }, parents: c.parents.map((sha) => ({ sha })), message: c.message }) : reply(404, { message: 'Not Found' });
    }
    if (method === 'GET' && (m = /^trees\/([0-9a-f]{40})$/.exec(path))) {
      const t = trees.get(m[1]!);
      return t ? reply(200, { sha: m[1], truncated: false, tree: [...t].map(([p, sha]) => ({ path: p, mode: '100644', type: 'blob', sha })) }) : reply(404, { message: 'Not Found' });
    }
    if (method === 'GET' && (m = /^blobs\/([0-9a-f]{40})$/.exec(path))) {
      const b = blobs.get(m[1]!);
      return b === undefined ? reply(404, { message: 'Not Found' }) : reply(200, { sha: m[1], encoding: 'base64', content: Buffer.from(b, 'utf8').toString('base64').replace(/(.{60})/g, '$1\n') });
    }
    if (method === 'POST' && path === 'blobs') return reply(201, { sha: putBlob(body!.encoding === 'base64' ? Buffer.from(body!.content, 'base64').toString('utf8') : body!.content) });
    if (method === 'POST' && path === 'trees') {
      const base = trees.get(body!.base_tree);
      if (!base) return reply(422, { message: 'base_tree not found' });
      const next = new Map(base);
      for (const e of body!.tree as { path: string; sha: string | null }[]) {
        if (e.sha === null) next.delete(e.path);
        else next.set(e.path, e.sha);
      }
      return reply(201, { sha: putTree(next) });
    }
    if (method === 'POST' && path === 'commits') {
      const sha = gitSha('commit', `${body!.tree}${body!.parents.join()}${body!.message}${commits.size}`);
      commits.set(sha, { tree: body!.tree, parents: body!.parents, message: body!.message });
      return reply(201, { sha });
    }
    if (method === 'PATCH' && path === 'refs/heads/main') {
      const c = commits.get(body!.sha);
      if (!c) return reply(422, { message: 'Object does not exist' });
      // 不强推：新提交的父提交必须是 main 现在指着的那个。
      if (body!.force !== false || c.parents[0] !== head) return reply(422, { message: 'Update is not a fast forward' });
      head = body!.sha;
      return reply(200, { ref: 'refs/heads/main', object: { sha: head } });
    }
    return reply(404, { message: 'Not Found' });
  }
  return {
    repo,
    requests,
    handle,
    head: () => head,
    files: () => filesAt(head),
    message: (sha = head) => commits.get(sha)!.message,
    parents: (sha = head) => commits.get(sha)!.parents,
    filesAt,
    /** 当成 git 历史来读（给网站构建时算版本的那段代码用）：只看第一父提交，新的在前。 */
    gitReader(): { head(): string; log(paths: readonly string[]): { commit: string; date: string; title: string; body: string; parents: string[] }[]; files(c: string, paths: readonly string[]): Map<string, string>; treeKey(c: string, paths: readonly string[]): string } {
      const within = (p: string, paths: readonly string[]) => paths.some((d) => p.startsWith(`${d}/`));
      const pick = (c: string, paths: readonly string[]) => new Map([...filesAt(c)].filter(([p]) => within(p, paths)));
      return {
        head: () => head,
        log(paths) {
          const out = [];
          let n = 0;
          for (let c: string | undefined = head; c; c = commits.get(c)!.parents[0]) {
            const info = commits.get(c)!;
            const parent = info.parents[0];
            const changed = !parent || JSON.stringify([...pick(c, paths)]) !== JSON.stringify([...pick(parent, paths)]);
            const [title = '', ...rest] = info.message.split('\n');
            if (changed) out.push({ commit: c, date: new Date(Date.UTC(2026, 11, 17, 12, 0, 0) - n++ * 60_000).toISOString(), title, body: rest.join('\n').trim(), parents: info.parents });
          }
          return out;
        },
        files: (c, paths) => pick(c, paths),
        treeKey: (c, paths) => createHash('sha1').update(JSON.stringify([...pick(c, paths)])).digest('hex'),
      };
    },
    /** 模拟别人在 main 上推了一个提交。 */
    push(files: ReadonlyMap<string, string>, message: string) {
      head = commit(files, message, [head]);
      return head;
    },
  };
}
