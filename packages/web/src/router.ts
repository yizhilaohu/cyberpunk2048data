/**
 * 极简的 hash 路由。GitHub Pages 没有「找不到就回到首页」的机制，用 hash 路由链接才能直接分享。
 * 地址形如 `#/node/N001?scope=all`：路径分段，问号后是参数。
 */
import { useSyncExternalStore } from 'react';

export interface Route {
  path: string[];
  params: URLSearchParams;
  /** 去掉 # 的原文，用作 key。 */
  raw: string;
}

export function parseHash(hash: string): Route {
  const h = hash.replace(/^#/, '');
  const q = h.indexOf('?');
  const p = q >= 0 ? h.slice(0, q) : h;
  const query = q >= 0 ? h.slice(q + 1) : '';
  const path = p
    .split('/')
    .filter((x) => x !== '')
    .map((x) => {
      try {
        return decodeURIComponent(x);
      } catch {
        return x;
      }
    });
  return { path, params: new URLSearchParams(query), raw: h };
}

const listeners = new Set<() => void>();
let current: Route | null = null;
let listening = false;

/** 当前路由。地址被别处改过（例如 history.replaceState）时重新解析；没变时返回同一个对象。 */
function read(): Route {
  const h = typeof location === 'undefined' ? '' : location.hash;
  if (!current || current.raw !== h.replace(/^#/, '')) current = parseHash(h);
  return current;
}

function notify(): void {
  current = parseHash(location.hash);
  for (const l of listeners) l();
}

function subscribe(cb: () => void): () => void {
  if (!listening && typeof window !== 'undefined') {
    window.addEventListener('hashchange', notify);
    listening = true;
  }
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function useRoute(): Route {
  return useSyncExternalStore(subscribe, read, read);
}

export type ParamValue = string | number | null | undefined;

/** 拼地址：href('node/N001', { scope: 'all' }) → '#/node/N001?scope=all'。 */
export function href(path: string, params?: Record<string, ParamValue> | URLSearchParams): string {
  const segs = path
    .split('/')
    .filter((x) => x !== '')
    .map((x) => encodeURIComponent(x));
  let q = '';
  if (params instanceof URLSearchParams) q = params.toString();
  else if (params) {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== '') p.set(k, String(v));
    q = p.toString();
  }
  return `#/${segs.join('/')}${q ? `?${q}` : ''}`;
}

export function navigate(to: string, opts: { replace?: boolean } = {}): void {
  const target = to.startsWith('#') ? to : `#${to}`;
  if (opts.replace) {
    history.replaceState(history.state, '', target);
    notify();
  } else if (location.hash === target) {
    notify();
  } else {
    location.hash = target.slice(1);
  }
}

/** 改当前地址的几个参数，不新增历史记录。 */
export function replaceParams(update: Record<string, ParamValue>): void {
  const r = read();
  const p = new URLSearchParams(r.params);
  for (const [k, v] of Object.entries(update)) {
    if (v === null || v === undefined || v === '') p.delete(k);
    else p.set(k, String(v));
  }
  navigate(href(r.path.join('/'), p), { replace: true });
}

export const nodeHref = (id: string) => href(`node/${id}`);
export const directionHref = (id: string) => href(`direction/${id}`);
export const skillHref = (id: string) => href(`skill/${id}`);
export const endingHref = (id: string) => href(`ending/${id}`);
export const yearHref = (y: number | string) => href(`year/${y}`);
