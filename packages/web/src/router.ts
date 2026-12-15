/**
 * 极简的 hash 路由。GitHub Pages 没有「找不到就回到首页」的机制，用 hash 路由链接才能直接分享。
 * 地址形如 `#/node/N001?scope=all`：路径分段，问号后是参数。
 */
import { useSyncExternalStore } from 'react';
import { href, type ParamValue } from './lib/hrefs.ts';

// 拼地址的函数放在 lib/hrefs.ts（不依赖 React，MCP 服务也用），这里原样转出，原来的引用不用改。
export { directionHref, endingHref, href, nodeHref, skillHref, yearHref, type ParamValue } from './lib/hrefs.ts';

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
