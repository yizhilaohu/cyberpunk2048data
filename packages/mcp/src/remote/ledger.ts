/**
 * 「钥匙 ↔ 身份」这本账，和新建身份前占名额（限频）。接入点里只有这个文件用服务端密钥，
 * 而且只调第四份迁移里那三个函数（agent_identity_get、agent_signup_claim、agent_identity_put）：
 * 它碰不到评论和表态——写评论、表态一律拿游客自己的令牌走行级权限（见 context.ts）。
 */
import { log } from '../log.ts';
import { ToolError } from '../tools.ts';

export type Verdict = 'ok' | 'ip_hour' | 'ip_day' | 'global_day';

export interface Ledger {
  /** 按钥匙的散列找身份；没有回 null。 */
  get(keyHash: string): Promise<{ userId: string; box: string } | null>;
  /** 新建身份之前占一个名额。 */
  claim(ip: string): Promise<Verdict>;
  /** 记下或更新；回这把钥匙现在对应的身份（可能是别的请求先记下的）。 */
  put(keyHash: string, userId: string, box: string): Promise<{ userId: string; box: string; created: boolean }>;
}

export const LEDGER_DOWN = '接入点的身份服务暂时用不了，请稍后再试；读的工具照常能用。';
export const LEDGER_MISSING = '接入点还没准备好写的功能（评论服务还没升级），现在只能读。';

export function supabaseLedger(url: string, secretKey: string, get: typeof fetch): Ledger {
  const base = url.replace(/\/+$/, '');
  async function rpc(name: string, args: Record<string, unknown>): Promise<unknown> {
    let res: Response;
    try {
      res = await get(`${base}/rest/v1/rpc/${name}`, {
        method: 'POST',
        headers: { apikey: secretKey, authorization: `Bearer ${secretKey}`, 'content-type': 'application/json' },
        body: JSON.stringify(args),
      });
    } catch (e) {
      log(`账本 ${name} 连不上：`, (e as Error).message);
      throw new ToolError(LEDGER_DOWN, 503);
    }
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { code?: string } | null;
      log(`账本 ${name} 出错：`, res.status, body?.code ?? '');
      // 函数还没建（第四份迁移没执行）。
      if (res.status === 404 || body?.code === 'PGRST202' || body?.code === '42883') throw new ToolError(LEDGER_MISSING, 503);
      throw new ToolError(LEDGER_DOWN, 503);
    }
    return res.json();
  }
  const row = (x: unknown) => (Array.isArray(x) ? x[0] : x) as { user_id?: string; session_box?: string; created?: boolean } | null | undefined;
  return {
    async get(keyHash) {
      const r = row(await rpc('agent_identity_get', { p_key_hash: keyHash }));
      return r?.user_id && r.session_box ? { userId: r.user_id, box: r.session_box } : null;
    },
    async claim(ip) {
      const v = await rpc('agent_signup_claim', { p_ip: ip });
      return v === 'ok' || v === 'ip_hour' || v === 'ip_day' || v === 'global_day' ? v : 'global_day';
    },
    async put(keyHash, userId, box) {
      const r = row(await rpc('agent_identity_put', { p_key_hash: keyHash, p_user_id: userId, p_session_box: box }));
      if (!r?.user_id || !r.session_box) throw new ToolError(LEDGER_DOWN, 503);
      return { userId: r.user_id, box: r.session_box, created: !!r.created };
    },
  };
}
