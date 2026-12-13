/** 思想视角：节点的「思想视角」字段以「编号 名称：」开头，按编号分组。 */
import { useMemo } from 'react';
import { NotFound, PageHead, ScopeBar } from '../components/Common.tsx';
import { Icon } from '../components/Icon.tsx';
import { ByYearGroups } from '../components/NodeRow.tsx';
import { Card, Empty, Fold } from '../components/ui.tsx';
import { useData } from '../data/DataContext.tsx';
import { useScope } from '../data/SelectionContext.tsx';
import { byYear } from '../lib/graph.ts';
import { THRESHOLD_TYPE } from '../lib/vocab.ts';
import { href } from '../router.ts';

export function PerspectivesPage() {
  const { model } = useData();
  const { keep, active } = useScope();
  const inScope = useMemo(() => {
    const m = new Map<number, number>();
    model.bundle.nodes.perspective.forEach((p, i) => {
      if (p && keep(i)) m.set(p, (m.get(p) ?? 0) + 1);
    });
    return m;
  }, [model, keep]);
  return (
    <div className="page">
      <PageHead
        crumbs={[
          ['概览', href('')],
          ['思想视角', undefined],
        ]}
        icon="eye"
        title="思想视角"
        lead="整体审阅时，每个节点都从一个思想视角读过一遍。按视角读，可以看到同一种思路下的一串节点。"
      />
      <ScopeBar />
      <ul className="plain perspective-grid">
        {model.bundle.stats.perspectives.map((p) => (
          <li key={p.num}>
            <a className="entry-card perspective-card" href={href(`perspective/${p.num}`)}>
              <span className="entry-icon perspective-num num" aria-hidden="true">
                {p.num}
              </span>
              <span className="entry-text">
                <span className="entry-title">{p.title}</span>
              </span>
              <span className="entry-stat num">{active ? `范围内 ${inScope.get(p.num) ?? 0} / ${p.count}` : `${p.count} 个节点`}</span>
              <Icon name="chevron-right" size={16} className="entry-chev" />
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function PerspectivePage({ num }: { num: number }) {
  const { model } = useData();
  const { keep } = useScope();
  const p = model.bundle.stats.perspectives.find((x) => x.num === num);
  const all = useMemo(() => byYear(model, model.bundle.nodes.perspective.flatMap((x, i) => (x === num ? [i] : []))), [model, num]);
  if (!p) return <NotFound what={`思想视角 ${num}`} />;
  const shown = all.filter(keep);
  const th = shown.filter((n) => model.bundle.nodes.type[n] === THRESHOLD_TYPE);
  const rest = shown.filter((n) => model.bundle.nodes.type[n] !== THRESHOLD_TYPE);
  return (
    <div className="page">
      <PageHead
        crumbs={[
          ['概览', href('')],
          ['思想视角', href('perspectives')],
          [`${p.num} ${p.title}`, undefined],
        ]}
        icon="eye"
        title={
          <>
            <span className="num title-code">{p.num}</span>
            {p.title}
          </>
        }
        lead={`从这个视角审读的节点 ${all.length} 个。门槛在前，按年份排。`}
      />
      <ScopeBar total={all.length} shown={shown.length} />
      {shown.length === 0 ? (
        <Empty icon="info" title="范围内没有从这个视角审读的节点">
          可以在上面把范围换成「全图」。
        </Empty>
      ) : null}
      {th.length ? (
        <Card icon="stairs" title="门槛" sub={`${th.length} 个`} flush>
          <ByYearGroups nodes={th} />
        </Card>
      ) : null}
      {rest.length ? (
        <Card icon="list" title="里程碑和事件" sub={`${rest.length} 个`} flush>
          <Fold label={`按年份列出 ${rest.length} 个`} defaultOpen={rest.length <= 40} className="card-fold">
            <ByYearGroups nodes={rest} />
          </Fold>
        </Card>
      ) : null}
    </div>
  );
}
