/**
 * MCP 测试用的两样本机服务（都只在 127.0.0.1 上、用完就关）：
 * - 静态网站：放一份小的测试数据（和网页测试同一张小图，经同一个打包函数编出来），带 ETag，能回 304；
 * - 假的评论后端：照 Supabase 的接口（匿名登录、评论表、表态函数、汇总、计数）回话，把收到的每个请求记下来，方便检查发出去的是什么。
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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
  const opts = { sessionSeconds: 3600, paused: false, limits: { perIpHour: 5, perIpDay: 20, globalDay: 300 } };
  /** 令牌 → 游客编号。 */
  const users = new Map<string, string>();
  const refreshes = new Map<string, string>();
  let signups = 0;
  let refreshCount = 0;
  const session = (userId: string, k: number) => {
    const access = k === 0 ? ACCESS_TOKEN : `${ACCESS_TOKEN}-${k}`;
    const refresh = k === 0 ? REFRESH_TOKEN : `${REFRESH_TOKEN}-${k}`;
    users.set(access, userId);
    refreshes.set(refresh, userId);
    return {
      access_token: access,
      refresh_token: refresh,
      expires_in: opts.sessionSeconds,
      expires_at: Math.floor(Date.now() / 1000) + opts.sessionSeconds,
      token_type: 'bearer',
      user: { id: userId, aud: 'authenticated', role: 'authenticated', is_anonymous: true, email: '', app_metadata: {}, user_metadata: {}, created_at: '2026-12-15T00:00:00Z' },
    };
  };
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
    if (p === '/rest/v1/site_settings') return json(res, 200, [{ comments_paused: false, invite_only: false }]);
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
          by_admin: false,
          target_fp: b.target_fp ?? '',
          source: b.source ?? '',
          reference: parent ? null : (b.reference ?? null),
        };
        rows.push(row);
        return json(res, 201, row);
      }
      if (req.method === 'PATCH') {
        const id = (u.searchParams.get('id') ?? '').replace(/^eq\./, '');
        const r = rows.find((x) => x.id === id);
        if (!r) return json(res, 406, { code: 'PGRST116', message: 'no rows' });
        Object.assign(r, body as Row, { updated_at: new Date().toISOString() });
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
    counts: () => ({ signups, refreshes: refreshCount }),
    close: () => new Promise<void>((ok) => server.close(() => ok())),
  };
}
