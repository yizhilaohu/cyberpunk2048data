/**
 * 局部图：来路在左、当前节点在中、去路在右。每个相邻节点是一张能读的卡片，左边用关系色描边、顶上写明关系；
 * 桌面宽度下三栏之间画连接线（颜色和线型随关系），指到卡片上时高亮它那条线并展开「一句理由」。
 * 默认一跳；卡片上能再展开一跳（有动画）；屏幕上超过约 60 个节点时提示收窄。
 * 窄屏（手机）上不画线，变成「来路」「当前节点」「去路」上下三段。
 * 互斥线不分方向，不进来路和去路，在下面单列「与它互斥」（两件事不能在 2055 年前都达成；不画连接线、不能再展开一跳）。
 */
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useData, useShard, type ShardState } from '../data/DataContext.tsx';
import { linkGroups, sortLinks, type Link } from '../lib/graph.ts';
import { yearText } from '../lib/model.ts';
import { EDGE_FLAG } from '../lib/derive.ts';
import { MUTEX_RELATION, RELATIONS, relationKey, relationText, THRESHOLD_TYPE } from '../lib/vocab.ts';
import { href, nodeHref } from '../router.ts';
import { Icon } from './Icon.tsx';
import { EdgeMarks } from './Reading.tsx';
import { Collapse, RelTag, Seg, StatusDot, TierChip, TypeChip } from './ui.tsx';
import { useComments } from '../comments/CommentsContext.tsx';
import { CommentBadge } from './Comments.tsx';

export const CROWD_LIMIT = 60;

type Side = 'in' | 'out';

function reasonOf(shard: ShardState, edgeId: string): string | undefined {
  if (shard.status !== 'ready') return undefined;
  const r = shard.shard.edges[edgeId]?.reason;
  return typeof r === 'string' ? r : undefined;
}

/** 卡片上关系的说法：来路一侧说「它是本节点的前提」，去路一侧说「本节点促进它」。 */
function relationPhrase(relation: string, side: Side): string {
  const r = relationText(relation);
  if (relationKey(relation) === 'other') return side === 'in' ? `${r}，指向本节点` : `本节点指向它（${r}）`;
  if (side === 'in') return `${r}本节点`;
  return `本节点${r}它`;
}

function SubList({ node, side, current }: { node: number; side: Side; current: number }) {
  const { model } = useData();
  const shard = useShard(model.bundle.nodes.id[node]);
  const g = linkGroups(model, node);
  const links = sortLinks(model, side === 'in' ? g.ins : g.outs, RELATIONS);
  if (links.length === 0) return <div className="lg-sub lg-empty">{side === 'in' ? '它没有来路。' : '它没有去路。'}</div>;
  return (
    <ul className="plain lg-sub" data-peek-list="">
      {links.map((l) => {
        const reason = reasonOf(shard, model.bundle.edges.id[l.edge]!);
        return (
          <li key={l.edge} className={`lg-sub-row rel-${relationKey(l.relation)}`}>
            <div className="lg-sub-title">
              <RelTag relation={l.relation} />
              {l.node === current ? (
                <span>
                  {model.bundle.nodes.name[l.node]} <span className="muted">（就是当前节点）</span>
                </span>
              ) : (
                <a href={nodeHref(model.bundle.nodes.id[l.node]!)}>{model.bundle.nodes.name[l.node]}</a>
              )}
              <span className="num muted">{yearText(model, l.node)}</span>
              <TierChip node={l.node} />
            </div>
            {reason ? <div className="lg-sub-reason">{reason}</div> : null}
          </li>
        );
      })}
    </ul>
  );
}

function GraphCard({
  link,
  side,
  shard,
  current,
  expanded,
  onToggle,
  hot,
  onHot,
}: {
  link: Link;
  side: Side;
  shard: ShardState;
  current: number;
  expanded: boolean;
  onToggle: () => void;
  hot: boolean;
  onHot: (on: boolean) => void;
}) {
  const { model } = useData();
  const b = model.bundle.nodes;
  const n = link.node;
  const more = side === 'in' ? linkGroups(model, n).ins.length : linkGroups(model, n).outs.length;
  const reason = reasonOf(shard, model.bundle.edges.id[link.edge]!);
  const subId = useId();
  return (
    <li
      className={`lg-card rel-${relationKey(link.relation)}${hot ? ' is-hot' : ''}`}
      data-key={`${side}:${link.edge}`}
      data-peek-row=""
      onMouseEnter={() => onHot(true)}
      onMouseLeave={() => onHot(false)}
      onFocus={() => onHot(true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && onHot(false)}
    >
      <div className="lg-card-top">
        <RelTag relation={link.relation} text={relationPhrase(link.relation, side)} />
        <EdgeMarks edge={link.edge} />
        <TierChip node={n} />
      </div>
      <a className="lg-card-name" href={nodeHref(b.id[n]!)}>
        {b.name[n] || b.id[n]}
      </a>
      <div className="lg-card-meta">
        <span className="num">{yearText(model, n)}</span>
        <TypeChip type={b.type[n]!} />
        <StatusDot status={b.status[n]!} />
        <span className="mono">{b.id[n]}</span>
        <EdgeComment edge={model.bundle.edges.id[link.edge]!} />
      </div>
      {shard.status === 'ready' ? (
        reason ? (
          <div className="lg-reason">
            <span className="lg-reason-label">理由</span>
            <span className="lg-reason-text">{reason}</span>
          </div>
        ) : null
      ) : shard.status === 'loading' ? (
        <div className="lg-reason">
          <span className="skeleton-line" style={{ width: '70%' }} />
        </div>
      ) : null}
      {n !== current ? (
        <button type="button" className="expander-btn lg-hop" aria-expanded={expanded} aria-controls={subId} onClick={onToggle} disabled={!more}>
          <Icon name="chevron-right" size={14} className="chev" />
          {more ? (expanded ? `收起它的${side === 'in' ? '来路' : '去路'}` : `再展开一跳：它的${side === 'in' ? '来路' : '去路'}（${more}）`) : `它没有${side === 'in' ? '来路' : '去路'}`}
        </button>
      ) : null}
      <Collapse open={expanded} id={subId}>
        <SubList node={n} side={side} current={current} />
      </Collapse>
    </li>
  );
}

/** 局部图卡片上的「评论这条线」：评论关着时不显示；有评论时带个数。 */
function EdgeComment({ edge }: { edge: string }) {
  const { status } = useComments();
  if (status === 'off') return null;
  const target = { kind: 'edge' as const, ids: [edge] };
  return (
    <a className="lg-edge-comment" href={href('comments', { edge })} data-full="" title="评论这条连线">
      <Icon name="chat" size={12} />
      评论这条线
      <CommentBadge target={target} />
    </a>
  );
}

interface Wire {
  key: string;
  rel: string;
  d: string;
}

/** 量出每张卡片和中间卡片的位置，算连接线。中间卡片上的接口按卡片顺序均匀分布，线不挤成一点。 */
function measureWires(grid: HTMLElement): Wire[] {
  const center = grid.querySelector<HTMLElement>('.lg-center-card');
  if (!center) return [];
  const g = grid.getBoundingClientRect();
  const c = center.getBoundingClientRect();
  const out: Wire[] = [];
  const port = (k: number, n: number) => c.top - g.top + 28 + (n <= 1 ? (c.height - 56) / 2 : ((c.height - 56) * k) / (n - 1));
  for (const side of ['in', 'out'] as const) {
    const cards = [...grid.querySelectorAll<HTMLElement>(`.lg-${side} > .lg-list > .lg-card`)];
    cards.forEach((card, k) => {
      const r = card.getBoundingClientRect();
      const y = r.top - g.top + 24;
      const py = port(k, cards.length);
      const [x1, y1, x2, y2] = side === 'in' ? [r.right - g.left, y, c.left - g.left, py] : [c.right - g.left, py, r.left - g.left, y];
      const mx = (x1 + x2) / 2;
      out.push({
        key: card.dataset.key ?? '',
        rel: [...card.classList].find((x) => x.startsWith('rel-'))?.slice(4) ?? 'other',
        d: `M${x1.toFixed(1)} ${y1.toFixed(1)}C${mx.toFixed(1)} ${y1.toFixed(1)} ${mx.toFixed(1)} ${y2.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`,
      });
    });
  }
  return out;
}

export function LocalGraph({ node }: { node: number }) {
  const { model } = useData();
  const b = model.bundle.nodes;
  const shard = useShard(b.id[node]);
  const [filter, setFilter] = useState<string>('all');
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [hot, setHot] = useState<string | null>(null);
  const [wires, setWires] = useState<Wire[]>([]);
  const gridRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  const groups = useMemo(() => linkGroups(model, node), [model, node]);
  const inLinks = useMemo(() => sortLinks(model, groups.ins, RELATIONS), [model, groups]);
  const outLinks = useMemo(() => sortLinks(model, groups.outs, RELATIONS), [model, groups]);
  const mutexLinks = useMemo(() => sortLinks(model, groups.mutex, RELATIONS), [model, groups]);
  const relCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const l of [...inLinks, ...outLinks, ...mutexLinks]) m.set(l.relation, (m.get(l.relation) ?? 0) + 1);
    return m;
  }, [inLinks, outLinks, mutexLinks]);

  const isSkeleton = (l: Link) => ((model.bundle.derived.edgeFlags[l.edge] ?? 0) & EDGE_FLAG.skeleton) !== 0;
  // 「骨架」：只看门槛之间的线（用途为空的旧线也算，和主干一样）。
  const keep = (l: Link) => filter === 'all' || (filter === 'skeleton' ? isSkeleton(l) : l.relation === filter);
  const shownIn = inLinks.filter(keep);
  const shownOut = outLinks.filter(keep);
  const shownMutex = mutexLinks.filter(keep);
  const key = (side: Side, l: Link) => `${side}:${l.edge}`;
  let onScreen = 1 + shownIn.length + shownOut.length + shownMutex.length;
  for (const l of shownIn) if (expanded.has(key('in', l))) onScreen += linkGroups(model, l.node).ins.length;
  for (const l of shownOut) if (expanded.has(key('out', l))) onScreen += linkGroups(model, l.node).outs.length;

  const toggle = (k: string) =>
    setExpanded((s) => {
      const next = new Set(s);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });

  const remeasure = useCallback(() => {
    const grid = gridRef.current;
    const svg = svgRef.current;
    if (!grid || !svg) return;
    if (getComputedStyle(svg).display === 'none') {
      setWires((w) => (w.length ? [] : w));
      return;
    }
    const next = measureWires(grid);
    setWires((w) => (w.length === next.length && w.every((x, k) => x.d === next[k]!.d && x.key === next[k]!.key) ? w : next));
  }, []);

  useLayoutEffect(remeasure, [remeasure, filter, shownIn.length, shownOut.length, shard.status]);
  useEffect(() => {
    const grid = gridRef.current;
    if (!grid || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => remeasure());
    ro.observe(grid);
    for (const el of grid.querySelectorAll('.lg-list, .lg-center-card')) ro.observe(el);
    window.addEventListener('resize', remeasure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', remeasure);
    };
  }, [remeasure, filter]);

  const skeletonCount = model.bundle.nodes.type[node] === THRESHOLD_TYPE ? [...inLinks, ...outLinks].filter(isSkeleton).length : 0;
  const relationsPresent = [...RELATIONS.filter((r) => relCounts.has(r)), ...[...relCounts.keys()].filter((r) => !(RELATIONS as readonly string[]).includes(r))];
  const total = inLinks.length + outLinks.length + mutexLinks.length;
  const hotFor = (k: string) => (on: boolean) => setHot((h) => (on ? k : h === k ? null : h));

  const column = (side: Side, links: Link[], all: Link[]) => (
    <div className={`lg-col lg-${side}`}>
      <h3 className="lg-col-head">
        <Icon name="arrow-right" size={14} />
        {side === 'in' ? '来路' : '去路'}
        <span className="num">{links.length}</span>
        <span className="lg-col-note">{side === 'in' ? '指向本节点的线' : '从本节点出发的线'}</span>
      </h3>
      {links.length === 0 ? <p className="lg-empty">{all.length ? `这种关系下没有${side === 'in' ? '来路' : '去路'}。` : `没有${side === 'in' ? '来路' : '去路'}。`}</p> : null}
      <ul className="plain lg-list" data-peek-list="">
        {links.map((l) => (
          <GraphCard
            key={l.edge}
            link={l}
            side={side}
            shard={shard}
            current={node}
            expanded={expanded.has(key(side, l))}
            onToggle={() => toggle(key(side, l))}
            hot={hot === key(side, l)}
            onHot={hotFor(key(side, l))}
          />
        ))}
      </ul>
    </div>
  );

  return (
    <section className="card local-graph" aria-labelledby="lg-h">
      <header className="card-head">
        <div className="card-title">
          <Icon name="route" className="card-icon" />
          <h2 id="lg-h">来路和去路</h2>
          <span className="card-sub">
            来路 <span className="num">{inLinks.length}</span> 条 · 去路 <span className="num">{outLinks.length}</span> 条
            {mutexLinks.length ? (
              <>
                {' '}· 互斥 <span className="num">{mutexLinks.length}</span> 条
              </>
            ) : null}
          </span>
        </div>
        {relationsPresent.length > 1 || skeletonCount ? (
          <Seg
            size="sm"
            label="按关系筛选"
            value={filter}
            onChange={setFilter}
            options={[
              { value: 'all', label: '全部', count: total },
              ...relationsPresent.map((r) => ({ value: r, label: <RelTag relation={r} />, count: relCounts.get(r) })),
              ...(skeletonCount ? [{ value: 'skeleton', label: '骨架', title: '只看门槛和门槛之间的线', count: skeletonCount }] : []),
            ]}
          />
        ) : null}
      </header>
      <p className="card-note card-note-tight">
        卡片左边的颜色和线型表示关系：粗实线是前提、细实线是促进、虚线是抑制{mutexLinks.length ? '、双头虚线是互斥（两件事不能在 2055 年前都达成，不分方向）' : ''}
        。指到卡片上会高亮它的连线并展开这条线的整句理由；点卡片先看预览。
      </p>
      {onScreen > CROWD_LIMIT ? (
        <div className="notice" role="status">
          <Icon name="alert" size={16} />
          屏幕上已有 {onScreen} 个节点，超过 {CROWD_LIMIT} 个就很难读清楚了。可以收起展开的卡片，或者在上面按关系只看一种。
        </div>
      ) : null}
      <div className={`lg-grid${hot ? ' has-hot' : ''}`} ref={gridRef}>
        <svg className="lg-wires" ref={svgRef} aria-hidden="true" focusable="false">
          {wires.map((w) => (
            <path key={w.key} d={w.d} className={`lg-wire wire-${w.rel}${hot === w.key ? ' is-hot' : ''}`} />
          ))}
        </svg>
        {column('in', shownIn, inLinks)}
        <div className="lg-center">
          <div className="lg-center-card" aria-label="当前节点">
            <div className="lg-center-kicker">当前节点</div>
            <div className="lg-center-name">{b.name[node]}</div>
            <div className="lg-center-meta">
              <span className="num">{yearText(model, node)}</span>
              <TypeChip type={b.type[node]!} />
              <StatusDot status={b.status[node]!} />
            </div>
            <div className="lg-center-flow">
              <span>
                来路 <span className="num">{inLinks.length}</span>
              </span>
              <span>
                去路 <span className="num">{outLinks.length}</span>
              </span>
            </div>
          </div>
        </div>
        {column('out', shownOut, outLinks)}
      </div>
      {shownMutex.length ? <MutexList links={shownMutex} shard={shard} /> : null}
    </section>
  );
}

/** 互斥的一组：不分方向，所以不放进左右两栏，单列在下面。 */
function MutexList({ links, shard }: { links: Link[]; shard: ShardState }) {
  const { model } = useData();
  const b = model.bundle.nodes;
  return (
    <div className="lg-mutex">
      <h3 className="lg-col-head">
        <RelTag relation={MUTEX_RELATION} text="与它互斥" />
        <span className="num">{links.length}</span>
        <span className="lg-col-note">不能在 2055 年前都达成；不分方向，不是路</span>
      </h3>
      <ul className="plain lg-list lg-mutex-list" data-peek-list="">
        {links.map((l) => {
          const reason = reasonOf(shard, model.bundle.edges.id[l.edge]!);
          return (
            <li key={l.edge} className="lg-card rel-mut" data-peek-row="">
              <div className="lg-card-top">
                <RelTag relation={l.relation} text="和本节点互斥" />
                <TierChip node={l.node} />
              </div>
              <a className="lg-card-name" href={nodeHref(b.id[l.node]!)}>
                {b.name[l.node] || b.id[l.node]}
              </a>
              <div className="lg-card-meta">
                <span className="num">{yearText(model, l.node)}</span>
                <TypeChip type={b.type[l.node]!} />
                <StatusDot status={b.status[l.node]!} />
                <span className="mono">{b.id[l.node]}</span>
              </div>
              {reason ? (
                <div className="lg-reason">
                  <span className="lg-reason-label">理由</span>
                  <span className="lg-reason-text">{reason}</span>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
