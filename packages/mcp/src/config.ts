/**
 * 配置：MCP 服务只需要知道网站地址；评论后端的地址和公开密钥从网站的 data/site.json 读，不用用户填。
 *
 * 环境变量：
 * - QIDIAN_SITE：网站地址，默认是线上网站；
 * - QIDIAN_NICKNAME：写评论时用的称呼（不给就显示为「游客-XXXX」；工具参数里给的优先）；
 * - QIDIAN_MCP_HOME：存游客身份的目录（默认按各系统的惯例，见 defaultHome）。
 */
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_SITE } from './site-default.ts';

export { DEFAULT_SITE } from './site-default.ts';
export const APP_DIR = 'qidian-mcp';

export interface Config {
  /** 以 / 结尾。 */
  site: string;
  home: string;
  nickname: string;
}

/** 网站地址：只认 http、https；去掉页内地址和查询参数；指到 index.html 时取它所在的目录；以 / 结尾。 */
export function normalizeSite(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new Error(`网站地址不对：${raw}`);
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error(`网站地址只能是 http 或 https：${raw}`);
  u.hash = '';
  u.search = '';
  if (/\.html?$/i.test(u.pathname)) u.pathname = u.pathname.replace(/[^/]*$/, '');
  return u.href.endsWith('/') ? u.href : `${u.href}/`;
}

/** 存身份的目录：macOS 在「应用程序支持」下，Windows 在 %APPDATA% 下，其它系统在 $XDG_CONFIG_HOME（默认 ~/.config）下。 */
export function defaultHome(platform: string = process.platform, env: Record<string, string | undefined> = process.env, home: string = homedir()): string {
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', APP_DIR);
  if (platform === 'win32') return join(env.APPDATA || join(home, 'AppData', 'Roaming'), APP_DIR);
  return join(env.XDG_CONFIG_HOME || join(home, '.config'), APP_DIR);
}

export function readConfig(env: Record<string, string | undefined> = process.env): Config {
  return {
    site: normalizeSite(env.QIDIAN_SITE || DEFAULT_SITE),
    home: env.QIDIAN_MCP_HOME || defaultHome(process.platform, env),
    nickname: (env.QIDIAN_NICKNAME ?? '').trim(),
  };
}
