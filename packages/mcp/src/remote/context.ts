/**
 * 远程接入点里，一次请求用的工具上下文：
 * - 读：不要身份，用一个不带会话的评论接口（公开密钥）。
 * - 写：要钥匙。钥匙 → 散列 → 账本里的游客身份；会话缓存用钥匙解开，交给评论接口当它的「身份存放处」。
 *   于是写评论、表态用的是这个游客自己的令牌，和网页上的游客走同一套行级权限、限频和暂停开关。
 *   第一次写：先过新建身份的限频，再匿名登录一次，把会话加密后记进账本；以后复用，令牌到期时由评论接口续期，续完存回账本。
 * 不带钥匙的请求调写的工具：拒绝，并告诉对方到网站的接入页领专属网址。
 */
import { createSupabaseApi } from '@cyberpunk2048data/web/comments/supabase.ts';
import type { CommentsApi } from '@cyberpunk2048data/web/comments/types.ts';
import type { GraphData } from '../data.ts';
import { log } from '../log.ts';
import { LIMIT_TEXT, ToolError, type IdentityNotes, type ToolContext } from '../tools.ts';
import type { AdminKeys } from '../admin/db.ts';
import type { AdminSession } from '../admin/tools.ts';
import type { Ledger, Verdict } from './ledger.ts';
import { seal, sha256Hex, unseal } from './secure.ts';

export interface RemoteDeps {
  /** 网站地址，以 / 结尾。 */
  site: string;
  supabaseUrl: string;
  publishableKey: string;
  ledger: Ledger;
  /** 管理员钥匙的会话缓存存回去用。 */
  adminKeys: AdminKeys;
  /** 只连网站和评论服务的 fetch。 */
  fetch: typeof fetch;
  data: GraphData;
  now(): number;
}

export interface Caller {
  key: string | null;
  nickname: string;
  ip: string;
  /**
   * 带的是有效的管理员钥匙（这次请求刚核对过：没作废、主人还在 admins 里）：主人、加密的会话缓存、钥匙的散列，
   * 和改图用的草稿读写、底图。管理员钥匙无效时 key 已经置空（当作没带钥匙），这一项也没有。
   */
  admin?: { userId: string; box: string; keyHash: string; session: AdminSession };
}

/** 评论接口的「身份存放处」：只在这次请求的内存里；有没有被改过（登录了、续期了）记下来，好决定要不要存回账本。 */
export class MemoryStore {
  private items = new Map<string, string>();
  dirty = false;
  constructor(saved?: string) {
    if (saved) {
      try {
        for (const [k, v] of Object.entries(JSON.parse(saved) as Record<string, unknown>)) if (typeof v === 'string') this.items.set(k, v);
      } catch {
        // 解出来不是预期的格式：当作没有会话。
      }
    }
  }
  getItem = (k: string): string | null => this.items.get(k) ?? null;
  setItem = (k: string, v: string): void => {
    if (this.items.get(k) !== v) this.dirty = true;
    this.items.set(k, v);
  };
  removeItem = (k: string): void => {
    if (this.items.delete(k)) this.dirty = true;
  };
  get empty(): boolean {
    return this.items.size === 0;
  }
  dump(): string {
    return JSON.stringify(Object.fromEntries(this.items));
  }
}

const agentPage = (site: string) => `${site}#/agent`;

export const needKey = (site: string) =>
  `这个网址不带钥匙，只能读。要写评论、表态、建议文献，请用户到网站的接入页领一个专属网址（网址里带一把钥匙），再用那个网址接入：${agentPage(site)}`;

const LIMIT_MESSAGE: Record<Exclude<Verdict, 'ok'>, string> = {
  ip_hour: '这个网络最近一小时新建的身份太多了，请过一小时再试。读的工具照常能用；已经写过的专属网址不受影响。',
  ip_day: '这个网络最近一天新建的身份太多了，请明天再试。读的工具照常能用；已经写过的专属网址不受影响。',
  global_day: '今天新发的身份已经到全站上限，暂时不能给新的专属网址建身份，请明天再试。读的工具照常能用；已经写过的专属网址不受影响。',
};
const GONE = (site: string) => `这个专属网址的身份失效了（登录状态续不上）。请用户到接入页换一把钥匙，用新的专属网址接入（会是一个新身份，旧评论不能再改）：${agentPage(site)}`;
const BUSY = '评论服务暂时连不上，身份没能确认，请稍后再试。';
const BROKEN = '这把钥匙解不开已存的身份。请用户到接入页换一把钥匙。';
const ADMIN_GONE = (site: string) => `这把管理员钥匙的登录状态失效了（管理员改过密码、在别处退出了全部登录，或会话过期），写评论用不了；改图的工具照常能用。要恢复写评论，请到网站管理页作废这把钥匙、重新生成一把：${site}#/admin`;

interface State {
  api: CommentsApi;
  store: MemoryStore;
  keyHash: string;
  /** 账本里有没有这把钥匙的身份。 */
  known: boolean;
  userId: string;
}

export function remoteContext(d: RemoteDeps, c: Caller, readApi: CommentsApi): ToolContext {
  const makeApi = (store: MemoryStore) => createSupabaseApi(d.supabaseUrl, d.publishableKey, { fetch: d.fetch, storage: store, noRealtime: true });
  let state: Promise<State> | null = null;

  /** 按钥匙找身份（不新建）。同一次请求里只找一次。 */
  function load(key: string): Promise<State> {
    state ??= (async () => {
      if (c.admin) {
        // 管理员钥匙：会话缓存是生成钥匙时管理员另登录一次得到的，用钥匙加密存在库里；解开就是管理员本人的身份。
        const plain = c.admin.box ? await unseal(key, c.admin.box) : null;
        const store = new MemoryStore(plain ?? undefined);
        return { api: makeApi(store), store, keyHash: c.admin.keyHash, known: true, userId: c.admin.userId };
      }
      const keyHash = await sha256Hex(key);
      const row = await d.ledger.get(keyHash);
      if (!row) {
        const store = new MemoryStore();
        return { api: makeApi(store), store, keyHash, known: false, userId: '' };
      }
      const plain = await unseal(key, row.box);
      if (plain === null) throw new ToolError(BROKEN, 401);
      const store = new MemoryStore(plain);
      return { api: makeApi(store), store, keyHash, known: true, userId: row.userId };
    })();
    return state;
  }

  async function writer(): Promise<CommentsApi> {
    if (!c.key) throw new ToolError(needKey(d.site), 401);
    const key = c.key;
    const s = await load(key);
    if (c.admin) {
      const session = await s.api.getSession().catch(() => null);
      if (!session) throw s.store.empty ? new ToolError(ADMIN_GONE(d.site), 401) : new ToolError(BUSY, 503);
      return s.api;
    }
    if (s.known) {
      // 已有身份：令牌没到期就直接用，到期了评论接口会续（续完由 finish 存回去）。续不上就明说，绝不悄悄换一个身份。
      const session = await s.api.getSession().catch(() => null);
      if (!session) throw s.store.empty ? new ToolError(GONE(d.site), 401) : new ToolError(BUSY, 503);
      return s.api;
    }
    // 第一次写：先过新建身份的限频（数据库里数），再匿名登录一次。
    const verdict = await d.ledger.claim(c.ip);
    if (verdict !== 'ok') throw new ToolError(LIMIT_MESSAGE[verdict], 429);
    let session;
    try {
      session = await s.api.ensureGuest();
    } catch (e) {
      throw new ToolError(e instanceof Error ? e.message : BUSY, 503);
    }
    const saved = await d.ledger.put(s.keyHash, session.userId, await seal(key, s.store.dump()));
    if (saved.userId !== session.userId) {
      // 同一把钥匙的另一个请求抢先建好了：用它的，丢掉刚才这个。
      const plain = await unseal(key, saved.box);
      if (plain === null) throw new ToolError(BROKEN, 401);
      const store = new MemoryStore(plain);
      const next: State = { api: makeApi(store), store, keyHash: s.keyHash, known: true, userId: saved.userId };
      state = Promise.resolve(next);
      return next.api;
    }
    s.known = true;
    s.userId = session.userId;
    s.store.dirty = false;
    return s.api;
  }

  const notes: IdentityNotes = c.admin
    ? {
        fields: { access: '管理员钥匙（钥匙就是管理员身份，不要外传）', admin: true },
        nicknameUnset: '（没设：显示为「管理员」）',
        none: '',
        have: `经这把钥匙写的评论算管理员本人写的（网站上标「管理员」）。另有改图的工具（get_draft 等），改的是草稿，审阅发布在网站管理页：${d.site}#/admin。作废钥匙也在那里。`,
      }
    : c.key
    ? {
        fields: { access: '专属网址（带钥匙；钥匙就是身份，不要外传）' },
        nicknameUnset: '（没设：显示为「游客-XXXX」；可以在接入页生成网址时填称呼，或在写的工具里带 nickname）',
        none: `还没有身份：第一次写评论或表态时会建一个游客身份，和这个专属网址绑在一起（和网页上的游客一样，没有任何特权）。${LIMIT_TEXT}`,
        have: `这个身份跟着专属网址走：换一把钥匙就是新身份（原来写的评论就改不了、删不了了）。换钥匙在网站的接入页：${agentPage(d.site)}`,
      }
    : {
        fields: { access: '只读网址（不带钥匙）' },
        nicknameUnset: '（只读网址用不到称呼）',
        none: needKey(d.site),
        have: '',
      };

  return {
    site: d.site,
    nickname: c.nickname,
    load: () => d.data.load(),
    searchIndex: (l) => d.data.searchIndex(l),
    comments: () => readApi,
    self: async () => (c.key ? (await load(c.key)).api : readApi),
    writer,
    identityNotes: () => notes,
    now: d.now,
    ...(c.admin ? { admin: c.admin.session } : {}),
    async finish() {
      if (!c.key || !state) return;
      const s = await state.catch(() => null);
      // 令牌续过期了：把新的会话加密存回账本。会话被清掉的（续不上）不存。
      if (!s || !s.known || !s.store.dirty || s.store.empty) return;
      try {
        const box = await seal(c.key, s.store.dump());
        if (c.admin) await d.adminKeys.putSession(c.admin.keyHash, box);
        else await d.ledger.put(s.keyHash, s.userId, box);
        s.store.dirty = false;
      } catch (e) {
        log('续期后的会话没能存回账本：', (e as Error).message);
      }
    },
  };
}
