/**
 * 卡片队列：按「我的专业方向」或某个终局出一摞卡片逐张过，先门槛、按年份（口径见 lib/queue.ts）。
 * 每张是精简的节点卡，带一张上下游关联小图（components/MiniGraph.tsx）；可以上一张、下一张、打开完整页面；手机上左右划也能翻。
 * 进度记在本机，下次接着看；从卡片跳去节点页时地址带上 deck，节点页顶上给「回到逐张看」。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { PageHead, tiersText } from '../components/Common.tsx';
import { Icon } from '../components/Icon.tsx';
import { deckParam } from '../components/DeckBack.tsx';
import { MiniGraph } from '../components/MiniGraph.tsx';
import { DraftTag, YearMini } from '../components/Reading.tsx';
import { useSwipe } from '../components/useSwipe.ts';
import { Chip, Clamp, Empty, Skeleton, StatusDot, TierChip, TypeChip } from '../components/ui.tsx';
import { useData } from '../data/DataContext.tsx';
import { useSelection } from '../data/SelectionContext.tsx';
import { directionInfo, isDraft, yearText } from '../lib/model.ts';
import { deckForEnding, deckForSelection, ENDING_DECK_STEPS, resumeAt, type QueueProgress } from '../lib/queue.ts';
import { formatTiers } from '../lib/relevance.ts';
import { endingHref, href, navigate, useRoute } from '../router.ts';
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

export function CardsPage() {
  const { model } = useData();
  const { has, inMine, tiers, encoded } = useSelection();
  const { params } = useRoute();
  const endingId = params.get('ending');
  const by = params.get('by');
  const di = endingId ? model.endingIndex.get(endingId) : undefined;

  const deck = useMemo(() => {
    if (di !== undefined) return { key: `ending:${model.bundle.endings[di]!.id}`, nodes: deckForEnding(model, di) };
    if (by === 'mine' && has) return { key: `mine:${encoded}:${formatTiers(tiers)}`, nodes: deckForSelection(model, inMine) };
    return null;
  }, [model, di, by, has, inMine, tiers, encoded]);

  if (!deck) return <DeckChooser />;
  const title = di !== undefined ? `${model.bundle.endings[di]!.id} ${model.bundle.endings[di]!.name}` : '我的专业方向';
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
