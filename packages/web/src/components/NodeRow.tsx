import { useState, type ReactNode } from 'react';
import { useData } from '../data/DataContext.tsx';
import { directionInfo, yearText } from '../lib/model.ts';
import { nodeHref } from '../router.ts';
import { Icon } from './Icon.tsx';
import { StatusDot, TierChip, TypeChip } from './ui.tsx';
import { BasketToggle, CommentBadge, nodeTarget } from './Comments.tsx';

export interface NodeRowProps {
  node: number;
  /** 标题后面的附加信息（例如「距终点 2 步」）。 */
  extra?: ReactNode;
  /** 标题下面的一段文字（例如搜索命中的片段）。 */
  below?: ReactNode;
  /** 行尾的操作（例如展开阶梯）。 */
  children?: ReactNode;
  hideYear?: boolean;
  /** 名字换成别的写法（例如带高亮）。 */
  name?: ReactNode;
}

/** 清单里的一行：整行可点，点了先出预览；名字、类型、相关度在上，编号、现状、方向在下。 */
export function NodeRow({ node, extra, below, children, hideYear, name }: NodeRowProps) {
  const { model } = useData();
  const b = model.bundle.nodes;
  const dir = directionInfo(model, b.direction[node]!);
  return (
    <li className="node-row" data-peek-row="">
      <div className="node-row-main">
        <div className="node-row-title">
          <TypeChip type={b.type[node]!} />
          <a className="node-row-link" href={nodeHref(b.id[node]!)}>
            {name ?? (b.name[node] || b.id[node])}
          </a>
          <TierChip node={node} />
          {extra ? <span className="node-row-extra">{extra}</span> : null}
          {hideYear ? null : <span className="node-row-year num">{yearText(model, node)}</span>}
          <BasketToggle id={b.id[node]!} compact />
        </div>
        <div className="node-row-meta">
          <span className="mono">{b.id[node]}</span>
          <StatusDot status={b.status[node]!} />
          <span className="node-row-dir">{dir.known ? dir.title : `${dir.id}（${dir.title}）`}</span>
          <CommentBadge target={nodeTarget(b.id[node]!)} />
        </div>
        {below ? <div className="node-row-snippet">{below}</div> : null}
      </div>
      {children}
    </li>
  );
}

/** 「再显示 N 个」按钮。 */
export function MoreButton({ shown, total, step, onMore, noun = '个' }: { shown: number; total: number; step: number; onMore(): void; noun?: string }) {
  if (total <= shown) return null;
  return (
    <div className="more-row">
      <button type="button" className="btn btn-ghost" onClick={onMore}>
        <Icon name="chevron-down" size={16} />
        再显示 {Math.min(step, total - shown)} {noun}
        <span className="muted">
          （已显示 <span className="num">{shown}</span> / <span className="num">{total}</span>）
        </span>
      </button>
    </div>
  );
}

/** 一列节点，超过 limit 个时先显示前面的，按钮再显示更多。 */
export function NodeList({
  nodes,
  limit = 30,
  empty = '没有符合的节点。',
  render,
}: {
  nodes: readonly number[];
  limit?: number;
  empty?: ReactNode;
  render?: (node: number) => ReactNode;
}) {
  const [shown, setShown] = useState(limit);
  if (nodes.length === 0) return <p className="muted small list-empty">{empty}</p>;
  const visible = nodes.slice(0, shown);
  const step = Math.max(limit, 30);
  return (
    <div data-peek-list="">
      <ul className="node-list">{visible.map((n) => (render ? render(n) : <NodeRow key={n} node={n} />))}</ul>
      <MoreButton shown={shown} total={nodes.length} step={step} onMore={() => setShown((s) => s + step)} />
    </div>
  );
}

/** 按年份分组的节点列表。 */
export function ByYearGroups({ nodes, render }: { nodes: readonly number[]; render?: (node: number) => ReactNode }) {
  const { model } = useData();
  const groups = new Map<string, number[]>();
  for (const n of nodes) {
    const y = model.bundle.nodes.year[n];
    const k = y === null || y === undefined ? '年份不详' : String(y);
    let list = groups.get(k);
    if (!list) groups.set(k, (list = []));
    list.push(n);
  }
  return (
    <div data-peek-list="">
      {[...groups.entries()].map(([y, list]) => (
        <section className="year-group" key={y}>
          <h3 className="year-group-head">
            <span className="num">{y}</span>
            {y === '年份不详' ? '' : ' 年'}
            <span className="year-group-count num">{list.length}</span>
          </h3>
          <ul className="node-list">{list.map((n) => (render ? render(n) : <NodeRow key={n} node={n} hideYear />))}</ul>
        </section>
      ))}
    </div>
  );
}
