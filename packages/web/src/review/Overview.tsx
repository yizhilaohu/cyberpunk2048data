/**
 * 总览：报红的（编号重复、墓碑变少）放最上面；前后总数；每组每年的节点数；分批入口；一摞 PR 时按 PR 的表；
 * 这次新带来的体检问题（只列新的）；连带影响（自己没改、却走不到所属终局的节点）；改动里不是数据的文件；来源的说明。
 */
import { useContext, useState, type ReactNode } from 'react';
import type { Card, ChangeList } from '@cyberpunk2048data/graph-core';
import { Icon } from '../components/Icon.tsx';
import type { MarkStore } from './marks.ts';
import { batchesFor, cardOwners, type Filters } from './model.ts';
import { ExtrasContext, RefBtn } from './CardView.tsx';
import { MissedComments } from './CommentParts.tsx';

const fmt = (n: number) => n.toLocaleString('en-US');

function SumCard({ name, before, after, parts }: { name: string; before: number; after: number; parts: { t: string; n: number; c: 'old' | 'mod' | 'add' | 'del'; go?: () => void }[] }) {
  const total = parts.reduce((a, p) => a + p.n, 0) || 1;
  return (
    <section className="card rv-sum" aria-label={name}>
      <div className="rv-sum-name">{name}</div>
      <div className="rv-sum-big num">
        <span className="rv-from">{fmt(before)}</span>
        <Icon name="arrow-right" size={20} />
        <span>{fmt(after)}</span>
      </div>
      <div className="rv-sum-bar" role="img" aria-label={parts.map((p) => `${p.t} ${fmt(p.n)}`).join('，')}>
        {parts.map((p) => (p.n ? <i key={p.t} className={`is-${p.c}`} style={{ flex: `${p.n / total} 1 0` }} title={`${p.t} ${fmt(p.n)}`} /> : null))}
      </div>
      <div className="rv-sum-legend">
        {parts.map((p) => (
          <button key={p.t} type="button" disabled={!p.go || !p.n} onClick={p.go}>
            <span className={`rv-sw is-${p.c}`} />
            {p.t}
            <b className="num">{fmt(p.n)}</b>
          </button>
        ))}
      </div>
    </section>
  );
}

/** 每组每年的节点数：每格一根柱子（没动、改过、新加叠起来），横线是改前的个数。 */
function YearGrid({ list }: { list: ChangeList }) {
  const y = list.years;
  if (!y.groups.length) return null;
  const NY = y.to - y.from + 1;
  const max = Math.max(1, ...y.after.flat(), ...y.before.flat());
  const left = 150;
  const colW = 30;
  const rowH = 36;
  const W = left + NY * colW;
  const H = 26 + y.groups.length * rowH;
  const tick = (k: number) => (y.from + k) % 5 === 0;
  return (
    <section className="card">
      <div className="rv-card-head">
        <h3>每组每年的节点数</h3>
        <span className="rv-card-note">柱子是改后的个数（绿色新加、黄色改过、灰色没动），横线是改前的个数。指着一格看数字。</span>
      </div>
      <div className="rv-years" role="img" aria-label="每组每年的节点数，下面有表格">
        <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H}>
          {Array.from({ length: NY }, (_, k) =>
            tick(k) ? (
              <text key={k} x={left + k * colW + colW / 2} y={12} className="rv-years-axis" textAnchor="middle">
                {y.from + k}
              </text>
            ) : null,
          )}
          {y.groups.map((g, gi) => {
            const top = 22 + gi * rowH;
            const base = top + rowH - 6;
            const a = y.added[gi]!.reduce((s, v) => s + v, 0);
            const m = y.modified[gi]!.reduce((s, v) => s + v, 0);
            return (
              <g key={g}>
                <text x={0} y={base - 14} className="rv-years-name">
                  {g.length > 12 ? `${g.slice(0, 12)}…` : g}
                </text>
                <text x={0} y={base} className="rv-years-sub">
                  {[a ? `新 ${a}` : '', m ? `改 ${m}` : ''].filter(Boolean).join(' · ')}
                </text>
                <line x1={left} x2={W} y1={base + 0.5} y2={base + 0.5} className="rv-years-base" />
                {Array.from({ length: NY }, (_, k) => {
                  const after = y.after[gi]![k]!;
                  const before = y.before[gi]![k]!;
                  const add = y.added[gi]![k]!;
                  const mod = y.modified[gi]![k]!;
                  const h = (v: number) => (v / max) * (rowH - 10);
                  const x = left + k * colW + 4;
                  const w = colW - 8;
                  const hOld = h(after - add - mod);
                  const hMod = h(mod);
                  const hAdd = h(add);
                  return (
                    <g key={k}>
                      <title>{`${g} · ${y.from + k} 年：${before} → ${after} 个${add ? `，新加 ${add}` : ''}${mod ? `，改过 ${mod}` : ''}`}</title>
                      <rect x={x - 3} y={top} width={w + 6} height={rowH - 4} className="rv-years-hit" />
                      {hOld > 0 ? <rect x={x} y={base - hOld} width={w} height={hOld} className="rv-years-old" /> : null}
                      {hMod > 0 ? <rect x={x} y={base - hOld - hMod} width={w} height={hMod} className="rv-years-mod" /> : null}
                      {hAdd > 0 ? <rect x={x} y={base - hOld - hMod - hAdd} width={w} height={hAdd} className="rv-years-add" /> : null}
                      {before && before !== after ? <line x1={x - 2} x2={x + w + 2} y1={base - h(before)} y2={base - h(before)} className="rv-years-before" /> : null}
                    </g>
                  );
                })}
              </g>
            );
          })}
        </svg>
      </div>
      <details className="rv-fold">
        <summary>
          <Icon name="chevron-right" size={14} />
          用表格看每年的个数
        </summary>
        <div className="rv-tbl-scroll">
          <table className="rv-tbl rv-years-tbl">
            <thead>
              <tr>
                <th scope="col">年份</th>
                <th scope="col" className="r">
                  改前
                </th>
                <th scope="col" className="r">
                  改后
                </th>
                <th scope="col" className="r">
                  新加
                </th>
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: NY }, (_, k) => {
                const sum = (g: number[][]) => g.reduce((s, row) => s + row[k]!, 0);
                return (
                  <tr key={k}>
                    <td className="num">{y.from + k}</td>
                    <td className="r">{sum(y.before)}</td>
                    <td className="r">{sum(y.after)}</td>
                    <td className="r">{sum(y.added) || ''}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}

function Fold({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="rv-fold" open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>
        <Icon name="chevron-right" size={14} />
        {title}（{fmt(count)}）
      </summary>
      {open ? children : null}
    </details>
  );
}

export interface OverviewProps {
  list: ChangeList;
  marks: MarkStore | null;
  markOf(c: Card): string | null;
  onBatch(key: string, filters?: Partial<Filters>): void;
  onCard(key: string): void;
}

export function Overview({ list, marks, markOf, onBatch, onCard }: OverviewProps) {
  const c = list.counts;
  const { links } = useContext(ExtrasContext);
  const batches = batchesFor(list).filter((b) => b.batch.key !== 'all');
  const keep = (x: typeof c.nodes) => Math.max(0, x.before - x.modified - x.removed);
  const firstRemoved = list.cards.find((k) => k.type === 'node-removed');
  const stages = list.source.stages ?? [];
  const errors = list.alerts.filter((a) => a.level === 'error');
  const notes = list.alerts.filter((a) => a.level !== 'error');
  return (
    <div className="rv-overview">
      {errors.length ? (
        <div className="rv-alert is-error" role="alert">
          {errors.map((a, i) => (
            <p key={i}>
              <Icon name="alert" size={16} /> {a.text}
            </p>
          ))}
        </div>
      ) : null}
      {notes.length ? (
        <div className="rv-alert is-note">
          {notes.map((a, i) => (
            <p key={i}>
              <Icon name="info" size={16} /> {a.text}
            </p>
          ))}
        </div>
      ) : null}
      <MissedComments links={links} kind={list.source.kind} />
      <div className="rv-sum-grid">
        <SumCard
          name="节点"
          before={c.nodes.before}
          after={c.nodes.after}
          parts={[
            { t: '没动', n: keep(c.nodes), c: 'old' },
            { t: '改过', n: c.nodes.modified, c: 'mod', go: () => onBatch(list.cards.some((k) => k.type === 'node-year') ? 'node-year' : 'node-fields') },
            { t: '新加', n: c.nodes.added, c: 'add', go: () => onBatch('node-added') },
            { t: '删掉', n: c.nodes.removed, c: 'del', ...(firstRemoved ? { go: () => onBatch('removed') } : {}) },
          ]}
        />
        <SumCard
          name="连线"
          before={c.edges.before}
          after={c.edges.after}
          parts={[
            { t: '没动', n: keep(c.edges), c: 'old' },
            { t: '改过', n: c.edges.modified, c: 'mod', go: () => onBatch('edge-modified') },
            { t: '新加', n: c.edges.added, c: 'add', go: () => onBatch(list.cards.some((k) => k.type === 'edge-added') ? 'edge-added' : 'node-added') },
            { t: '删掉', n: c.edges.removed, c: 'del', go: () => onBatch('removed') },
          ]}
        />
      </div>
      <p className="rv-counts num">
        终局：改 {c.endings.modified}
        {c.endings.added ? `、加 ${c.endings.added}` : ''}
        {c.endings.removed ? `、删 ${c.endings.removed}` : ''} · 墓碑：新加 {fmt(c.tombstones.added)}
        {c.tombstones.removed ? `、少了 ${c.tombstones.removed}` : ''} · 文献：{fmt(c.sources.before)} → {fmt(c.sources.after)} · 引用：{fmt(c.citations.before)} → {fmt(c.citations.after)}
        {list.unreviewed ? ` · 新写的文字里有 ${fmt(list.unreviewed)} 处写着「未经独立复核」（几乎每条都有，不单独提示）` : ''}
      </p>

      <section aria-labelledby="rv-batches-h">
        <div className="rv-card-head">
          <h3 id="rv-batches-h">分成 {batches.length} 批，从第一批看起</h3>
          <span className="rv-card-note">
            共 {fmt(list.cards.length)} 张卡，盖到 {fmt(list.changed)} 条改动；节点和它的新线放在同一张里
          </span>
        </div>
        <div className="rv-batches">
          {batches.map(({ batch, cards }, i) => {
            const done = marks ? cards.filter((k) => markOf(k)).length : 0;
            return (
              <button key={batch.key} type="button" className={`rv-batch${i === 0 && batch.key === 'focus' ? ' is-first' : ''}`} onClick={() => onBatch(batch.key)}>
                <span className="rv-batch-top">
                  <Icon name={batch.icon} size={18} />
                  <span className="rv-batch-n num">{fmt(cards.length)}</span>
                </span>
                <span className="rv-batch-name">{batch.name}</span>
                {marks ? (
                  <span className="rv-batch-foot">
                    <span className="rv-track-bar">
                      <i style={{ width: `${cards.length ? (done / cards.length) * 100 : 0}%` }} />
                    </span>
                    <span className="num">{done ? `${done} / ${cards.length}` : '还没标'}</span>
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </section>

      {stages.length ? (
        <section className="card">
          <div className="rv-card-head">
            <h3>每个 PR 动了什么</h3>
            <span className="rv-card-note">每处改动记在最后动它的那个 PR 上</span>
          </div>
          <div className="rv-tbl-scroll">
            <table className="rv-tbl">
              <thead>
                <tr>
                  <th scope="col">PR</th>
                  <th scope="col" className="r">
                    卡片
                  </th>
                  <th scope="col" className="r">
                    改动
                  </th>
                  <th scope="col" />
                </tr>
              </thead>
              <tbody>
                {stages.map((s) => {
                  const cards = list.cards.filter((k) => cardOwners(k).includes(s.ref));
                  const recs = list.cards.reduce((a, k) => a + k.records.filter((r) => r.owner === s.ref).length, 0);
                  return (
                    <tr key={s.ref}>
                      <td>
                        <b>{s.ref}</b> {s.title}
                      </td>
                      <td className="r">{fmt(cards.length)}</td>
                      <td className="r">{fmt(recs)}</td>
                      <td className="r">
                        {cards.length ? (
                          <button type="button" className="btn btn-sm btn-ghost" onClick={() => onBatch('all', { owner: s.ref })}>
                            看这 {fmt(cards.length)} 张
                          </button>
                        ) : (
                          <span className="muted">不动数据</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      <YearGrid list={list} />

      <section className="card rv-more-card">
        <h3>还要知道的</h3>
        {list.checked ? (
          list.issuesTotal ? (
            <Fold title="这次新带来的体检问题" count={list.issuesTotal}>
              <ul className="plain rv-issues">
                {list.issues.map((i, k) => (
                  <li key={k} className={`is-${i.level}`}>
                    <span className="rv-chip">{i.level === 'error' ? '错误' : i.level === 'warning' ? '警告' : '提示'}</span> {i.id ? <RefBtn id={i.id} /> : null} {i.message}
                  </li>
                ))}
                {list.issuesTotal > list.issues.length ? <li className="muted">……只列了前 {list.issues.length} 条</li> : null}
              </ul>
            </Fold>
          ) : (
            <p className="muted">体检没有发现这次新带来的问题。</p>
          )
        ) : (
          <p className="muted">这份清单没有带体检结果。</p>
        )}
        {list.cutoff.length ? (
          <Fold title="连带影响：自己没改、却走不到所属终局的节点" count={list.cutoff.length}>
            <div className="rv-names">
              {list.cutoff.map((x) => (
                <RefBtn key={`${x.ending}${x.node}`} id={x.node}>
                  <span className="rv-name">
                    <span className="mono">{x.ending}</span>
                    {list.nodes[x.node]?.name ?? x.node}
                  </span>
                </RefBtn>
              ))}
            </div>
          </Fold>
        ) : (
          <p className="muted">没有因此走不到所属终局的节点。</p>
        )}
        {list.files.length ? (
          <Fold title="改动里不是数据的文件" count={list.files.length}>
            <ul className="plain rv-files mono">
              {list.files.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          </Fold>
        ) : null}
        {list.source.note ? (
          <details className="rv-fold">
            <summary>
              <Icon name="chevron-right" size={14} />
              {list.source.kind === 'pr' ? 'PR 的说明' : list.source.kind === 'draft' ? '草稿的说明' : list.source.kind === 'version' ? '提交说明' : '说明'}（外人也可能写，只当纯文字看）
            </summary>
            <p className="rv-pre">{list.source.note}</p>
          </details>
        ) : null}
        {list.cards.some((k) => k.type === 'node-removed') ? (
          <p className="rv-small muted">
            删掉的节点：
            {list.cards
              .filter((k) => k.type === 'node-removed')
              .map((k) => (
                <button key={k.key} type="button" className="linkish" onClick={() => onCard(k.key)}>
                  {k.key}
                </button>
              ))}
          </p>
        ) : null}
      </section>
    </div>
  );
}
