/**
 * 「我的方向」：按专业方向看节点。
 *
 * - 没选方向：一句话说明加一个明显的按钮，去选择器。
 * - 选了：三档开关（默认只开直接相关，存在本机，卡片队列和搜索的「与我相关」也跟着它）；一条年份密度条，点某一段只看那几年；
 *   主体按方向分组成卡片，默认全部收起，展开是一行按年份排的门槛卡片（和方向时间线同一个部件），
 *   门槛的阶梯和挂接事件收在卡片上的徽标里；方向有方向时间线的，用分段按钮切到时间线。
 *   方向多时按产业主线或议题大类分段。另一种视图「按年份排」是原来的长列表。
 */
import { useId, useMemo, useState } from 'react';
import { PageHead, ThresholdsByYear } from '../components/Common.tsx';
import { Icon } from '../components/Icon.tsx';
import { NodeRow } from '../components/NodeRow.tsx';
import { attachedByRole, NodeStrip, RoleBadges, RoleGroups, TimelineStrip } from '../components/Reading.tsx';
import { AnimatedNumber, Card, Collapse, Empty, Seg } from '../components/ui.tsx';
import { useData } from '../data/DataContext.tsx';
import { useSelection } from '../data/SelectionContext.tsx';
import { byYear } from '../lib/graph.ts';
import { fiveYearSegments, groupByDirection, parseYearRange, sectionGroups, type DirectionGroup, type YearRange } from '../lib/mine.ts';
import { directionInfo, skillTitle, thresholdTitle } from '../lib/model.ts';
import { YEAR_MAX, YEAR_MIN } from '../lib/orbit-layout.ts';
import { TIER_LABEL } from '../lib/relevance.ts';
import { directionHref, href, nodeHref, replaceParams, skillHref, useRoute } from '../router.ts';

/** 三档各一句人话（选择器底部的计数条也用这几句）。 */
export const TIER_NOTE: Record<1 | 2 | 3, string> = {
  1: '节点自己的主方向、副方向或技能，就在你选的里面。',
  2: '你选了技能，节点自己没带这个技能，但它的主方向在历史年表里常和这个技能一起出现。',
  3: '前两类节点的来路和去路。',
};
export const LINKED_CAVEAT = '关联是按历史年表推出来的，可能不准。';

export function MinePage() {
  const { has } = useSelection();
  return has ? <MineView /> : <MinePick />;
}

/** 没选方向时：选择器的入口。 */
function MinePick() {
  return (
    <div className="page">
      <PageHead crumbs={[['我的方向', undefined]]} icon="target" title="我的方向" />
      <section className="card pick-card" aria-labelledby="pick-h">
        <span className="pick-icon" aria-hidden="true">
          <Icon name="target" size={22} />
        </span>
        <div className="pick-body">
          <h2 id="pick-h">先选您的专业方向</h2>
          <p>勾选您熟悉的领域（方向）或学问（技能），这一页就按方向列出与您相关的节点。选择只存在这台设备上，不用登录。</p>
        </div>
        <a className="btn btn-primary" href={href('select')}>
          选择专业方向
          <Icon name="arrow-right" size={16} />
        </a>
      </section>
    </div>
  );
}

function TierToggles() {
  const { relevance, tiers, setTiers } = useSelection();
  const c = relevance.counts;
  const counts: Record<1 | 2 | 3, number> = { 1: c.direct, 2: c.linked, 3: c.adjacent };
  const toggle = (k: 1 | 2 | 3) => {
    const next = new Set(tiers);
    if (next.has(k)) next.delete(k);
    else next.add(k);
    if (next.size) setTiers(next);
  };
  return (
    <div className="tier-toggles" role="group" aria-label="算哪几档相关">
      {([1, 2, 3] as const).map((k) => {
        const on = tiers.has(k);
        const only = on && tiers.size === 1;
        return (
          <button
            key={k}
            type="button"
            className={`tier-toggle tier-${k}${on ? ' is-on' : ''}`}
            aria-pressed={on}
            disabled={only}
            title={only ? '至少要开一档' : on ? `点一下不算${TIER_LABEL[k]}` : `点一下也算${TIER_LABEL[k]}`}
            onClick={() => toggle(k)}
          >
            <span className="tt-top">
              <span className="tt-check" aria-hidden="true">
                {on ? <Icon name="check" size={12} /> : null}
              </span>
              <span className="tt-name">{TIER_LABEL[k]}</span>
              <span className="tt-count num">
                <AnimatedNumber value={counts[k]} />
              </span>
            </span>
            <span className="tt-note">{TIER_NOTE[k]}</span>
            {k === 2 ? <span className="tt-warn">{LINKED_CAVEAT}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

/** 顶部的年份密度条：每年一根细柱（开着的档位里的节点数），按五年一段做成按钮，点一段只看那几年。 */
function YearFilter({ keep, range }: { keep: (i: number) => boolean; range: YearRange | null }) {
  const { model } = useData();
  const per = useMemo(() => {
    const out = new Array<number>(YEAR_MAX - YEAR_MIN + 1).fill(0);
    const ys = model.bundle.nodes.year;
    for (let i = 0; i < model.n; i++) {
      const y = ys[i];
      if (y !== null && y !== undefined && y >= YEAR_MIN && y <= YEAR_MAX && keep(i)) out[y - YEAR_MIN]!++;
    }
    return out;
  }, [model, keep]);
  const peak = Math.max(1, ...per);
  const segs = fiveYearSegments(YEAR_MIN, YEAR_MAX);
  return (
    <div className="yfilter" role="group" aria-label="只看某几年">
      <div className="yfilter-segs">
        {segs.map(([a, b]) => {
          const on = range !== null && range[0] === a && range[1] === b;
          const n = per.slice(a - YEAR_MIN, b - YEAR_MIN + 1).reduce((x, y) => x + y, 0);
          return (
            <button key={a} type="button" className={`yfilter-seg${on ? ' is-on' : ''}${range && !on ? ' is-dim' : ''}`} aria-pressed={on} onClick={() => replaceParams({ years: on ? null : `${a}-${b}` })} title={`${a}–${b} 年：${n} 个节点`}>
              <span className="yfilter-bars" aria-hidden="true">
                {per.slice(a - YEAR_MIN, b - YEAR_MIN + 1).map((c, k) => (
                  <span key={k} style={{ height: `${c ? Math.max(10, (c / peak) * 100) : 0}%` }} />
                ))}
              </span>
              <span className="yfilter-label num">
                {a}–{String(b).slice(2)}
              </span>
              <span className="yfilter-n num">{n}</span>
            </button>
          );
        })}
      </div>
      {range ? (
        <button type="button" className="btn btn-sm btn-ghost yfilter-clear" onClick={() => replaceParams({ years: null })}>
          <Icon name="x" size={14} />
          看全部年份
        </button>
      ) : (
        <span className="yfilter-hint">点一段只看那几年</span>
      )}
    </div>
  );
}

/** 门槛卡片底部：阶梯几级、挂接事件按角色的徽标；点了在这一行下面展开。 */
function ThresholdFoot({ n, onOpen, open }: { n: number; onOpen(n: number | null): void; open: boolean }) {
  const { model } = useData();
  const id = model.bundle.nodes.id[n]!;
  const steps = model.bundle.ladders.find((l) => l.key === id)?.steps.length ?? 0;
  const roles = attachedByRole(model, id);
  if (!steps && roles.size === 0) return null;
  return (
    <button type="button" className={`tl-badges${open ? ' is-open' : ''}`} aria-expanded={open} onClick={() => onOpen(open ? null : n)}>
      {steps ? (
        <span className="tl-steps">
          阶梯 <span className="num">{steps}</span> 级
        </span>
      ) : null}
      {roles.size ? <RoleBadges roles={roles} /> : null}
    </button>
  );
}

function ThresholdDetail({ n, onClose }: { n: number; onClose(): void }) {
  const { model } = useData();
  const id = model.bundle.nodes.id[n]!;
  const steps = model.bundle.ladders.find((l) => l.key === id)?.steps ?? [];
  const roles = attachedByRole(model, id);
  return (
    <div className="th-detail" data-peek-list="">
      <div className="th-detail-head">
        <span className="th-detail-title">
          <a href={nodeHref(id)}>{thresholdTitle(model, id)}</a> 的阶梯和挂接事件
        </span>
        <button type="button" className="icon-btn" aria-label="收起" onClick={onClose}>
          <Icon name="x" size={16} />
        </button>
      </div>
      {steps.length ? (
        <>
          <h4 className="expand-sub">阶梯的台阶</h4>
          <ol className="node-list node-list-compact">
            {steps.map((s, k) => (
              <NodeRow key={s} node={s} extra={<span className="step-badge">台阶 {k + 1}</span>} />
            ))}
          </ol>
        </>
      ) : null}
      {roles.size ? <RoleGroups roles={roles} /> : null}
    </div>
  );
}

function DirectionCard({ g, open, onToggle }: { g: DirectionGroup; open: boolean; onToggle(): void }) {
  const { model } = useData();
  const { tiers } = useSelection();
  const bodyId = useId();
  const [tab, setTab] = useState<'th' | 'tl'>('th');
  const [detail, setDetail] = useState<number | null>(null);
  const d = directionInfo(model, g.direction);
  const tlLen = g.timeline >= 0 ? model.bundle.derived.timelines[g.timeline]!.nodes.length : 0;
  return (
    <section className={`card dir-card${open ? ' is-open' : ''}`} aria-label={d.known ? d.title : g.direction}>
      <button type="button" className="dir-head" aria-expanded={open} aria-controls={bodyId} onClick={onToggle}>
        <Icon name="chevron-right" size={16} className="chev" />
        <span className="dir-title">{d.known ? d.title : `${g.direction}（${d.title}）`}</span>
        <span className="dir-meta">
          {g.span ? (
            <span className="num">
              {g.span[0]}–{g.span[1]}
            </span>
          ) : null}
          {([1, 2, 3] as const)
            .filter((k) => tiers.has(k) && g.counts[k])
            .map((k) => (
              <span key={k} className={`dir-count tier-${k}`} title={TIER_LABEL[k]}>
                {TIER_LABEL[k].slice(0, k === 3 ? 3 : 2)} <span className="num">{g.counts[k]}</span>
              </span>
            ))}
          <span className="dir-th">
            门槛 <span className="num">{g.thresholds.length}</span>
            {g.loose.length ? (
              <>
                {' '}· 其它 <span className="num">{g.loose.length}</span>
              </>
            ) : null}
          </span>
        </span>
      </button>
      <Collapse open={open} id={bodyId}>
        <div className="dir-body">
          <div className="dir-tools">
            {g.timeline >= 0 ? (
              <Seg
                size="sm"
                label="看门槛还是时间线"
                value={tab}
                onChange={(v) => setTab(v)}
                options={[
                  { value: 'th', label: '相关', count: g.cards.length, title: '相关的门槛，加上没挂在门槛下的相关节点' },
                  { value: 'tl', label: '时间线', count: tlLen },
                ]}
              />
            ) : null}
            <span className="dir-note">
              {tab === 'th'
                ? g.loose.length
                  ? '和这个方向相关的门槛，加上没挂在门槛下的相关节点，按年份排；门槛卡片底部的徽标是它的阶梯和挂接事件，点开再看。'
                  : '和这个方向相关的门槛，按年份排；卡片底部的徽标是它的阶梯和挂接事件，点开再看。'
                : '这个方向的方向时间线：按年份排的故事线，相邻两张不表示一级接一级。'}
            </span>
            <a className="btn btn-sm btn-ghost dir-link" href={directionHref(g.direction)}>
              方向页
              <Icon name="arrow-right" size={14} />
            </a>
          </div>
          {tab === 'th' ? (
            g.cards.length ? (
              <>
                <NodeStrip nodes={g.cards} label={`${d.title}的相关门槛，按年份排`} tiers footer={(n) => <ThresholdFoot n={n} open={detail === n} onOpen={setDetail} />} />
                <Collapse open={detail !== null}>{detail !== null ? <ThresholdDetail n={detail} onClose={() => setDetail(null)} /> : null}</Collapse>
              </>
            ) : (
              <p className="muted small">没有相关的门槛。</p>
            )
          ) : (
            <TimelineStrip timeline={g.timeline} tiers />
          )}
        </div>
      </Collapse>
    </section>
  );
}

function SelectedLine() {
  const { model } = useData();
  const { sel } = useSelection();
  const items = [
    ...sel.directions.map((d) => ({ id: d, title: directionInfo(model, d).title, kind: 'direction' as const })),
    ...sel.skills.map((k) => ({ id: k, title: skillTitle(model, k), kind: 'skill' as const })),
  ];
  const shown = items.slice(0, 10);
  return (
    <p className="mine-selected">
      <span className="muted">你选了 {sel.directions.length} 个方向、{sel.skills.length} 个技能：</span>
      {shown.map((x) => (
        <a key={`${x.kind}:${x.id}`} className={`chip chip-link ${x.kind === 'direction' ? 'chip-accent' : 'chip-outline'}`} href={x.kind === 'direction' ? directionHref(x.id) : skillHref(x.id)}>
          {x.title}
        </a>
      ))}
      {items.length > shown.length ? <span className="muted">等 {items.length} 个</span> : null}
    </p>
  );
}

function MineView() {
  const { model } = useData();
  const { relevance, tiers, inMine, tierOf } = useSelection();
  const { params } = useRoute();
  const range = parseYearRange(params.get('years'));
  const view = params.get('view') === 'years' ? 'years' : 'dirs';
  const groups = useMemo(() => groupByDirection(model, inMine, tierOf, range), [model, inMine, tierOf, range]);
  const sections = useMemo(() => sectionGroups(model, groups), [model, groups]);
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const toggle = (d: string) =>
    setOpen((o) => {
      const n = new Set(o);
      if (n.has(d)) n.delete(d);
      else n.add(d);
      return n;
    });
  const total = groups.reduce((a, g) => a + g.nodes.length, 0);
  const thresholdsByYear = useMemo(() => byYear(model, [...new Set(groups.flatMap((g) => g.thresholds))]), [model, groups]);

  return (
    <div className="page page-mine">
      <PageHead
        crumbs={[['我的方向', undefined]]}
        icon="target"
        title="我的方向"
        actions={
          <>
            <a href={href('cards', { by: 'mine' })} className="btn btn-sm">
              <Icon name="cards" size={14} />
              逐张看
            </a>
            <a href={href('select')} className="btn btn-sm btn-ghost">
              <Icon name="sliders" size={14} />
              改方向
            </a>
          </>
        }
      >
        <SelectedLine />
      </PageHead>

      <Card icon="info" title="算哪几档相关" headId="tiers-h" className="tiers-card">
        <p className="card-note card-note-tight">
          「方向」说的是这件事属于哪个领域，「技能」说的是判断这件事要懂哪门学问，两套分开，每个节点两样都有。默认只看直接相关；另两档自己打开，这一页、逐张看和搜索的「与我相关」都跟着它。每个节点上的相关标签点一下能看到为什么。
        </p>
        <TierToggles />
        {tiers.has(2) && relevance.brought.length ? (
          <p className="summary-brought">
            <Icon name="link" size={14} />
            <span>
              经你选的技能带出的方向：
              {relevance.brought.map((x, k) => (
                <span key={x.direction}>
                  {k ? '、' : ''}
                  <a href={directionHref(x.direction)}>{directionInfo(model, x.direction).title}</a>（<span className="num">{x.nodes}</span> 个）
                </span>
              ))}
            </span>
          </p>
        ) : null}
      </Card>

      <YearFilter keep={inMine} range={range} />

      <div className="mine-bar">
        <h2 className="section-title">
          {view === 'dirs' ? (
            <>
              按方向：<span className="num">{groups.length}</span> 个方向、<span className="num">{total}</span> 个节点
            </>
          ) : (
            <>
              按年份：<span className="num">{thresholdsByYear.length}</span> 个门槛
            </>
          )}
          {range ? (
            <span className="muted">
              （{range[0]}–{range[1]} 年）
            </span>
          ) : null}
        </h2>
        <span className="mine-bar-tools">
          {view === 'dirs' && groups.length ? (
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setOpen(open.size ? new Set() : new Set(groups.map((g) => g.direction)))}>
              <Icon name={open.size ? 'chevron-down' : 'chevron-right'} size={14} />
              {open.size ? '全部收起' : '全部展开'}
            </button>
          ) : null}
          <Seg
            size="sm"
            label="视图"
            value={view}
            onChange={(v) => replaceParams({ view: v === 'dirs' ? null : v })}
            options={[
              { value: 'dirs', label: '按方向' },
              { value: 'years', label: '按年份排' },
            ]}
          />
        </span>
      </div>

      {groups.length === 0 ? (
        <Empty icon="info" title={range ? '这几年里没有与您相关的节点' : '开着的档位里没有节点'}>
          {range ? '换一段年份，或者看全部年份。' : '可以在上面打开「关联相关」或「上下游相关」。'}
        </Empty>
      ) : view === 'years' ? (
        <Card icon="stairs" title="相关的门槛，按年份" flush>
          <p className="card-note">门槛自己相关，或者它的阶梯、挂接的事件里有相关节点。点一行先看预览，点「展开」看它的阶梯。</p>
          <ThresholdsByYear nodes={thresholdsByYear} />
        </Card>
      ) : (
        sections.map((sec) => (
          <section key={sec.key || 'all'} className="dir-section" aria-label={sec.title || '方向'}>
            {sec.title ? (
              <h3 className="dir-section-title">
                {sec.title}
                <span className="num muted"> {sec.groups.length} 个方向</span>
              </h3>
            ) : null}
            <div className="dir-grid">
              {sec.groups.map((g) => (
                <DirectionCard key={g.direction} g={g} open={open.has(g.direction)} onToggle={() => toggle(g.direction)} />
              ))}
            </div>
          </section>
        ))
      )}
    </div>
  );
}
