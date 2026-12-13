/**
 * 技能页：节点上直接标了这个技能的节点；经方向×技能关联表连到它的方向。
 */
import { useMemo } from 'react';
import { PageHead } from '../components/Common.tsx';
import { Icon } from '../components/Icon.tsx';
import { ByYearGroups } from '../components/NodeRow.tsx';
import { Card, Chip, Empty } from '../components/ui.tsx';
import { useData } from '../data/DataContext.tsx';
import { byYear } from '../lib/graph.ts';
import { AFFINITY_MIN_COUNT, AFFINITY_MIN_WEIGHT, affinityPasses } from '../lib/relevance.ts';
import { directionHref, href } from '../router.ts';
import { SelectToggle } from './DirectionPage.tsx';
import { exploreCrumbs } from '../components/Explore.tsx';

export function SkillPage({ id }: { id: string }) {
  const { model } = useData();
  const skill = model.skillById.get(id);
  const disc = skill ? model.disciplineById.get(skill.discipline) : undefined;
  const nodes = useMemo(() => byYear(model, model.bundle.nodes.skills.flatMap((list, i) => (list.includes(id) ? [i] : []))), [model, id]);
  const links = useMemo(() => {
    const out: { dir: string; count: number | null; weight: number | null; curated: boolean; pass: boolean }[] = [];
    for (const [dir, entry] of Object.entries(model.bundle.affinity)) {
      const s = entry.skills.find((x) => x.skill === id);
      if (s) out.push({ dir, count: s.count, weight: s.weight, curated: s.curated, pass: affinityPasses(s) });
    }
    return out.sort((a, b) => Number(b.pass) - Number(a.pass) || (b.count ?? 99) - (a.count ?? 99) || (a.dir < b.dir ? -1 : 1));
  }, [model, id]);
  const title = skill?.title ?? id;
  const pct = Math.round(AFFINITY_MIN_WEIGHT * 100);
  return (
    <div className="page">
      <PageHead
        crumbs={[
          ...exploreCrumbs('browse'),
          ...(disc ? [[disc.title, href(`discipline/${disc.id}`)] as const] : []),
          [title, undefined],
        ]}
        icon="book"
        title={
          <>
            {title}
            <span className="mono title-code title-code-after">{id}</span>
          </>
        }
        actions={<SelectToggle kind="skill" id={id} title={title} />}
      >
        {skill?.scope ? <p className="prose page-scope">范围：{skill.scope}</p> : null}
        {!skill ? (
          <div className="notice notice-warn">
            <Icon name="alert" size={16} />
            <span>分类表里没有 {id} 这个技能编号。</span>
          </div>
        ) : null}
      </PageHead>

      <Card icon="link" title="经关联表连到的方向" sub={`${links.filter((l) => l.pass).length} 个算关联`} flush>
        <p className="card-note">
          来自方向×技能关联表。算作关联的规则：共现次数不少于 {AFFINITY_MIN_COUNT} 次、且占该方向全部技能标签的 {pct}% 以上；分类表直接规定的技能不看次数。选了这个技能，这些方向上的节点算「关联相关」。
        </p>
        {links.length === 0 ? (
          <div className="list-empty">
            <Empty icon="info" title="没有方向和它相连" />
          </div>
        ) : (
          <ul className="node-list">
            {links.map((l) => (
              <li key={l.dir} className={`node-row${l.pass ? '' : ' is-weak'}`}>
                <div className="node-row-main">
                  <div className="node-row-title">
                    <a className="node-row-link" href={directionHref(l.dir)}>
                      {model.directionById.get(l.dir)?.title ?? l.dir}
                    </a>
                    <span className="tree-id mono">{l.dir}</span>
                    {l.pass ? (
                      <Chip tone="accent">算关联</Chip>
                    ) : (
                      <Chip tone="outline">{(l.count ?? 0) < AFFINITY_MIN_COUNT ? `不算：只共现 ${l.count ?? 0} 次` : `不算：占比不到 ${pct}%`}</Chip>
                    )}
                  </div>
                  <div className="node-row-meta">
                    {l.curated && l.count === null ? <span>分类表规定</span> : <span>共现 {l.count ?? '—'} 次</span>}
                    {l.weight !== null && !l.curated ? <span>占 {Math.round(l.weight * 100)}%</span> : null}
                    <span>以它为主方向的节点 {model.bundle.stats.directionCounts[l.dir]?.primary ?? 0} 个</span>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card icon="list" title="直接标了这个技能的节点" sub={`${nodes.length} 个`} flush>
        {nodes.length ? (
          <ByYearGroups nodes={nodes} />
        ) : (
          <div className="list-empty">
            <Empty icon="info" title="目前还没有节点直接标上这个技能" />
          </div>
        )}
      </Card>
    </div>
  );
}
