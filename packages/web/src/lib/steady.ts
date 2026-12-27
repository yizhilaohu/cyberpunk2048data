/**
 * 给「读」用的网络请求：手机、代理的线路常会抖一下，一次没取到就自己再试，别让整页跟着失败。
 * - 连不上、断在半路、好一会儿没有新内容、服务器那头临时出错（408、425、5xx）：隔一会儿再试；
 * - 404、403、429 这类：马上再试也一样，原样交出去；
 * - 内容整个收完才交出去：收到一半断了，也算这次没取到。
 * 只管 GET。写的请求原样发，不重试（回应丢了不等于没写进去，重发会写两遍）。
 */

/** 测试里可以改。 */
export const steadyDefaults = {
  /** 没取到时隔多久再试（毫秒）；有几个数就最多再试几次。 */
  waits: [800, 2_500, 6_000] as readonly number[],
  /** 多久没有新内容就当这次断了（毫秒）。 */
  stall: 20_000,
};

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** 服务器那头临时的毛病：隔一会儿再试多半就好。 */
export const isPassing = (status: number): boolean => status === 408 || status === 425 || status >= 500;

/** 发一次请求，把内容整个收完再交出去；好一会儿没有动静就断开、报错。 */
export async function fetchWhole(get: typeof fetch, input: RequestInfo | URL, init: RequestInit = {}, stall = steadyDefaults.stall): Promise<Response> {
  const stop = new AbortController();
  const outer = init.signal;
  const cancel = () => stop.abort();
  if (outer?.aborted) cancel();
  outer?.addEventListener('abort', cancel, { once: true });
  let timer = setTimeout(cancel, stall);
  const moving = () => {
    clearTimeout(timer);
    timer = setTimeout(cancel, stall);
  };
  try {
    const res = await get(input, { ...init, signal: stop.signal });
    if (!res.body) return res;
    const reader = res.body.getReader();
    const parts: Uint8Array<ArrayBuffer>[] = [];
    for (;;) {
      moving();
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value as Uint8Array<ArrayBuffer>);
    }
    return new Response(new Blob(parts), { status: res.status, statusText: res.statusText, headers: res.headers });
  } catch (e) {
    if (stop.signal.aborted && !outer?.aborted) throw new TypeError(`NetworkError: 等了 ${Math.round(stall / 1000)} 秒没有新内容`);
    throw e;
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', cancel);
  }
}

/** 做一件可以重复做的事：没做成隔一会儿再做，都不成才报最后一次的错。 */
export async function again<T>(run: () => Promise<T>, waits: readonly number[] = steadyDefaults.waits): Promise<T> {
  for (let k = 0; ; k++) {
    try {
      return await run();
    } catch (e) {
      if (k >= waits.length) throw e;
      await sleep(waits[k]!);
    }
  }
}

/** 包一层「自己再试」的 fetch。 */
export function steadyFetch(get: typeof fetch = (i, init) => fetch(i, init), waits?: readonly number[]): typeof fetch {
  return async (input, init) => {
    const method = (init?.method ?? (typeof Request !== 'undefined' && input instanceof Request ? input.method : 'GET')).toUpperCase();
    if (method !== 'GET') return get(input, init);
    const list = waits ?? steadyDefaults.waits;
    for (let k = 0; ; k++) {
      const last = k >= list.length;
      try {
        const res = await fetchWhole(get, input, init);
        if (last || !isPassing(res.status)) return res;
      } catch (e) {
        if (last || init?.signal?.aborted) throw e;
      }
      await sleep(list[k]!);
    }
  };
}

/** 读网站自己的文件、读 GitHub 都用它。 */
export const steady: typeof fetch = steadyFetch();
