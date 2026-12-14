/**
 * 按终局：家族 → 终局。终局页先列终点节点（被几个终局共用、今天已成立的背景条件单列），
 * 再按离终点几步列上游门槛：1 步、2 步直接显示，更远的收起；往回走的步数可以调，默认两步。
 * 不把「往回走能到多少门槛」的总数当标题数字（几千个，没有区分度）。
 */
import { useMemo } from 'react';
import { PageHead, ScopeBar } from '../components/Common.tsx';
import { Icon } from '../components/Icon.tsx';
import { LadderExpand } from '../components/Ladder.tsx';
import { NodeRow } from '../components/NodeRow.tsx';
import { PathFromPicker } from '../components/PathTrace.tsx';
import { Card, Empty, Fold, Seg } from '../components/ui.tsx';
import { useData } from '../data/DataContext.tsx';
import { useScope } from '../data/SelectionContext.tsx';
import { byYear, traceBack } from '../lib/graph.ts';
import { targetsOf } from '../lib/paths.ts';
import { endingHref, href, replaceParams, useRoute } from '../router.ts';
import { ExploreHead, exploreCrumbs } from '../components/Explore.tsx';
import { CommentSection } from '../components/Comments.tsx';
import { GoneEndingPage } from '../components/Gone.tsx';

export function EndingsPage() {
  const { model } = useData();
  const families = useMemo(() => {
    const m = new Map<string, typeof model.bundle.endings>();
    for (const d of model.bundle.endings) {
      let list = m.get(d.family);
      if (!list) m.set(d.family, (list = []));
      list.push(d);
    }
    return [...m.entries()];
  }, [model]);
  return (
    <div className="page">
      <ExploreHead
        view="endings"
        lead={`${families.length} 个家族、${model.bundle.endings.length} 个终局。每个终局由一个或几个终点节点组成；点进去看它的终点，以及往回走能到的门槛。`}
      />
      <div className="family-grid">
        {families.map(([f, list]) => (
          <section key={f} className="card family-card" aria-label={`家族 ${f}`}>
            <header className="family-head">
              <span className="family-letter">{f}</span>
              <h2 className="family-title">家族 {f}</h2>
              <span className="family-count num">{list.length}</span>
            </header>
            <ul className="plain family-list">
              {list.map((d) => (
                <li key={d.id}>
                  <a href={endingHref(d.id)}>
                    <span className="mono">{d.id}</span>
                    <span className="family-name">{d.name}</span>
                    <span className="family-meta num">{d.nodes.length} 个终点</span>
                  </a>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}

export function EndingPage({ id }: { id: string }) {
  const { model } = useData();
  const di = model.endingIndex.get(id);
  if (di === undefined) return <GoneEndingPage id={id} />;
  return <EndingView di={di} />;
}

function DistGroup({ k, nodes, collapsed }: { k: number; nodes: number[]; collapsed: boolean }) {
  const { model } = useData();
  const body = (
    <ul className="node-list" data-peek-list="">
      {byYear(model, nodes).map((n) => (
        <NodeRow key={n} node={n}>
          <LadderExpand thresholdKey={model.bundle.nodes.id[n]!} />
        </NodeRow>
      ))}
    </ul>
  );
  if (!collapsed) {
    return (
      <section className="dist-group" aria-label={`离终点 ${k} 步`}>
        <h3 className="dist-head">
          <span className="dist-k num">{k}</span>
          离终点 {k} 步<span className="dist-count num">{nodes.length} 个门槛</span>
        </h3>
        {nodes.length ? body : <p className="muted small list-empty">这一步没有符合的门槛。</p>}
      </section>
    );
  }
  return (
    <Fold
      className="dist-group dist-fold"
      label={
        <span className="dist-head">
          <span className="dist-k num">{k}</span>
          离终点 {k} 步<span className="dist-count num">{nodes.length} 个门槛</span>
        </span>
      }
    >
      {body}
    </Fold>
  );
}

function EndingView({ di }: { di: number }) {
  const { model } = useData();
  const { keep, active } = useScope();
  const { params } = useRoute();
  const d = model.bundle.endings[di]!;
  const terminals = useMemo(() => [...new Set(d.nodes)], [d]);
  const bgHere = terminals.filter((n) => model.background.has(n));
  const main = terminals.filter((n) => !model.background.has(n));
  // 往回走的起点：不含背景条件（只有背景条件时用它们），和路径追踪的默认一致。
  const starts = useMemo(() => targetsOf(model, di), [model, di]);
  const dist = useMemo(() => traceBack(model, starts), [model, starts]);
  const maxDist = Math.max(0, ...dist.values());
  const stepsParam = params.get('steps');
  const steps = stepsParam === 'all' ? maxDist : Math.max(1, Math.min(Number(stepsParam) || 2, maxDist || 1));
  const byDist = useMemo(() => {
    const out: number[][] = [];
    const term = new Set(terminals);
    for (const [n, k] of dist) {
      if (k === 0 || term.has(n)) continue;
      (out[k] ??= []).push(n);
    }
    return out;
  }, [dist, terminals]);
  const stepOptions = byDist.flatMap((list, k) =>
    k === 0 || !list || !(k <= 4 || k === maxDist) ? [] : [{ value: k, label: k === maxDist ? `全部 ${maxDist} 步` : `${k} 步`, count: byDist.slice(1, k + 1).reduce((a, l) => a + (l?.length ?? 0), 0) }],
  );
  const within = byDist.slice(1, steps + 1).flatMap((l) => l ?? []);
  const shownCount = within.filter(keep).length;
  const siblings = model.bundle.endings.filter((x) => x.family === d.family && x.id !== d.id);
  const near = [1, 2].map((k) => byDist[k]?.length ?? 0);

  return (
    <div className="page">
      <PageHead
        crumbs={[
          ...exploreCrumbs('endings'),
          [`${d.id} ${d.name}`, undefined],
        ]}
        kicker={`家族 ${d.family}`}
        icon="flag"
        title={
          <>
            <span className="mono title-code">{d.id}</span>
            {d.name}
          </>
        }
        lead="先列组成这个终局的终点节点（被几个终局共用的背景条件单列），再列离终点一两步的上游门槛；更远的收起，需要时再展开。"
        actions={
          <a className="btn btn-sm" href={href('cards', { ending: d.id })}>
            <Icon name="cards" size={14} />
            逐张看
          </a>
        }
      />

      <Card icon="target" title="终点节点" sub={`${main.length} 个`} flush>
        {main.length ? (
          <ul className="node-list" data-peek-list="">
            {byYear(model, main).map((n) => (
              <NodeRow key={n} node={n}>
                <LadderExpand thresholdKey={model.bundle.nodes.id[n]!} />
              </NodeRow>
            ))}
          </ul>
        ) : (
          <p className="card-note">这个终局只有背景条件一个终点，见下面。</p>
        )}
      </Card>

      {bgHere.length ? (
        <Card icon="layers" title="背景条件" sub={`${bgHere.length} 个`} flush className="bg-card">
          <p className="card-note">
            这些终点节点被好几个终局共用，而且今天已经成立或正在成立，分不出这几种未来，只是背景。往回找上游、追踪路径时默认不把它们当终点，免得把无关的路吸过来。
          </p>
          <ul className="node-list" data-peek-list="">
            {bgHere.map((n) => {
              const shared = model.bundle.derived.background.find((b) => b.node === n)?.endings ?? [];
              return (
                <NodeRow
                  key={n}
                  node={n}
                  below={
                    <span className="bg-shared">
                      被 <span className="num">{shared.length}</span> 个终局共用：
                      {shared.map((e) => {
                        const x = model.bundle.endings[e]!;
                        return (
                          <a key={x.id} className={`chip chip-link ${e === di ? 'chip-accent' : 'chip-neutral'}`} href={endingHref(x.id)}>
                            <span className="mono">{x.id}</span> {x.name}
                          </a>
                        );
                      })}
                    </span>
                  }
                />
              );
            })}
          </ul>
        </Card>
      ) : null}

      <Card icon="route" title="上游门槛" sub={`1 步 ${near[0]} 个 · 2 步 ${near[1]} 个`} flush>
        <div className="card-toolbar">
          <p className="card-note-inline">
            从{bgHere.length && main.length ? '背景条件以外的' : ''}终点节点出发，沿「前提」和「促进」线往回走，只经过门槛节点。「步数」是离终点最少隔几条线。默认看两步以内；三步以外的门槛多半和这个终局隔得很远，按需展开。
          </p>
          {stepOptions.length > 1 ? (
            <div className="toolbar-row">
              <span className="scope-label">
                <Icon name="stairs" size={16} />
                往回走
              </span>
              <Seg size="sm" label="往回走几步" value={steps} onChange={(k) => replaceParams({ steps: k === 2 ? null : k === maxDist ? 'all' : k })} options={stepOptions} />
            </div>
          ) : null}
          <ScopeBar total={within.length} shown={shownCount} noun="个门槛" />
        </div>
        {shownCount === 0 && within.length > 0 && active ? (
          <div className="list-empty">
            <Empty icon="info" title="这几步之内没有与您相关的门槛">
              可以多走几步，或者在上面把范围切到「全图」。
            </Empty>
          </div>
        ) : (
          <div className="dist-groups">
            {byDist.slice(1, steps + 1).map((list, k0) => (
              <DistGroup key={k0 + 1} k={k0 + 1} nodes={(list ?? []).filter(keep)} collapsed={k0 + 1 > 2} />
            ))}
          </div>
        )}
      </Card>

      <PathFromPicker ending={di} />

      {siblings.length ? (
        <Card icon="flag" title={`家族 ${d.family} 的其它终局`}>
          <ul className="plain link-list columns-2">
            {siblings.map((x) => (
              <li key={x.id}>
                <a href={endingHref(x.id)}>
                  <span>
                    <span className="mono muted">{x.id}</span> {x.name}
                  </span>
                  <span className="link-count num">{x.nodes.length} 个终点</span>
                </a>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      <CommentSection target={{ kind: 'ending', ids: [d.id] }} title="对这个终局的评论" />
    </div>
  );
}
