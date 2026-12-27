/**
 * 远程接入点的入口：一个标准的 (Request) => Response 函数，不依赖 Node 或 Deno 特有的东西。
 * 两张脸、一套工具（catalog.ts 那张表）：
 *   MCP：        POST …/agent/mcp                 给支持远程 MCP 的客户端（HTTP 传输，不存会话）。
 *   普通 HTTP：  GET  …/agent                     一段给 agent 看的说明（文字）；
 *                GET  …/agent/tools               工具清单和每个工具的参数格式；
 *                GET  …/agent/call/<工具>?参数…   读的工具（参数放网址里）；
 *                POST …/agent/call/<工具>         任何工具（参数是 JSON 正文）；写的工具只能 POST。
 * 读不要身份。写要钥匙：网址里的 key 参数，或请求头 Authorization: Bearer <钥匙> / x-qidian-key。
 * 钥匙、令牌不进日志、不进任何返回；交给 MCP SDK 的请求里已经去掉了它们。
 */
import { createMcpHandler } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { createSupabaseApi } from '@cyberpunk2048data/web/comments/supabase.ts';
import { LIMITS, type CommentsApi } from '@cyberpunk2048data/web/comments/types.ts';
import { agentGuide, isAdminKey, isAnyKey, KEY_HEADER, KEY_PARAM, NICKNAME_PARAM } from '@cyberpunk2048data/web/lib/agent-remote.ts';
import { robustFetch } from '@cyberpunk2048data/web/comments/supabase.ts';
import { BaseLoader, SnapshotLoader } from '../admin/base.ts';
import { SourceLoader } from '../admin/review-source.ts';
import { adminKeys as adminKeysOf, DbError, keyDrafts, keyReview, serviceRpc, type AdminKeys } from '../admin/db.ts';
import { DEFAULT_REPO, GITHUB_API, githubApi } from '../admin/publish.ts';
import { argsProblem, execute, TOOL_BY_NAME, toolsFor, type ToolDef } from '../catalog.ts';
import { GraphData } from '../data.ts';
import { log, scrub } from '../log.ts';
import { dataFetch, Net } from '../net.ts';
import { buildServer } from '../server.ts';
import { ToolError, type ToolContext } from '../tools.ts';
import { NAME, VERSION } from '../version.ts';
import { needKey, remoteContext, type Caller, type RemoteDeps } from './context.ts';
import type { AgentEnv } from './env.ts';
import { adminRoute } from './admin-routes.ts';
import { openPulls } from './github-read.ts';
import { supabaseLedger, type Ledger } from './ledger.ts';
import { sha256Hex } from './secure.ts';
import { MAX_BODY_BYTES, MAX_QUERY_CHARS } from './limits.ts';

const CORS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  // 通配符不含 Authorization（网站管理页带登录令牌来），要单独写上。
  'access-control-allow-headers': 'authorization, content-type, x-qidian-key, *',
  'access-control-max-age': '86400',
};
const COMMON: Record<string, string> = { ...CORS, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };

const jsonText = (text: string, status = 200) => new Response(text, { status, headers: { ...COMMON, 'content-type': 'application/json; charset=utf-8' } });
const fail = (message: string, status: number) => jsonText(JSON.stringify({ error: message }), status);

/** 函数收到的路径带着函数名（/agent/…，有的环境前面还有 /functions/v1）：去掉它，剩下的是我们自己的路由。 */
export function routeOf(pathname: string): string {
  const m = /^(?:\/functions\/v1)?\/agent(\/.*)?$/.exec(pathname);
  return ((m ? (m[1] ?? '') : pathname).replace(/\/+$/, '') || '/') as string;
}

/** 来访 IP：只用来给新建身份限频（数据库里存加盐的散列）。 */
function ipOf(req: Request): string {
  const fwd = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return (fwd || req.headers.get('cf-connecting-ip') || req.headers.get('x-real-ip') || '').slice(0, 64);
}

function callerOf(req: Request, url: URL): Caller | Response {
  const auth = req.headers.get('authorization') ?? '';
  const bearer = /^Bearer\s+(q[ka]_\S+)$/i.exec(auth)?.[1];
  const key = (url.searchParams.get(KEY_PARAM) ?? req.headers.get(KEY_HEADER) ?? bearer ?? '').trim();
  if (key && !isAnyKey(key)) return fail('钥匙的格式不对。请从网站的接入页重新复制专属网址。', 400);
  const nickname = (url.searchParams.get(NICKNAME_PARAM) ?? '').trim();
  if (nickname.length > LIMITS.nickname) return fail(`称呼最多 ${LIMITS.nickname} 个字。`, 400);
  return { key: key || null, nickname, ip: ipOf(req) };
}

/** 读请求体，超过上限就停（不信 Content-Length）。 */
async function readLimited(req: Request, max: number): Promise<string | null> {
  if (Number(req.headers.get('content-length') ?? 0) > max) return null;
  if (!req.body) return '';
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

// ---------------------------------------------------------------- 工具的参数格式（给 /tools 和网址参数的转换用）

interface ParamSchema {
  type?: string;
  properties?: Record<string, { type?: string | string[]; anyOf?: { type?: string }[] }>;
}
const schemaOf = new Map<string, ParamSchema>();
function paramSchema(tool: ToolDef): ParamSchema {
  let s = schemaOf.get(tool.name);
  if (!s) schemaOf.set(tool.name, (s = tool.input ? (z.toJSONSchema(tool.input, { io: 'input' }) as ParamSchema) : { type: 'object', properties: {} }));
  return s;
}

/** 网址里的参数都是字符串：照工具的参数格式转成数字、布尔、数组（数组用英文逗号分开）。 */
export function argsFromQuery(tool: ToolDef, q: URLSearchParams): Record<string, unknown> {
  const props = paramSchema(tool).properties ?? {};
  const out: Record<string, unknown> = {};
  for (const [k, raw] of q) {
    if (k === KEY_PARAM || k === NICKNAME_PARAM) continue;
    const p = props[k];
    const type = Array.isArray(p?.type) ? p.type[0] : (p?.type ?? p?.anyOf?.find((x) => x.type && x.type !== 'null')?.type);
    if (type === 'integer' || type === 'number') out[k] = raw.trim() !== '' && Number.isFinite(Number(raw)) ? Number(raw) : raw;
    else if (type === 'boolean') out[k] = raw === 'true' || raw === '1' ? true : raw === 'false' || raw === '0' ? false : raw;
    else if (type === 'array') out[k] = raw.split(/[,，]/).map((x) => x.trim()).filter(Boolean);
    else out[k] = raw;
  }
  return out;
}

// ---------------------------------------------------------------- 入口

export function createAgentHandler(env: AgentEnv, overrides: { ledger?: Ledger; adminKeys?: AdminKeys } = {}): (req: Request) => Promise<Response> {
  const now = env.now ?? (() => Date.now());
  // 只连三处：网站（取图谱数据）、本项目的评论服务、GitHub 的接口（发布要令牌；审核台读 PR 不带令牌也行）。别的地址一律不连。
  const net = new Net(env.fetch);
  net.allow(env.site);
  net.allow(env.supabaseUrl);
  net.allow(GITHUB_API);
  const data = new GraphData(env.site, dataFetch(net), now, false);
  const frozen = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
  const readApi: CommentsApi = createSupabaseApi(env.supabaseUrl, env.publishableKey, { fetch: net.fetch, storage: frozen, noRealtime: true });
  const ledger = overrides.ledger ?? supabaseLedger(env.supabaseUrl, env.secretKey, net.fetch);
  const service = serviceRpc(env.supabaseUrl, env.secretKey, net.fetch);
  const adminKeys = overrides.adminKeys ?? adminKeysOf(service);
  const deps: RemoteDeps = { site: env.site, supabaseUrl: env.supabaseUrl, publishableKey: env.publishableKey, ledger, adminKeys, fetch: net.fetch, data, now };
  // 草稿的底图（网站的原始数据快照）：按提交号缓存，不走 ETag 的内存缓存（文件大，解码好的留着就够了）。
  const snapshot = new SnapshotLoader(env.site, robustFetch(net.fetch, 30_000));
  const adminPage = `${env.site}#/admin`;
  const github = env.githubToken ? githubApi(env.githubToken, env.githubRepo ?? DEFAULT_REPO, robustFetch(net.fetch, 30_000), `${NAME}/${VERSION}`) : null;
  const bases = new BaseLoader(snapshot, github);
  const githubRead = { fetch: robustFetch(net.fetch, 30_000), token: env.githubToken, repo: env.githubRepo ?? DEFAULT_REPO, userAgent: `${NAME}/${VERSION}` };
  const sources = new SourceLoader({ site: env.site, fetch: robustFetch(net.fetch, 30_000), base: () => bases.load(), pulls: () => openPulls(githubRead) });

  /** 带的是管理员钥匙：现查一遍（没作废、主人还在 admins 里）；查不过就当没带钥匙。 */
  async function resolveAdmin(caller: Caller): Promise<Caller> {
    if (!caller.key || !isAdminKey(caller.key)) return caller;
    const keyHash = await sha256Hex(caller.key);
    let owner: { userId: string; box: string } | null;
    try {
      owner = await adminKeys.check(keyHash);
    } catch (e) {
      // 数据库还没执行第五份迁移：管理员钥匙当作没带。连不上：如实报。
      if (e instanceof DbError && e.code === 'not_ready') owner = null;
      else throw e;
    }
    if (!owner) return { ...caller, key: null };
    return { ...caller, admin: { userId: owner.userId, box: owner.box, keyHash, session: { drafts: keyDrafts(service, keyHash), base: () => bases.load(), review: keyReview(service, keyHash), sources, adminPage } } };
  }
  const endpoint = env.endpoint.replace(/\/+$/, '');
  const sdkLogger = Object.fromEntries((['debug', 'info', 'warn', 'error'] as const).map((k) => [k, (...a: unknown[]) => log(`SDK ${k}:`, ...a.map((x) => (x instanceof Error ? x.message : x)))])) as unknown as Console;
  // MCP 的处理器整个实例只建一个；每次请求的工具上下文（带不带钥匙、称呼、来访 IP）经 authInfo.extra 传给它（SDK 原样转交，不看内容）。
  // 不存会话：每个请求由 SDK 新建一个服务实例，回完就丢。只回 JSON，不开 SSE（工具都是一问一答，没有中途的通知）。
  const mcpHandler = createMcpHandler(
    (rc) => {
      const ctx = (rc.authInfo?.extra as { ctx?: ToolContext } | undefined)?.ctx;
      if (!ctx) throw new Error('缺少这次请求的上下文');
      return buildServer(ctx, 'remote');
    },
    { responseMode: 'json', maxRequestBodySize: MAX_BODY_BYTES, onerror: (e) => log('MCP：', e.message), logger: sdkLogger },
  );

  async function mcp(req: Request, caller: Caller): Promise<Response> {
    if (req.method !== 'POST') return fail('这个接入点不存会话：MCP 请求一律用 POST（一问一答）。', 405);
    const text = await readLimited(req, MAX_BODY_BYTES);
    if (text === null) return fail(`请求体太大（上限 ${MAX_BODY_BYTES} 字节）。`, 413);
    let parsedBody: unknown;
    try {
      parsedBody = JSON.parse(text);
    } catch {
      return fail('请求体不是 JSON。', 400);
    }
    // 交给 SDK 的请求：网址不带查询串、请求头不带钥匙。
    const headers = new Headers(req.headers);
    headers.delete('authorization');
    headers.delete(KEY_HEADER);
    headers.delete('content-length');
    const clean = new Request(`${endpoint}/mcp`, { method: 'POST', headers });
    const ctx = remoteContext(deps, caller, readApi);
    const res = await mcpHandler.fetch(clean, { parsedBody, authInfo: { token: 'qidian-agent', clientId: 'qidian-agent', scopes: [], extra: { ctx } } });
    const out = new Headers(res.headers);
    for (const [k, v] of Object.entries(COMMON)) out.set(k, v);
    return new Response(res.body, { status: res.status, headers: out });
  }

  async function call(req: Request, url: URL, caller: Caller, name: string): Promise<Response> {
    const tool = TOOL_BY_NAME.get(name);
    if (!tool) return fail(`没有这个工具：${name}。全部工具见 ${endpoint}/tools`, 404);
    if (tool.admin && !caller.admin) return fail(`${name} 要管理员钥匙（钥匙作废了、或主人已不是管理员，都当作没带）。全部工具见 ${endpoint}/tools`, 403);
    let args: unknown;
    if (req.method === 'GET') {
      if (tool.writes) return fail(`${name} 会写东西，要用 POST（参数放 JSON 正文）。`, 405);
      args = argsFromQuery(tool, url.searchParams);
    } else if (req.method === 'POST') {
      const text = await readLimited(req, MAX_BODY_BYTES);
      if (text === null) return fail(`请求体太大（上限 ${MAX_BODY_BYTES} 字节）。`, 413);
      try {
        args = text.trim() ? JSON.parse(text) : {};
      } catch {
        return fail('请求体不是 JSON。参数要写成一个 JSON 对象。', 400);
      }
      if (!args || typeof args !== 'object' || Array.isArray(args)) return fail('参数要写成一个 JSON 对象。', 400);
    } else {
      return fail('只支持 GET 和 POST。', 405);
    }
    // 没带钥匙就调写的工具：不用等参数校验，直接指路。
    if (tool.writes && !caller.key) return fail(needKey(env.site), 401);
    const checked = argsProblem(tool, args);
    if (!checked.ok) return fail(checked.message, 400);
    const r = await execute(remoteContext(deps, caller, readApi), tool, checked.value);
    if (r.ok) return jsonText(r.text);
    const status = r.error instanceof ToolError ? (r.error.status ?? 400) : r.error === null ? 413 : 502;
    return fail(r.error instanceof ToolError || r.error === null ? r.message : scrub(r.message), status);
  }

  function tools(caller: Caller): Response {
    const list = toolsFor(caller.admin ? { admin: caller.admin.session } : {}).map((t) => ({
      name: t.name,
      title: t.title,
      description: t.description,
      writes: t.writes,
      how: t.writes ? `POST ${endpoint}/call/${t.name}（JSON 正文；要钥匙）` : `GET ${endpoint}/call/${t.name}?参数…，或 POST（JSON 正文）`,
      params: paramSchema(t),
    }));
    return jsonText(JSON.stringify({ name: NAME, version: VERSION, endpoint, mcp: `${endpoint}/mcp`, site: env.site, tools: list }, null, 1));
  }

  return async (req) => {
    try {
      if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
      const url = new URL(req.url);
      if (url.search.length > MAX_QUERY_CHARS) return fail('网址太长。', 414);
      const route = routeOf(url.pathname);
      if (route.startsWith('/admin/')) {
        const r = await adminRoute({ site: env.site, supabaseUrl: env.supabaseUrl, publishableKey: env.publishableKey, fetch: net.fetch, bases, github, githubRead }, req, route);
        return jsonText(JSON.stringify(r.body), r.status);
      }
      const parsed = callerOf(req, url);
      if (parsed instanceof Response) return parsed;
      const caller = await resolveAdmin(parsed);
      if (route === '/mcp') return await mcp(req, caller);
      const m = /^\/call\/([A-Za-z0-9_]{1,40})$/.exec(route);
      if (m) return await call(req, url, caller, m[1]!);
      if (req.method !== 'GET') return fail('只支持 GET 和 POST。', 405);
      if (route === '/tools') return tools(caller);
      if (route === '/') {
        // 按这次请求带没带钥匙、有没有称呼生成说明；说明里从不写钥匙本身（只说带了），钥匙由助手从用户给的网址里取。
        // 按这次请求带的钥匙种类生成：管理员钥匙、专属网址、只读。
        const guide = agentGuide({ endpoint, site: env.site, keyed: !!caller.key, admin: !!caller.admin, nickname: caller.nickname || undefined });
        return new Response(guide, { headers: { ...COMMON, 'content-type': 'text/plain; charset=utf-8' } });
      }
      return fail(`没有这个地址。说明见 ${endpoint}`, 404);
    } catch (e) {
      log('接入点出错：', e instanceof Error ? e.message : String(e));
      return fail('接入点出错了，请稍后再试。', 500);
    }
  };
}
