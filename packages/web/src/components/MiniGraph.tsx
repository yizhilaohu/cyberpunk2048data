/**
 * 逐张看卡片上的关联小图：来路在左、这张在中、去路在右，每边最多 3 张小卡片（名字、年份、类型），
 * 按关系上色并写明关系；多出来的给「还有 N 条」。互斥另成一行「与它互斥」（不分方向，不画箭头）。
 * 是阶梯上的节点时，图上方先写它在阶梯里的位置。
 *
 * 点一张小卡片，在原地换成预览：名字、达成标准、它和这张之间那条线的理由，再给「跳到这张」和「回到队列」。
 * 队列的进度记在本机，跳走再回来还在原处。
 * 窄屏（手机）上不分左右：来路在上、去路在下，一条一行，写明关系和理由。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useData, useShard, type ShardState } from '../data/DataContext.tsx';
import type { Link } from '../lib/graph.ts';
import { miniGraph, type MiniSide } from '../lib/mini.ts';
import { sequenceOf, yearText } from '../lib/model.ts';
import { relationKey, relationText } from '../lib/vocab.ts';
import { Icon } from './Icon.tsx';
import { Clamp, RelTag, StatusDot, TypeChip } from './ui.tsx';

type Side = 'in' | 'out' | 'mut';

/** 展开「还有 N 条」后最多列几条；再多的去完整页面看。 */
export const MINI_EXPANDED_MAX = 12;

/** 小卡片上关系的说法，站在「这张」的角度。 */
export function miniPhrase(relation: string, side: Side): string {
  const k = relationKey(relation);
  if (side === 'mut' || k === 'mut') return '和这张互斥';
  if (k === 'other') return side === 'in' ? '其它关系，指向这张' : '这张指向它（其它关系）';
  if (k === 'pre') return side === 'in' ? '是这张的前提' : '以这张为前提';
  return side === 'in' ? `${relationText(relation)}这张` : `这张${relationText(relation)}它`;
}

function reasonOf(shard: ShardState, edgeId: string): string | undefined {
  if (shard.status !== 'ready') return undefined;
  const r = shard.shard.edges[edgeId]?.reason;
  return typeof r === 'string' && r.trim() ? r : undefined;
}

/** 阶梯里的位置：一排小点，当前这一级高亮，末尾是门槛本身。 */
function LadderLine({ node }: { node: number }) {
  const { model } = useData();
  const seq = sequenceOf(model, node);
  if (!seq || seq.kind !== 'ladder') return null;
  const isTop = seq.at === seq.nodes.length - 1;
  return (
    <div className="mini-ladder">
      <span className="mini-ladder-text">
        <Icon name="stairs" size={14} />
        {isTop ? (
          <>
            它是门槛本身，阶梯有 <span className="num">{seq.nodes.length - 1}</span> 级台阶
          </>
        ) : (
          <>
            「{seq.title}」阶梯的第 <span className="num">{seq.at + 1}</span> / <span className="num">{seq.nodes.length - 1}</span> 级
          </>
        )}
      </span>
      <span className="mini-ladder-dots" aria-hidden="true">
        {seq.nodes.map((n, k) => (
          <span key={n} className={`${k === seq.at ? 'is-at' : ''}${k === seq.nodes.length - 1 ? ' is-top' : ''}`} />
        ))}
      </span>
    </div>
  );
}

function MiniCard({ link, side, reason, onOpen }: { link: Link; side: Side; reason: string | undefined; onOpen(): void }) {
  const { model } = useData();
  const b = model.bundle.nodes;
  const n = link.node;
  return (
    <li className={`mini-card rel-${relationKey(link.relation)}`}>
      <button type="button" className="mini-card-btn" data-edge={link.edge} onClick={onOpen} aria-label={`预览：${b.name[n] || b.id[n]}，${miniPhrase(link.relation, side)}`}>
        <RelTag relation={link.relation} text={miniPhrase(link.relation, side)} />
        <span className="mini-card-name">{b.name[n] || b.id[n]}</span>
        <span className="mini-card-meta">
          <span className="num">{yearText(model, n)}</span>
          <TypeChip type={b.type[n]!} />
        </span>
        {reason ? <span className="mini-card-reason">{reason}</span> : null}
      </button>
    </li>
  );
}

function MiniCol({
  side,
  data,
  shard,
  open,
  onToggle,
  onOpen,
  fullHref,
}: {
  side: Side;
  data: MiniSide;
  shard: ShardState;
  open: boolean;
  onToggle(): void;
  onOpen(link: Link, side: Side): void;
  fullHref: string;
}) {
  const { model } = useData();
  const list = open ? data.all.slice(0, MINI_EXPANDED_MAX) : data.shown;
  const label = side === 'in' ? '来路' : side === 'out' ? '去路' : '与它互斥';
  return (
    <div className={`mini-col mini-${side}`}>
      <h3 className="mini-col-head">
        {label} <span className="num">{data.total}</span>
      </h3>
      {data.total === 0 ? <p className="mini-empty">{side === 'in' ? '没有来路。' : '没有去路。'}</p> : null}
      <ul className="plain mini-list">
        {list.map((l) => (
          <MiniCard key={l.edge} link={l} side={side} reason={reasonOf(shard, model.bundle.edges.id[l.edge]!)} onOpen={() => onOpen(l, side)} />
        ))}
      </ul>
      {data.hidden > 0 ? (
        <div className="mini-more">
          <button type="button" className="linkish small" aria-expanded={open} onClick={onToggle}>
            {open ? '收起' : `还有 ${data.hidden} 条`}
          </button>
          {open && data.total > MINI_EXPANDED_MAX ? (
            <a className="small" href={fullHref}>
              其余 {data.total - MINI_EXPANDED_MAX} 条在完整页面
            </a>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function MiniPreview({ link, side, shard, jumpHref, onBack }: { link: Link; side: Side; shard: ShardState; jumpHref: string; onBack(): void }) {
  const { model, criteria } = useData();
  const b = model.bundle.nodes;
  const n = link.node;
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => head.current?.focus(), []);
  const crit = criteria?.[n];
  const reason = reasonOf(shard, model.bundle.edges.id[link.edge]!);
  return (
    <section
      className={`mini mini-preview rel-${relationKey(link.relation)}`}
      aria-label="预览"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onBack();
        }
      }}
    >
      <div className="mini-preview-top">
        <RelTag relation={link.relation} text={miniPhrase(link.relation, side)} />
        <span className="mono muted">{b.id[n]}</span>
      </div>
      <h3 className="mini-preview-name" tabIndex={-1} ref={head}>
        {b.name[n] || b.id[n]}
      </h3>
      <div className="mini-preview-meta">
        <span className="num">{yearText(model, n, true)}</span>
        <TypeChip type={b.type[n]!} />
        <StatusDot status={b.status[n]!} />
      </div>
      <h4 className="mini-preview-sub">{model.fieldLabel.get('criteria') ?? '达成标准'}</h4>
      {crit ? <Clamp text={crit} lines={4} /> : <p className="muted small">{criteria ? '没有写。' : '正在载入……'}</p>}
      <h4 className="mini-preview-sub">这条线的理由</h4>
      {shard.status === 'loading' ? <p className="muted small">正在载入……</p> : <p className="mini-preview-reason">{reason ?? '没有写。'}</p>}
      <div className="mini-preview-actions">
        <a className="btn btn-sm btn-primary" href={jumpHref} data-full="">
          跳到这张
          <Icon name="arrow-right" size={14} />
        </a>
        <button type="button" className="btn btn-sm" onClick={onBack}>
          <Icon name="arrow-left" size={14} />
          回到队列
        </button>
      </div>
    </section>
  );
}

export function MiniGraph({ node, jumpHref }: { node: number; jumpHref: (id: string) => string }) {
  const { model } = useData();
  const b = model.bundle.nodes;
  const shard = useShard(b.id[node]);
  const data = useMemo(() => miniGraph(model, node), [model, node]);
  const [open, setOpen] = useState<Record<Side, boolean>>({ in: false, out: false, mut: false });
  const [preview, setPreview] = useState<{ link: Link; side: Side } | null>(null);
  const opener = useRef<{ edge: number; side: Side } | null>(null);
  const root = useRef<HTMLDivElement>(null);

  // 关掉预览后，焦点回到刚才点的那张小卡片。
  useEffect(() => {
    if (preview || !opener.current) return;
    const { edge, side } = opener.current;
    opener.current = null;
    root.current?.querySelector<HTMLButtonElement>(`.mini-${side} .mini-card-btn[data-edge="${edge}"]`)?.focus();
  }, [preview]);

  if (preview) {
    return (
      <div ref={root}>
        <MiniPreview link={preview.link} side={preview.side} shard={shard} jumpHref={jumpHref(b.id[preview.link.node]!)} onBack={() => setPreview(null)} />
      </div>
    );
  }
  const onOpen = (link: Link, side: Side) => {
    opener.current = { edge: link.edge, side };
    setPreview({ link, side });
  };
  const full = jumpHref(b.id[node]!);
  const col = (side: Side, d: MiniSide) => (
    <MiniCol side={side} data={d} shard={shard} open={open[side]} onToggle={() => setOpen((o) => ({ ...o, [side]: !o[side] }))} onOpen={onOpen} fullHref={full} />
  );
  return (
    <div className="mini" ref={root} aria-label="上下游关联图" role="group">
      <LadderLine node={node} />
      <div className="mini-grid">
        {col('in', data.ins)}
        <div className="mini-center" aria-hidden="true">
          <span className="mini-center-kicker">这张</span>
          <span className="mini-center-name">{b.name[node]}</span>
        </div>
        {col('out', data.outs)}
      </div>
      {data.mutex.total ? col('mut', data.mutex) : null}
      <p className="mini-hint">点一张小卡片先在这里看预览，不会离开队列。</p>
    </div>
  );
}
