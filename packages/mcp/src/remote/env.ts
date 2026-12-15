/**
 * 从运行环境读接入点的配置。Supabase 的 Edge Function 运行环境里自带评论服务的地址和两种密钥：
 *   SUPABASE_URL；SUPABASE_PUBLISHABLE_KEYS / SUPABASE_SECRET_KEYS（新式密钥，JSON 字典，取 default 那一把）；
 *   老式的 SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY 作后备。
 * 网站地址可以用 QIDIAN_SITE 改（不设就是线上网站）。密钥只留在内存里，不打印。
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
  return { site, supabaseUrl, publishableKey, secretKey, endpoint: `${supabaseUrl}/functions/v1/agent` };
}
