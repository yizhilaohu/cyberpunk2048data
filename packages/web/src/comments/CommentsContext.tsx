/**
 * 评论的全站状态：用哪个后端、当前身份、全站开关、各对象的评论数和表态汇总、我投过的票、称呼、评论篮。
 * 没有 Provider 或没配置后端时 status 为 off，评论入口显示「评论暂未开放」，其余功能照常。
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useData } from '../data/DataContext.tsx';
import { backendMode, DEMO_ADMIN, type BackendEnv } from './config.ts';
import { createMemoryApi } from './memory.ts';
import type { CommentsApi, ReactionValue, Session, Settings, Stats } from './types.ts';

const KEY_NICK = 'qidian.nickname.v1';
const KEY_BASKET = 'qidian.basket.v1';
export const BASKET_MAX = 50;

export interface CommentsValue {
  status: 'off' | 'loading' | 'ready' | 'error';
  api: CommentsApi | null;
  session: Session | null;
  settings: Settings;
  stats: Map<string, Stats>;
  mine: Map<string, ReactionValue>;
  /** 每次改动后加一，列表据此重新读。 */
  rev: number;
  refresh(): void;
  nickname: string;
  setNickname(v: string): void;
  basket: string[];
  inBasket(id: string): boolean;
  toggleBasket(id: string): void;
  clearBasket(): void;
  dataVersion: string;
}

const EMPTY_SETTINGS: Settings = { paused: false, inviteOnly: false };

const DEFAULT: CommentsValue = {
  status: 'off',
  api: null,
  session: null,
  settings: EMPTY_SETTINGS,
  stats: new Map(),
  mine: new Map(),
  rev: 0,
  refresh: () => undefined,
  nickname: '',
  setNickname: () => undefined,
  basket: [],
  inBasket: () => false,
  toggleBasket: () => undefined,
  clearBasket: () => undefined,
  dataVersion: '',
};

const Ctx = createContext<CommentsValue>(DEFAULT);

export function useComments(): CommentsValue {
  return useContext(Ctx);
}

function load(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function save(key: string, v: string | null) {
  try {
    if (v === null) localStorage.removeItem(key);
    else localStorage.setItem(key, v);
  } catch {
    /* 存不了就算了 */
  }
}

/** 按构建配置和地址决定后端；演示模式用内存实现并放几条示例评论。 */
async function pickApi(env: BackendEnv, search: string): Promise<CommentsApi | null> {
  const cfg = backendMode(env, search);
  if (cfg.mode === 'demo') {
    let storage: Storage | undefined;
    try {
      storage = sessionStorage;
    } catch {
      storage = undefined;
    }
    return createMemoryApi({ demo: true, admins: [DEMO_ADMIN], storage, storageKey: 'qidian.demo.comments.v1' });
  }
  if (cfg.mode === 'supabase') {
    const { createSupabaseApi } = await import('./supabase.ts');
    return createSupabaseApi(cfg.url!, cfg.key!);
  }
  return null;
}

export function CommentsProvider({ children, api: given }: { children: ReactNode; api?: CommentsApi | null }) {
  const { model } = useData();
  const [api, setApi] = useState<CommentsApi | null>(given ?? null);
  const [status, setStatus] = useState<CommentsValue['status']>(given === undefined ? 'loading' : given ? 'ready' : 'off');
  const [session, setSession] = useState<Session | null>(null);
  const [settings, setSettings] = useState<Settings>(EMPTY_SETTINGS);
  const [stats, setStats] = useState<Map<string, Stats>>(new Map());
  const [mine, setMine] = useState<Map<string, ReactionValue>>(new Map());
  const [rev, setRev] = useState(0);
  const [nickname, setNick] = useState(() => load(KEY_NICK) ?? '');
  const [basket, setBasket] = useState<string[]>(() => {
    try {
      const v = JSON.parse(load(KEY_BASKET) ?? '[]') as unknown;
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, BASKET_MAX) : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    if (given !== undefined) return;
    let alive = true;
    const env = import.meta.env as unknown as BackendEnv;
    pickApi(env, typeof location === 'undefined' ? '' : location.search).then(
      (a) => {
        if (!alive) return;
        setApi(a);
        setStatus(a ? 'ready' : 'off');
      },
      () => alive && setStatus('error'),
    );
    return () => {
      alive = false;
    };
  }, [given]);

  // 演示模式第一次打开时放几条示例评论（挂在连线最多的几个节点上），免得页面空空的。
  useEffect(() => {
    if (!api?.demo || !('seed' in api)) return;
    const m = api as CommentsApi & { seed(rows: object[]): void; snapshot(): { comments: unknown[] } };
    if (m.snapshot().comments.length) return;
    const hubs = model.bundle.stats.hubs.slice(0, 3);
    const b = model.bundle.nodes;
    const day = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
    const rows: object[] = [];
    hubs.forEach((n, k) => {
      const id = `demo-${k}`;
      rows.push({ id, targetKind: 'node', targetIds: [b.id[n]], targetDirections: [b.direction[n]], type: k === 0 ? '年份偏早' : k === 1 ? '补充文献' : '质疑', body: k === 0 ? '按现在的进展，这件事更可能在三五年后才达到，年份似乎偏早。' : k === 1 ? '可以补一篇近两年的综述作为现状依据。' : '达成标准里的「多数」怎么界定？建议写成可核对的比例。', nickname: ['李工', '', '陈老师'][k], authorDirections: [], createdAt: day(3 - k), status: k === 1 ? '已采纳' : '待处理' });
      if (k === 0) rows.push({ parentId: id, targetKind: 'node', targetIds: [b.id[n]], body: '同意，参考去年的行业报告也是这个判断。', nickname: '游客小周', createdAt: day(1) });
    });
    m.seed(rows);
    setRev((r) => r + 1);
  }, [api, model]);

  useEffect(() => {
    if (!api) return;
    let alive = true;
    void api.getSession().then((s) => alive && setSession(s));
    const off = api.onSessionChange((s) => {
      setSession(s);
      setRev((r) => r + 1);
    });
    return () => {
      alive = false;
      off();
    };
  }, [api]);

  useEffect(() => {
    if (!api) return;
    let alive = true;
    api.getSettings().then((s) => alive && setSettings(s), () => undefined);
    api.stats().then((s) => alive && setStats(s), () => undefined);
    api.myReactions().then((s) => alive && setMine(s), () => undefined);
    return () => {
      alive = false;
    };
  }, [api, rev, session]);

  const refresh = useCallback(() => setRev((r) => r + 1), []);
  const setNickname = useCallback((v: string) => {
    setNick(v);
    save(KEY_NICK, v.trim() ? v.trim() : null);
  }, []);
  const toggleBasket = useCallback((id: string) => {
    setBasket((b) => {
      const next = b.includes(id) ? b.filter((x) => x !== id) : b.length >= BASKET_MAX ? b : [...b, id];
      save(KEY_BASKET, next.length ? JSON.stringify(next) : null);
      return next;
    });
  }, []);
  const clearBasket = useCallback(() => {
    setBasket([]);
    save(KEY_BASKET, null);
  }, []);
  const dataVersion = model.bundle.version.commit || model.bundle.version.label;

  const value = useMemo<CommentsValue>(
    () => ({
      status,
      api,
      session,
      settings,
      stats,
      mine,
      rev,
      refresh,
      nickname,
      setNickname,
      basket,
      inBasket: (id) => basket.includes(id),
      toggleBasket,
      clearBasket,
      dataVersion,
    }),
    [status, api, session, settings, stats, mine, rev, refresh, nickname, setNickname, basket, toggleBasket, clearBasket, dataVersion],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
