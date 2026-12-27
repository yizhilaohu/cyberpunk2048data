/**
 * 审核台：一个部件，四个来源（改图草稿、PR、版本、清单文件）都用它。
 *
 * - 规模自适应：十来张卡以内直接铺在一页上；多了才用「总览 + 逐条审」（左边清单、右边卡片）。
 * - 地址里记着看哪一批（b）、哪张卡（card），刷新、后退、分享都回到同一张；页面负责读写地址，这里只调 nav。
 * - 标记栏只给登录的管理员（marks 不为空）；没登录的看不到标记栏和别人的标记。
 * - 标记标的是改动本身；提示只供参考，每条写明是谁说的。点「没问题」等于同意了什么，按钮上方写着，跟着变。
 * - 快捷键：1 2 3 标记，J K（或 ↓ ↑）下一张、上一张，R 随机抽一张没标的，/ 搜索，Esc 关浮层。
 */
import { memo, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { Card, ChangeList, SourceKind } from '@cyberpunk2048data/graph-core';
import { Icon } from '../components/Icon.tsx';
import { useData } from '../data/DataContext.tsx';
import { nodeHref } from '../router.ts';
import { CardView, ExtrasContext, RefContext, StateChip, useSeen, type RefApi } from './CardView.tsx';
import { MissedComments } from './CommentParts.tsx';
import type { MarkStore } from './marks.ts';
import {
  applyFilters,
  batchOf,
  BATCHES,
  cardFor,
  cardOwners,
  cardState,
  COMPACT_MAX,
  exportText,
  focusCards,
  NO_FILTERS,
  okMeans,
  recordFp,
  sortCards,
  STATE_TEXT,
  subRecords,
  VERDICT_KEY,
  VERDICT_TEXT,
  type Filters,
  type Verdict,
} from './model.ts';
import { Overview } from './Overview.tsx';
import '../styles/review.css';

export interface DeskProps {
  list: ChangeList;
  /** 登录的管理员才有；为空就不显示标记栏和别人的标记。 */
  marks: MarkStore | null;
  /** 标记记在哪个来源里（整摞 PR 时按卡片记最后动它的那个）。 */
  source: { kind: SourceKind; ref: string };
  focus?: ReadonlySet<string>;
  batch: string | null;
  card: string | null;
  nav(next: { batch?: string | null; card?: string | null }, opts?: { replace?: boolean }): void;
  /** 测试用：铺在一页上的上限。 */
  compactMax?: number;
}

const fmt = (n: number) => n.toLocaleString('en-US');

function useMarksVersion(marks: MarkStore | null): number {
  return useSyncExternalStore(
    useCallback((cb: () => void) => (marks ? marks.subscribe(cb) : () => undefined), [marks]),
    () => marks?.version ?? 0,
    () => marks?.version ?? 0,
  );
}

const sourceFor = (c: Card, source: { kind: SourceKind; ref: string }) => (c.owner ? { kind: source.kind, ref: c.owner } : source);

// ---------------------------------------------------------------- 编号的浮层

function RefLayer({ list, onCard, children }: { list: ChangeList; onCard(key: string): void; children: ReactNode }) {
  const [pop, setPop] = useState<{ id: string; x: number; y: number; below: boolean } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const { model } = useData();
  const api = useMemo<RefApi>(
    () => ({
      open(anchor, id) {
        const r = anchor.getBoundingClientRect();
        setPop({ id, x: Math.max(8, Math.min(window.innerWidth - 348, r.left)), y: r.bottom + 6, below: r.bottom + 260 < window.innerHeight });
        requestAnimationFrame(() => box.current?.focus());
      },
    }),
    [],
  );
  useEffect(() => {
    if (!pop) return;
    const close = (e: Event) => {
      if (e.type === 'keydown' && (e as KeyboardEvent).key !== 'Escape') return;
      if (e.type === 'pointerdown' && box.current?.contains(e.target as Node)) return;
      if (e.type === 'pointerdown' && (e.target as HTMLElement).closest?.('.rv-ref')) return;
      setPop(null);
    };
    const onScroll = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) setPop(null);
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', close);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', close);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [pop]);
  const body = (() => {
    if (!pop) return null;
    const id = pop.id;
    const n = list.nodes[id];
    const e = list.edges[id];
    const home = cardFor(list, id);
    const live = model.indexOf.has(id);
    return (
      <>
        <div className="rv-chips">
          <span className="mono muted">{n?.temp ?? e?.temp ?? id}</span>
          {n ? <StateChip st={n.st} /> : e ? <StateChip st={e.st} /> : null}
          {n?.type ? <span className="rv-chip">{n.type}</span> : null}
          {e ? <span className="rv-chip">{e.rel}</span> : null}
        </div>
        <h4>{n ? n.name : e ? `${list.nodes[e.from]?.name ?? e.from} ${e.rel} ${list.nodes[e.to]?.name ?? e.to}` : `${id} ${list.endings[id] ?? ''}`}</h4>
        {n ? <p className="num">{[n.y0 !== undefined ? `${n.y0} → ${n.year} 年` : n.year ? `${n.year} 年` : '', n.status, n.group].filter(Boolean).join(' · ')}</p> : null}
        {e ? <p className="num">{`${list.nodes[e.from]?.year ?? '?'} → ${list.nodes[e.to]?.year ?? '?'}`}</p> : null}
        {n?.criteria ? <p className="rv-pop-text">{n.criteria}</p> : e?.reason ? <p className="rv-pop-text">{e.reason}</p> : null}
        <div className="rv-pop-actions">
          {home ? (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setPop(null);
                onCard(home.key);
              }}
            >
              打开它的卡片
            </button>
          ) : null}
          {live && n ? (
            <a className="btn btn-sm btn-ghost" href={nodeHref(id)}>
              看节点页
            </a>
          ) : null}
        </div>
      </>
    );
  })();
  return (
    <RefContext.Provider value={api}>
      {children}
      {pop ? (
        <div ref={box} className="rv-pop" role="dialog" aria-label={pop.id} tabIndex={-1} style={{ left: pop.x, top: pop.below ? pop.y : undefined, bottom: pop.below ? undefined : window.innerHeight - pop.y + 40 }}>
          {body}
        </div>
      ) : null}
    </RefContext.Provider>
  );
}

// ---------------------------------------------------------------- 标记栏

function MarkBar({ card, list, marks, source, onMarked, inline }: { card: Card; list: ChangeList; marks: MarkStore; source: { kind: SourceKind; ref: string }; onMarked(v: Verdict | null): void; inline?: boolean }) {
  const m = marks.get(card.fp);
  const v = m?.verdict ?? null;
  const flagged = (id: string) => marks.verdict(recordFp(card, id)) === 'problem';
  const means = okMeans(card, list, flagged);
  const set = (k: Verdict) => {
    const next = v === k ? null : k;
    marks.set(card.fp, { record: card.key, scope: 'card', source: sourceFor(card, source) }, { verdict: next });
    onMarked(next);
  };
  const help: Record<Verdict, string> = { ok: means, problem: '不能照这样改，说明里写哪里不对', unsure: '先放着，查清楚再说' };
  return (
    <div className={`rv-markbar${inline ? ' is-inline' : ''}`} role="group" aria-label={`标记 ${card.key}`}>
      <p className="rv-means" aria-live="polite">
        {means}
      </p>
      {(['ok', 'problem', 'unsure'] as const).map((k) => (
        <button key={k} type="button" className={`btn rv-mbtn is-${k}`} aria-pressed={v === k} title={help[k]} onClick={() => set(k)}>
          {VERDICT_TEXT[k]}
          {inline ? null : <span className="kbd">{VERDICT_KEY[k]}</span>}
        </button>
      ))}
      <input
        key={card.fp}
        className="input rv-note"
        data-note=""
        placeholder="写点说明（可不填，最多 500 字）"
        aria-label={`${card.key} 的说明`}
        maxLength={500}
        defaultValue={m?.note ?? ''}
        onChange={(e) => marks.set(card.fp, { record: card.key, scope: 'card', source: sourceFor(card, source) }, { note: e.target.value })}
      />
    </div>
  );
}

function SyncBadge({ marks }: { marks: MarkStore }) {
  const pending = marks.pending();
  const text =
    marks.state === 'synced'
      ? pending
        ? `正在传 ${pending} 条`
        : '标记已存到数据库'
      : marks.state === 'syncing'
        ? '正在读标记…'
        : marks.state === 'offline'
          ? `暂时连不上数据库，标记先存在这台设备上${pending ? `（${pending} 条待传）` : ''}，会自己再试`
          : marks.state === 'not-ready'
            ? '标记只存在这台电脑上（数据库还没升级，升级以后第一次打开时自动传上去）'
            : marks.demo
              ? '演示模式：标记只存在这台电脑上，不传到数据库'
              : '标记只存在这台电脑上';
  return (
    <span className={`rv-sync is-${marks.state}`} role="status">
      <i />
      {text}
      {!marks.canSave ? '；这个浏览器存不了，关掉之前先导出意见' : ''}
    </span>
  );
}

// ---------------------------------------------------------------- 导出意见

function ExportDialog({ list, marks, onClose }: { list: ChangeList; marks: MarkStore; onClose(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const text = useMemo(
    () =>
      exportText(
        list,
        (c) => marks.get(c.fp),
        (c, id) => marks.get(recordFp(c, id)),
      ),
    [list, marks],
  );
  const [copied, setCopied] = useState('');
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal?.();
  }, []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied('已复制');
    } catch {
      setCopied('没能复制，请手动选中复制');
    }
  };
  const save = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    a.download = '审核意见.txt';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  return (
    <dialog ref={ref} className="rv-dialog" aria-label="导出意见" onClose={onClose} onClick={(e) => e.target === e.currentTarget && ref.current?.close()}>
      <div className="rv-dlg">
        <div className="rv-dlg-head">
          <h2>导出意见</h2>
          <button type="button" className="btn btn-sm btn-ghost" aria-label="关闭" onClick={() => ref.current?.close()}>
            <Icon name="x" size={16} />
          </button>
        </div>
        <p className="rv-small muted">复制以后交给改它的人（或你的 AI 助手）。标记本身{marks.state === 'synced' ? '已经存到数据库' : '存在这台电脑上'}。</p>
        <textarea readOnly value={text} aria-label="意见全文" />
        <div className="rv-dlg-foot">
          <span className="muted rv-small" role="status">
            {copied}
          </span>
          <span className="rv-chips">
            <button type="button" className="btn btn-sm" onClick={save}>
              <Icon name="download" size={14} /> 存成文件
            </button>
            <button type="button" className="btn btn-sm btn-primary" onClick={() => void copy()}>
              <Icon name="copy" size={14} /> 复制
            </button>
          </span>
        </div>
      </div>
    </dialog>
  );
}

// ---------------------------------------------------------------- 撤回提示

function useUndo(): [ReactNode, (text: string, undo?: () => void) => void] {
  const [t, setT] = useState<{ text: string; undo: (() => void) | undefined; k: number } | null>(null);
  useEffect(() => {
    if (!t) return;
    const h = setTimeout(() => setT(null), t.undo ? 7000 : 2600);
    return () => clearTimeout(h);
  }, [t]);
  const node = t ? (
    <div className="rv-toast" role="status" key={t.k}>
      {t.text}
      {t.undo ? (
        <button
          type="button"
          onClick={() => {
            t.undo!();
            setT(null);
          }}
        >
          撤回
        </button>
      ) : null}
    </div>
  ) : null;
  return [node, (text, undo) => setT({ text, undo, k: Date.now() })];
}

// ---------------------------------------------------------------- 部件

export default function ReviewDesk(props: DeskProps) {
  const { list, marks } = props;
  useMarksVersion(marks);
  // 读一遍这份清单上的标记（我的、别人的）、数据库里的抽查意见、旧标记。评论变了只是换了提示，卡片没变就不用再读。
  const cardsKey = useMemo(() => list.cards.map((c) => c.fp).join(), [list]);
  useEffect(() => {
    if (!marks) return;
    const fps: string[] = [];
    const records: string[] = [];
    for (const c of list.cards) {
      fps.push(c.fp);
      records.push(c.key);
      for (const r of c.records) fps.push(r.fp);
      for (const id of subRecords(c, list)) records.push(id);
    }
    void marks.pull([...new Set(fps)], [...new Set(records)]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marks, cardsKey]);
  const compact = list.cards.length <= (props.compactMax ?? COMPACT_MAX);
  const open = useCallback((key: string) => props.nav({ card: key, ...(compact ? {} : { batch: props.batch ?? 'all' }) }), [props, compact]);
  if (!list.cards.length) return <p className="rv-empty">这份清单里没有改动。</p>;
  return <RefLayer list={list} onCard={open}>{compact ? <CompactDesk {...props} /> : <FullDesk {...props} />}</RefLayer>;
}

function useMarkOf(marks: MarkStore | null) {
  return useCallback((c: Card) => marks?.verdict(c.fp) ?? null, [marks]);
}

// ---------------------------------------------------------------- 铺在一页上

function CompactDesk({ list, marks, source, focus, card: current, nav }: DeskProps) {
  const markOf = useMarkOf(marks);
  const extras = useContext(ExtrasContext);
  const [active, setActive] = useState<string | null>(current);
  const [exporting, setExporting] = useState(false);
  const focused = useMemo(() => new Set(focus ? focusCards(list, focus).map((c) => c.key) : []), [list, focus]);
  const order = useMemo(() => {
    const all = sortCards(list.cards, BATCHES[BATCHES.length - 1]!, list).map((x) => x.card);
    return [...all.filter((c) => focused.has(c.key)), ...all.filter((c) => !focused.has(c.key))];
  }, [list, focused]);
  const refs = useRef(new Map<string, HTMLElement>());
  useEffect(() => {
    const key = current ?? [...focused][0];
    if (key) refs.current.get(key)?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  }, [current, focused]);
  const done = marks ? order.filter((c) => markOf(c)).length : 0;
  const go = (d: number) => {
    const i = order.findIndex((c) => c.key === active);
    const n = order[Math.max(0, Math.min(order.length - 1, (i < 0 ? -1 : i) + d))];
    if (n) {
      setActive(n.key);
      nav({ card: n.key }, { replace: true });
    }
  };
  useKeys((k) => {
    if (k === 'j' || k === 'ArrowDown') return go(1), true;
    if (k === 'k' || k === 'ArrowUp') return go(-1), true;
    if (marks && active && (k === '1' || k === '2' || k === '3')) {
      const c = order.find((x) => x.key === active);
      if (!c) return false;
      const v = ({ 1: 'ok', 2: 'problem', 3: 'unsure' } as const)[k];
      marks.set(c.fp, { record: c.key, scope: 'card', source: sourceFor(c, source) }, { verdict: markOf(c) === v ? null : v });
      return true;
    }
    return false;
  });
  return (
    <div className="rv-desk is-compact">
      <div className="rv-desk-bar">
        <span className="rv-desk-count">
          {fmt(list.cards.length)} 处改动
          {list.alerts.some((a) => a.level === 'error') ? <span className="rv-chip is-del">有要先处理的问题</span> : null}
        </span>
        {marks ? (
          <>
            <span className="rv-progress num">
              已标 {done} / {order.length}
            </span>
            <SyncBadge marks={marks} />
            <button type="button" className="btn btn-sm" onClick={() => setExporting(true)}>
              导出意见
            </button>
          </>
        ) : null}
      </div>
      {list.alerts.length ? (
        <div className={`rv-alert ${list.alerts.some((a) => a.level === 'error') ? 'is-error' : 'is-note'}`} role="alert">
          {list.alerts.map((a, i) => (
            <p key={i}>{a.text}</p>
          ))}
        </div>
      ) : null}
      <MissedComments links={extras.links} kind={source.kind} />
      {marks ? <p className="rv-means-note">标的是改动本身；黄色框里的提示有的是规则算的，有的是 AI 说的，只供参考。</p> : null}
      <ol className="plain rv-stack">
        {order.map((c) => (
          <li
            key={c.key}
            ref={(el) => {
              if (el) refs.current.set(c.key, el);
            }}
            className={`rv-stack-item is-${cardState(c)}${active === c.key ? ' is-active' : ''}${focused.has(c.key) ? ' is-focus' : ''}`}
            onFocusCapture={() => setActive(c.key)}
            onPointerDown={() => setActive(c.key)}
          >
            <CompactCard card={c} list={list} marks={marks} source={source} />
          </li>
        ))}
      </ol>
      {exporting && marks ? <ExportDialog list={list} marks={marks} onClose={() => setExporting(false)} /> : null}
    </div>
  );
}

function CompactCard({ card, list, marks, source }: { card: Card; list: ChangeList; marks: MarkStore | null; source: { kind: SourceKind; ref: string } }) {
  useSeen(marks, card.fp, true);
  return (
    <>
      <CardView card={card} list={list} marks={marks} source={source} compact />
      {marks ? <MarkBar card={card} list={list} marks={marks} source={source} onMarked={() => undefined} inline /> : null}
    </>
  );
}

// ---------------------------------------------------------------- 总览 + 逐条审

function useKeys(handler: (key: string) => boolean): void {
  const h = useRef(handler);
  h.current = handler;
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest?.('input, textarea, select, [contenteditable="true"], dialog[open]')) return;
      if (document.querySelector('dialog[open]')) return;
      if (h.current(e.key)) e.preventDefault();
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);
}

function FullDesk({ list, marks, source, focus, batch: batchKey, card: cardKey, nav }: DeskProps) {
  const markOf = useMarkOf(marks);
  const { links } = useContext(ExtrasContext);
  const commentsOf = useCallback((c: Card) => links?.byCard.get(c.key) ?? [], [links]);
  const [exporting, setExporting] = useState(false);
  const [toast, say] = useUndo();
  const reviewing = !!(batchKey || cardKey);
  const batch = batchOf(batchKey ?? 'all');
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  useEffect(() => setFilters((f) => (f.owner && batch.key === 'all' ? f : NO_FILTERS)), [batch.key]);
  // 带 focus 进来、又没指定哪张卡：打开第一张盖到 focus 的卡。
  useEffect(() => {
    if (!focus?.size || cardKey) return;
    const first = focusCards(list, focus)[0];
    if (first) nav({ batch: 'all', card: first.key }, { replace: true });
  }, [focus, cardKey, list, nav]);
  const subFlagged = useCallback((c: Card) => subRecords(c, list).some((id) => marks?.verdict(recordFp(c, id)) === 'problem'), [list, marks]);
  const inBatch = useMemo(() => list.cards.filter(batch.test), [list, batch]);
  const shown = useMemo(() => sortCards(applyFilters(inBatch, list, filters, markOf, subFlagged, commentsOf), batch, list), [inBatch, list, filters, markOf, subFlagged, commentsOf, batch, marks?.version]);
  const order = shown.map((x) => x.card);
  const card = cardKey ? (list.cards.find((c) => c.key === cardKey) ?? null) : null;
  const index = card ? order.indexOf(card) : -1;
  // 宽屏进逐条审又没选卡：选第一张（替换地址，不多一条历史）。
  useEffect(() => {
    if (reviewing && !cardKey && order[0] && typeof window !== 'undefined' && window.innerWidth > 920) nav({ batch: batch.key, card: order[0].key }, { replace: true });
  }, [reviewing, cardKey, order, batch.key, nav]);
  const goCard = (c: Card | undefined, replace = false) => c && nav({ batch: batch.key, card: c.key }, { replace });
  // 进逐条审：把这一屏挪到窗口里。标记按钮在最下面，页头又高，不挪就看不到。从评论的链接（focus）进来要先看上面的图，不挪。
  const screen = useRef<HTMLDivElement>(null);
  const stay = useRef(!!focus?.size);
  useEffect(() => {
    if (!reviewing) return;
    if (!stay.current) screen.current?.scrollIntoView?.({ block: 'end' });
    stay.current = false;
  }, [reviewing]);
  // 列表的行只在自己变了时重画（一千多行，按住 J 连翻时省下大半），所以给它的函数要一直是同一个。
  const goRef = useRef(goCard);
  goRef.current = goCard;
  const openRow = useCallback((c: Card) => goRef.current(c), []);
  const step = (d: number) => {
    const n = order[index < 0 ? 0 : index + d];
    if (n) goCard(n);
    else say(d > 0 ? '这一批看到头了' : '已经是第一张');
  };
  const nextOpen = () => {
    const n = order.slice(index + 1).find((c) => !markOf(c)) ?? order.find((c) => !markOf(c) && c !== card);
    if (n) goCard(n);
    else say('这一批都标完了');
  };
  const lucky = () => {
    const pool = order.filter((c) => !markOf(c) && c !== card);
    if (pool.length) goCard(pool[Math.floor(Math.random() * pool.length)]);
    else say('这一批都标完了');
  };
  const markCard = (v: Verdict) => {
    if (!card || !marks) return;
    const next = markOf(card) === v ? null : v;
    marks.set(card.fp, { record: card.key, scope: 'card', source: sourceFor(card, source) }, { verdict: next });
    if (next === 'ok') nextOpen();
    else if (next) document.querySelector<HTMLInputElement>('.rv-pane-detail [data-note]')?.focus();
  };
  const bulk = () => {
    if (!marks) return;
    const open = order.filter((c) => !markOf(c));
    const ok = open.filter((c) => !c.hints.length);
    const skipped = open.length - ok.length;
    if (!ok.length) return;
    marks.setMany(ok.map((c) => ({ fp: c.fp, record: c.key, scope: 'card' as const, source: sourceFor(c, source), patch: { verdict: 'ok' as const } })));
    say(`${fmt(ok.length)} 张标成了没问题${skipped ? `；带提示的 ${fmt(skipped)} 张跳过了，请单独看` : ''}`, () => marks.setMany(ok.map((c) => ({ fp: c.fp, record: c.key, scope: 'card' as const, source: sourceFor(c, source), patch: { verdict: null } }))));
  };
  useKeys((k) => {
    if (!reviewing) return false;
    if (k === 'j' || k === 'ArrowDown') return step(1), true;
    if (k === 'k' || k === 'ArrowUp') return step(-1), true;
    if (k === 'r') return lucky(), true;
    if (k === '/') {
      document.querySelector<HTMLInputElement>('.rv-search input')?.focus();
      return true;
    }
    if (marks && card && (k === '1' || k === '2' || k === '3')) return markCard(({ 1: 'ok', 2: 'problem', 3: 'unsure' } as const)[k]), true;
    return false;
  });
  const done = marks ? list.cards.filter((c) => markOf(c)).length : 0;
  const bad = marks ? list.cards.filter((c) => markOf(c) === 'problem' || markOf(c) === 'unsure').length : 0;
  const owners = useMemo(() => [...new Set(inBatch.flatMap(cardOwners))].sort(), [inBatch]);
  const endings = useMemo(() => [...new Set(inBatch.map((c) => c.ending ?? '').filter(Boolean))].sort((a, b) => a.charCodeAt(0) - b.charCodeAt(0) || Number(a.slice(1)) - Number(b.slice(1))), [inBatch]);
  const groups = useMemo(() => [...new Set(inBatch.map((c) => c.group ?? '').filter(Boolean))].sort(), [inBatch]);
  const sel = (label: string, value: string, opts: [string, string][], on: (v: string) => void) => (
    <select className="input input-sm" aria-label={label} value={value} onChange={(e) => on(e.target.value)}>
      {opts.map(([v, t]) => (
        <option key={v} value={v}>
          {t}
        </option>
      ))}
    </select>
  );
  const head = (
    <div className="rv-desk-bar">
      <nav className="rv-tabs" aria-label="审核台">
        <button type="button" aria-current={!reviewing ? 'page' : undefined} onClick={() => nav({ batch: null, card: null })}>
          总览
        </button>
        <button type="button" aria-current={reviewing ? 'page' : undefined} onClick={() => nav({ batch: batch.key === 'all' && !batchKey ? 'focus' : batch.key, card: cardKey })}>
          逐条审
        </button>
      </nav>
      {marks ? (
        <>
          <span className="rv-progress num" aria-label={`已标 ${done} 张，共 ${list.cards.length} 张`}>
            <span className="rv-track-bar">
              <i style={{ width: `${(done / list.cards.length) * 100}%` }} />
            </span>
            已标 {fmt(done)} / {fmt(list.cards.length)}
          </span>
          <SyncBadge marks={marks} />
          <button type="button" className="btn btn-sm" onClick={() => setExporting(true)}>
            导出意见{bad ? `（${bad}）` : ''}
          </button>
        </>
      ) : (
        <span className="rv-progress">{fmt(list.cards.length)} 处改动</span>
      )}
    </div>
  );
  if (!reviewing) {
    return (
      <div className="rv-desk">
        {head}
        <Overview list={list} marks={marks} markOf={markOf} onBatch={(k, f) => (setFilters({ ...NO_FILTERS, ...f }), nav({ batch: k, card: null }))} onCard={(k) => nav({ batch: 'all', card: k })} />
        {exporting && marks ? <ExportDialog list={list} marks={marks} onClose={() => setExporting(false)} /> : null}
        {toast}
      </div>
    );
  }
  let lastGroup = '';
  return (
    <div className="rv-desk is-reviewing" ref={screen}>
      {head}
      <div className={`rv-review${card ? ' is-detail' : ''}`}>
        <aside className="rv-pane-list" aria-label="清单">
          <div className="rv-list-head">
            {sel(
              '看哪一批',
              batch.key,
              BATCHES.map((b) => [b.key, `${b.name}（${fmt(list.cards.filter(b.test).length)}）`]),
              (v) => nav({ batch: v, card: null }),
            )}
            {batch.how ? <p className="rv-list-how">{batch.how}</p> : null}
            <label className="rv-search">
              <Icon name="search" size={15} />
              <input className="input input-sm" type="search" placeholder="搜名字、编号、达成标准（/）" aria-label="搜索" value={filters.q} onChange={(e) => setFilters({ ...filters, q: e.target.value })} />
            </label>
            <div className="rv-filters">
              {owners.length ? sel('按 PR 筛', filters.owner, [['', '全部 PR'], ...owners.map((o) => [o, o] as [string, string])], (v) => setFilters({ ...filters, owner: v })) : null}
              {endings.length ? sel('按终局筛', filters.ending, [['', '全部终局'], ...endings.map((e) => [e, `${e} ${list.endings[e] ?? ''}`] as [string, string])], (v) => setFilters({ ...filters, ending: v })) : null}
              {groups.length > 1 ? sel('按组筛', filters.group, [['', '全部组'], ...groups.map((g) => [g, g] as [string, string])], (v) => setFilters({ ...filters, group: v })) : null}
              {sel(
                '按提示筛',
                filters.hint,
                [
                  ['', '有没有提示'],
                  ['yes', '有提示'],
                  ['no', '没有提示'],
                ],
                (v) => setFilters({ ...filters, hint: v as Filters['hint'] }),
              )}
              {links
                ? sel(
                    '按评论筛',
                    filters.comment,
                    [
                      ['', '有没有相关评论'],
                      ['yes', '有相关的评论'],
                      ['open', '有还没处理的评论'],
                      ['no', '没有相关的评论'],
                    ],
                    (v) => setFilters({ ...filters, comment: v as Filters['comment'] }),
                  )
                : null}
              {marks
                ? sel(
                    '按标记筛',
                    filters.mark,
                    [
                      ['', '全部标记'],
                      ['none', '还没标'],
                      ['bad', '有问题或拿不准'],
                      ['ok', '没问题'],
                    ],
                    (v) => setFilters({ ...filters, mark: v as Filters['mark'] }),
                  )
                : null}
            </div>
            <div className="rv-list-tools">
              <span className="num">{fmt(order.length)} 张</span>
              {marks && order.some((c) => !markOf(c) && !c.hints.length) ? (
                <button type="button" className="linkish" onClick={bulk}>
                  都标成没问题（跳过带提示的）
                </button>
              ) : null}
            </div>
          </div>
          <div className="rv-list-scroll">
            {!order.length ? <p className="rv-empty">没有符合条件的卡片。</p> : null}
            {shown.map(({ card: c, group }) => {
              const g = group !== lastGroup ? group : null;
              lastGroup = group;
              const v = markOf(c);
              return (
                <div key={c.key}>
                  {g ? <div className="rv-grp">{g}</div> : null}
                  <Row card={c} list={list} current={c === card} verdict={v} seen={!!marks?.isSeen(c.fp)} sub={subFlagged(c)} onOpen={openRow} showHint={batch.key !== 'focus'} />
                </div>
              );
            })}
          </div>
        </aside>
        <section className="rv-pane-detail" aria-label="卡片">
          <div className="rv-detail-scroll" key={card?.key ?? ''}>
            {card ? (
              <DetailCard
                card={card}
                list={list}
                marks={marks}
                source={source}
                nav={
                  <div className="rv-dnav">
                    <button type="button" className="btn btn-sm btn-ghost rv-only-narrow" onClick={() => nav({ batch: batch.key, card: null })}>
                      <Icon name="chevron-left" size={15} /> 清单
                    </button>
                    <button type="button" className="btn btn-sm btn-ghost" aria-label="上一张" title="上一张（K 或 ↑）" disabled={index <= 0} onClick={() => step(-1)}>
                      <Icon name="chevron-left" size={16} />
                    </button>
                    <button type="button" className="btn btn-sm btn-ghost" aria-label="下一张" title="下一张（J 或 ↓）" disabled={index < 0 || index >= order.length - 1} onClick={() => step(1)}>
                      <Icon name="chevron-right" size={16} />
                    </button>
                    <span className="num">{index >= 0 ? `${index + 1} / ${order.length}` : '不在这一批的筛选里'}</span>
                    {marks ? (
                      <button type="button" className="btn btn-sm btn-ghost" title="随机抽一张没标的（R）" onClick={lucky}>
                        <Icon name="restart" size={14} /> 随机抽一张
                      </button>
                    ) : null}
                  </div>
                }
              />
            ) : (
              <p className="rv-empty">从左边挑一张卡。</p>
            )}
          </div>
          {card && marks ? <MarkBar card={card} list={list} marks={marks} source={source} onMarked={(v) => (v === 'ok' ? nextOpen() : undefined)} /> : null}
        </section>
      </div>
      {exporting && marks ? <ExportDialog list={list} marks={marks} onClose={() => setExporting(false)} /> : null}
      {toast}
    </div>
  );
}

function DetailCard(props: { card: Card; list: ChangeList; marks: MarkStore | null; source: { kind: SourceKind; ref: string }; nav: ReactNode }) {
  useSeen(props.marks, props.card.fp, true);
  return <CardView {...props} />;
}

const Row = memo(function Row({ card, list, current, verdict, seen, sub, onOpen, showHint }: { card: Card; list: ChangeList; current: boolean; verdict: Verdict | null; seen: boolean; sub: boolean; onOpen(c: Card): void; showHint: boolean }) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (current) ref.current?.scrollIntoView?.({ block: 'nearest' });
  }, [current]);
  const st = cardState(card);
  const e = card.type.startsWith('edge') ? list.edges[card.anchor] : undefined;
  const subText = [card.records[0]?.temp ?? card.key, card.type.startsWith('node') && card.type !== 'node-year' && card.year ? `${card.year} 年` : '', card.type === 'node-added' ? '' : card.summary, cardOwners(card).join('、')].filter(Boolean).join(' · ');
  return (
    <button ref={ref} type="button" className={`rv-row is-${st}${seen ? ' is-seen' : ''}`} aria-current={current ? 'true' : undefined} onClick={() => onOpen(card)}>
      <span className="rv-row-bar" />
      <span>
        <span className="rv-row-name">
          {e ? (
            <>
              {list.nodes[e.from]?.name ?? e.from}
              <span className="rv-row-rel"> {e.rel} </span>
              {list.nodes[e.to]?.name ?? e.to}
            </>
          ) : (
            card.title
          )}
        </span>
        <span className="rv-row-sub">
          {subText}
          {showHint && card.hints.length ? <span className="rv-row-flag"> · 有提示</span> : null}
          {sub ? <span className="rv-row-flag"> · 有一条线标了有问题</span> : null}
        </span>
      </span>
      {verdict ? (
        <span className={`rv-mk is-${verdict}`} title={VERDICT_TEXT[verdict]} aria-label={VERDICT_TEXT[verdict]}>
          {verdict === 'ok' ? <Icon name="check" size={12} /> : verdict === 'problem' ? <Icon name="x" size={11} /> : '?'}
        </span>
      ) : (
        <span aria-label={STATE_TEXT[st]} />
      )}
    </button>
  );
});
