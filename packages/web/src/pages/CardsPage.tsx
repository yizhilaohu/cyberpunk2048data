/**
 * 卡片队列：按「我的专业方向」或某个终局出一摞卡片逐张过，先门槛、按年份（口径见 lib/queue.ts）。
 * 每张是精简的节点卡，带一张上下游关联小图（components/MiniGraph.tsx）；可以上一张、下一张、打开完整页面；手机上左右划也能翻。
 * 进度记在本机，下次接着看；从卡片跳去节点页时地址带上 deck，节点页顶上给「回到逐张看」。
 *
 * 顶上的「逐个节点 / 逐段」（地址里 mode=seg）：逐段时一张是一段（lib/segments.ts）——
 * 按我的专业方向：门槛或任何一个成员与我直接相关的门槛段，加上我选的方向的时间线段，按门槛年份排；
 * 按终局：这个终局的节点队列里出现的门槛各自的门槛段。两种方式各记各的进度。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { PageHead, tiersText } from '../components/Common.tsx';
import { Icon } from '../components/Icon.tsx';
import { deckParam } from '../components/DeckBack.tsx';
import { MiniGraph } from '../components/MiniGraph.tsx';
import { DraftTag, YearMini } from '../components/Reading.tsx';
import { useSwipe } from '../components/useSwipe.ts';
import { Chip, Clamp, Empty, Seg, Skeleton, StatusDot, TierChip, TypeChip } from '../components/ui.tsx';
import { SegmentCard, SegmentEntry } from '../components/Segment.tsx';
import { segmentHref } from '../comments/target.ts';
import { segmentsForEnding, segmentsForSelection, type Segment } from '../lib/segments.ts';
import { useData } from '../data/DataContext.tsx';
import { useSelection } from '../data/SelectionContext.tsx';
import { directionInfo, isDraft, yearText } from '../lib/model.ts';
import { deckForEnding, deckForSelection, ENDING_DECK_STEPS, resumeAt, type QueueProgress } from '../lib/queue.ts';
import { formatTiers } from '../lib/relevance.ts';
import { endingHref, href, navigate, replaceParams, useRoute } from '../router.ts';
import { BasketToggle, CommentBadge, CommentsInline, nodeTarget } from '../components/Comments.tsx';


const KEY = 'qd:cards:';

function loadProgress(key: string): QueueProgress | null {
  try {
    const raw = localStorage.getItem(KEY + key);
    if (!raw) return null;
    const p = JSON.parse(raw) as QueueProgress;
    return typeof p.at === 'number' && typeof p.size === 'number' ? p : null;
  } catch {
    return null;
  }
}

function saveProgress(key: string, p: QueueProgress): void {
  try {
    localStorage.setItem(KEY + key, JSON.stringify(p));
  } catch {
    // 本机存不了（隐私模式等）就不记。
  }
}

type Mode = 'node' | 'seg';

/** 队列页顶上的「逐个节点 / 逐段」。 */
function ModeSwitch({ mode }: { mode: Mode }) {
  return (
    <div className="deck-mode">
      <Seg
        size="sm"
        label="逐张看的方式"
        value={mode}
        onChange={(v) => replaceParams({ mode: v === 'seg' ? 'seg' : null })}
        options={[
          { value: 'node', label: '逐个节点', title: '一张一个节点' },
          { value: 'seg', label: '逐段', title: '一张一小段图：门槛阶梯，或方向时间线的一个阶段' },
        ]}
      />
    </div>
  );
}

export function CardsPage() {
  const { model } = useData();
  const { has, inMine, tiers, encoded, tierOf, sel } = useSelection();
  const { params } = useRoute();
  const endingId = params.get('ending');
  const by = params.get('by');
  const mode: Mode = params.get('mode') === 'seg' ? 'seg' : 'node';
  const di = endingId ? model.endingIndex.get(endingId) : undefined;

  const deck = useMemo(() => {
    if (di !== undefined) return { key: `ending:${model.bundle.endings[di]!.id}`, nodes: deckForEnding(model, di) };
    if (by === 'mine' && has) return { key: `mine:${encoded}:${formatTiers(tiers)}`, nodes: deckForSelection(model, inMine) };
    return null;
  }, [model, di, by, has, inMine, tiers, encoded]);

  const segs = useMemo(() => {
    if (mode !== 'seg' || !deck) return null;
    if (di !== undefined) return { key: `seg:ending:${model.bundle.endings[di]!.id}`, list: segmentsForEnding(model, deck.nodes) };
    return { key: `seg:mine:${encoded}`, list: segmentsForSelection(model, (i) => tierOf(i) === 1, sel.directions) };
  }, [mode, deck, di, model, encoded, tierOf, sel.directions]);

  if (!deck) return <DeckChooser />;
  const title = di !== undefined ? `${model.bundle.endings[di]!.id} ${model.bundle.endings[di]!.name}` : '我的专业方向';
  if (segs) {
    const segLead =
      di !== undefined
        ? '这个终局的节点队列里出现的门槛，各自的一段：台阶、门槛、它引出的事件。一张一段，对这一段整体表个态。'
        : '门槛或任何一个成员与您的专业方向直接相关的门槛阶梯，加上您选的方向的时间线（按近期、中期、远期切开）。一张一段，对这一段整体表个态。';
    return <SegDeck key={segs.key} deckKey={segs.key} segs={segs.list} title={title} lead={segLead} endingId={di !== undefined ? model.bundle.endings[di]!.id : undefined} />;
  }
  const lead =
    di !== undefined
      ? `这个终局的终点节点（背景条件不算），加沿前提和促进线往回 ${ENDING_DECK_STEPS} 步以内的节点。先门槛，再里程碑和事件，各自按年份。`
      : `与您的专业方向${tiersText(tiers)}的节点（在「我的方向」里改算哪几档）。先门槛，再里程碑和事件，各自按年份。`;
  return <Deck key={deck.key} deckKey={deck.key} nodes={deck.nodes} title={title} lead={lead} endingId={di !== undefined ? model.bundle.endings[di]!.id : undefined} />;
}

function DeckChooser() {
  const { model } = useData();
  const { has } = useSelection();
  return (
    <div className="page">
      <PageHead crumbs={[['我的方向', href('mine')], ['逐张看', undefined]]} icon="cards" title="逐张看" lead="一次只看一张节点卡，像翻单词卡一样过一遍。进度记在这台设备上，下次接着看。" />
      <div className="deck-choices">
        <a className={`card deck-choice${has ? '' : ' is-off'}`} href={has ? href('cards', { by: 'mine' }) : href('select')}>
          <span className="deck-choice-icon" aria-hidden="true">
            <Icon name="target" size={20} />
          </span>
          <span className="deck-choice-title">按我的专业方向</span>
          <span className="deck-choice-note">{has ? '「我的方向」里开着的档位算进来的节点' : '先选专业方向'}</span>
        </a>
        <div className="card deck-choice deck-endings">
          <span className="deck-choice-icon" aria-hidden="true">
            <Icon name="flag" size={20} />
          </span>
          <span className="deck-choice-title">按终局</span>
          <ul className="plain deck-ending-list">
            {model.bundle.endings.map((d) => (
              <li key={d.id}>
                <a href={href('cards', { ending: d.id })}>
                  <span className="mono">{d.id}</span> {d.name}
                </a>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}

function Deck({ deckKey, nodes, title, lead, endingId }: { deckKey: string; nodes: number[]; title: string; lead: string; endingId?: string }) {
  const { model, criteria } = useData();
  const b = model.bundle.nodes;
  const [at, setAt] = useState(() => resumeAt(nodes, b.id, loadProgress(deckKey)));
  const [dir, setDir] = useState<'next' | 'prev' | null>(null);
  const resumed = useRef(at > 0);
  const cardRef = useRef<HTMLElement>(null);
  const node = nodes[at];

  useEffect(() => {
    if (node !== undefined) saveProgress(deckKey, { size: nodes.length, at, id: b.id[node] });
  }, [deckKey, nodes.length, at, node, b]);

  const go = (k: number, d: 'next' | 'prev') => {
    if (k < 0 || k >= nodes.length) return;
    resumed.current = false;
    setDir(d);
    setAt(k);
  };
  const swipe = useMemo(() => ({ onLeft: () => go(at + 1, 'next'), onRight: () => go(at - 1, 'prev') }), [at, nodes.length]); // eslint-disable-line react-hooks/exhaustive-deps
  useSwipe(cardRef, swipe);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = document.activeElement;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
      if (document.querySelector('.peek.is-open')) return;
      if (e.key === 'ArrowRight' || e.key === 'j') {
        e.preventDefault();
        go(at + 1, 'next');
      } else if (e.key === 'ArrowLeft' || e.key === 'k') {
        e.preventDefault();
        go(at - 1, 'prev');
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  const crumbs = [['我的方向', href('mine')], ['逐张看', href('cards')], [title, undefined]] as const;
  if (nodes.length === 0) {
    return (
      <div className="page">
        <PageHead crumbs={crumbs} icon="cards" title={title} />
        <ModeSwitch mode="node" />
        <Empty icon="cards" title="这一摞没有卡片">
          {endingId ? '这个终局往回两步之内没有节点。' : '您的专业方向下没有直接或关联相关的节点，可以换一套方向再来。'}
        </Empty>
      </div>
    );
  }
  const n = node!;
  const crit = criteria?.[n] ?? null;
  const jump = (id: string) => href(`node/${id}`, { deck: deckParam(endingId) });
  const dirInfo = directionInfo(model, b.direction[n]!);
  const pct = ((at + 1) / nodes.length) * 100;

  return (
    <div className="page page-cards">
      <PageHead crumbs={crumbs} icon="cards" title={title} lead={lead} />
      <ModeSwitch mode="node" />
      <div className="deck-progress" role="group" aria-label="进度">
        <span className="deck-count">
          第 <span className="num">{at + 1}</span> / <span className="num">{nodes.length}</span> 张
        </span>
        <span className="deck-bar" aria-hidden="true">
          <span style={{ width: `${pct}%` }} />
        </span>
        {at > 0 ? (
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => go(0, 'prev')}>
            <Icon name="restart" size={14} />
            从头开始
          </button>
        ) : null}
      </div>
      {resumed.current ? (
        <p className="deck-resume" role="status">
          <Icon name="info" size={14} />
          接着上次看到的第 {at + 1} 张。
        </p>
      ) : null}

      <article ref={cardRef} className={`qcard card${dir ? ` qcard-in-${dir}` : ''}`} key={n} aria-roledescription="卡片" aria-label={`${b.name[n]}，第 ${at + 1} 张，共 ${nodes.length} 张`}>
        <div className="qcard-top">
          <TypeChip type={b.type[n]!} />
          <StatusDot status={b.status[n]!} />
          <TierChip node={n} short={false} />
          <CommentBadge target={nodeTarget(b.id[n]!)} />
          <span className="qcard-id mono">{b.id[n]}</span>
        </div>
        <h2 className="qcard-name">{b.name[n]}</h2>
        <div className="qcard-year">
          <span className="num">{yearText(model, n, true)}</span>
          <YearMini node={n} />
        </div>
        <section className="qcard-criteria">
          <h3>
            {model.fieldLabel.get('criteria') ?? '达成标准'}
            {isDraft(model, n) ? <DraftTag /> : null}
          </h3>
          {crit ? <Clamp text={crit} lines={4} /> : criteria ? <p className="muted">没有写。</p> : <Skeleton lines={3} label="正在载入达成标准" />}
        </section>
        <MiniGraph node={n} jumpHref={jump} />
        <SegmentEntry node={n} />
        <div className="chip-row qcard-dirs">
          <Chip tone="accent">{dirInfo.known ? dirInfo.title : dirInfo.id}</Chip>
          {(b.secondary[n] ?? []).map((d) => (
            <Chip key={d} tone="neutral">
              {directionInfo(model, d).title}
            </Chip>
          ))}
        </div>
        <div className="qcard-comments">
          <CommentsInline target={nodeTarget(b.id[n]!)} />
          <BasketToggle id={b.id[n]!} compact />
        </div>
      </article>

      <nav className="deck-nav" aria-label="翻卡片">
        <button type="button" className="btn" disabled={at === 0} onClick={() => go(at - 1, 'prev')}>
          <Icon name="chevron-left" size={16} />
          上一张
        </button>
        <a className="btn btn-ghost" href={jump(b.id[n]!)} data-full="">
          打开完整页面
        </a>
        {at < nodes.length - 1 ? (
          <button type="button" className="btn btn-primary" onClick={() => go(at + 1, 'next')}>
            下一张
            <Icon name="chevron-right" size={16} />
          </button>
        ) : (
          <button type="button" className="btn btn-primary" onClick={() => (endingId ? navigate(endingHref(endingId)) : navigate(href('mine')))}>
            看完了
            <Icon name="check" size={16} />
          </button>
        )}
      </nav>
      <p className="deck-hint">键盘 ← → 翻页；手机上左右划卡片。</p>
    </div>
  );
}

function resumeSeg(segs: readonly Segment[], saved: QueueProgress | null): number {
  if (!saved || segs.length === 0) return 0;
  if (saved.id) {
    const k = segs.findIndex((s) => s.id === saved.id);
    if (k >= 0) return k;
  }
  if (saved.size !== segs.length) return 0;
  return Math.max(0, Math.min(segs.length - 1, saved.at));
}

/** 逐段：一张一段（段卡片），进度和逐个节点分开记。 */
function SegDeck({ deckKey, segs, title, lead, endingId }: { deckKey: string; segs: Segment[]; title: string; lead: string; endingId?: string }) {
  const [at, setAt] = useState(() => resumeSeg(segs, loadProgress(deckKey)));
  const [dir, setDir] = useState<'next' | 'prev' | null>(null);
  const resumed = useRef(at > 0);
  const cardRef = useRef<HTMLDivElement>(null);
  const seg = segs[at];

  useEffect(() => {
    if (seg) saveProgress(deckKey, { size: segs.length, at, id: seg.id });
  }, [deckKey, segs.length, at, seg]);

  const go = (k: number, d: 'next' | 'prev') => {
    if (k < 0 || k >= segs.length) return;
    resumed.current = false;
    setDir(d);
    setAt(k);
  };
  const swipe = useMemo(() => ({ onLeft: () => go(at + 1, 'next'), onRight: () => go(at - 1, 'prev') }), [at, segs.length]); // eslint-disable-line react-hooks/exhaustive-deps
  useSwipe(cardRef, swipe);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = document.activeElement;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
      if (document.querySelector('.peek.is-open')) return;
      if (e.key === 'ArrowRight' || e.key === 'j') {
        e.preventDefault();
        go(at + 1, 'next');
      } else if (e.key === 'ArrowLeft' || e.key === 'k') {
        e.preventDefault();
        go(at - 1, 'prev');
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  const crumbs = [['我的方向', href('mine')], ['逐张看', href('cards')], [title, undefined]] as const;
  if (!seg) {
    return (
      <div className="page">
        <PageHead crumbs={crumbs} icon="cards" title={title} />
        <ModeSwitch mode="seg" />
        <Empty icon="stairs" title="这一摞没有段">
          {endingId ? '这个终局的队列里没有带台阶或事件的门槛。' : '和您的专业方向直接相关的门槛都没有台阶和事件，选的方向也没有时间线。可以换回「逐个节点」。'}
        </Empty>
      </div>
    );
  }
  const pct = ((at + 1) / segs.length) * 100;
  return (
    <div className="page page-cards page-segdeck">
      <PageHead crumbs={crumbs} icon="cards" title={title} lead={lead} />
      <ModeSwitch mode="seg" />
      <div className="deck-progress" role="group" aria-label="进度">
        <span className="deck-count">
          第 <span className="num">{at + 1}</span> / <span className="num">{segs.length}</span> 段
        </span>
        <span className="deck-bar" aria-hidden="true">
          <span style={{ width: `${pct}%` }} />
        </span>
        {at > 0 ? (
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => go(0, 'prev')}>
            <Icon name="restart" size={14} />
            从头开始
          </button>
        ) : null}
      </div>
      {resumed.current ? (
        <p className="deck-resume" role="status">
          <Icon name="info" size={14} />
          接着上次看到的第 {at + 1} 段。
        </p>
      ) : null}
      <div ref={cardRef} className={`segdeck-card${dir ? ` qcard-in-${dir}` : ''}`} key={seg.id}>
        <SegmentCard seg={seg} />
      </div>
      <nav className="deck-nav" aria-label="翻段">
        <button type="button" className="btn" disabled={at === 0} onClick={() => go(at - 1, 'prev')}>
          <Icon name="chevron-left" size={16} />
          上一段
        </button>
        <a className="btn btn-ghost" href={segmentHref(seg.id)} data-full="">
          打开这一段的页面
        </a>
        {at < segs.length - 1 ? (
          <button type="button" className="btn btn-primary" onClick={() => go(at + 1, 'next')}>
            下一段
            <Icon name="chevron-right" size={16} />
          </button>
        ) : (
          <button type="button" className="btn btn-primary" onClick={() => (endingId ? navigate(endingHref(endingId)) : navigate(href('mine')))}>
            看完了
            <Icon name="check" size={16} />
          </button>
        )}
      </nav>
      <p className="deck-hint">键盘 ← → 翻页；手机上左右划卡片。点小图上的方框先看预览。</p>
    </div>
  );
}
