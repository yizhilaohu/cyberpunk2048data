/**
 * 日志：一律走 console.error（本机 stdio 时就是 stderr，stdout 只走 MCP 协议；远程接入点时进函数日志）。
 * 任何日志里都不写钥匙、令牌：身份只读写、不打印；万一别处的报错原文里带着，这里再抹一遍。
 */
export function scrub(text: string): string {
  return text
    .replace(/qk_[A-Za-z0-9_-]{6,}/g, 'qk_***')
    .replace(/sb_secret_[A-Za-z0-9_-]+/g, 'sb_secret_***')
    .replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, 'jwt***')
    .replace(/([?&](?:key|refresh_token|access_token)=)[^&\s"']+/gi, '$1***');
}

export function log(...parts: unknown[]): void {
  console.error(scrub(`[qidian-mcp] ${parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).join(' ')}`));
}
