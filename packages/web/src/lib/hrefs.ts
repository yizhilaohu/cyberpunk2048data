/**
 * 网站里各页面的地址（不依赖 React，也不碰浏览器）：网页的路由和 MCP 服务都用这里拼链接。
 * 地址形如 `#/node/N001?scope=all`：路径分段，问号后是参数。前面加上网站地址就是能直接打开的完整链接。
 */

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

export const nodeHref = (id: string) => href(`node/${id}`);
export const directionHref = (id: string) => href(`direction/${id}`);
export const skillHref = (id: string) => href(`skill/${id}`);
export const endingHref = (id: string) => href(`ending/${id}`);
export const yearHref = (y: number | string) => href(`year/${y}`);
/** 一段的网址：#/segment/T:N013（段编号里只有字母、数字和冒号，不用转义）。 */
export const segmentHref = (id: string) => `#/segment/${id}`;
/** 一组节点（评论篮）的网址。 */
export const basketHref = (ids: readonly string[]) => href('basket', { ids: ids.join(',') });
/** 一条连线的评论页。 */
export const edgeHref = (id: string) => href('comments', { edge: id });

/** 网站地址（以 / 结尾）加上页内地址 → 完整链接。 */
export function siteLink(site: string, hash: string): string {
  return `${site.endsWith('/') ? site : `${site}/`}${hash}`;
}
