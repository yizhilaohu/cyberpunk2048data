/**
 * 评论后端用哪个：
 * - 地址里带 `?demo` → 演示模式（内存实现，数据存在这个标签页的 sessionStorage 里；`?demo=off` 退出）；
 * - 构建时配置了 VITE_SUPABASE_URL 和 VITE_SUPABASE_ANON_KEY → Supabase；
 * - 都没有 → 关着：评论入口显示「评论暂未开放」，其余功能照常。
 */
export type BackendMode = 'off' | 'supabase' | 'demo';

export const DEMO_FLAG = 'qidian.demo.v1';

/** 演示账号：只在演示模式（内存实现）里有效，登录页上会写出来。 */
export const DEMO_ADMIN = { email: 'admin@demo.local', password: 'demo-admin' };

export interface BackendEnv {
  VITE_SUPABASE_URL?: string;
  VITE_SUPABASE_ANON_KEY?: string;
}

function session(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}

export function backendMode(env: BackendEnv, search: string): { mode: BackendMode; url?: string; key?: string } {
  const store = session();
  const q = new URLSearchParams(search);
  if (q.has('demo')) {
    if (q.get('demo') === 'off') store?.removeItem(DEMO_FLAG);
    else store?.setItem(DEMO_FLAG, '1');
  }
  if (store?.getItem(DEMO_FLAG) === '1') return { mode: 'demo' };
  const url = env.VITE_SUPABASE_URL?.trim();
  const key = env.VITE_SUPABASE_ANON_KEY?.trim();
  if (url && key) return { mode: 'supabase', url, key };
  return { mode: 'off' };
}
