/**
 * 读图用的小部件：草稿取值的标签、连线上的「骨架」「年份颠倒」标记、挂接事件按角色的徽标、阻力节点的说明、
 * 位置条、方向时间线的一行卡片、阶梯或时间线的前后翻页。
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useData, useShard } from '../data/DataContext.tsx';
import { useSelection } from '../data/SelectionContext.tsx';
import type { DetailShard } from '../lib/bundle.ts';
import { EDGE_FLAG, ROLE_LABEL, ROLE_NOTE } from '../lib/derive.ts';
import { byYear } from '../lib/graph.ts';
import { directionInfo, isResist, sectorTitleOf, sequenceOf, yearSpan, yearText, type GraphModel } from '../lib/model.ts';
import { YEAR_MAX, YEAR_MIN } from '../lib/orbit-layout.ts';
import { hindrances, type ReachableEnding } from '../lib/paths.ts';
import { endingHref, href, navigate, nodeHref } from '../router.ts';
import { Icon } from './Icon.tsx';
import { NodeRow } from './NodeRow.tsx';
import { useSwipe } from './useSwipe.ts';
import { Chip, Collapse, StatusDot, TierChip, TypeChip } from './ui.tsx';
import { CommentBadge, nodeTarget } from './Comments.tsx';

/* ---------------------------------------------------------------- 草稿取值 */

export const DRAFT_NOTE = '这个数是草稿，欢迎提出更合适的取值。';

/** 阈值旁边不抢眼的「草稿取值」标签：悬停显示说明，点一下（手机上）展开说明。 */
export function DraftTag() {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <span className="draft">
      <button type="button" className="draft-tag" title={DRAFT_NOTE} aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}>
        <Icon name="edit" size={12} />
        草稿取值
      </button>
      {open ? (
        <span id={id} className="draft-note" role="note">
          {DRAFT_NOTE}达成标准里括号中注明了哪几个数是草稿。
        </span>
      ) : null}
    </span>
  );
}

/* ---------------------------------------------------------------- 连线标记 */

/** 连线上的标记：骨架线（两端都是门槛）、维持线、年份颠倒。 */
export function EdgeMarks({ edge, from, to }: { edge: number; from?: number; to?: number }) {
  const { model } = useData();
  const f = model.bundle.derived.edgeFlags[edge] ?? 0;
  const out: ReactNode[] = [];
  if (f & EDGE_FLAG.skeleton) {
    out.push(
      <Chip key="sk" tone="sim" className="mark-chip" title={f & EDGE_FLAG.trunkLike ? '两端都是门槛的骨架线（旧线没写用途，按主干显示）' : '两端都是门槛的骨架线'}>
        骨架
      </Chip>,
    );
  }
  if (f & EDGE_FLAG.maintenance) {
    out.push(
      <Chip key="mt" tone="sim" className="mark-chip" title="终点是持续型节点：开始成立以后要一直保持（多数到 2055 年底，个别到达成标准写的期限）。这条线作用在它能否一直保持上，不算年份颠倒">
        维持
      </Chip>,
    );
  }
  if (f & EDGE_FLAG.inverted) {
    const b = model.bundle.nodes;
    const a = from ?? model.bundle.edges.from[edge]!;
    const c = to ?? model.bundle.edges.to[edge]!;
    const back = (b.year[a] ?? 0) - (b.year[c] ?? 0);
    out.push(
      <Chip key="inv" tone="warn" className="mark-chip" title={`终点的年份（${b.year[c]}）早于起点（${b.year[a]}）`}>
        <Icon name="rewind" size={12} />
        年份颠倒{back > 0 ? <span className="num"> {back} 年</span> : null}
      </Chip>,
    );
  }
  return out.length ? <>{out}</> : null;
}

/* ---------------------------------------------------------------- 挂接事件的角色 */

export function attachedByRole(m: GraphModel, key: string): Map<1 | 2 | 3 | 4, number[]> {
  const out = new Map<1 | 2 | 3 | 4, number[]>();
  for (const i of m.attached.get(key) ?? []) {
    const r = m.bundle.derived.attachRole[i] ?? 0;
    const k = (r >= 1 && r <= 4 ? r : 4) as 1 | 2 | 3 | 4;
    let list = out.get(k);
    if (!list) out.set(k, (list = []));
    list.push(i);
  }
  for (const [k, list] of out) out.set(k, byYear(m, list));
  return new Map([...out.entries()].sort((a, b) => a[0] - b[0]));
}

/** 「3 个后果 · 2 个信号 · 1 个反弹」：按角色分颜色的徽标。 */
export function RoleBadges({ roles }: { roles: Map<1 | 2 | 3 | 4, number[]> }) {
  return (
    <span className="role-badges">
      {[...roles.entries()].map(([r, list]) => (
        <span key={r} className={`role-badge role-${r}`} title={ROLE_NOTE[r]}>
          <span className="num">{list.length}</span> 个{ROLE_LABEL[r]}
        </span>
      ))}
    </span>
  );
}

/** 展开以后：挂接事件按角色分组列出。 */
export function RoleGroups({ roles }: { roles: Map<1 | 2 | 3 | 4, number[]> }) {
  return (
    <>
      {[...roles.entries()].map(([r, list]) => (
        <section key={r} className={`role-group role-${r}`}>
          <h4 className="expand-sub">
            <span className="role-dot" aria-hidden="true" />
            {ROLE_LABEL[r]}
            <span className="num muted"> {list.length}</span>
            <span className="role-note">{ROLE_NOTE[r]}</span>
          </h4>
          <ul className="node-list node-list-compact">
            {list.map((n) => (
              <NodeRow key={n} node={n} />
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

/** 门槛页上：挂在它下面的事件，按角色的徽标，点开分组列出。 */
export function AttachedEvents({ node }: { node: number }) {
  const { model } = useData();
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const roles = attachedByRole(model, model.bundle.nodes.id[node]!);
  const total = [...roles.values()].reduce((a, l) => a + l.length, 0);
  if (total === 0) return null;
  return (
    <section className="attached-box" aria-labelledby="att-h">
      <div className="attached-head">
        <Icon name="link" size={16} />
        <h2 id="att-h" className="attached-title">
          挂在它下面的事件 <span className="num muted">{total}</span>
        </h2>
        <RoleBadges roles={roles} />
      </div>
      <button type="button" className="expander-btn" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen((o) => !o)}>
        <Icon name="chevron-right" size={14} className="chev" />
        {open ? '收起' : '按角色分组列出'}
      </button>
      <Collapse open={open} id={bodyId}>
        <div className="expand-body" data-peek-list="">
          <RoleGroups roles={roles} />
        </div>
      </Collapse>
    </section>
  );
}

/* ---------------------------------------------------------------- 阻力节点 */

function EndingChips({ list, limit = 6 }: { list: ReachableEnding[]; limit?: number }) {
  const { model } = useData();
  if (list.length === 0) return <span className="muted small">它本身也走不到任何终局。</span>;
  return (
    <span className="chip-row">
      {list.slice(0, limit).map((r) => {
        const d = model.bundle.endings[r.ending]!;
        return (
          <a key={d.id} className="chip chip-neutral chip-link ending-chip" href={endingHref(d.id)} title={r.steps === 0 ? '它就是这个终局的终点节点' : `离终点 ${r.steps} 步`}>
            <Icon name="flag" size={12} />
            <span className="mono">{d.id}</span> {d.name}
            <span className="ending-steps num">{r.steps === 0 ? '终点' : `${r.steps} 步`}</span>
          </a>
        );
      })}
      {list.length > limit ? <span className="muted small">等 {list.length} 个</span> : null}
    </span>
  );
}

function reasonOf(shard: DetailShard | undefined, edgeId: string): string {
  const r = shard?.edges[edgeId]?.reason;
  return typeof r === 'string' ? r : '';
}

/**
 * 阻力节点（去路全是抑制线）的说明：它阻碍了哪些节点，这些节点通向哪些终局。
 * 措辞只说「让通向这些终局的路更难」，不推断它有利于哪个终局。
 */
export function ResistBlock({ node, compact = false }: { node: number; compact?: boolean }) {
  const { model } = useData();
  const b = model.bundle.nodes;
  const shard = useShard(b.id[node]);
  const list = useMemo(() => hindrances(model, node), [model, node]);
  if (list.length === 0) return null;
  const union = new Map<number, ReachableEnding>();
  for (const h of list) for (const r of h.endings) if (!union.has(r.ending) || union.get(r.ending)!.steps > r.steps + 1) union.set(r.ending, { ...r, steps: r.steps + 1 });
  const endings = [...union.values()].sort((a, c) => a.steps - c.steps || a.ending - c.ending);
  const ready = shard.status === 'ready' ? shard.shard : undefined;
  const shown = compact ? list.slice(0, 3) : list;
  return (
    <section className={`resist${compact ? ' resist-compact' : ''}`} aria-label="它阻碍了谁">
      <h3 className="resist-title">
        <Icon name="shield" size={16} />
        它阻碍了谁
      </h3>
      <p className="resist-lead">
        {isResist(model, node) ? '它的去路全是抑制线。' : ''}它让下面 <span className="num">{list.length}</span> 个节点更难或更晚达成
        {endings.length ? (
          <>
            ，也就让通向这 <span className="num">{endings.length}</span> 个终局的路更难。
          </>
        ) : (
          '；这些节点都走不到终局。'
        )}
        <span className="resist-caveat">这里只说它让哪些路更难，不推断它有利于哪个终局。</span>
      </p>
      <ul className="plain resist-list" data-peek-list="">
        {shown.map((h) => {
          const reason = reasonOf(ready, model.bundle.edges.id[h.edge]!);
          return (
            <li key={h.target} className="resist-item" data-peek-row="">
              <div className="resist-target">
                <span className="rel rel-inh">抑制</span>
                <a href={nodeHref(b.id[h.target]!)}>{b.name[h.target]}</a>
                <span className="num muted">{yearText(model, h.target)}</span>
              </div>
              {reason && !compact ? <p className="resist-reason">{reason}</p> : null}
              <div className="resist-endings">
                <span className="muted small">它通向：</span>
                <EndingChips list={h.endings} limit={compact ? 3 : 6} />
              </div>
            </li>
          );
        })}
      </ul>
      {compact && list.length > shown.length ? <p className="muted small">还有 {list.length - shown.length} 个，在完整页面里看。</p> : null}
    </section>
  );
}

/* ---------------------------------------------------------------- 年份 */

const SPAN = YEAR_MAX - YEAR_MIN;
const pct = (y: number) => `${(((Math.max(YEAR_MIN, Math.min(YEAR_MAX, y)) - YEAR_MIN) / SPAN) * 100).toFixed(2)}%`;

/** 卡片里的小年份条：2026–2055 的细轨道，节点画成点，有上下限时画成横条。 */
export function YearMini({ node }: { node: number }) {
  const { model } = useData();
  const span = yearSpan(model, node);
  const y = model.bundle.nodes.year[node];
  if (!span) return null;
  return (
    <span className="year-mini" aria-hidden="true">
      {span[1] > span[0] ? <span className="year-mini-range" style={{ left: pct(span[0]), right: `calc(100% - ${pct(span[1])})` }} /> : null}
      {y !== null && y !== undefined ? <span className="year-mini-dot" style={{ left: pct(y) }} /> : null}
    </span>
  );
}

/**
 * 节点页顶部的位置条：一条细的时间轴（2026–2055，逢 5 有刻度），标出这个节点在哪一年、哪条主线。
 */
export function PositionBar({ node }: { node: number }) {
  const { model } = useData();
  const b = model.bundle.nodes;
  const span = yearSpan(model, node);
  const y = b.year[node];
  const line = sectorTitleOf(model, b.direction[node]!);
  const dir = directionInfo(model, b.direction[node]!);
  const ticks: number[] = [];
  for (let t = YEAR_MIN; t <= YEAR_MAX; t++) if (t % 5 === 0 || t === YEAR_MIN) ticks.push(t);
  return (
    <div className="posbar" role="img" aria-label={`位置：${yearText(model, node, true)}${line ? `，${line}` : ''}`}>
      <div className="posbar-label">
        <span className="num posbar-year">{yearText(model, node, true)}</span>
        {line ? <span className="posbar-line">{line}</span> : null}
        <span className="posbar-dir">{dir.known ? dir.title : dir.id}</span>
      </div>
      <div className="posbar-track" aria-hidden="true">
        {ticks.map((t) => (
          <span key={t} className="posbar-tick" style={{ left: pct(t) }}>
            <span className="num">{t}</span>
          </span>
        ))}
        {span && span[1] > span[0] ? <span className="posbar-range" style={{ left: pct(span[0]), right: `calc(100% - ${pct(span[1])})` }} /> : null}
        {y !== null && y !== undefined ? <span className="posbar-dot" style={{ left: pct(y) }} /> : null}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- 方向时间线 */

/**
 * 方向时间线：按年份排成一行卡片，里程碑和事件用类型标签区分；卡片之间不画箭头、不编号，不暗示递进。
 * 年份写在卡片顶上，有上下限的画成小横条。横向滚动，当前节点（有的话）滚到中间。
 */
export function TimelineStrip({ timeline, current, tiers = false }: { timeline: number; current?: number; tiers?: boolean }) {
  const { model } = useData();
  const t = model.bundle.derived.timelines[timeline]!;
  return <NodeStrip nodes={t.nodes} current={current} label={`方向时间线，${t.nodes.length} 个节点，按年份排`} tiers={tiers} />;
}

/**
 * 一行按年份排的节点卡片（方向时间线和「我的方向」页的门槛共用）：年份写在卡片顶上，有上下限的画小横条，
 * 卡片之间不画箭头、不编号，不暗示递进。相关的节点右上角一个主色圆点；tiers 为真时另写相关度标签（悬停说明为什么）。
 * footer 给每张卡片加一行（例如门槛的阶梯和挂接事件徽标）。
 */
export function NodeStrip({
  nodes,
  current,
  label,
  tiers = false,
  footer,
}: {
  nodes: readonly number[];
  current?: number;
  label: string;
  tiers?: boolean;
  footer?: (n: number) => ReactNode;
}) {
  const { model } = useData();
  const { has, inMine } = useSelection();
  const b = model.bundle.nodes;
  const scroller = useRef<HTMLOListElement>(null);
  useLayoutEffect(() => {
    const el = scroller.current;
    const cur = el?.querySelector<HTMLElement>('[aria-current]');
    if (!el || !cur) return;
    el.scrollLeft = Math.max(0, cur.offsetLeft - el.clientWidth / 2 + cur.offsetWidth / 2);
  }, [current]);
  let lastYear: number | null = null;
  return (
    <ol className="tl-strip" ref={scroller} data-noswipe="" data-peek-list="" aria-label={label}>
      {nodes.map((n) => {
        const y = b.year[n] ?? null;
        const newYear = y !== lastYear;
        lastYear = y;
        const rel = has && inMine(n);
        return (
          <li key={n} className={`tl-card${n === current ? ' is-current' : ''}${rel && !tiers ? ' is-mine' : ''}`} aria-current={n === current ? 'true' : undefined} data-peek-row="">
            <span className={`tl-year num${newYear ? '' : ' is-same'}`}>{yearText(model, n, true)}</span>
            <YearMini node={n} />
            <span className="tl-chips">
              <TypeChip type={b.type[n]!} />
              <StatusDot status={b.status[n]!} />
              {tiers ? <TierChip node={n} /> : null}
              <CommentBadge target={nodeTarget(b.id[n]!)} />
            </span>
            {n === current ? (
              <span className="tl-name">{b.name[n]}</span>
            ) : (
              <a className="tl-name tl-link" href={nodeHref(b.id[n]!)}>
                {b.name[n]}
              </a>
            )}
            <span className="tl-id mono">{b.id[n]}</span>
            {footer ? <span className="tl-foot">{footer(n)}</span> : null}
          </li>
        );
      })}
    </ol>
  );
}

/* ---------------------------------------------------------------- 前后翻页 */

/**
 * 阶梯或方向时间线上的前后翻页：可见的「上一级 / 下一级」按钮（时间线上是「前一张 / 后一张」），
 * 触屏上在 target 元素里左右划也能翻。
 */
export function SeqNav({ node, swipeTarget }: { node: number; swipeTarget?: React.RefObject<HTMLElement | null> }) {
  const { model } = useData();
  const seq = sequenceOf(model, node);
  const b = model.bundle.nodes;
  const go = (n: number | null) => {
    if (n !== null) navigate(nodeHref(b.id[n]!));
  };
  const handlers = useMemo(() => ({ onLeft: () => go(seq?.next ?? null), onRight: () => go(seq?.prev ?? null) }), [seq?.next, seq?.prev]); // eslint-disable-line react-hooks/exhaustive-deps
  const dummy = useRef<HTMLElement | null>(null);
  useSwipe(swipeTarget ?? dummy, handlers);
  if (!seq) return null;
  const isTl = seq.kind === 'timeline';
  const prevLabel = isTl ? '前一张' : '上一级';
  const nextLabel = isTl ? '后一张' : '下一级';
  return (
    <nav className="seqnav" aria-label={isTl ? '方向时间线上的前后' : '阶梯上的上一级和下一级'}>
      {seq.prev !== null ? (
        <a className="seqnav-btn seqnav-prev" href={nodeHref(b.id[seq.prev]!)} data-full="" rel="prev">
          <Icon name="chevron-left" size={16} />
          <span className="seqnav-text">
            <span className="seqnav-kicker">{prevLabel}</span>
            <span className="seqnav-name">{b.name[seq.prev]}</span>
          </span>
        </a>
      ) : (
        <span className="seqnav-btn seqnav-prev is-off" aria-hidden="true">
          <Icon name="chevron-left" size={16} />
          <span className="seqnav-text">
            <span className="seqnav-kicker">{isTl ? '已是第一张' : '已是第一级'}</span>
          </span>
        </span>
      )}
      <span className="seqnav-pos">
        <span className="num">{seq.at + 1}</span>/<span className="num">{seq.nodes.length}</span>
      </span>
      {seq.next !== null ? (
        <a className="seqnav-btn seqnav-next" href={nodeHref(b.id[seq.next]!)} data-full="" rel="next">
          <span className="seqnav-text">
            <span className="seqnav-kicker">{nextLabel}</span>
            <span className="seqnav-name">{b.name[seq.next]}</span>
          </span>
          <Icon name="chevron-right" size={16} />
        </a>
      ) : (
        <span className="seqnav-btn seqnav-next is-off" aria-hidden="true">
          <span className="seqnav-text">
            <span className="seqnav-kicker">{isTl ? '已是最后一张' : seq.kind === 'ladder' ? '已到门槛' : '已是最后一级'}</span>
          </span>
          <Icon name="chevron-right" size={16} />
        </span>
      )}
    </nav>
  );
}

/** 节点页上方向时间线一栏：标题、说明、一行卡片。 */
export function TimelineCard({ node }: { node: number }) {
  const { model } = useData();
  const tp = model.timelinePos[node];
  if (!tp) return null;
  const t = model.bundle.derived.timelines[tp.timeline]!;
  const d = directionInfo(model, t.key);
  return (
    <section className="tl-box" aria-labelledby="tl-box-h">
      <div className="tl-head">
        <Icon name="timeline" size={16} />
        <h2 id="tl-box-h" className="tl-title">
          <a href={href(`direction/${t.key}`)}>{d.known ? d.title : t.key}</a> 的方向时间线
        </h2>
        <span className="tl-count">
          第 <span className="num">{tp.pos + 1}</span> / <span className="num">{t.nodes.length}</span> 张
        </span>
      </div>
      <p className="tl-note">这是一个方向从 2026 年往后的故事线，按年份排；相邻两张之间不一定有连线，也不表示一级接一级。</p>
      <TimelineStrip timeline={tp.timeline} current={node} />
    </section>
  );
}

/** 年份的「每年个数」和三年平均的说明（按年份页用）。 */
export const YEAR_NOTE = '团队取年份时偏好逢 0、逢 5 的年份，这几年的节点数会高出一截，相邻年份相应偏少；这是取年份的规矩造成的，不是缺口。折线是三年滑动平均。';

export function useReducedMotion(): boolean {
  const [r, setR] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!mq) return;
    setR(mq.matches);
    const on = () => setR(mq.matches);
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, []);
  return r;
}

export { Collapse };
