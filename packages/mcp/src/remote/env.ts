/**
 * 从运行环境读接入点的配置。Supabase 的 Edge Function 运行环境里自带评论服务的地址和两种密钥：
 *   SUPABASE_URL；SUPABASE_PUBLISHABLE_KEYS / SUPABASE_SECRET_KEYS（新式密钥，JSON 字典，取 default 那一把）；
 *   老式的 SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY 作后备。
 * 网站地址可以用 QIDIAN_SITE 改（不设就是线上网站）。发布用的 GitHub 令牌是函数密钥 QIDIAN_GITHUB_TOKEN（不设就不能发布），
 * 仓库可以用 QIDIAN_GITHUB_REPO 改。密钥、令牌只留在内存里，不打印。
 */
import { DEFAULT_SITE } from '../site-default.ts';

export interface AgentEnv {
  /** 网站地址，以 / 结尾。 */
  site: string;
  supabaseUrl: string;
  publishableKey: string;
  secretKey: string;
  /** 接入点对外的网址（说明里写的那个），结尾不带 /。 */
  endpoint: string;
  /** 发布用的 GitHub 令牌（Supabase 函数密钥 QIDIAN_GITHUB_TOKEN）；不设就是「发布还没配置」。只留在内存里，不打印。 */
  githubToken?: string;
  /** 发布到哪个仓库（owner/name）：QIDIAN_GITHUB_REPO，默认线上网站的仓库。 */
  githubRepo?: string;
  fetch?: typeof fetch;
  now?: () => number;
}

function pick(dict: string | undefined, legacy: string | undefined): string {
  if (dict) {
    try {
      const o = JSON.parse(dict) as Record<string, unknown>;
      const v = typeof o.default === 'string' ? o.default : Object.values(o).find((x) => typeof x === 'string');
      if (typeof v === 'string' && v) return v;
    } catch {
      // 不是 JSON：用后备。
    }
  }
  return legacy ?? '';
}

export function readAgentEnv(get: (name: string) => string | undefined): AgentEnv {
  const supabaseUrl = (get('SUPABASE_URL') ?? '').replace(/\/+$/, '');
  const publishableKey = pick(get('SUPABASE_PUBLISHABLE_KEYS'), get('SUPABASE_ANON_KEY'));
  const secretKey = pick(get('SUPABASE_SECRET_KEYS'), get('SUPABASE_SERVICE_ROLE_KEY'));
  if (!supabaseUrl || !publishableKey || !secretKey) throw new Error('接入点缺配置：运行环境里没有 SUPABASE_URL 或密钥。');
  const site = (get('QIDIAN_SITE') || DEFAULT_SITE).replace(/\/*$/, '/');
  const githubToken = (get('QIDIAN_GITHUB_TOKEN') ?? '').trim();
  const repo = (get('QIDIAN_GITHUB_REPO') ?? '').trim();
  return {
    site,
    supabaseUrl,
    publishableKey,
    secretKey,
    endpoint: `${supabaseUrl}/functions/v1/agent`,
    ...(githubToken ? { githubToken } : {}),
    ...(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) ? { githubRepo: repo } : {}),
  };
}
