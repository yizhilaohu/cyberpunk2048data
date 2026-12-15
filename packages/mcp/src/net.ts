/**
 * 网络：只连两处——网站，和网站配置文件里写的评论后端；别的地址一律不连。
 * 取数据用网页的同一套超时和重试（robustFetch）；index.json 和 site.json 带上次的 ETag 去问，没变时只回 304。
 * 浏览器才有的请求选项（cache）在 Node 里去掉。
 */
import { robustFetch } from '@cyberpunk2048data/web/comments/supabase.ts';
import { NAME, VERSION } from './version.ts';

const urlOf = (input: RequestInfo | URL) => new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);

export class Net {
  private origins = new Set<string>();
  constructor(private readonly base: typeof fetch = (input, init) => fetch(input, init)) {}

  /** 允许连这个地址所在的站点。 */
  allow(url: string): void {
    this.origins.add(urlOf(url).origin);
  }

  allowed(): string[] {
    return [...this.origins];
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const url = urlOf(input);
    if (!this.origins.has(url.origin)) throw new TypeError(`NetworkError: 不连 ${url.origin}（只连网站和它配置的评论服务）`);
    const rest: RequestInit = { ...(init ?? {}) };
    delete rest.cache;
    const headers = new Headers(rest.headers ?? (input instanceof Request ? input.headers : undefined));
    if (!headers.has('user-agent')) headers.set('user-agent', `${NAME}/${VERSION}`);
    return this.base(input instanceof Request ? input.url : input, { ...rest, headers });
  };
}

/** 带 ETag 的取法：同一个网址第二次取时问「变了没有」，没变就用上次的内容（服务器只回 304）。 */
export function withEtag(get: typeof fetch): typeof fetch {
  const memo = new Map<string, { etag: string; body: string; type: string }>();
  return async (input, init) => {
    const key = urlOf(input).href;
    const hit = memo.get(key);
    const headers = new Headers(init?.headers);
    if (hit) headers.set('if-none-match', hit.etag);
    const res = await get(input, { ...init, headers });
    if (res.status === 304 && hit) return new Response(hit.body, { status: 200, headers: { 'content-type': hit.type } });
    const etag = res.headers.get('etag');
    if (!res.ok || !etag) return res;
    const body = await res.text();
    const type = res.headers.get('content-type') ?? 'application/json';
    memo.set(key, { etag, body, type });
    return new Response(body, { status: res.status, headers: { 'content-type': type } });
  };
}

/** 取网站数据用的：只连允许的地方、带 ETag、超时 30 秒、GET 失败再试一次。 */
export function dataFetch(net: Net): typeof fetch {
  return robustFetch(withEtag(net.fetch), 30_000);
}
