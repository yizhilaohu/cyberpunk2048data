/**
 * 网站的公开配置文件 data/site.json（不依赖 React）：网站构建时写（scripts/build-data.ts），MCP 服务启动时读。
 * 里面只有本来就公开的东西：评论后端的地址和公开密钥（网页的代码里也有）、数据版本、MCP 接入工具的文件名和版本、远程接入点的网址。
 * 评论后端没配置时 comments 为 null，读的功能照常、写的功能回一句「评论暂未开放」。
 */

export const SITE_FILE = 'data/site.json';
export const SITE_FORMAT = 1;
/** MCP 接入工具的包在网站上的位置（文件名不带版本号：网址不变，换了内容 npx 也会取新的）。 */
export const MCP_FILE = 'mcp/qidian-mcp.tgz';

export interface SiteFile {
  format: number;
  comments: { url: string; key: string } | null;
  data: { commit: string; date: string; label: string; hash: string };
  /** 网站上有没有放 MCP 接入工具的包；没放时为 null。 */
  mcp: { file: string; version: string } | null;
  /** 远程接入点（Supabase Edge Function）的网址，结尾不带 /；构建时没设项目编号就是 null，接入页只显示本机版。 */
  agent: { url: string } | null;
}

/** 由 Supabase 的项目编号拼出远程接入点的网址。编号只能是小写字母和数字。 */
export function agentEndpoint(projectRef: string): string | null {
  const ref = projectRef.trim();
  return /^[a-z0-9]{8,40}$/.test(ref) ? `https://${ref}.supabase.co/functions/v1/agent` : null;
}

const str = (x: unknown) => (typeof x === 'string' ? x : '');

/** 读到的 site.json → 配置；认不出的部分当没有（评论后端地址必须是 http 或 https）。 */
export function parseSiteFile(x: unknown): SiteFile {
  const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
  const c = (o.comments && typeof o.comments === 'object' ? o.comments : null) as Record<string, unknown> | null;
  const url = str(c?.url).trim();
  const key = str(c?.key).trim();
  const d = (o.data && typeof o.data === 'object' ? o.data : {}) as Record<string, unknown>;
  const m = (o.mcp && typeof o.mcp === 'object' ? o.mcp : null) as Record<string, unknown> | null;
  const a = (o.agent && typeof o.agent === 'object' ? o.agent : null) as Record<string, unknown> | null;
  const agentUrl = str(a?.url).trim().replace(/\/+$/, '');
  return {
    format: typeof o.format === 'number' ? o.format : 0,
    comments: url && key && /^https?:\/\//i.test(url) ? { url, key } : null,
    data: { commit: str(d.commit), date: str(d.date), label: str(d.label), hash: str(d.hash) },
    mcp: m && str(m.file) ? { file: str(m.file), version: str(m.version) } : null,
    // 接入点只认 https；本机开发时的 http://localhost、http://127.0.0.1 也认（只可能是自己机器上的）。
    agent: /^https:\/\/[^\s/]+\/\S*$/i.test(agentUrl) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/\S*$/i.test(agentUrl) ? { url: agentUrl } : null,
  };
}
