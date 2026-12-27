/**
 * 评论的全站状态：用哪个后端、当前身份、全站开关、各对象的评论数和表态汇总、我投过的票、称呼、评论篮。
 * 没有 Provider 或没配置后端时 status 为 off，评论入口显示「评论暂未开放」，其余功能照常。
 *
 * 写操作（发评论、改、删、表态、管理员改状态和隐藏）都先在本机生效，再发给后端：
 * - 表态的数字和按钮立刻变；后端拒绝了就退回去。
 * - 发出的评论立刻出现在列表里，标「发送中」；成功后换成后端回来的那一行，失败就标「没发出去」，可以重试或放弃。
 * - 写完不重新读整个列表，列表按「补丁」就地更新（subscribe）。只有换了账号（管理员登录、退出）才重新读。
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useData } from '../data/DataContext.tsx';
import { again } from '../lib/steady.ts';
import { backendMode, DEMO_ADMIN, type BackendEnv } from './config.ts';
import { createMemoryApi } from './memory.ts';
import { CommentsError, MSG, targetKey, type CommentRow, type CommentsApi, type CommentStatus, type ListQuery, type NewComment, type ReactionValue, type ReactMeta, type Session, type Settings, type Stats, type Target } from './types.ts';

/** 列表的就地更新：换上（或加上）一行；拿掉一行（放弃没发出去的评论）。replaces 是被换掉的本机临时编号。 */
export type Patch = { op: 'upsert'; row: CommentRow; replaces?: string } | { op: 'drop'; id: string };

export function errorText(e: unknown): string {
  if (e instanceof CommentsError) return e.message;
  return MSG.generic;
}

/** 一行评论属不属于某个列表（和后端的筛选一致）。 */
export function rowMatches(q: ListQuery, r: CommentRow): boolean {
  if (q.targetKey && r.targetKey !== q.targetKey) return false;
  if (q.targetKeys && !q.targetKeys.includes(r.targetKey)) return false;
  if (q.inGroupWith && !(r.targetKind === 'group' && r.targetIds.includes(q.inGroupWith))) return false;
  return true;
}

/** 把补丁打到列表上（列表按时间从新到旧）。 */
export function applyPatch(rows: readonly CommentRow[], p: Patch, q: ListQuery): CommentRow[] {
  if (p.op === 'drop') return rows.filter((r) => r.id !== p.id);
  const k = rows.findIndex((r) => r.id === p.row.id || (!!p.replaces && r.id === p.replaces));
  if (k >= 0) {
    const next = rows.slice();
    next[k] = p.row;
    return next;
  }
  return rowMatches(q, p.row) ? [p.row, ...rows] : [...rows];
}

const KEY_NICK = 'qidian.nickname.v1';
const KEY_BASKET = 'qidian.basket.v1';
export const BASKET_MAX = 50;

export interface CommentsValue {
  status: 'off' | 'loading' | 'ready' | 'error';
  api: CommentsApi | null;
  session: Session | null;
  /** 登录状态读完了没有。读完以前 session 是 null，不等于没登录。 */
  sessionKnown: boolean;
  settings: Settings;
  stats: Map<string, Stats>;
  mine: Map<string, ReactionValue>;
  /** 换了账号或手动刷新时加一，列表据此重新读。写操作不加（列表靠补丁更新）。 */
  rev: number;
  refresh(): void;
  /** 管理员改了全站开关后，直接用新的值（不重新读）。 */
  applySettings(s: Settings): void;
  /** 评论数和表态汇总读到了没有（读不出来时界面不显示数字）。 */
  statsState: 'loading' | 'ready' | 'error';
  /** 订阅本机的写操作，列表据此就地更新。 */
  subscribe(fn: (p: Patch) => void): () => void;
  /** 还在发送或没发出去的评论（列表重新读时要并进去）。 */
  localRows(): CommentRow[];
  /** 发评论：立刻出现在列表里（发送中），成功后换成后端的那一行。回复要给原评论。返回后端的行，失败返回 null。 */
  createComment(c: NewComment, parent?: CommentRow): Promise<CommentRow | null>;
  retryComment(id: string): void;
  discardComment(id: string): void;
  /** 改、删、改状态、隐藏：先在本机生效，失败退回。返回错误说明，成功返回 null。 */
  editComment(row: CommentRow, body: string): Promise<string | null>;
  removeComment(row: CommentRow): Promise<string | null>;
  setCommentStatus(row: CommentRow, status: CommentStatus): Promise<string | null>;
  setCommentHidden(row: CommentRow, hidden: boolean): Promise<string | null>;
  /** 作者本人对回应的确认：confirmed 确认没问题；disputed 还有问题（状态回到「待处理」）。返回错误说明，成功返回 null。 */
  ackComment(row: CommentRow, value: 'confirmed' | 'disputed'): Promise<string | null>;
  /** 表态：数字立刻变，失败退回。meta 里给段的成员；数据版本和指纹这里补上。返回错误说明，成功返回 null。 */
  react(target: Target, value: ReactionValue | null, meta?: ReactMeta): Promise<string | null>;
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
  sessionKnown: true,
  settings: EMPTY_SETTINGS,
  stats: new Map(),
  mine: new Map(),
  rev: 0,
  refresh: () => undefined,
  statsState: 'loading',
  applySettings: () => undefined,
  subscribe: () => () => undefined,
  localRows: () => [],
  createComment: async () => null,
  retryComment: () => undefined,
  discardComment: () => undefined,
  editComment: async () => MSG.generic,
  removeComment: async () => MSG.generic,
  setCommentStatus: async () => MSG.generic,
  setCommentHidden: async () => MSG.generic,
  ackComment: async () => MSG.generic,
  react: async () => MSG.generic,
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

/**
 * 同一种后端整个网页只建一个。开发模式下 React 的 StrictMode 会把副作用跑两遍，不缓存就会建两个
 * Supabase 客户端（控制台警告 Multiple GoTrueClient instances）；正式构建里副作用只跑一遍，本来就只有一个。
 */
let picked: { key: string; api: Promise<CommentsApi | null> } | null = null;

/** 按构建配置和地址决定后端；演示模式用内存实现并放几条示例评论。 */
function pickApi(env: BackendEnv, search: string): Promise<CommentsApi | null> {
  const cfg = backendMode(env, search);
  const key = `${cfg.mode}|${cfg.url ?? ''}|${cfg.key ?? ''}`;
  if (picked?.key !== key) {
    const api = makeApi(cfg);
    api.catch(() => {
      if (picked?.api === api) picked = null; // 载入失败（例如网络断了取不到代码）下次再试
    });
    picked = { key, api };
  }
  return picked.api;
}

async function makeApi(cfg: ReturnType<typeof backendMode>): Promise<CommentsApi | null> {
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
    const { createSupabaseApi } = await again(() => import('./supabase.ts'));
    return createSupabaseApi(cfg.url!, cfg.key!);
  }
  return null;
}

const sameSession = (a: Session | null, b: Session | null) => a === b || (!!a && !!b && a.userId === b.userId && a.isAdmin === b.isAdmin && a.isAnonymous === b.isAnonymous && a.email === b.email);

/** 对象内容的指纹（只有节点、连线、终局有）。 */
const FP_KINDS = new Set(['node', 'edge', 'ending']);

export function CommentsProvider({ children, api: given }: { children: ReactNode; api?: CommentsApi | null }) {
  const data = useData();
  const { model } = data;
  const [api, setApi] = useState<CommentsApi | null>(given ?? null);
  const [status, setStatus] = useState<CommentsValue['status']>(given === undefined ? 'loading' : given ? 'ready' : 'off');
  const [session, setSession] = useState<Session | null>(null);
  const [sessionKnown, setSessionKnown] = useState(false);
  const [settings, setSettings] = useState<Settings>(EMPTY_SETTINGS);
  const [stats, setStats] = useState<Map<string, Stats>>(new Map());
  const [statsState, setStatsState] = useState<CommentsValue['statsState']>('loading');
  const [mine, setMine] = useState<Map<string, ReactionValue>>(new Map());
  const [rev, setRev] = useState(0);
  const sessionRef = useRef<Session | null>(null);
  const mineRef = useRef(mine);
  mineRef.current = mine;
  const listeners = useRef(new Set<(p: Patch) => void>());
  const local = useRef(new Map<string, { row: CommentRow; input: NewComment }>());
  const seq = useRef(0);
  // 表态：每个对象后端最后确认的值、最新一次操作的序号、排队中的请求（同一个对象的表态按顺序发）。
  const confirmed = useRef(new Map<string, ReactionValue | null>());
  const latest = useRef(new Map<string, number>());
  const queue = useRef(new Map<string, Promise<unknown>>());
  const reasonSeen = useRef(new Set<string>());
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
    // 换了账号（管理员登录、退出）才重新读：看得到的评论和投过的票都变了。
    // 第一次写评论或表态时拿到游客身份不算——新游客没有投过票、也没有隐藏的评论，不用重读。
    const take = (s: Session | null) => {
      if (!alive) return;
      setSessionKnown(true);
      const prev = sessionRef.current;
      // 切走再切回来、令牌续期时，登录服务会把同一个人再报一遍：不当成换了人，免得页面跟着重画。
      if (sameSession(prev, s)) return;
      sessionRef.current = s;
      setSession(s);
      const changed = (prev?.userId ?? null) !== (s?.userId ?? null);
      if (changed && !(prev === null && s?.isAnonymous)) setRev((r) => r + 1);
    };
    void api.getSession().then(
      (s) => {
        if (!alive) return;
        if (sessionRef.current === null && s) {
          sessionRef.current = s;
          setSession(s);
        }
        setSessionKnown(true);
      },
      () => alive && setSessionKnown(true),
    );
    const off = api.onSessionChange(take);
    return () => {
      alive = false;
      off();
    };
  }, [api]);

  // 全站开关、评论数和表态汇总、我投过的票：同时去取。
  useEffect(() => {
    if (!api) return;
    let alive = true;
    setStatsState((s) => (s === 'ready' ? s : 'loading'));
    api.getSettings().then((s) => alive && setSettings(s), () => undefined);
    api.stats().then(
      (s) => {
        if (!alive) return;
        reasonSeen.current = new Set();
        setStats(s);
        setStatsState('ready');
      },
      () => alive && setStatsState('error'),
    );
    api.myReactions().then(
      (s) => {
        if (!alive) return;
        confirmed.current = new Map();
        setMine(s);
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [api, rev]);

  const refresh = useCallback(() => setRev((r) => r + 1), []);

  const emit = useCallback((p: Patch) => {
    for (const fn of listeners.current) fn(p);
  }, []);
  const subscribe = useCallback((fn: (p: Patch) => void) => {
    listeners.current.add(fn);
    return () => void listeners.current.delete(fn);
  }, []);
  const localRows = useCallback(() => [...local.current.values()].map((x) => x.row), []);

  /** 某个对象的评论数加减（隐藏的、删掉的不算）。 */
  const bump = useCallback((key: string, d: number) => {
    setStats((prev) => {
      const m = new Map(prev);
      const s = { ...(m.get(key) ?? { comments: 0, agree: 0, doubt: 0 }) };
      s.comments = Math.max(0, s.comments + d);
      m.set(key, s);
      return m;
    });
  }, []);

  /** 对象内容的指纹：现状还没取到就等一下（同源的静态文件，很快）；取不到就不带。 */
  const fpOf = useCallback(
    async (kind: string, id: string | undefined) => {
      if (!FP_KINDS.has(kind) || !id) return '';
      try {
        return (await data.history()).fp(kind, id);
      } catch {
        return '';
      }
    },
    [data],
  );

  const send = useCallback(
    async (tmpId: string): Promise<CommentRow | null> => {
      const item = local.current.get(tmpId);
      if (!api || !item) return null;
      const { row, input } = item;
      try {
        await api.ensureGuest();
        const targetFp = input.parentId ? '' : await fpOf(input.target!.kind, input.target!.ids[0]);
        const saved = await api.create(targetFp ? { ...input, targetFp } : input);
        local.current.delete(tmpId);
        emit({ op: 'upsert', row: saved, replaces: tmpId });
        // 对一段选的原因：汇总里的「被选得最多的原因」也就地加上（同一个人同一个原因只算一次）。
        const fresh = saved.tags.filter((t) => !reasonSeen.current.has(`${saved.targetKey}|${t}`));
        if (fresh.length) {
          for (const t of fresh) reasonSeen.current.add(`${saved.targetKey}|${t}`);
          setStats((prev) => {
            const m = new Map(prev);
            const st = { ...(m.get(saved.targetKey) ?? { comments: 0, agree: 0, doubt: 0 }) };
            st.reasons = { ...(st.reasons ?? {}) };
            for (const t of fresh) st.reasons[t] = (st.reasons[t] ?? 0) + 1;
            m.set(saved.targetKey, st);
            return m;
          });
        }
        return saved;
      } catch (e) {
        const failed = { ...row, local: { state: 'failed' as const, error: errorText(e) } };
        local.current.set(tmpId, { row: failed, input });
        emit({ op: 'upsert', row: failed });
        bump(row.targetKey, -1);
        return null;
      }
    },
    [api, emit, bump, fpOf],
  );

  const createComment = useCallback(
    async (c: NewComment, parent?: CommentRow) => {
      const target: Target | undefined = parent ? { kind: parent.targetKind, ids: parent.targetIds } : c.target;
      if (!target) return null;
      const t = new Date().toISOString();
      const segTop = !c.parentId && target.kind === 'segment';
      const ids = target.kind === 'group' ? [...new Set(target.ids)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)) : [...target.ids];
      const s = sessionRef.current;
      const row: CommentRow = {
        id: `local-${++seq.current}`,
        authorId: s?.userId ?? '',
        targetKind: target.kind,
        targetIds: ids,
        targetKey: targetKey({ kind: target.kind, ids }),
        targetDirections: parent ? parent.targetDirections : c.targetDirections,
        parentId: c.parentId ?? null,
        type: c.parentId ? null : (c.type ?? '其他'),
        body: c.body.trim(),
        nickname: c.nickname.trim(),
        authorDirections: [...c.authorDirections],
        dataVersion: c.dataVersion,
        status: '待处理',
        hidden: false,
        deleted: false,
        createdAt: t,
        updatedAt: t,
        editedAt: null,
        members: segTop ? [...(c.members ?? [])] : [],
        tags: segTop ? [...new Set(c.tags ?? [])].sort() : [],
        flaggedIds: segTop ? [...new Set(c.flaggedIds ?? [])].sort() : [],
        byAdmin: !!s?.isAdmin,
        targetFp: parent ? parent.targetFp : '',
        source: c.source ?? '',
        reference: !c.parentId && c.reference ? c.reference : null,
        local: { state: 'sending' },
      };
      local.current.set(row.id, { row, input: c });
      emit({ op: 'upsert', row });
      bump(row.targetKey, 1);
      return send(row.id);
    },
    [emit, bump, send],
  );

  const retryComment = useCallback(
    (id: string) => {
      const item = local.current.get(id);
      if (!item) return;
      const row = { ...item.row, local: { state: 'sending' as const } };
      local.current.set(id, { row, input: item.input });
      emit({ op: 'upsert', row });
      bump(row.targetKey, 1);
      void send(id);
    },
    [emit, bump, send],
  );

  const discardComment = useCallback(
    (id: string) => {
      local.current.delete(id);
      emit({ op: 'drop', id });
    },
    [emit],
  );

  /** 改一行：先换成 next（标「保存中」），后端回来就换成后端的；失败换回原来的。count 是评论数的变化。 */
  const change = useCallback(
    async (row: CommentRow, next: CommentRow, call: (a: CommentsApi) => Promise<CommentRow>, count = 0): Promise<string | null> => {
      if (!api) return MSG.generic;
      emit({ op: 'upsert', row: { ...next, local: { state: 'saving' } } });
      if (count) bump(row.targetKey, count);
      try {
        const saved = await call(api);
        emit({ op: 'upsert', row: saved });
        return null;
      } catch (e) {
        emit({ op: 'upsert', row });
        if (count) bump(row.targetKey, -count);
        return errorText(e);
      }
    },
    [api, emit, bump],
  );
  const counted = (r: CommentRow) => !r.hidden && !r.deleted;
  const editComment = useCallback((row: CommentRow, body: string) => change(row, { ...row, body: body.trim(), editedAt: new Date().toISOString() }, (a) => a.edit(row.id, body)), [change]);
  const removeComment = useCallback((row: CommentRow) => change(row, { ...row, deleted: true, body: '' }, (a) => a.remove(row.id), counted(row) ? -1 : 0), [change]);
  const setCommentStatus = useCallback((row: CommentRow, status: CommentStatus) => change(row, { ...row, status }, (a) => a.setStatus(row.id, status)), [change]);
  const ackComment = useCallback(
    (row: CommentRow, value: 'confirmed' | 'disputed') =>
      change(row, { ...row, authorAck: value, authorAckAt: new Date().toISOString(), status: value === 'disputed' ? '待处理' : row.status }, async (a) => ({ ...row, ...(await a.ack(row.id, value)) })),
    [change],
  );
  const setCommentHidden = useCallback(
    (row: CommentRow, hidden: boolean) => change(row, { ...row, hidden }, (a) => a.setHidden(row.id, hidden), row.deleted || hidden === row.hidden ? 0 : hidden ? -1 : 1),
    [change],
  );

  /** 我的票从 from 换成 to：本机的「我投的」和汇总数字一起改。 */
  const moveVote = useCallback((key: string, from: ReactionValue | null, to: ReactionValue | null) => {
    if (from === to) return;
    setMine((prev) => {
      const m = new Map(prev);
      if (to) m.set(key, to);
      else m.delete(key);
      mineRef.current = m;
      return m;
    });
    setStats((prev) => {
      const m = new Map(prev);
      const s = { ...(m.get(key) ?? { comments: 0, agree: 0, doubt: 0 }) };
      if (from) s[from === '合理' ? 'agree' : 'doubt'] = Math.max(0, s[from === '合理' ? 'agree' : 'doubt'] - 1);
      if (to) s[to === '合理' ? 'agree' : 'doubt'] += 1;
      m.set(key, s);
      return m;
    });
  }, []);

  const react = useCallback(
    (target: Target, value: ReactionValue | null, meta?: ReactMeta): Promise<string | null> => {
      if (!api) return Promise.resolve(MSG.generic);
      const key = targetKey(target);
      const prev = mineRef.current.get(key) ?? null;
      if (!confirmed.current.has(key)) confirmed.current.set(key, prev);
      moveVote(key, prev, value);
      const my = ++seq.current;
      latest.current.set(key, my);
      const run = async (): Promise<string | null> => {
        // 排队期间又点了别的：只发最后一次。
        if (latest.current.get(key) !== my) return null;
        try {
          await api.ensureGuest();
          const fp = await fpOf(target.kind, target.ids[0]);
          await api.react(target, value, { ...meta, dataVersion: model.bundle.version.commit || model.bundle.version.label, fp });
          confirmed.current.set(key, value);
          return null;
        } catch (e) {
          if (latest.current.get(key) === my) moveVote(key, mineRef.current.get(key) ?? null, confirmed.current.get(key) ?? null);
          return errorText(e);
        }
      };
      const p = (queue.current.get(key) ?? Promise.resolve()).then(run, run);
      queue.current.set(key, p);
      return p;
    },
    [api, moveVote, fpOf, model],
  );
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
      sessionKnown,
      settings,
      stats,
      mine,
      rev,
      refresh,
      statsState,
      applySettings: setSettings,
      subscribe,
      localRows,
      createComment,
      retryComment,
      discardComment,
      editComment,
      removeComment,
      setCommentStatus,
      setCommentHidden,
      ackComment,
      react,
      nickname,
      setNickname,
      basket,
      inBasket: (id) => basket.includes(id),
      toggleBasket,
      clearBasket,
      dataVersion,
    }),
    [status, api, session, sessionKnown, settings, stats, mine, rev, refresh, statsState, subscribe, localRows, createComment, retryComment, discardComment, editComment, removeComment, setCommentStatus, setCommentHidden, ackComment, react, nickname, setNickname, basket, toggleBasket, clearBasket, dataVersion],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
