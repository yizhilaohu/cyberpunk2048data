/**
 * 按分类浏览：三条线各一张卡片，逐级点开，到方向页、技能页列出节点。
 */
import { useId, useMemo, useState } from 'react';
import { NotFound, PageHead } from '../components/Common.tsx';
import { Icon, type IconName } from '../components/Icon.tsx';
import { Card, Collapse } from '../components/ui.tsx';
import { useData } from '../data/DataContext.tsx';
import { useSelection } from '../data/SelectionContext.tsx';
import { countText, itemCounts, type ItemCount } from '../lib/counts.ts';
import { directionsOfSkill } from '../lib/relevance.ts';
import type { Tree, TreeGroup } from '../lib/selection.ts';
import { directionHref, href, skillHref } from '../router.ts';
import { ExploreHead, exploreCrumbs } from '../components/Explore.tsx';
import { treeKindNote } from '../components/Selector.tsx';

const TREE_ICON: Record<string, IconName> = { industry: 'layers', discipline: 'book', society: 'hub' };

function groupHref(tree: Tree, g: TreeGroup): string {
  if (g.id.includes(':')) return href('browse');
  return href(`${tree.kind === 'skill' ? 'discipline' : 'sector'}/${g.id}`);
}

function BrowseGroup({ tree, g, counts }: { tree: Tree; g: TreeGroup; counts: Map<string, ItemCount> }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <li className={`tree-group${open ? ' is-open' : ''}`}>
      <div className="tree-row tree-group-row browse-row">
        <button type="button" className="tree-toggle" aria-expanded={open} aria-controls={id} aria-label={`${open ? '收起' : '展开'}${g.title}`} onClick={() => setOpen((o) => !o)}>
          <Icon name="chevron-right" size={16} />
        </button>
        <button type="button" className="browse-title" onClick={() => setOpen((o) => !o)} tabIndex={-1}>
          <span className="tree-title">{g.title}</span>
          {g.titleEn ? <span className="en">{g.titleEn}</span> : null}
        </button>
        <span className="count num">{countText(counts.get(g.id))}</span>
      </div>
      <Collapse open={open} id={id}>
        <ul className="plain tree-leaves browse-leaves">
          {g.id.includes(':') ? null : (
            <li>
              <a className="browse-leaf browse-overview" href={groupHref(tree, g)}>
                <Icon name="grid" size={14} />
                看「{g.title}」的总览
              </a>
            </li>
          )}
          {g.leaves.map((l) => (
            <li key={l.id}>
              <a className="browse-leaf" href={tree.kind === 'skill' ? skillHref(l.id) : directionHref(l.id)}>
                <span className="browse-leaf-title">
                  {l.title} <span className="tree-id mono">{l.id}</span>
                </span>
                <span className="count num">{countText(counts.get(l.id))}</span>
              </a>
            </li>
          ))}
        </ul>
      </Collapse>
    </li>
  );
}

export function BrowsePage() {
  const { model } = useData();
  const { trees } = useSelection();
  const counts = useMemo(() => itemCounts(model.bundle, trees), [model, trees]);
  return (
    <div className="page">
      <ExploreHead
        view="browse"
        lead="三条线：产业线（产业主线 → 技术方向）、学科线（学科 → 技能）、社会议题线（议题大类 → 议题）。数字是相关节点数；技能后面的「关联」是主方向经方向×技能关联表连到它的节点数。"
      />
      <div className="tree-columns">
        {trees.map((t) => {
          const leaves = t.groups.reduce((s, g) => s + g.leaves.length, 0);
          return (
            <section className="tree card" key={t.id} aria-label={t.title}>
              <header className="tree-head">
                <span className="tree-icon" aria-hidden="true">
                  <Icon name={TREE_ICON[t.id] ?? 'layers'} size={18} />
                </span>
                <h2>
                  {t.title}
                  <span className="tree-path">
                    {t.groups.length} 个{t.level1} · {leaves} 个{t.level2}
                  </span>
                </h2>
              </header>
              <p className="tree-kind">{treeKindNote(t.kind)}</p>
              <ul className="plain tree-groups">
                {t.groups.map((g) => (
                  <BrowseGroup key={g.id} tree={t} g={g} counts={counts} />
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}

export function SectorPage({ id }: { id: string }) {
  const { model } = useData();
  const { trees } = useSelection();
  const counts = useMemo(() => itemCounts(model.bundle, trees), [model, trees]);
  const sector = model.sectorById.get(id);
  if (!sector) return <NotFound what={`大类 ${id}`} />;
  const line = model.bundle.taxonomy.lines.find((l) => l.id === sector.line);
  const dirs = model.bundle.taxonomy.directions.filter((d) => d.sector === id);
  return (
    <div className="page">
      <PageHead
        crumbs={[
          ...exploreCrumbs('browse'),
          [sector.title, undefined],
        ]}
        icon={TREE_ICON[sector.line] ?? 'layers'}
        title={sector.title}
        lead={sector.titleEn || undefined}
      />
      <p className="section-lead">
        {dirs.length} 个{line?.level2 ?? '方向'}，相关节点 <span className="num">{counts.get(id)?.direct ?? 0}</span> 个（以其中任一为主方向或副方向）。
      </p>
      <Card flush>
        <ul className="node-list">
          {dirs.map((d) => {
            const c = model.bundle.stats.directionCounts[d.id];
            return (
              <li key={d.id} className="node-row">
                <div className="node-row-main">
                  <div className="node-row-title">
                    <a className="node-row-link" href={directionHref(d.id)}>
                      {d.title}
                    </a>
                    <span className="tree-id mono">{d.id}</span>
                    <span className="node-row-year num">{c?.primary ?? 0} 个节点</span>
                  </div>
                  <div className="node-row-meta">
                    {d.titleEn ? <span>{d.titleEn}</span> : null}
                    <span>主方向 {c?.primary ?? 0} 个</span>
                    {c?.secondary ? <span>副方向 {c.secondary} 个</span> : null}
                  </div>
                  {d.scope ? <div className="node-row-snippet">{d.scope}</div> : null}
                </div>
              </li>
            );
          })}
        </ul>
      </Card>
    </div>
  );
}

export function DisciplinePage({ id }: { id: string }) {
  const { model } = useData();
  const { trees } = useSelection();
  const counts = useMemo(() => itemCounts(model.bundle, trees), [model, trees]);
  const disc = model.disciplineById.get(id);
  if (!disc) return <NotFound what={`学科 ${id}`} />;
  const skills = model.bundle.taxonomy.skills.filter((k) => k.discipline === id);
  return (
    <div className="page">
      <PageHead
        crumbs={[
          ...exploreCrumbs('browse'),
          [disc.title, undefined],
        ]}
        icon="book"
        title={disc.title}
      />
      <p className="section-lead">{skills.length} 个技能。数字是节点上直接标了它的个数；「关联」是主方向经方向×技能关联表连到它的节点数。</p>
      <Card flush>
        <ul className="node-list">
          {skills.map((k) => {
            const dirs = directionsOfSkill(model.bundle.affinity, k.id);
            return (
              <li key={k.id} className="node-row">
                <div className="node-row-main">
                  <div className="node-row-title">
                    <a className="node-row-link" href={skillHref(k.id)}>
                      {k.title}
                    </a>
                    <span className="tree-id mono">{k.id}</span>
                    <span className="node-row-year num">{countText(counts.get(k.id))}</span>
                  </div>
                  <div className="node-row-meta">
                    {dirs.length ? <span>关联方向：{dirs.map((d) => model.directionById.get(d)?.title ?? d).join('、')}</span> : <span>没有够格的关联方向</span>}
                  </div>
                  {k.scope ? <div className="node-row-snippet">{k.scope}</div> : null}
                </div>
              </li>
            );
          })}
        </ul>
      </Card>
    </div>
  );
}
