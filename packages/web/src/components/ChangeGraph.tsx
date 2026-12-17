/**
 * 改动的局部图：版本差异页和管理页的草稿审阅共用这一个部件（数据见 lib/change-graph.ts）。
 * - 中间一栏是改动的节点（含改动的线的两端），左边是连进来的邻居，右边是连出去的（互斥也在右边），邻居灰色弱化。
 * - 新加绿、删除红、合并红、修改黄、上下文灰；线的颜色跟改动走，线型跟关系走（前提粗实线、促进实线、抑制虚线、互斥点线不带箭头）。
 * - 改前 / 改后 / 叠加三种看法，默认叠加；带 focus 时只画这些编号和一跳邻居，并标出来。
 * - 点节点：现在还在的开预览面板；已经删掉的在图下面列出它删前的样子。点线：在图下面列出它的改前改后。
 * - 最多约 60 个节点，其余折叠（「还有 N 个改动，见下面的列表」），改动多时给按组、按方向筛。
 * - 窄屏（手机）上不画线，改成「改动的记录 + 它连着谁」上下排列；颜色和三种看法照旧。
 */
import { useId, useMemo, useState, type KeyboardEvent } from 'react';
import { useData } from '../data/DataContext.tsx';
import {
  CG_CARD,
  CG_MAX,
  CG_SIDE_MAX,
  CG_VIEW_TEXT,
  clip,
  layoutChangeGraph,
  loopWidths,
  pickChangeGraph,
  segmentPath,
  type CgNode,
  type CgSegment,
  type CgView,
  type ChangeGraph as ChangeGraphData,
  type EdgeState,
  type NodeState,
} from '../lib/change-graph.ts';
import { directionInfo } from '../lib/model.ts';
import { relationKey, relationText } from '../lib/vocab.ts';
import { usePeek } from './Peek.tsx';
import { RelTag, Seg } from './ui.tsx';

export const NODE_STATE_TEXT: Record<NodeState, string> = { added: '新加', removed: '删除', merged: '合并', modified: '修改', context: '没改' };
const EDGE_STATE_TEXT: Record<EdgeState, string> = { added: '新加', removed: '删除', modified: '修改', context: '没改' };

function show(v: unknown): string {
  if (v === null || v === undefined || v === '') return '（空）';
  if (Array.isArray(v)) return v.length ? v.join('、') : '（空）';
  return String(v);
}

const nodeClass = (n: CgNode, focus: ReadonlySet<string>) => `cg-node is-${n.state}${n.touched && n.state === 'context' ? ' is-touched' : ''}${focus.has(n.id) ? ' is-focus' : ''}`;
const metaText = (n: CgNode) => [n.id, n.year ? String(n.year) : '', n.type, n.status].filter(Boolean).join(' · ');
const fieldsText = (n: { fields: { label: string }[] }) => n.fields.map((f) => f.label).join('、');

type Selected = { kind: 'edge'; id: string } | { kind: 'node'; id: string } | null;

export interface ChangeGraphProps {
  graph: ChangeGraphData;
  focus?: ReadonlySet<string>;
  /** 图上面的一句说明（可选）。 */
  caption?: string;
}

export function ChangeGraph({ graph, focus = new Set<string>(), caption }: ChangeGraphProps) {
  const { model } = useData();
  const peek = usePeek();
  const uid = useId().replace(/:/g, '');
  const [view, setView] = useState<CgView>('overlay');
  const [group, setGroup] = useState('');
  const [direction, setDirection] = useState('');
  const [selected, setSelected] = useState<Selected>(null);
  const [wide, setWide] = useState(false);
  const pick = useMemo(() => pickChangeGraph(graph, { view, focus, group, direction, ...(wide ? { sideMax: CG_MAX } : {}) }), [graph, view, focus, group, direction, wide]);
  const layout = useMemo(() => layoutChangeGraph(pick), [pick]);
  const loops = useMemo(() => loopWidths(pick.segments, layout.pos), [pick, layout]);
  const changedCount = [...graph.nodes.values()].filter((n) => n.state !== 'context').length + [...graph.edges.values()].filter((e) => e.state !== 'context').length;
  if (!graph.nodes.size || (!changedCount && !focus.size)) return null;

  const live = (id: string) => model.indexOf.has(id);
  const openNode = (n: CgNode) => {
    if (live(n.id) && n.inAfter) peek.open(n.id);
    else setSelected({ kind: 'node', id: n.id });
  };
  const crowded = pick.coreTotal > pick.core.length + pick.hiddenCore || pick.hiddenCore > 0 || !!group || !!direction;
  const dirTitle = (d: string) => {
    const info = directionInfo(model, d);
    return info.title ? `${d} ${info.title}` : d;
  };
  const { w, h } = CG_CARD;
  const marker = (s: EdgeState) => `url(#cg-${uid}-${s})`;

  // 图下面的改动说明：画出来的改动的线和改了字段的节点，各写改了什么。
  const notes: { key: string; sel: Selected; text: string; state: string }[] = [];
  const seenEdge = new Set<string>();
  for (const s of pick.segments) {
    if (s.edge.state === 'context' || seenEdge.has(s.edge.id)) continue;
    seenEdge.add(s.edge.id);
    const e = s.edge.after ?? s.edge.before!;
    const what = s.edge.state === 'modified' ? `改了${fieldsText(s.edge) ? `「${fieldsText(s.edge)}」` : '字段'}` : EDGE_STATE_TEXT[s.edge.state];
    notes.push({ key: `e:${s.edge.id}`, sel: { kind: 'edge', id: s.edge.id }, state: s.edge.state, text: `${s.edge.id}（${e.from} ${relationText(e.relation)} ${e.to}）：${what}` });
  }
  for (const n of pick.core) {
    if (n.state === 'modified') notes.push({ key: `n:${n.id}`, sel: { kind: 'node', id: n.id }, state: 'modified', text: `${n.id} ${n.name}：改了${fieldsText(n) ? `「${fieldsText(n)}」` : '字段'}` });
  }

  const segClass = (s: CgSegment) => `cg-edge is-${s.state} rel-${relationKey(s.relation)}${focus.has(s.edge.id) ? ' is-focus' : ''}${selected?.kind === 'edge' && selected.id === s.edge.id ? ' is-selected' : ''}`;

  return (
    <figure className="change-graph" aria-label="改动的局部图">
      <div className="cg-bar">
        <Seg size="sm" label="看哪一边" value={view} onChange={setView} options={(['overlay', 'before', 'after'] as const).map((v) => ({ value: v, label: CG_VIEW_TEXT[v] }))} />
        {crowded && (pick.groups.length > 1 || pick.directions.length > 1 || group || direction) ? (
          <span className="cg-filters">
            {pick.groups.length > 1 || group ? (
              <select className="input input-sm" aria-label="按组筛" value={group} onChange={(e) => setGroup(e.target.value)}>
                <option value="">全部组</option>
                {pick.groups.map((g) => (
                  <option key={g} value={g}>
                    {g}
                  </option>
                ))}
              </select>
            ) : null}
            {pick.directions.length > 1 || direction ? (
              <select className="input input-sm" aria-label="按方向筛" value={direction} onChange={(e) => setDirection(e.target.value)}>
                <option value="">全部方向</option>
                {pick.directions.map((d) => (
                  <option key={d} value={d}>
                    {dirTitle(d)}
                  </option>
                ))}
              </select>
            ) : null}
          </span>
        ) : null}
      </div>
      {caption ? <p className="cg-caption muted small">{caption}</p> : null}
      {!pick.core.length ? (
        <p className="cg-empty muted small">{view === 'before' ? '改前没有这些记录（都是这次新加的）。' : view === 'after' ? '改后没有这些记录（都删掉了）。' : '筛完没有要画的。'}</p>
      ) : (
        <>
          <div className="cg-wide">
            <svg viewBox={`0 0 ${layout.width} ${layout.height}`} width={layout.width} role="group" aria-label={`局部图：${pick.core.length} 个改动的节点和 ${pick.left.length + pick.right.length} 个相邻的节点`}>
              <defs>
                {(['added', 'removed', 'modified', 'context'] as const).map((s) => (
                  <marker key={s} id={`cg-${uid}-${s}`} viewBox="0 0 8 8" refX="7.5" refY="4" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto-start-reverse">
                    <path d="M0,0 L8,4 L0,8 z" className={`cg-head is-${s}`} />
                  </marker>
                ))}
              </defs>
              <text x={layout.colX.left + w / 2} y={16} className="cg-axis" textAnchor="middle">
                连进来的
              </text>
              <text x={layout.colX.mid + w / 2} y={16} className="cg-axis" textAnchor="middle">
                {focus.size ? '标出的记录' : '改动的节点'}
              </text>
              <text x={layout.colX.right + w / 2} y={16} className="cg-axis" textAnchor="middle">
                连出去的
              </text>
              {/* 先画没改的线，改动的线压在上面。 */}
              {[...pick.segments]
                .sort((a, b) => Number(a.state !== 'context') - Number(b.state !== 'context'))
                .map((s) => {
                  const a = layout.pos.get(s.from);
                  const b = layout.pos.get(s.to);
                  if (!a || !b) return null;
                  const { d, mx, my } = segmentPath(a, b, loops.get(s.key));
                  const mut = relationKey(s.relation) === 'mut';
                  const label = s.state === 'modified' ? clip(fieldsText(s.edge) || '修改', 6) : s.state !== 'context' ? relationText(s.relation) : '';
                  return (
                    <g key={s.key} className={segClass(s)} onClick={() => setSelected({ kind: 'edge', id: s.edge.id })}>
                      <path d={d} className="cg-hit" />
                      <path d={d} className="cg-line" markerEnd={mut ? undefined : marker(s.state)} />
                      {label ? (
                        <text x={mx} y={my - 4} className="cg-edge-label" textAnchor="middle">
                          {label}
                        </text>
                      ) : null}
                      <title>{`${EDGE_STATE_TEXT[s.state]}：${s.edge.id} ${s.from} ${relationText(s.relation)} ${s.to}${s.edge.state === 'modified' && s.edge.fields.length ? `，改了 ${fieldsText(s.edge)}` : ''}`}</title>
                    </g>
                  );
                })}
              {[...pick.core, ...pick.left, ...pick.right].map((n) => {
                const p = layout.pos.get(n.id);
                if (!p) return null;
                return (
                  <g
                    key={n.id}
                    className={nodeClass(n, focus)}
                    transform={`translate(${p.x},${p.y})`}
                    role="button"
                    tabIndex={0}
                    aria-label={`${NODE_STATE_TEXT[n.state]}：${n.id} ${n.name}`}
                    onClick={() => openNode(n)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        openNode(n);
                      }
                    }}
                  >
                    <rect width={w} height={h} rx={7} className="cg-card" />
                    <text x={10} y={18} className="cg-name">
                      {clip(n.name, 13)}
                    </text>
                    <text x={10} y={34} className="cg-meta">
                      {clip(metaText(n), 26)}
                    </text>
                    {n.state !== 'context' ? (
                      <text x={w - 8} y={18} className="cg-badge" textAnchor="end">
                        {NODE_STATE_TEXT[n.state]}
                      </text>
                    ) : null}
                    <title>{`${NODE_STATE_TEXT[n.state]} ${n.id} ${n.name}${n.year ? `（${n.year}）` : ''}${n.mergedInto ? `，并进 ${n.mergedInto}` : ''}${n.state === 'modified' && n.fields.length ? `，改了 ${fieldsText(n)}` : ''}`}</title>
                  </g>
                );
              })}
              {(['left', 'mid', 'right'] as const).map((col) => {
                const more = col === 'left' ? pick.hiddenLeft : col === 'right' ? pick.hiddenRight : pick.hiddenCore;
                if (col !== 'mid' && wide && !more && (col === 'left' ? pick.left : pick.right).length > CG_SIDE_MAX) {
                  return (
                    <text key={col} x={layout.colX[col] + w / 2} y={layout.bottom[col] + 22} className="cg-axis cg-more is-link" textAnchor="middle" role="button" tabIndex={0} onClick={() => setWide(false)} onKeyDown={(e) => e.key === 'Enter' && setWide(false)}>
                      收起相邻的
                    </text>
                  );
                }
                if (!more) return null;
                const canOpen = col !== 'mid' && !wide;
                return (
                  <text
                    key={col}
                    x={layout.colX[col] + w / 2}
                    y={layout.bottom[col] + 22}
                    className={`cg-axis cg-more${canOpen ? ' is-link' : ''}`}
                    textAnchor="middle"
                    {...(canOpen ? { role: 'button', tabIndex: 0, onClick: () => setWide(true), onKeyDown: (e: KeyboardEvent) => e.key === 'Enter' && setWide(true) } : {})}
                  >
                    {col === 'mid' ? `还有 ${more} 个改动，见下面的列表` : canOpen ? `还有 ${more} 个相邻的，展开` : `还有 ${more} 个相邻的（图上最多画 ${CG_MAX} 个节点）`}
                  </text>
                );
              })}
            </svg>
          </div>
          <NarrowList pick={pick} focus={focus} onNode={openNode} onEdge={(id) => setSelected({ kind: 'edge', id })} />
        </>
      )}
      {notes.length ? (
        <ul className="plain cg-notes">
          {notes.slice(0, 8).map((x) => (
            <li key={x.key} className={`is-${x.state}`}>
              <button type="button" className="linkish small" onClick={() => setSelected(x.sel)}>
                {x.text}
              </button>
            </li>
          ))}
          {notes.length > 8 ? <li className="muted small">还有 {notes.length - 8} 处，见下面的列表。</li> : null}
        </ul>
      ) : null}
      {selected ? <Detail graph={graph} selected={selected} onClose={() => setSelected(null)} /> : null}
      <figcaption className="cg-legend">
        {(['added', 'removed', 'merged', 'modified'] as const).map((s) => (
          <span key={s} className={`cg-key is-${s}`}>
            <i /> {NODE_STATE_TEXT[s]}
          </span>
        ))}
        <span className="cg-key is-touched">
          <i /> 线改了的两端
        </span>
        <span className="cg-key is-context">
          <i /> 相邻（没改）
        </span>
        <span className="cg-key-sep" aria-hidden="true" />
        <span className="cg-rel">线的颜色同上；线型：</span>
        <RelTag relation="前提" />
        <RelTag relation="促进" />
        <RelTag relation="抑制" />
        <RelTag relation="互斥" />
        {pick.missing.length ? <span className="muted small">（{pick.missing.slice(0, 6).join('、')} 这一版没有动到，图上没有）</span> : null}
        {graph.others ? <span className="muted small">（终局的改动不画，见下面的列表）</span> : null}
        {graph.truncated ? <span className="muted small">（改动或相邻的节点太多，图上只取了一部分）</span> : null}
      </figcaption>
    </figure>
  );
}

/** 窄屏：每个改动的节点一块，下面列它连着谁（来路、去路），一条一行。 */
function NarrowList({ pick, focus, onNode, onEdge }: { pick: ReturnType<typeof pickChangeGraph>; focus: ReadonlySet<string>; onNode(n: CgNode): void; onEdge(id: string): void }) {
  const all = new Map([...pick.core, ...pick.left, ...pick.right].map((n) => [n.id, n]));
  return (
    <ol className="plain cg-narrow">
      {pick.core.map((n) => {
        // 改动的线排最前。
        const first = (a: CgSegment, b: CgSegment) => Number(b.state !== 'context') - Number(a.state !== 'context');
        const ins = pick.segments.filter((s) => s.to === n.id && s.from !== n.id).sort(first);
        const outs = pick.segments.filter((s) => s.from === n.id && s.to !== n.id).sort(first);
        const row = (s: CgSegment, other: string, dir: 'in' | 'out') => {
          const o = all.get(other);
          if (!o) return null;
          return (
            <li key={`${s.key}:${dir}`} className={`cg-row is-${s.state}`}>
              <button type="button" className="cg-row-rel" onClick={() => onEdge(s.edge.id)} aria-label={`${EDGE_STATE_TEXT[s.state]}的线 ${s.edge.id}`}>
                <RelTag relation={s.relation} />
                {s.state !== 'context' ? <span className={`cg-pill is-${s.state}`}>{s.state === 'modified' ? `改 ${fieldsText(s.edge)}` : EDGE_STATE_TEXT[s.state]}</span> : null}
              </button>
              <button type="button" className={`cg-row-node ${nodeClass(o, focus)}`} onClick={() => onNode(o)}>
                <span className="cg-row-name">{o.name}</span>
                <span className="cg-row-meta">{metaText(o)}</span>
              </button>
            </li>
          );
        };
        return (
          <li key={n.id} className="cg-block">
            <button type="button" className={`cg-block-card ${nodeClass(n, focus)}`} onClick={() => onNode(n)}>
              <span className="cg-row-name">{n.name}</span>
              <span className="cg-row-meta">
                {metaText(n)}
                {n.state !== 'context' ? <span className={`cg-pill is-${n.state}`}>{NODE_STATE_TEXT[n.state]}</span> : n.touched ? <span className="cg-pill is-touched">线改了</span> : null}
              </span>
            </button>
            {(outs.some((x) => x.state !== 'context') && !ins.some((x) => x.state !== 'context') ? (['out', 'in'] as const) : (['in', 'out'] as const)).map((dir) => {
              const list = dir === 'in' ? ins : outs;
              if (!list.length) return null;
              return (
                <div key={dir}>
                  <h4 className="cg-sub">
                    {dir === 'in' ? '来路' : '去路'} {list.length}
                  </h4>
                  <ul className="plain cg-rows">{list.map((s) => row(s, dir === 'in' ? s.from : s.to, dir))}</ul>
                </div>
              );
            })}
          </li>
        );
      })}
      {pick.hiddenCore ? <li className="muted small">还有 {pick.hiddenCore} 个改动，见下面的列表。</li> : null}
    </ol>
  );
}

/** 点了一条线或一个删掉的节点：在图下面列出改前改后。 */
function Detail({ graph, selected, onClose }: { graph: ChangeGraphData; selected: NonNullable<Selected>; onClose(): void }) {
  if (selected.kind === 'edge') {
    const e = graph.edges.get(selected.id);
    if (!e) return null;
    const b = e.before;
    const a = e.after;
    const ends = (x: typeof a) => (x ? `${x.from} ${relationText(x.relation)} ${x.to}` : '（没有）');
    return (
      <section className={`cg-detail is-${e.state}`} aria-label="这条线的改前改后">
        <div className="cg-detail-head">
          <span className={`draft-tag is-${e.state === 'context' ? 'context' : e.state}`}>{EDGE_STATE_TEXT[e.state]}</span>
          <span className="mono">{e.id}</span>
          <span>{ends(a ?? b)}</span>
          <button type="button" className="linkish small cg-detail-close" onClick={onClose}>
            关掉
          </button>
        </div>
        {e.state === 'context' ? (
          <p className="muted small">这次没有改这条线。</p>
        ) : (
          <table className="draft-fields">
            <thead>
              <tr>
                <th>字段</th>
                <th>改前</th>
                <th>改后</th>
              </tr>
            </thead>
            <tbody>
              {(b?.from !== a?.from || b?.to !== a?.to || b?.relation !== a?.relation) && e.state === 'modified' ? (
                <tr>
                  <th scope="row">两端和关系</th>
                  <td className="draft-before">{ends(b)}</td>
                  <td className="draft-after">{ends(a)}</td>
                </tr>
              ) : null}
              {e.state === 'modified' ? (
                e.fields.map((f) => (
                  <tr key={f.key}>
                    <th scope="row">{f.label}</th>
                    <td className="draft-before">{show(f.before)}</td>
                    <td className="draft-after">{show(f.after)}</td>
                  </tr>
                ))
              ) : (
                <>
                  <tr>
                    <th scope="row">两端和关系</th>
                    <td className="draft-before">{ends(b)}</td>
                    <td className="draft-after">{ends(a)}</td>
                  </tr>
                  {e.fields
                    .filter((f) => !['from', 'to', 'relation'].includes(f.key))
                    .map((f) => (
                      <tr key={f.key}>
                        <th scope="row">{f.label}</th>
                        <td className="draft-before">{e.state === 'removed' ? show(f.before) : ''}</td>
                        <td className="draft-after">{e.state === 'added' ? show(f.after) : ''}</td>
                      </tr>
                    ))}
                </>
              )}
            </tbody>
          </table>
        )}
      </section>
    );
  }
  const n = graph.nodes.get(selected.id);
  if (!n) return null;
  return (
    <section className={`cg-detail is-${n.state}`} aria-label="这个节点的改动">
      <div className="cg-detail-head">
        <span className={`draft-tag is-${n.state}`}>{NODE_STATE_TEXT[n.state]}</span>
        <span className="mono">{n.id}</span>
        <span>{n.name}</span>
        {n.mergedInto ? <span className="muted small">→ 并进 {n.mergedInto}</span> : null}
        <button type="button" className="linkish small cg-detail-close" onClick={onClose}>
          关掉
        </button>
      </div>
      <p className="muted small">
        {metaText(n)}
        {n.state === 'removed' || n.state === 'merged' ? '。这个节点已经删掉，网站上没有它的页面了；下面是删之前的样子。' : n.state === 'added' ? '。这次新加的。' : ''}
      </p>
      {n.fields.length && n.state !== 'modified' ? (
        <dl className="draft-all">
          {n.fields.map((f) => (
            <div key={f.key}>
              <dt>{f.label}</dt>
              <dd>{show(n.state === 'added' ? f.after : f.before)}</dd>
            </div>
          ))}
        </dl>
      ) : n.fields.length ? (
        <table className="draft-fields">
          <tbody>
            {n.fields.map((f) => (
              <tr key={f.key}>
                <th scope="row">{f.label}</th>
                <td className="draft-before">{show(f.before)}</td>
                <td className="draft-after">{show(f.after)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </section>
  );
}
