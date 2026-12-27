/** 审核台读 PR 走哪条路。 */
import { useEffect, useMemo, useRef } from 'react';
import { useAgentEndpoint } from '../admin/AdminGraph.tsx';
import { useComments } from '../comments/CommentsContext.tsx';
import { sleep } from '../lib/steady.ts';
import { directReader, eitherReader, endpointReader, lazyReader, type PrReader } from './github.ts';

/** 要用接入点、登录状态却还没读完时，最多等多久（毫秒，测试里可以改）。 */
export const readerWaits = { session: 8_000 };

/**
 * 浏览器直接读，不行或者太慢就让接入点也去读（要管理员登录、网站配了接入点）。
 * 一打开就能读，不等登录状态；用到接入点时才看登没登录。登录状态后来变了，给出去的还是同一个，正在读的不会从头再来。
 */
export function usePrReader(given?: PrReader): PrReader {
  const { api, status, session, sessionKnown } = useComments();
  const { endpoint, loading } = useAgentEndpoint(!!given);
  const backup = useMemo(() => (endpoint && api && !api.demo && session?.isAdmin ? endpointReader(endpoint, () => api.accessToken()) : null), [endpoint, api, session]);
  const known = !loading && status !== 'loading' && (status !== 'ready' || sessionKnown);
  const now = useRef({ known, backup });
  now.current = { known, backup };
  const waiting = useRef(new Set<() => void>());
  useEffect(() => {
    if (!known) return;
    for (const go of waiting.current) go();
    waiting.current.clear();
  }, [known]);
  return useMemo(() => {
    if (given) return given;
    const viaEndpoint = lazyReader(async () => {
      if (!now.current.known) await Promise.race([new Promise<void>((go) => waiting.current.add(go)), sleep(readerWaits.session)]);
      return now.current.backup;
    });
    return eitherReader(directReader(), viaEndpoint);
  }, [given]);
}
