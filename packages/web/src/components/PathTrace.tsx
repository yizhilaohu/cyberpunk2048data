/**
 * 路径追踪：节点页上「从这里怎么走到某个终局」，终局页上反过来「从哪个节点追踪到这里」。
 * 口径见 src/lib/paths.ts。选择记在地址里（to、bg、alt、from），链接能直接分享。
 */
import { useDeferredValue, useId, useMemo, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useData, useShard } from '../data/DataContext.tsx';
import { directionInfo, isBackground, yearText } from '../lib/model.ts';
import { alternativePaths, reachableEndings, shortestPath, summarizePath, type PathOptions, type TracedPath } from '../lib/paths.ts';
import { search } from '../lib/search.ts';
import { relationKey } from '../lib/vocab.ts';
import { endingHref, href, nodeHref, replaceParams, useRoute } from '../router.ts';
import { Icon } from './Icon.tsx';
import { EdgeMarks, ResistBlock } from './Reading.tsx';
import { Card, Check, Chip, Empty, Highlight, RelTag, Seg, StatusDot, TierChip, TypeChip } from './ui.tsx';

/** 「把背景条件也当终点」开关。 */
function BackgroundToggle({ on, onChange }: { on: boolean; onChange(v: boolean): void }) {
  const { model } = useData();
  const names = model.bundle.derived.background.map((b) => model.bundle.nodes.id[b.node]).join('、');
  return (
    <span className="path-toggle" title={`背景条件：被几个终局共用、今天已经成立或正在成立的终点节点（${names}）。默认不当终点，免得把无关的路吸过去。`}>
      <Check state={on ? 'all' : 'none'} onChange={() => onChange(!on)}>
        把背景条件也当终点
      </Check>
    </span>
  );
}

/** 路上一步：从上一个节点到这个节点的连线（关系、理由、标记）。 */
function PathLink({ path, k }: { path: TracedPath; k: number }) {
  const { model } = useData();
  const e = path.edges[k]!;
  const from = path.nodes[k]!;
  const shard = useShard(model.bundle.nodes.id[from]);
  const rel = model.bundle.edges.relation[e]!;
  const r = shard.status === 'ready' ? shard.shard.edges[model.bundle.edges.id[e]!]?.reason : undefined;
  const reason = typeof r === 'string' ? r : '';
  return (
    <li className={`path-link rel-${relationKey(rel)}`}>
      <span className="path-line" aria-hidden="true" />
      <div className="path-link-body">
        <div className="path-link-head">
          <RelTag relation={rel} />
          <EdgeMarks edge={e} from={from} to={path.nodes[k + 1]} />
        </div>
        {reason ? <p className="path-reason">{reason}</p> : shard.status === 'loading' ? <span className="skeleton-line path-reason-skel" /> : <p className="path-reason muted">没有写理由。</p>}
      </div>
    </li>
  );
}

function PathNode({ node, k, last, prevDir, ending }: { node: number; k: number; last: boolean; prevDir: string | null; ending: number }) {
  const { model } = useData();
  const b = model.bundle.nodes;
  const dir = b.direction[node]!;
  const info = directionInfo(model, dir);
  const changed = prevDir !== null && prevDir !== dir;
  const bg = isBackground(model, node);
  return (
    <li className={`path-node${last ? ' is-end' : ''}${k === 0 ? ' is-start' : ''}`} data-peek-row="">
      <span className="path-dot" aria-hidden="true">
        {last ? <Icon name="flag" size={12} /> : k === 0 ? null : <span className="num">{k}</span>}
      </span>
      <div className="path-card">
        <div className="path-card-top">
          <span className="path-step">{k === 0 ? '起点' : last ? '终点' : `第 ${k} 步`}</span>
          <TypeChip type={b.type[node]!} />
          <StatusDot status={b.status[node]!} />
          <TierChip node={node} />
          {bg ? (
            <Chip tone="warn" title="被几个终局共用、今天已经成立或正在成立的终点节点">
              背景条件
            </Chip>
          ) : null}
          <span className="path-year num">{yearText(model, node, true)}</span>
        </div>
        <a className="path-name" href={nodeHref(b.id[node]!)}>
          {b.name[node]}
        </a>
        <div className="path-card-meta">
          <span className="mono">{b.id[node]}</span>
          <span className={`path-dir${changed ? ' is-changed' : ''}`} title={changed ? `主方向换了：上一步是 ${directionInfo(model, prevDir!).title}` : undefined}>
            {changed ? <Icon name="branch" size={12} /> : null}
            {info.known ? info.title : dir}
            {changed ? <span className="path-dir-note">换方向</span> : null}
          </span>
          {last ? (
            <span className="muted">
              {model.bundle.endings[ending]!.id} {model.bundle.endings[ending]!.name} 的终点节点
            </span>
          ) : null}
        </div>
      </div>
    </li>
  );
}

/** 一条路：摘要（几步、跨了几个方向、年份颠倒几次），一列卡片，卡片之间写关系和理由。 */
export function PathSteps({ path, ending }: { path: TracedPath; ending: number }) {
  const { model } = useData();
  const s = summarizePath(model, path);
  const b = model.bundle.nodes;
  const skeleton = path.edges.filter((e) => (model.bundle.derived.edgeFlags[e] ?? 0) & 2).length;
  return (
    <div className="path-wrap">
      <div className="path-summary" role="status">
        <span className="path-stat">
          <span className="num">{s.steps}</span> 步
        </span>
        <span className={`path-stat${s.directionChanges >= 2 ? ' is-warn' : ''}`} title={s.directions.map((d) => directionInfo(model, d).title).join(' → ')}>
          经过 <span className="num">{s.directions.length}</span> 个主方向
          {s.directionChanges ? (
            <>
              ，换了 <span className="num">{s.directionChanges}</span> 次
            </>
          ) : null}
        </span>
        <span className={`path-stat${s.inverted.length ? ' is-warn' : ''}`}>
          {s.inverted.length ? (
            <>
              <Icon name="rewind" size={14} />
              年份倒退 <span className="num">{s.inverted.length}</span> 次
            </>
          ) : (
            '年份没有倒退'
          )}
        </span>
        {skeleton ? (
          <span className="path-stat">
            骨架线 <span className="num">{skeleton}</span> 条
          </span>
        ) : null}
      </div>
      <ol className="path" data-peek-list="">
        {path.nodes.map((n, k) => (
          <PathFragment key={`${n}-${k}`} path={path} n={n} k={k} ending={ending} prevDir={k ? b.direction[path.nodes[k - 1]!]! : null} />
        ))}
      </ol>
    </div>
  );
}

function PathFragment({ path, n, k, ending, prevDir }: { path: TracedPath; n: number; k: number; ending: number; prevDir: string | null }) {
  return (
    <>
      {k > 0 ? <PathLink path={path} k={k - 1} /> : null}
      <PathNode node={n} k={k} last={k === path.nodes.length - 1} prevDir={prevDir} ending={ending} />
    </>
  );
}

/** 选定起点和终局之后：最短的路，加最多三条另一条路（分段按钮切换）。 */
export function PathView({ from, ending, opts }: { from: number; ending: number; opts: PathOptions }) {
  const { model } = useData();
  const { params } = useRoute();
  const main = useMemo(() => shortestPath(model, from, ending, opts), [model, from, ending, opts]);
  const alts = useMemo(() => (main ? alternativePaths(model, from, ending, main, opts) : []), [model, from, ending, main, opts]);
  if (!main) {
    return (
      <Empty icon="route" title="走不到这个终局">
        沿前提和促进线，从这里走不到它的终点节点{opts.includeBackground ? '' : '（背景条件不算终点）'}。
      </Empty>
    );
  }
  const all = [main, ...alts];
  const alt = Math.max(0, Math.min(all.length - 1, Number(params.get('alt')) || 0));
  const options = all.map((p, k) => ({ value: k, label: k === 0 ? '最短的路' : `另一条路 ${k}`, count: p.edges.length }));
  return (
    <div className="path-view">
      {all.length > 1 ? (
        <div className="path-alts">
          <Seg size="sm" label="选一条路" value={alt} onChange={(k) => replaceParams({ alt: k || null })} options={options} />
          <span className="muted small">另一条路不经过前面几条路上的中间门槛；数字是步数。</span>
        </div>
      ) : (
        <p className="muted small path-alts-none">没有不经过同样中间门槛的另一条路。</p>
      )}
      <PathSteps path={all[alt]!} ending={ending} key={alt} />
    </div>
  );
}

const ENDING_LIMIT = 8;

/** 节点页：「从这里怎么走到某个终局」。 */
export function PathTracer({ node }: { node: number }) {
  const { model } = useData();
  const { params } = useRoute();
  const bg = params.get('bg') === '1';
  const opts = useMemo(() => ({ includeBackground: bg }), [bg]);
  const reach = useMemo(() => reachableEndings(model, node, opts), [model, node, opts]);
  const withBg = useMemo(() => (bg ? reach : reachableEndings(model, node, { includeBackground: true })), [model, node, bg, reach]);
  const [all, setAll] = useState(false);
  const toId = params.get('to');
  const selected = toId ? model.endingIndex.get(toId) : undefined;
  const sel = selected !== undefined && reach.some((r) => r.ending === selected) ? selected : undefined;
  const hasInhibit = (model.outEdges[node] ?? []).some((k) => model.bundle.edges.relation[k] === '抑制');
  const shown = all ? reach : reach.slice(0, ENDING_LIMIT);
  if (sel !== undefined && !shown.some((r) => r.ending === sel)) shown.push(reach.find((r) => r.ending === sel)!);

  return (
    <Card
      icon="route"
      title="从这里怎么走到某个终局"
      sub={reach.length ? `能走到 ${reach.length} 个终局` : '走不到终局'}
      className="path-card-box"
      headId="path-h"
      actions={<BackgroundToggle on={bg} onChange={(v) => replaceParams({ bg: v ? 1 : null, alt: null })} />}
    >
      <p className="card-note-inline">只沿「前提」和「促进」线、按线的方向走，取最短的路；同样短时每一步取编号小的节点。</p>
      {reach.length === 0 ? (
        <div className="path-none">
          <Empty icon="route" title="从这里走不到任何终局">
            沿前提和促进线，从这个节点出发到不了任何终局的终点节点{bg ? '' : '（背景条件不算终点）'}。这是数据的现状，不是网站漏算。
            {!bg && withBg.length ? (
              <>
                {' '}
                如果把背景条件也当终点，能走到 <span className="num">{withBg.length}</span> 个终局：
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => replaceParams({ bg: 1 })}>
                  打开开关看看
                </button>
              </>
            ) : null}
          </Empty>
          {hasInhibit ? <ResistBlock node={node} /> : null}
        </div>
      ) : (
        <>
          <ul className="plain path-endings" role="list">
            {shown.map((r) => {
              const d = model.bundle.endings[r.ending]!;
              const on = r.ending === sel;
              return (
                <li key={d.id}>
                  <button
                    type="button"
                    className={`path-ending${on ? ' is-on' : ''}`}
                    aria-pressed={on}
                    onClick={() => replaceParams({ to: on ? null : d.id, alt: null })}
                  >
                    <span className="path-ending-family">{d.family}</span>
                    <span className="mono">{d.id}</span>
                    <span className="path-ending-name">{d.name}</span>
                    <span className="path-ending-steps num">{r.steps === 0 ? '就是终点' : `${r.steps} 步`}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          {reach.length > ENDING_LIMIT ? (
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setAll((a) => !a)}>
              <Icon name={all ? 'chevron-down' : 'chevron-right'} size={14} />
              {all ? '只看最近的几个' : `全部 ${reach.length} 个终局`}
            </button>
          ) : null}
          {sel !== undefined ? (
            <div className="path-result" aria-live="polite">
              <h3 className="path-result-title">
                到 <a href={endingHref(model.bundle.endings[sel]!.id)}>{model.bundle.endings[sel]!.name}</a> 的路
              </h3>
              <PathView from={node} ending={sel} opts={opts} key={`${sel}-${bg}`} />
            </div>
          ) : (
            <p className="muted small">选一个终局，看一条路。</p>
          )}
        </>
      )}
    </Card>
  );
}

/** 终局页：选一个节点，追踪它到这个终局的路。 */
export function PathFromPicker({ ending }: { ending: number }) {
  const { model, searchIndex } = useData();
  const { params } = useRoute();
  const bg = params.get('bg') === '1';
  const opts = useMemo(() => ({ includeBackground: bg }), [bg]);
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const deferred = useDeferredValue(q);
  const listId = useId();
  const hits = useMemo(() => (deferred.trim() ? search(searchIndex, deferred).slice(0, 8) : []), [searchIndex, deferred]);
  const fromId = params.get('from');
  const from = fromId ? model.indexOf.get(fromId) : undefined;
  const b = model.bundle.nodes;
  const choose = (i: number) => {
    setQ('');
    replaceParams({ from: b.id[i]!, alt: null });
  };
  const onKey = (e: ReactKeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.max(0, Math.min(hits.length - 1, a + (e.key === 'ArrowDown' ? 1 : -1))));
    } else if (e.key === 'Enter' && hits[active]) {
      e.preventDefault();
      choose(hits[active]!.node);
    } else if (e.key === 'Escape') setQ('');
  };
  const act = Math.min(active, hits.length - 1);
  return (
    <Card icon="route" title="从一个节点追踪到这里" headId="pick-h" actions={<BackgroundToggle on={bg} onChange={(v) => replaceParams({ bg: v ? 1 : null, alt: null })} />}>
      <div className="picker">
        <label className="picker-field">
          <Icon name="search" size={16} />
          <input
            type="search"
            className="picker-input"
            placeholder="输入节点的编号或名字，例如 N417"
            value={q}
            role="combobox"
            aria-expanded={hits.length > 0}
            aria-controls={listId}
            aria-activedescendant={hits.length ? `${listId}-${act}` : undefined}
            aria-label="选一个起点节点"
            onChange={(e) => {
              setQ(e.target.value);
              setActive(0);
            }}
            onKeyDown={onKey}
          />
        </label>
        {hits.length ? (
          <ul className="picker-list" role="listbox" id={listId}>
            {hits.map((h, k) => (
              <li key={h.node} id={`${listId}-${k}`} role="option" aria-selected={k === act} className={k === act ? 'is-active' : ''} onMouseDown={(e) => e.preventDefault()} onClick={() => choose(h.node)}>
                <TypeChip type={b.type[h.node]!} />
                <span className="picker-name">
                  <Highlight text={b.name[h.node]!} query={deferred} />
                </span>
                <span className="mono muted">{b.id[h.node]}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {from !== undefined ? (
        <div className="path-result">
          <h3 className="path-result-title">
            从 <a href={nodeHref(b.id[from]!)}>{b.name[from]}</a> 到这里
            <a className="btn btn-sm btn-ghost" href={href(`node/${b.id[from]}`, { to: model.bundle.endings[ending]!.id, bg: bg ? 1 : null })} data-full="">
              在节点页打开
              <Icon name="arrow-right" size={14} />
            </a>
          </h3>
          <PathView from={from} ending={ending} opts={opts} key={`${from}-${bg}`} />
        </div>
      ) : (
        <p className="muted small">也可以在任何节点页的「从这里怎么走到某个终局」里选这个终局。</p>
      )}
    </Card>
  );
}
