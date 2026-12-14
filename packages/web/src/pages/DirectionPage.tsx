/**
 * 方向页：门槛在前（阶梯折叠），然后是方向时间线（按年份排的一行卡片，不是阶梯）、其它节点、以它为副方向的节点。
 * 分类表里没有的编号（旧编号 Z01–Z12 等）也能打开，照样列出节点。
 */
import { useMemo } from 'react';
import { DirectionTag, SkillTag } from '../components/Badges.tsx';
import { PageHead, ScopeBar, ThresholdsByYear } from '../components/Common.tsx';
import { Icon } from '../components/Icon.tsx';
import { TimelineStrip } from '../components/Reading.tsx';
import { ByYearGroups } from '../components/NodeRow.tsx';
import { Card, Empty, Fold } from '../components/ui.tsx';
import { useData } from '../data/DataContext.tsx';
import { useScope, useSelection } from '../data/SelectionContext.tsx';
import { byYear } from '../lib/graph.ts';
import { directionInfo } from '../lib/model.ts';
import { affinityPasses } from '../lib/relevance.ts';
import { isLeafSelected, toggleLeaf } from '../lib/selection.ts';
import { THRESHOLD_TYPE } from '../lib/vocab.ts';
import { href } from '../router.ts';
import { exploreCrumbs } from '../components/Explore.tsx';
import { CommentSection } from '../components/Comments.tsx';
import { SegmentLine } from '../components/Segment.tsx';
import { PHASES, timelineSegments } from '../lib/segments.ts';

export function SelectToggle({ kind, id, title }: { kind: 'direction' | 'skill'; id: string; title: string }) {
  const { sel, setSel, trees } = useSelection();
  const known = trees.some((t) => t.kind === kind && t.groups.some((g) => g.leaves.some((l) => l.id === id)));
  if (!known) return null;
  const on = isLeafSelected(sel, kind, id);
  return (
    <button type="button" className={`btn btn-sm${on ? '' : ' btn-primary'}`} aria-pressed={on} onClick={() => setSel(toggleLeaf(sel, kind, id))}>
      <Icon name={on ? 'check' : 'plus'} size={14} />
      {on ? `已在我的专业方向里，点一下去掉` : `把「${title}」加进我的专业方向`}
    </button>
  );
}

/** 范围内没有时的空状态。 */
function NoneShown({ what }: { what: string }) {
  return (
    <div className="list-empty">
      <Empty icon="info" title={`范围内没有${what}`}>
        可以在上面把范围换成「全图」。
      </Empty>
    </div>
  );
}

export function DirectionPage({ id }: { id: string }) {
  const { model } = useData();
  const { keep, active } = useScope();
  const info = directionInfo(model, id);
  const dir = model.directionById.get(id);
  const sector = dir ? model.sectorById.get(dir.sector) : undefined;
  const b = model.bundle.nodes;

  const tlIndex = model.timelineByKey.get(id);
  const { thresholds, ladderSteps, others, secondary } = useMemo(() => {
    const th: number[] = [];
    const rest: number[] = [];
    const sec: number[] = [];
    const tl = tlIndex !== undefined ? model.bundle.derived.timelines[tlIndex]!.nodes : [];
    const inDirLadder = new Set(tl);
    for (let i = 0; i < model.n; i++) {
      if (b.direction[i] === id) {
        if (b.type[i] === THRESHOLD_TYPE) th.push(i);
        else if (!inDirLadder.has(i)) rest.push(i);
      } else if ((b.secondary[i] ?? []).includes(id)) sec.push(i);
    }
    return { thresholds: byYear(model, th), ladderSteps: tl, others: byYear(model, rest), secondary: byYear(model, sec) };
  }, [model, id, b, tlIndex]);

  const crumbs = [
    ...exploreCrumbs('browse'),
    ...(sector ? [[sector.title, href(`sector/${sector.id}`)] as const] : []),
    [info.known ? info.title : id, undefined],
  ] as const;

  const total = thresholds.length + ladderSteps.length + others.length;
  if (total + secondary.length === 0 && !dir && !info.legacy) {
    return (
      <div className="page">
        <PageHead crumbs={crumbs} icon="layers" title={`方向 ${id}`} />
        <Empty icon="alert" title="分类表里没有这个方向，也没有节点挂在它上面">
          可能编号写错了。可以 <a href={href('browse')}>按分类浏览</a>，或者按 <kbd className="kbd">/</kbd> 搜索。
        </Empty>
      </div>
    );
  }
  const aff = model.bundle.affinity[id];
  const strong = aff?.skills.filter(affinityPasses) ?? [];
  const weak = aff?.skills.filter((s) => !affinityPasses(s)) ?? [];
  const shownTh = thresholds.filter(keep);
  const shownOthers = others.filter(keep);
  const shownSec = secondary.filter(keep);
  const frac = (shownCount: number, all: number) => (active ? `${shownCount} / ${all}` : String(all));

  return (
    <div className="page">
      <PageHead
        crumbs={crumbs}
        icon="layers"
        title={
          <>
            {info.known ? info.title : id}
            {info.known ? <span className="mono title-code title-code-after">{id}</span> : null}
          </>
        }
        lead={dir?.titleEn || undefined}
        actions={<SelectToggle kind="direction" id={id} title={info.title} />}
      >
        {dir?.scope ? <p className="prose page-scope">范围：{dir.scope}</p> : null}
        {info.legacy ? (
          <div className="notice notice-warn">
            <Icon name="alert" size={16} />
            <span>
              {id} 是旧编号，挂在它上面的节点正在重新归类。
              {info.legacy.to.length ? '去向：' : ''}
            </span>
            {info.legacy.to.map((t) => (
              <DirectionTag key={t} id={t} />
            ))}
          </div>
        ) : null}
        {!info.known && !info.legacy ? (
          <div className="notice notice-warn">
            <Icon name="alert" size={16} />
            <span>分类表里没有 {id} 这个编号，下面照原样列出挂在它上面的节点。</span>
          </div>
        ) : null}
        <p className="page-stats">
          以它为主方向的节点 <span className="num">{total}</span> 个（门槛 <span className="num">{thresholds.length}</span> 个）
          {secondary.length ? (
            <>
              ，以它为副方向的 <span className="num">{secondary.length}</span> 个
            </>
          ) : null}
          。
        </p>
      </PageHead>

      {strong.length || weak.length ? (
        <Card icon="link" title="经方向×技能关联表相连的技能">
          {strong.length ? (
            <div className="tag-stack">
              {strong.map((s) => (
                <SkillTag key={s.skill} id={s.skill} />
              ))}
            </div>
          ) : (
            <p className="card-note">没有够格的关联技能。</p>
          )}
          {weak.length ? (
            <p className="card-foot-note">
              共现次数或占比不够、不算关联的：
              {weak.map((s) => `${model.skillById.get(s.skill)?.title ?? s.skill}（${s.count ?? '—'} 次）`).join('、')}
            </p>
          ) : null}
        </Card>
      ) : null}

      <ScopeBar total={total + secondary.length} shown={shownTh.length + ladderSteps.filter(keep).length + shownOthers.length + shownSec.length} />

      <Card icon="stairs" title="门槛" sub={frac(shownTh.length, thresholds.length)} flush>
        {shownTh.length === 0 && thresholds.length ? <NoneShown what="门槛" /> : <ThresholdsByYear nodes={shownTh} />}
      </Card>

      {ladderSteps.length && tlIndex !== undefined ? (
        <Card icon="timeline" title="方向时间线" sub={`${ladderSteps.length} 个节点，按年份排`} className="tl-card-box">
          <p className="card-note">
            这个方向从 2026 年往后的故事线：里程碑和事件交替出现，按年份排成一行。它不是阶梯——相邻两张之间不一定有连线，也不表示一级接一级。点一张先看预览。
          </p>
          <TimelineStrip timeline={tlIndex} />
          <TimelineSegmentLines timeline={tlIndex} />
        </Card>
      ) : null}

      {others.length ? (
        <Card icon="list" title="其它里程碑和事件" sub={frac(shownOthers.length, others.length)} flush>
          {shownOthers.length === 0 ? (
            <NoneShown what="其它节点" />
          ) : (
            <Fold label={`按年份列出 ${shownOthers.length} 个`} defaultOpen={shownOthers.length <= 40} className="card-fold">
              <ByYearGroups nodes={shownOthers} />
            </Fold>
          )}
        </Card>
      ) : null}

      {secondary.length ? (
        <Card icon="list" title="以它为副方向的节点" sub={frac(shownSec.length, secondary.length)} flush>
          {shownSec.length === 0 ? <NoneShown what="以它为副方向的节点" /> : <ByYearGroups nodes={shownSec} />}
        </Card>
      ) : null}

      <CommentSection target={{ kind: 'direction', ids: [id] }} title="对这个方向的评论" />
    </div>
  );
}

function phaseLabel(phase: string | undefined): string {
  const p = PHASES.find((x) => x.key === phase);
  return p ? `${p.label}（${p.from}–${p.to}）` : '这一段';
}

/** 方向时间线按近期、中期、远期切成的段：每段一行汇总和入口（空的阶段不出现）。 */
function TimelineSegmentLines({ timeline }: { timeline: number }) {
  const { model } = useData();
  const segs = useMemo(() => timelineSegments(model, timeline), [model, timeline]);
  if (!segs.length) return null;
  return (
    <div className="sg-lines">
      {segs.map((seg) => (
        <SegmentLine key={seg.id} seg={seg} label={phaseLabel(seg.phase)} />
      ))}
    </div>
  );
}
