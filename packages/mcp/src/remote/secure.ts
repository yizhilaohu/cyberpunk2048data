/** 钥匙的散列和会话的加密：实现在网页那边（管理页生成管理员钥匙时，浏览器里要用同一种加密）。 */
export { sha256Hex, seal, unseal } from '@cyberpunk2048data/web/lib/secure.ts';
