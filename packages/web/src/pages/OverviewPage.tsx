/**
 * 概览：只介绍和分析整张图，选没选专业方向看到的都一样（与我相关的内容在「我的方向」）。
 * 所以这里不读选择、不用范围，里面的节点行也不显示相关度标签。
 */
import { useMemo } from 'react';
import { YearBand } from '../components/Common.tsx';
import { Icon, type IconName } from '../components/Icon.tsx';
import { NodeRow } from '../components/NodeRow.tsx';
import { Card, HideTiers } from '../components/ui.tsx';
import { useData } from '../data/DataContext.tsx';
import { useSelection } from '../data/SelectionContext.tsx';
import type { IndexBundle } from '../lib/bundle.ts';
import { countText, itemCounts } from '../lib/counts.ts';
import { relationKey, statusKey, typeKey } from '../lib/vocab.ts';
import { endingHref, href } from '../router.ts';

function yearSpan(yearCounts: Record<string, number>): [number, number] | null {
  const years = Object.keys(yearCounts).map(Number).filter(Number.isInteger);
  return years.length ? [Math.min(...years), Math.max(...years)] : null;
}

/** 按词表的顺序数一列取值；词表外的值排在后面，空值不算。 */
export function distribution(values: readonly string[], order: readonly string[] = []): { value: string; count: number }[] {
  const m = new Map<string, number>();
  for (const v of values) if (v) m.set(v, (m.get(v) ?? 0) + 1);
  const known = order.filter((v) => m.has(v));
  const rest = [...m.keys()].filter((v) => !order.includes(v)).sort((a, b) => (m.get(b) ?? 0) - (m.get(a) ?? 0) || a.localeCompare(b));
  return [...known, ...rest].map((value) => ({ value, count: m.get(value)! }));
}

function Hero() {
  const { model } = useData();
  const b = model.bundle;
  const types = b.vocab.node_type?.values ?? [];
  const rels = b.vocab.relation?.values ?? [];
  const span = yearSpan(b.stats.yearCounts);
  return (
    <header className="hero">
      {span ? (
        <div className="kicker">
          <span className="num">{span[0]}</span> – <span className="num">{span[1]}</span> 年的情景推演
        </div>
      ) : null}
      <h1>奇点纪元情景图谱</h1>
      <p className="lead">
        这张图描述未来三十年可能发生的事{types.length ? `：节点分${types.join('、')} ${types.length} 类` : ''}
        {rels.length ? `，连线分${rels.join('、')} ${rels.length} 种` : ''}。您不需要认识节点编号：在「我的方向」里选自己的专业方向，或者到「浏览全图」从一个终局、一个分类、一个年份往里看，点开任何节点都能看到它的来路和去路。
      </p>
      <dl className="hero-stats">
        <div>
          <dt>节点</dt>
          <dd className="num">{b.nodes.id.length}</dd>
        </div>
        <div>
          <dt>连线</dt>
          <dd className="num">{b.edges.id.length}</dd>
        </div>
        <div>
          <dt>终局</dt>
          <dd className="num">{b.endings.length}</dd>
        </div>
      </dl>
    </header>
  );
}

function DistBar({ title, items, cls, note }: { title: string; items: { value: string; count: number }[]; cls: (v: string) => string; note?: string }) {
  const total = items.reduce((a, x) => a + x.count, 0) || 1;
  return (
    <div className="dist">
      <h3 className="dist-title">{title}</h3>
      <div className="dist-bar" aria-hidden="true">
        {items.map((x) => (
          <span key={x.value} className={`dist-seg ${cls(x.value)}`} style={{ flexGrow: x.count }} />
        ))}
      </div>
      <ul className="plain dist-legend">
        {items.map((x) => (
          <li key={x.value}>
            <span className={`dist-swatch ${cls(x.value)}`} aria-hidden="true" />
            <span>{x.value}</span>
            <span className="num">{x.count}</span>
            <span className="muted num">{Math.round((x.count / total) * 100)}%</span>
          </li>
        ))}
      </ul>
      {note ? <p className="dist-note">{note}</p> : null}
    </div>
  );
}

function Composition() {
  const { model } = useData();
  const b: IndexBundle = model.bundle;
  const types = useMemo(() => distribution(b.nodes.type, b.vocab.node_type?.values), [b]);
  const statuses = useMemo(() => distribution(b.nodes.status, b.vocab.status?.values), [b]);
  const rels = useMemo(() => distribution(b.edges.relation, b.vocab.relation?.values), [b]);
  return (
    <Card icon="layers" title="图里有什么" headId="comp-h">
      <div className="dist-grid">
        <DistBar title="节点的类型" items={types} cls={(v) => `dist-type-${typeKey(v)}`} note="门槛是图的骨架：达成之后很多事跟着变。里程碑是可以核对的事实，事件是一次性的发生。" />
        <DistBar title="节点的现状" items={statuses} cls={(v) => `dist-st-${statusKey(v)}`} note="现状写的是今天离这件事有多远，依据在节点页的「现状的依据」里。" />
        <DistBar title="连线的关系" items={rels} cls={(v) => `dist-rel-${relationKey(v)}`} note="前提是不先发生就不会发生，促进是让它更可能或更早，抑制是让它更难或更晚。" />
      </div>
    </Card>
  );
}

function Entries() {
  const { model } = useData();
  const b = model.bundle;
  const span = yearSpan(b.stats.yearCounts);
  const families = new Set(b.endings.map((d) => d.family)).size;
  const items: { icon: IconName; title: string; desc: string; stat: string; to: string }[] = [
    { icon: 'target', title: '我的方向', desc: '选自己的专业方向，按方向看与您相关的节点', stat: '选择存在本机', to: href('mine') },
    { icon: 'flag', title: '按终局', desc: '从一个终局的终点往回看，经过哪些门槛', stat: `${b.endings.length} 个终局 · ${families} 个家族`, to: href('endings') },
    { icon: 'layers', title: '按分类', desc: '产业、学科、社会议题三条线逐级展开', stat: `${b.taxonomy.directions.length} 个方向 · ${b.taxonomy.skills.length} 个技能`, to: href('browse') },
    { icon: 'calendar', title: '按年份', desc: '某一年前后会发生什么', stat: span ? `${span[0]}–${span[1]}` : '', to: href('years') },
    { icon: 'map', title: '全景图', desc: '一张图看全部轨道：哪里密、哪里空，节点在哪', stat: `${b.derived.orbits.rows.length} 条轨道`, to: href('map') },
    { icon: 'hub', title: '枢纽节点', desc: '连线最多的节点，许多链条从这里经过', stat: `前 ${b.stats.hubs.length} 个`, to: href('hubs', { scope: 'all' }) },
    { icon: 'info', title: '还缺依据', desc: '「现状的依据」还空着，等熟悉的人补出处', stat: `${b.stats.missingBasis.length} 个`, to: href('missing', { scope: 'all' }) },
    { icon: 'eye', title: '思想视角', desc: '按一种思路读下去的一串节点', stat: `${b.stats.perspectives.length} 个视角`, to: href('perspectives') },
    { icon: 'chat', title: '最近的评论', desc: '大家对节点、连线、终局提的意见，按方向、终局、类型、状态筛', stat: '公开可见', to: href('comments') },
    { icon: 'link', title: '接入你的 AI 助手', desc: '让你自己的 AI 助手检索节点、写评论、建议文献（MCP）', stat: '只提议，不改图', to: href('agent') },
  ];
  return (
    <section className="home-section" aria-labelledby="entries-h">
      <h2 id="entries-h" className="section-title">
        从哪看起
      </h2>
      <ul className="entry-grid plain">
        {items.map((it) => (
          <li key={it.title}>
            <a className="entry-card" href={it.to}>
              <span className="entry-icon" aria-hidden="true">
                <Icon name={it.icon} size={20} />
              </span>
              <span className="entry-text">
                <span className="entry-title">{it.title}</span>
                <span className="entry-desc">{it.desc}</span>
              </span>
              <span className="entry-stat num">{it.stat}</span>
              <Icon name="chevron-right" size={16} className="entry-chev" />
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Endings() {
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
    <section className="home-section" aria-labelledby="endings-h">
      <div className="section-title-row">
        <h2 id="endings-h" className="section-title">
          终局
        </h2>
        <a className="btn btn-sm btn-ghost" href={href('endings')}>
          全部终局
          <Icon name="arrow-right" size={14} />
        </a>
      </div>
      <p className="section-lead">
        {families.length} 个家族、{model.bundle.endings.length} 个终局。点进一个终局，看它的终点节点，以及往回走能到的门槛。
      </p>
      <div className="family-grid">
        {families.map(([f, list]) => (
          <section key={f} className="card family-card" aria-label={`家族 ${f}`}>
            <header className="family-head">
              <span className="family-letter">{f}</span>
              <span className="family-title">家族 {f}</span>
              <span className="family-count num">{list.length}</span>
            </header>
            <ul className="plain family-list">
              {list.map((d) => (
                <li key={d.id}>
                  <a href={endingHref(d.id)}>
                    <span className="mono">{d.id}</span>
                    <span className="family-name">{d.name}</span>
                  </a>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </section>
  );
}

function Years() {
  return (
    <Card
      icon="calendar"
      title="每年的节点数"
      headId="years-h"
      actions={
        <a className="btn btn-sm btn-ghost" href={href('years')}>
          年份一览
          <Icon name="arrow-right" size={14} />
        </a>
      }
    >
      <p className="card-note card-note-tight">每根柱子是一年的节点数，折线是前后几年的平均。指到柱子上看数字，点一下看那一年会发生什么。</p>
      <YearBand />
    </Card>
  );
}

function Browse() {
  const { model } = useData();
  const { trees } = useSelection();
  const counts = useMemo(() => itemCounts(model.bundle, trees), [model, trees]);
  return (
    <Card
      icon="layers"
      title="三条分类线"
      headId="browse-h"
      actions={
        <a className="btn btn-sm btn-ghost" href={href('browse')}>
          逐级展开
          <Icon name="arrow-right" size={14} />
        </a>
      }
    >
      <p className="card-note card-note-tight">产业线和社会议题线分的是「方向」：这件事属于哪个领域。学科线分的是「技能」：判断这件事要懂哪门学问。</p>
      <div className="columns-3">
        {trees.map((t) => (
          <div key={t.id}>
            <h3 className="col-title">{t.title}</h3>
            <ul className="plain link-list">
              {t.groups.map((g) => (
                <li key={g.id}>
                  <a href={g.id.includes(':') ? href('browse') : href(`${t.kind === 'skill' ? 'discipline' : 'sector'}/${g.id}`)}>
                    <span>{g.title}</span>
                    <span className="link-count num">{countText(counts.get(g.id))}</span>
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </Card>
  );
}

function Recommended() {
  const { model } = useData();
  const hubs = model.bundle.stats.hubs.slice(0, 8);
  const missing = useMemo(() => {
    const deg = model.bundle.stats.degree;
    return [...model.bundle.stats.missingBasis].sort((a, b) => (deg[b] ?? 0) - (deg[a] ?? 0) || a - b);
  }, [model]);
  return (
    <section className="home-section" aria-labelledby="rec-h">
      <h2 id="rec-h" className="section-title">
        推荐清单
      </h2>
      <div className="columns-2">
        <Card
          icon="hub"
          title="枢纽节点"
          sub="连线最多，许多链条从这里经过"
          flush
          actions={
            <a className="btn btn-sm btn-ghost" href={href('hubs', { scope: 'all' })}>
              全部
              <Icon name="arrow-right" size={14} />
            </a>
          }
        >
          <ul className="node-list" data-peek-list="">
            {hubs.map((n) => (
              <NodeRow key={n} node={n} extra={<span className="degree num">{model.bundle.stats.degree[n]} 条线</span>} />
            ))}
          </ul>
        </Card>
        <Card
          icon="info"
          title="还缺依据的节点"
          sub={`共 ${missing.length} 个`}
          flush
          actions={
            <a className="btn btn-sm btn-ghost" href={href('missing', { scope: 'all' })}>
              全部
              <Icon name="arrow-right" size={14} />
            </a>
          }
        >
          <p className="card-note">这些节点的「现状的依据」还空着。您熟悉其中哪一个，能补一条出处吗？</p>
          <ul className="node-list" data-peek-list="">
            {missing.slice(0, 8).map((n) => (
              <NodeRow key={n} node={n} />
            ))}
          </ul>
        </Card>
      </div>
    </section>
  );
}

function Perspectives() {
  const { model } = useData();
  const list = model.bundle.stats.perspectives;
  if (list.length === 0) return null;
  return (
    <Card
      icon="eye"
      title="思想视角"
      headId="persp-h"
      actions={
        <a className="btn btn-sm btn-ghost" href={href('perspectives')}>
          全部视角
          <Icon name="arrow-right" size={14} />
        </a>
      }
    >
      <p className="card-note card-note-tight">每个节点都从一个思想视角审读过。按视角读，可以看到同一种思路下的一串节点。</p>
      <ul className="columns-3 plain link-list">
        {list.map((p) => (
          <li key={p.num}>
            <a href={href(`perspective/${p.num}`)}>
              <span>
                <span className="num muted">{p.num}</span> {p.title}
              </span>
              <span className="link-count num">{p.count}</span>
            </a>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function OverviewPage() {
  return (
    <HideTiers>
      <div className="page page-home page-overview">
        <Hero />
        <Composition />
        <Entries />
        <Years />
        <Endings />
        <Recommended />
        <Browse />
        <Perspectives />
        <p className="overview-foot">
          <a href={href('start')}>
            <Icon name="arrow-right" size={14} />
            重新看起步页
          </a>
          <span className="muted">：三种看法里挑一种开始。</span>
        </p>
      </div>
    </HideTiers>
  );
}
