/** 审核台读 PR 走哪条路。 */
import { useMemo } from 'react';
import { useAgentEndpoint } from '../admin/AdminGraph.tsx';
import { useComments } from '../comments/CommentsContext.tsx';
import { directReader, endpointReader, fallbackReader, type PrReader } from './github.ts';

/** 先走接入点（管理员登录了、网站配了接入点），不行就浏览器直接读。 */
export function usePrReader(given?: PrReader): PrReader | null {
  const { api, session } = useComments();
  const { endpoint, loading } = useAgentEndpoint(!!given);
  return useMemo(() => {
    if (given) return given;
    if (loading) return null;
    const viaEndpoint = endpoint && api && !api.demo && session?.isAdmin ? endpointReader(endpoint, () => api.accessToken()) : null;
    return fallbackReader(viaEndpoint, directReader());
  }, [given, loading, endpoint, api, session]);
}
