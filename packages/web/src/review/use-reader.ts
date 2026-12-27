/** 审核台读 PR 走哪条路。 */
import { useEffect, useMemo, useState } from 'react';
import { useAgentEndpoint } from '../admin/AdminGraph.tsx';
import { useComments } from '../comments/CommentsContext.tsx';
import { directReader, endpointReader, fallbackReader, type PrReader } from './github.ts';

/** 登录状态最多等多久（毫秒，测试里可以改）：评论服务连不上时不干等，改由浏览器直接读。 */
export const readerWaits = { session: 8_000 };

/**
 * 先走接入点（管理员登录了、网站配了接入点），不行就浏览器直接读。
 * 刚打开页面时登录状态还没读完：等一等再定。不等就会当成没登录、直接去读 GitHub，
 * 那条路每个网络每小时只有 60 次，手机代理的出口常是很多人共用的，说用完就用完。
 */
export function usePrReader(given?: PrReader): PrReader | null {
  const { api, status, session, sessionKnown } = useComments();
  const { endpoint, loading } = useAgentEndpoint(!!given);
  const [late, setLate] = useState(false);
  const waiting = !late && (status === 'loading' || (status === 'ready' && !sessionKnown));
  useEffect(() => {
    if (given || !waiting) return;
    const t = setTimeout(() => setLate(true), readerWaits.session);
    return () => clearTimeout(t);
  }, [given, waiting]);
  return useMemo(() => {
    if (given) return given;
    if (loading || waiting) return null;
    const viaEndpoint = endpoint && api && !api.demo && session?.isAdmin ? endpointReader(endpoint, () => api.accessToken()) : null;
    return fallbackReader(viaEndpoint, directReader());
  }, [given, loading, waiting, endpoint, api, session]);
}
