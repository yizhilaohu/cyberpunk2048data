import { useMemo } from 'react';
import { PageHead, ScopeBar, YearBand } from '../components/Common.tsx';
import { Icon } from '../components/Icon.tsx';
import { YEAR_NOTE } from '../components/Reading.tsx';
import { NodeList } from '../components/NodeRow.tsx';
import { Card, Empty } from '../components/ui.tsx';
import { useData } from '../data/DataContext.tsx';
import { useScope } from '../data/SelectionContext.tsx';
import { yearHref } from '../router.ts';
import { ExploreHead, exploreCrumbs } from '../components/Explore.tsx';

export function YearsPage() {
  const { model } = useData();
  const { keep, active } = useScope();
  const counts = model.bundle.stats.yearCounts;
  const years = Object.keys(counts)
    .map(Number)
    .filter(Number.isInteger)
    .sort((a, b) => a - b);
  const inScope = useMemo(() => {
    const m = new Map<number, number>();
    if (!active) return m;
    model.bundle.nodes.year.forEach((y, i) => {
      if (y !== null && y !== undefined && keep(i)) m.set(y, (m.get(y) ?? 0) + 1);
    });
    return m;
  }, [model, keep, active]);
  return (
    <div className="page">
      <ExploreHead
        view="years"
        lead={`每根柱子是一年的节点数${active ? '，主色是与我相关的部分' : ''}。指到柱子上看数字，点一下看那一年会发生什么。`}
      />
      <ScopeBar />
      <Card>
        <YearBand keep={active ? keep : undefined} />
        <p className="card-foot-note year-note">
          <Icon name="info" size={14} />
          {YEAR_NOTE}
        </p>
      </Card>
      <ul className="plain year-grid">
        {years.map((y) => (
          <li key={y}>
            <a className="year-tile" href={yearHref(y)}>
              <span className="year-tile-year num">{y}</span>
              <span className="year-tile-count">
                <span className="num">{counts[String(y)]}</span> 个节点
              </span>
              {active ? (
                <span className="year-tile-scope">
                  与我相关 <span className="num">{inScope.get(y) ?? 0}</span>
                </span>
              ) : null}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function YearPage({ year }: { year: number }) {
  const { model } = useData();
  const { keep } = useScope();
  const b = model.bundle.nodes;
  const all = useMemo(() => b.id.flatMap((_, i) => (b.year[i] === year ? [i] : [])), [b, year]);
  const shown = all.filter(keep);
  const types = [...(model.bundle.vocab.node_type?.values ?? [])];
  for (const n of shown) if (!types.includes(b.type[n]!)) types.push(b.type[n]!);
  const years = Object.keys(model.bundle.stats.yearCounts).map(Number).sort((a, c) => a - c);
  const prev = years.filter((y) => y < year).pop();
  const next = years.find((y) => y > year);
  return (
    <div className="page">
      <PageHead
        crumbs={[
          ...exploreCrumbs('years'),
          [`${year} 年`, undefined],
        ]}
        icon="calendar"
        title={`${year} 年`}
        lead={`粗略年份是 ${year} 的节点 ${all.length} 个。`}
        actions={
          <div className="pager-pills">
            {prev !== undefined ? (
              <a className="btn btn-sm" href={yearHref(prev)}>
                <Icon name="chevron-left" size={14} />
                <span className="num">{prev}</span>
              </a>
            ) : null}
            {next !== undefined ? (
              <a className="btn btn-sm" href={yearHref(next)}>
                <span className="num">{next}</span>
                <Icon name="chevron-right" size={14} />
              </a>
            ) : null}
          </div>
        }
      />
      <ScopeBar total={all.length} shown={shown.length} />
      {types.map((t) => {
        const list = shown.filter((n) => b.type[n] === t);
        if (list.length === 0) return null;
        return (
          <Card key={t} title={t} sub={`${list.length} 个`} flush>
            <NodeList nodes={list} limit={40} />
          </Card>
        );
      })}
      {shown.length === 0 ? (
        <Empty icon="calendar" title="这一年没有符合的节点">
          可以把范围换成「全图」，或者看看前后几年。
        </Empty>
      ) : null}
    </div>
  );
}
