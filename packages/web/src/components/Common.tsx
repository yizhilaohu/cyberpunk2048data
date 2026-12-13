import { useState, type ReactNode } from 'react';
import { useData } from '../data/DataContext.tsx';
import { useScope, useSelection } from '../data/SelectionContext.tsx';
import { TIER_SHORT, type Scope } from '../lib/relevance.ts';
import { movingAverage, yearSeries } from '../lib/years.ts';
import { href, yearHref } from '../router.ts';
import { Icon, type IconName } from './Icon.tsx';
import { LadderExpand } from './Ladder.tsx';
import { MoreButton, NodeRow } from './NodeRow.tsx';
import { Crumbs, Empty, Seg } from './ui.tsx';

const SCOPES: { value: Scope; label: string; title: string }[] = [
  { value: 'mine', label: '与我相关', title: '按「我的方向」页开着的档位收窄' },
  { value: 'all', label: '全图', title: '不按专业方向筛' },
];

/** 开着的档位写成一句话，例如「直接相关」「直接和关联相关」。 */
export function tiersText(tiers: ReadonlySet<number>): string {
  const names = [1, 2, 3].filter((t) => tiers.has(t)).map((t) => TIER_SHORT[t as 1 | 2 | 3]);
  return names.length === 3 ? '三档都算' : `${names.join('和')}相关`;
}

/** 范围切换：只在选了专业方向时出现。「与我相关」跟着「我的方向」页上的三档开关。 */
export function ScopeBar({ total, shown, noun = '个节点' }: { total?: number; shown?: number; noun?: string }) {
  const { has, tiers } = useSelection();
  const { scope, setScope } = useScope();
  if (!has) return null;
  return (
    <div className="scope-bar">
      <span className="scope-label">
        <Icon name="target" size={16} />
        范围
      </span>
      <Seg label="范围" size="sm" value={scope} onChange={setScope} options={SCOPES} />
      {scope === 'mine' ? (
        <span className="scope-tiers">
          现在算{tiersText(tiers)}，<a href={href('mine')}>在「我的方向」里改</a>
        </span>
      ) : null}
      {total !== undefined && shown !== undefined ? (
        <span className="scope-count">
          {scope === 'all' ? (
            <>
              共 <span className="num">{total}</span> {noun}
            </>
          ) : (
            <>
              范围内 <span className="num">{shown}</span> {noun}，全图 <span className="num">{total}</span>
            </>
          )}
        </span>
      ) : null}
    </div>
  );
}

/** 门槛列表：按年份分组，每个门槛可展开它的阶梯。 */
export function ThresholdsByYear({ nodes, extra }: { nodes: readonly number[]; extra?: (n: number) => ReactNode }) {
  const { model } = useData();
  const [limit, setLimit] = useState(60);
  const groups = new Map<string, number[]>();
  for (const n of nodes.slice(0, limit)) {
    const y = model.bundle.nodes.year[n];
    const k = y === null || y === undefined ? '年份不详' : String(y);
    let list = groups.get(k);
    if (!list) groups.set(k, (list = []));
    list.push(n);
  }
  if (nodes.length === 0) return <p className="muted small list-empty">没有符合的门槛。</p>;
  return (
    <div data-peek-list="">
      {[...groups.entries()].map(([y, list]) => (
        <section className="year-group" key={y}>
          <h3 className="year-group-head">
            <span className="num">{y}</span>
            {y === '年份不详' ? '' : ' 年'}
            <span className="year-group-count num">{list.length}</span>
          </h3>
          <ul className="node-list">
            {list.map((n) => (
              <NodeRow key={n} node={n} hideYear extra={extra?.(n)}>
                <LadderExpand thresholdKey={model.bundle.nodes.id[n]!} />
              </NodeRow>
            ))}
          </ul>
        </section>
      ))}
      <MoreButton shown={Math.min(limit, nodes.length)} total={nodes.length} step={60} noun="个门槛" onMore={() => setLimit((l) => l + 60)} />
    </div>
  );
}

/**
 * 2026–2055 年份带：每年一根柱子（实际个数），灰色是全图，主色是范围内；上面叠一条三年滑动平均的折线。
 * 悬停或聚焦显示这一年的数字，点进那一年。
 */
export function YearBand({ keep, smooth = true }: { keep?: (i: number) => boolean; smooth?: boolean }) {
  const { model } = useData();
  const counts = model.bundle.stats.yearCounts;
  const years = Object.keys(counts)
    .map(Number)
    .filter((y) => Number.isInteger(y))
    .sort((a, b) => a - b);
  if (years.length === 0) return null;
  const inScope = new Map<number, number>();
  if (keep) {
    const ys = model.bundle.nodes.year;
    for (let i = 0; i < model.n; i++) {
      const y = ys[i];
      if (y !== null && y !== undefined && keep(i)) inScope.set(y, (inScope.get(y) ?? 0) + 1);
    }
  }
  const max = Math.max(...years.map((y) => counts[String(y)] ?? 0), 1);
  const all: number[] = [];
  for (let y = years[0]!; y <= years[years.length - 1]!; y++) all.push(y);
  const avg = movingAverage(yearSeries(counts, all[0]!, all[all.length - 1]!));
  const avgScope = keep ? movingAverage(all.map((y) => inScope.get(y) ?? 0)) : null;
  const line = (vals: number[]) => vals.map((v, k) => `${(k + 0.5).toFixed(2)},${(max - v).toFixed(2)}`).join(' ');
  return (
    <div className="year-band-wrap">
    <div className={`year-band${keep ? ' has-scope' : ''}`} role="list" aria-label="每年的节点数">
      {all.map((y, k) => {
        const c = counts[String(y)] ?? 0;
        const s = keep ? (inScope.get(y) ?? 0) : null;
        const edge = k < 3 ? ' tip-start' : k > all.length - 4 ? ' tip-end' : '';
        return (
          <a
            key={y}
            role="listitem"
            className={`year-cell${edge}`}
            href={yearHref(y)}
            aria-label={`${y} 年，${c} 个节点${s !== null ? `，与我相关 ${s} 个` : ''}`}
          >
            <span className="year-bar" aria-hidden="true">
              <span className="fill" style={{ height: `${Math.max(2, (c / max) * 100)}%` }} />
              {s !== null ? <span className="fill-scope" style={{ height: `${s ? Math.max(2, (s / max) * 100) : 0}%` }} /> : null}
            </span>
            <span className={`year-tick${y % 5 === 0 || k === 0 ? ' is-major' : ''}`} aria-hidden="true">
              {y % 5 === 0 || k === 0 ? y : ''}
            </span>
            <span className="year-tip" aria-hidden="true">
              <strong className="num">{y}</strong>
              <span>
                <span className="num">{c}</span> 个节点
              </span>
              {s !== null ? (
                <span className="year-tip-scope">
                  与我相关 <span className="num">{s}</span>
                </span>
              ) : null}
            </span>
          </a>
        );
      })}
    </div>
    {smooth ? (
      <svg className="year-smooth" viewBox={`0 0 ${all.length} ${max}`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
        <polyline className={`year-smooth-line${keep ? ' is-total' : ''}`} points={line(avg)} />
        {avgScope ? <polyline className="year-smooth-line is-scope" points={line(avgScope)} /> : null}
      </svg>
    ) : null}
    {smooth ? (
      <p className="year-legend">
        <span className="year-legend-bar" aria-hidden="true" />
        柱子：每年的实际个数
        <span className="year-legend-line" aria-hidden="true" />
        折线：三年滑动平均{keep ? '（深色是与我相关的）' : ''}
      </p>
    ) : null}
    </div>
  );
}

export function PageHead({
  kicker,
  title,
  lead,
  children,
  crumbs,
  icon,
  actions,
}: {
  kicker?: ReactNode;
  title: ReactNode;
  lead?: ReactNode;
  children?: ReactNode;
  crumbs?: readonly (readonly [ReactNode, string | undefined])[];
  icon?: IconName;
  actions?: ReactNode;
}) {
  return (
    <header className="page-head">
      {crumbs ? <Crumbs items={crumbs} /> : null}
      {kicker ? <div className="kicker">{kicker}</div> : null}
      <div className="page-title-row">
        <h1>
          {icon ? (
            <span className="page-icon" aria-hidden="true">
              <Icon name={icon} size={20} />
            </span>
          ) : null}
          {title}
        </h1>
        {actions ? <div className="page-actions">{actions}</div> : null}
      </div>
      {lead ? <p className="lead">{lead}</p> : null}
      {children}
    </header>
  );
}

export function NotFound({ what }: { what: string }) {
  return (
    <div className="page">
      <PageHead crumbs={[['概览', href('')], ['没有找到', undefined]]} title="没有找到" />
      <Empty icon="alert" title={/[A-Za-z0-9]$/.test(what) ? `${what} 不存在` : `${what}不存在`}>
        可能编号写错了，或者已经被删除、合并。可以 <a href={href('')}>回到概览</a>，或者按 <kbd className="kbd">/</kbd> 搜索。
      </Empty>
    </div>
  );
}
