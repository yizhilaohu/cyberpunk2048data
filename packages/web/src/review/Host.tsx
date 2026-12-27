/**
 * 审核台放进某个页面时的外壳（单独一块代码，用到时才载入）：
 * 认登录的管理员、开这台电脑上的标记仓库（每个账号一个，整个网站打开期间一直用同一个），
 * 把地址里的 b（哪一批）、card（哪张卡）接到审核台上；手上只有按记录列的改前改后时先拼一份轻量清单。
 */
import { ChangeListError, parseChangeList, type ChangeList, type SourceKind } from '@cyberpunk2048data/graph-core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useComments } from '../comments/CommentsContext.tsx';
import type { CommentsApi } from '../comments/types.ts';
import { href, navigate, parseHash, useRoute } from '../router.ts';
import { useCommentList } from '../components/Comments.tsx';
import { commentIdsIn } from '../lib/comment-loop.ts';
import { ExtrasContext, type DeskExtras } from './CardView.tsx';
import { VersionComments, type VersionRespond } from './CommentParts.tsx';
import { linkComments, withCommentHints } from './comments.ts';
import { COMPACT_MAX, recordFp, subRecords } from './model.ts';
import ReviewDesk from './ReviewDesk.tsx';
import { lightChangeList, type LightInput } from './light.ts';
import { MarkStore } from './marks.ts';

export interface HostProps {
  /** 完整的清单；没有就给 raw（网站文件、接入点给的，还没查过的 JSON），再没有就给 light。 */
  list?: ChangeList | null;
  raw?: unknown;
  light?: LightInput | null;
  focus?: ReadonlySet<string>;
  /** 测试用。 */
  compactMax?: number;
  /** 来源关联的评论（草稿记下要回应的）；PR、版本、清单文件从说明里的「评论：<编号>」认。 */
  linked?: readonly string[];
  /** 审到哪了（发布草稿前核对用）；没登录管理员不报。 */
  onStatus?(s: DeskStatus): void;
  /** 从草稿里拿掉一处（只有进行中的草稿给）。 */
  remove?: DeskExtras['remove'];
  /** 版本页：列出这个版本动过、还待处理的评论，勾选后回应。 */
  respond?: VersionRespond;
}

/** 审核台上现在标了什么。 */
export interface DeskStatus {
  /** 全铺在一页上的小清单：不为没标记提醒。 */
  compact: boolean;
  /** 还在从数据库读标记。 */
  syncing: boolean;
  /** 标成有问题的（我的和别的审核员的），整张卡或单条线。 */
  problems: { id: string; title: string; note: string; by: string }[];
  /** 带提示、我还没标的卡有几张。 */
  hintedLeft: number;
}

export function deskStatus(list: ChangeList, marks: MarkStore, compactMax = COMPACT_MAX): DeskStatus {
  const problems: DeskStatus['problems'] = [];
  let hintedLeft = 0;
  for (const c of list.cards) {
    const each = (fp: string | undefined, id: string, title: string) => {
      const mine = marks.get(fp);
      if (mine?.verdict === 'problem') problems.push({ id, title, note: mine.note, by: '' });
      for (const o of marks.othersOf(fp)) if (o.verdict === 'problem') problems.push({ id, title, note: o.note, by: o.label });
    };
    each(c.fp, c.records[0]?.temp ?? c.key, c.title);
    for (const id of subRecords(c, list)) {
      const r = c.records.find((x) => x.id === id);
      each(recordFp(c, id), r?.temp ?? id, `在 ${c.records[0]?.temp ?? c.key} 的卡里`);
    }
    if ((c.hints.length || c.records.some((r) => marks.hintsOf(r.fp).length)) && !marks.verdict(c.fp)) hintedLeft++;
  }
  // 同一条线会出现在两头新节点的两张卡里：只说一次。
  const seen = new Set<string>();
  return { compact: list.cards.length <= compactMax, syncing: marks.state === 'syncing', problems: problems.filter((p) => !seen.has(`${p.id}|${p.by}`) && !!seen.add(`${p.id}|${p.by}`)), hintedLeft };
}

const stores = new Map<string, MarkStore>();

function localStore(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** 这个管理员的标记仓库（不是管理员就没有）。 */
export function markStoreFor(userId: string, api: CommentsApi | null): MarkStore {
  const key = `${userId}:${api?.demo ? 'demo' : 'live'}`;
  let s = stores.get(key);
  if (!s) {
    // 演示模式不连数据库：标记只存在这台电脑上。
    const remote = !api?.demo && api?.reviewGet && api.reviewSave ? { get: api.reviewGet.bind(api), save: api.reviewSave.bind(api) } : null;
    s = new MarkStore({ userId, storage: localStore(), remote, demo: !!api?.demo });
    stores.set(key, s);
  }
  return s;
}

/** 测试用：清掉标记仓库。 */
export function resetMarkStores(): void {
  stores.clear();
}

export function useMarkStore(): MarkStore | null {
  const { session, api } = useComments();
  const store = useMemo(() => (session?.isAdmin && !session.isAnonymous ? markStoreFor(session.userId, api) : null), [session, api]);
  // 离开这个标签页时把没传的赶紧传掉；回到这个标签页、网络恢复时接着读、接着传（见 resume）。
  useEffect(() => {
    if (!store) return;
    const retry = () => void (document.visibilityState === 'hidden' ? store.flush() : store.resume());
    window.addEventListener('online', retry);
    document.addEventListener('visibilitychange', retry);
    return () => {
      window.removeEventListener('online', retry);
      document.removeEventListener('visibilitychange', retry);
    };
  }, [store]);
  return store;
}

interface DeskAt {
  batch: string | null;
  card: string | null;
}

/** 两次写地址至少隔多久（毫秒）。Chrome 每 10 秒只让换 200 次地址，超了就悄悄丢掉。 */
const ADDRESS_GAP = 250;

const deskAt = (params: URLSearchParams): DeskAt => ({ batch: params.get('b'), card: params.get('card') });

/**
 * 看哪一批、哪张卡：先改页面里的状态，地址随后写（隔得太近的合成一次）。
 * 地址只是记下位置，不是换卡的开关：按住 J 连翻时地址写不过来，卡片照样往前走。
 * 地址被别处改了（后退、前进、点了别的链接）就听地址的。
 */
export function useDeskAddress(): DeskAt & { nav(next: Partial<DeskAt>, opts?: { replace?: boolean }): void } {
  const route = useRoute();
  const path = route.path.join('/');
  const [pending, setPending] = useState<DeskAt | null>(null);
  const url = deskAt(route.params);
  const now = pending ?? url;
  const st = useRef({ pending: null as DeskAt | null, push: false, wroteAt: -Infinity, wrote: null as string | null, timer: null as ReturnType<typeof setTimeout> | null, path });
  st.current.path = path;

  const write = useCallback(() => {
    const s = st.current;
    if (s.timer) clearTimeout(s.timer);
    s.timer = null;
    const want = s.pending;
    if (!want) return;
    const at = parseHash(location.hash);
    if (at.path.join('/') !== s.path) return; // 已经离开这一页了
    const p = new URLSearchParams(at.params);
    for (const [k, v] of [
      ['b', want.batch],
      ['card', want.card],
    ] as const) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    s.wroteAt = Date.now();
    const target = href(s.path, p);
    s.wrote = target.replace(/^#/, '');
    try {
      navigate(target, { replace: !s.push });
    } catch {
      // 有的浏览器写得太勤会抛错：等会儿再写
    }
    const got = deskAt(parseHash(location.hash).params);
    if ((got.batch || null) === (want.batch || null) && (got.card || null) === (want.card || null)) {
      s.push = false;
      s.pending = null;
      setPending((x) => (x === want ? null : x));
    } else s.timer = setTimeout(write, 1000);
  }, []);

  // 地址被别处改了：丢掉还没写的，听地址的。自己写的不算。
  useEffect(() => {
    const s = st.current;
    if (s.wrote === route.raw) return;
    s.wrote = null;
    if (s.timer) clearTimeout(s.timer);
    s.timer = null;
    s.pending = null;
    s.push = false;
    setPending(null);
  }, [route.raw]);

  // 刷新、关掉页面以前把最后一次写上；离开这个部件就不写了。
  useEffect(() => {
    window.addEventListener('pagehide', write);
    return () => {
      window.removeEventListener('pagehide', write);
      if (st.current.timer) clearTimeout(st.current.timer);
      st.current.timer = null;
    };
  }, [write]);

  const nav = useCallback(
    (next: Partial<DeskAt>, opts: { replace?: boolean } = {}) => {
      const s = st.current;
      const cur = s.pending ?? deskAt(parseHash(location.hash).params);
      const want: DeskAt = { batch: next.batch === undefined ? cur.batch : next.batch || null, card: next.card === undefined ? cur.card : next.card || null };
      // 打开一张卡记进历史（浏览器的后退回到列表），其余的（换批次、上一张下一张）不记。
      if (!(opts.replace ?? !(want.card && !cur.card))) s.push = true;
      s.pending = want;
      setPending(want);
      const wait = ADDRESS_GAP - (Date.now() - s.wroteAt);
      if (wait <= 0) write();
      else s.timer ??= setTimeout(write, wait);
    },
    [write],
  );
  return { batch: now.batch, card: now.card, nav };
}

/** 全部评论（管理员才读）：卡片上列相关的。 */
const ALL_COMMENTS = { limit: 5000 };
const NO_LINKED: readonly string[] = [];

export default function ReviewHost({ list: given, raw, light, focus, compactMax, linked = NO_LINKED, onStatus, remove, respond }: HostProps) {
  const marks = useMarkStore();
  const comments = useCommentList(marks ? ALL_COMMENTS : null);
  const made = useMemo((): { list: ChangeList | null; error?: string } => {
    if (given) return { list: given };
    if (raw !== undefined && raw !== null) {
      try {
        return { list: parseChangeList(raw) };
      } catch (e) {
        // 清单坏了：有按记录列的改前改后就退回轻量清单，并说一句。
        const error = e instanceof ChangeListError ? e.message : '修改清单读不出来。';
        return { list: light ? lightChangeList(light) : null, error };
      }
    }
    return { list: light ? lightChangeList(light) : null };
  }, [given, raw, light]);
  const plain = made.list;
  const rows = marks ? comments.rows : null;
  const links = useMemo(() => (plain && rows ? linkComments(plain, rows, [...new Set([...linked, ...commentIdsIn(plain.source.note)])]) : null), [plain, rows, linked]);
  const list = useMemo(() => (plain && links ? withCommentHints(plain, links) : plain), [plain, links]);
  const extras = useMemo<DeskExtras>(() => ({ links, ...(remove ? { remove } : {}) }), [links, remove]);
  useEffect(() => {
    if (!list || !marks || !onStatus) return;
    const tell = () => onStatus(deskStatus(list, marks, compactMax));
    tell();
    return marks.subscribe(tell);
  }, [list, marks, onStatus, compactMax]);
  const { batch, card, nav } = useDeskAddress();
  if (!list) return made.error ? <p className="rv-empty" role="alert">{made.error}</p> : null;
  const source: { kind: SourceKind; ref: string } = { kind: list.source.kind, ref: list.source.ref };
  return (
    <>
      {made.error ? (
        <p className="rv-alert is-note" role="alert">
          {made.error} 下面是按改动记录拼的简单清单。
        </p>
      ) : null}
      {respond && marks && rows && plain ? <VersionComments v={respond} list={plain} rows={rows} onDone={comments.reload} /> : null}
      <ExtrasContext.Provider value={extras}>
        <ReviewDesk list={list} marks={marks} source={source} focus={focus} batch={batch} card={card} nav={nav} compactMax={compactMax} />
      </ExtrasContext.Provider>
    </>
  );
}
