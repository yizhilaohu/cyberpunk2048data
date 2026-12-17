/**
 * 节点页：桌面两栏，左边是阅读栏（阶梯步进条、达成标准等正文），右边是吸顶侧栏（元信息、方向和技能、通向的终局）；
 * 下面是局部图和相关清单。字段的中文名取字段表的 label，没有值的字段不显示。
 */
import { useMemo, useRef, type ReactNode } from 'react';
import { DirectionTag, SkillTag } from '../components/Badges.tsx';
import { GoneNodePage } from '../components/Gone.tsx';
import { Icon } from '../components/Icon.tsx';
import { LadderStepper } from '../components/Ladder.tsx';
import { LocalGraph } from '../components/LocalGraph.tsx';
import { NodeRow } from '../components/NodeRow.tsx';
import { PathTracer } from '../components/PathTrace.tsx';
import { AttachedEvents, DraftTag, PositionBar, ResistBlock, SeqNav, TimelineCard } from '../components/Reading.tsx';
import { useToast } from '../components/Toast.tsx';
import { Card, Crumbs, Fold, Skeleton, StatusDot, TierChip, TypeChip } from '../components/ui.tsx';
import { useData, useShard } from '../data/DataContext.tsx';
import type { DetailValue, NodeDetail } from '../lib/bundle.ts';
import { ladderSequence } from '../lib/ladder.ts';
import { ROLE_LABEL, ROLE_NOTE } from '../lib/derive.ts';
import { directionInfo, isDraft, isResist, thresholdTitle, timelineTitle, yearText, type GraphModel } from '../lib/model.ts';
import { parsePerspective } from '../lib/text.ts';
import { THRESHOLD_TYPE } from '../lib/vocab.ts';
import { directionHref, endingHref, href, nodeHref, yearHref } from '../router.ts';
import { exploreCrumbs } from '../components/Explore.tsx';
import { DeckBackBar } from '../components/DeckBack.tsx';
import { BasketToggle, CommentSection, nodeTarget } from '../components/Comments.tsx';
import { NodeVersionLine } from './VersionsPage.tsx';
import { SegmentLine } from '../components/Segment.tsx';
import { thresholdSegment } from '../lib/segments.ts';

/** 节点卡正文的字段，按这个先后显示。 */
const MAIN_FIELDS = ['criteria', 'examples', 'status_basis', 'note', 'constraints', 'impact', 'perspective'] as const;
/** 在页头、侧栏、步进条里已经显示过的字段，「其它字段」里不重复。 */
const SHOWN_ELSEWHERE = new Set([
  'id',
  'name',
  'node_type',
  'status',
  'year',
  'year_min',
  'year_max',
  'category',
  'scope',
  'group',
  'direction',
  'directions_secondary',
  'skills',
  'threshold',
  'step',
  'home_ending',
  ...MAIN_FIELDS,
]);

function text(v: DetailValue | undefined): string {
  if (v === undefined) return '';
  return Array.isArray(v) ? v.join('、') : String(v);
}

function Field({ label, children, lead, tag }: { label: string; children: ReactNode; lead?: boolean; tag?: ReactNode }) {
  return (
    <section className={`field${lead ? ' field-lead' : ''}`}>
      <h3>
        {label}
        {tag}
      </h3>
      <div className="value">{children}</div>
    </section>
  );
}

function OtherFields({ m, detail }: { m: GraphModel; detail: NodeDetail }) {
  const keys = [
    ...m.bundle.fields.node.map((f) => f.key).filter((k) => !SHOWN_ELSEWHERE.has(k) && detail[k] !== undefined),
    ...Object.keys(detail).filter((k) => k.startsWith('extra.')),
  ];
  if (keys.length === 0) return null;
  const credNotes = m.bundle.vocab.credibility?.notes ?? {};
  return (
    <Fold className="more-fields" label={<>其它字段<span className="num muted">（{keys.length} 项）</span></>}>
      <dl className="field-grid">
        {keys.map((k) => {
          const v = text(detail[k]);
          let shown: ReactNode = v;
          if (k === 'credibility' && credNotes[v]) shown = `${v}：${credNotes[v]}`;
          if (k === 'direction_original') shown = <DirectionTag id={v} tone="neutral" />;
          return (
            <div key={k} className="field-grid-row">
              <dt>{k.startsWith('extra.') ? k.slice(6) : (m.fieldLabel.get(k) ?? k)}</dt>
              <dd>{shown}</dd>
            </div>
          );
        })}
      </dl>
    </Fold>
  );
}

const RELATED_LIMIT = 8;

function RelatedColumn({ title, nodes, more, hideYear }: { title: ReactNode; nodes: number[]; more: { href: string; text: string }; hideYear?: boolean }) {
  return (
    <Card
      title={title}
      flush
      className="related-card"
      actions={
        nodes.length > RELATED_LIMIT ? (
          <a className="btn btn-sm btn-ghost" href={more.href}>
            {more.text}
            <Icon name="arrow-right" size={14} />
          </a>
        ) : undefined
      }
    >
      <ul className="node-list node-list-compact" data-peek-list="">
        {nodes.slice(0, RELATED_LIMIT).map((n) => (
          <NodeRow key={n} node={n} hideYear={hideYear} />
        ))}
      </ul>
    </Card>
  );
}

function Related({ node }: { node: number }) {
  const { model } = useData();
  const b = model.bundle.nodes;
  const pos = model.ladderPos[node];
  const ladder = pos ? model.bundle.ladders[pos.ladder]! : undefined;
  const tp = model.timelinePos[node];
  const timeline = tp ? model.bundle.derived.timelines[tp.timeline]! : undefined;
  const sameLadder = ladder
    ? [...ladderSequence(ladder), ...(model.attached.get(ladder.key) ?? [])].filter((n) => n !== node)
    : timeline
      ? timeline.nodes.filter((n) => n !== node)
      : [];
  const typeRank = (n: number) => (b.type[n] === THRESHOLD_TYPE ? 0 : 1);
  const year = (n: number) => b.year[n] ?? 9999;
  const sameDir: number[] = [];
  const sameYear: number[] = [];
  for (let i = 0; i < model.n; i++) {
    if (i === node) continue;
    if (b.direction[i] === b.direction[node]) sameDir.push(i);
    if (b.year[i] !== null && b.year[i] === b.year[node]) sameYear.push(i);
  }
  sameDir.sort((a, c) => typeRank(a) - typeRank(c) || year(a) - year(c) || a - c);
  // 同一年份：先同组、再同方向，其余按编号。
  sameYear.sort((a, c) => Number(b.group[c] === b.group[node]) - Number(b.group[a] === b.group[node]) || typeRank(a) - typeRank(c) || a - c);
  const y = b.year[node];
  return (
    <section className="node-related" aria-labelledby="rel-h">
      <h2 id="rel-h" className="section-title">
        相关清单
      </h2>
      <div className="columns-3">
        {sameLadder.length ? (
          <RelatedColumn
            title={
              <>
                {timeline ? '同一方向时间线' : '同一阶梯'}
                <span className="num muted">（{sameLadder.length}）</span>
              </>
            }
            nodes={sameLadder}
            more={{ href: ladder && ladder.threshold >= 0 ? nodeHref(b.id[ladder.threshold]!) : directionHref(timeline?.key ?? ''), text: `全部 ${sameLadder.length} 个` }}
          />
        ) : null}
        <RelatedColumn
          title={
            <>
              同一主方向<span className="num muted">（{sameDir.length}）</span>
            </>
          }
          nodes={sameDir}
          more={{ href: directionHref(b.direction[node]!), text: `全部 ${sameDir.length} 个` }}
        />
        {y !== null && y !== undefined ? (
          <RelatedColumn
            title={
              <>
                同一年份 <span className="num">{y}</span>
                <span className="num muted">（{sameYear.length}）</span>
              </>
            }
            nodes={sameYear}
            hideYear
            more={{ href: yearHref(y), text: `全部 ${sameYear.length} 个` }}
          />
        ) : null}
      </div>
    </section>
  );
}

function SideBar({ node, detail }: { node: number; detail: NodeDetail | undefined }) {
  const { model } = useData();
  const b = model.bundle.nodes;
  const label = (k: string) => model.fieldLabel.get(k) ?? k;
  const dir = b.direction[node]!;
  const y = b.year[node];
  const endings = model.endingsOf[node] ?? [];
  const home = detail ? text(detail.home_ending) : '';
  const homeIdx = home && model.endingIndex.has(home) ? model.endingIndex.get(home)! : -1;
  const rows: [string, ReactNode][] = [
    ['编号', <span className="mono">{b.id[node]}</span>],
    [label('node_type'), <TypeChip type={b.type[node]!} />],
    [label('status'), <StatusDot status={b.status[node]!} />],
    [
      label('year'),
      y !== null && y !== undefined ? (
        <a href={yearHref(y)} className="num">
          {yearText(model, node, true)}
        </a>
      ) : (
        <span>{yearText(model, node, true)}</span>
      ),
    ],
  ];
  if (b.group[node]) rows.push([label('group'), b.group[node]]);
  if (b.category[node]) rows.push([label('category'), b.category[node]]);
  if (detail?.scope) rows.push([label('scope'), text(detail.scope)]);
  return (
    <aside className="node-side" aria-label="节点信息">
      <div className="card side-card">
        <h2 className="side-title">元信息</h2>
        <dl className="meta-list">
          {rows.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="card side-card">
        <h2 className="side-title">
          {label('direction')}、{label('directions_secondary')}、{label('skills')}
        </h2>
        <div className="tag-stack">
          <DirectionTag id={dir} note={`· ${label('direction')}`} />
          {b.secondary[node]!.map((d) => (
            <DirectionTag key={d} id={d} note={`· ${label('directions_secondary')}`} tone="neutral" />
          ))}
          {b.skills[node]!.map((k) => (
            <SkillTag key={k} id={k} />
          ))}
        </div>
      </div>
      {endings.length || home ? (
        <div className="card side-card">
          <h2 className="side-title">通向的终局</h2>
          {endings.length ? <p className="side-note">它是这些终局的终点节点：</p> : null}
          <ul className="plain ending-links">
            {endings.map((di) => {
              const d = model.bundle.endings[di]!;
              return (
                <li key={d.id}>
                  <a href={endingHref(d.id)}>
                    <Icon name="flag" size={14} />
                    <span className="mono">{d.id}</span>
                    <span>{d.name}</span>
                  </a>
                </li>
              );
            })}
            {home && !endings.includes(homeIdx) ? (
              <li>
                <span className="side-note">{label('home_ending')}：</span>
                {homeIdx >= 0 ? (
                  <a href={endingHref(home)}>
                    <Icon name="flag" size={14} />
                    <span className="mono">{home}</span>
                    <span>{model.bundle.endings[homeIdx]!.name}</span>
                  </a>
                ) : (
                  <span className="mono">{home}</span>
                )}
              </li>
            ) : null}
          </ul>
        </div>
      ) : null}
    </aside>
  );
}

function NodeView({ node }: { node: number }) {
  const { model } = useData();
  const toast = useToast();
  const b = model.bundle.nodes;
  const id = b.id[node]!;
  const shard = useShard(id);
  const detail = shard.status === 'ready' ? shard.shard.nodes[id] : undefined;
  const label = (k: string) => model.fieldLabel.get(k) ?? k;
  const threshold = b.threshold[node];
  const inLadder = model.ladderPos[node] !== null;
  const dir = b.direction[node]!;
  const dirInfo = directionInfo(model, dir);
  const y = b.year[node];
  const persp = detail ? parsePerspective(text(detail.perspective)) : null;
  const articleRef = useRef<HTMLElement>(null);
  const role = model.bundle.derived.attachRole[node] ?? 0;

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(`${location.origin}${location.pathname}${nodeHref(id)}`);
      toast('已复制这个节点的链接。');
    } catch {
      toast('浏览器不让复制，请从地址栏复制链接。', 'warn');
    }
  };

  return (
    <article className="page page-node" ref={articleRef}>
      <Crumbs
        items={[
          ...exploreCrumbs('browse'),
          [dirInfo.known ? dirInfo.title : dir, directionHref(dir)],
          [b.name[node] || id, undefined],
        ]}
      />
      <DeckBackBar />
      <PositionBar node={node} />
      <header className="node-head">
        <div className="node-chips">
          <TypeChip type={b.type[node]!} />
          <StatusDot status={b.status[node]!} />
          <TierChip node={node} short={false} />
          <span className="node-code mono">{id}</span>
        </div>
        <div className="page-title-row">
          <h1>{b.name[node] || id}</h1>
          <div className="node-actions">
            <a className="btn btn-sm btn-ghost" href={href('map', { focus: id })}>
              <Icon name="map" size={14} />
              在全景图里看
            </a>
            <button type="button" className="btn btn-sm btn-ghost" onClick={copyLink}>
              <Icon name="copy" size={14} />
              复制链接
            </button>
            <BasketToggle id={id} />
          </div>
        </div>
        <p className="node-sub">
          {y !== null && y !== undefined ? (
            <a href={yearHref(y)} className="num">
              {yearText(model, node, true)}
            </a>
          ) : (
            <span>{yearText(model, node, true)}</span>
          )}
          {b.group[node] ? <span>{b.group[node]}</span> : null}
          <a href={directionHref(dir)}>{dirInfo.known ? dirInfo.title : dir}</a>
        </p>
      </header>

      <div className="node-layout">
        <div className="node-main">
          <LadderStepper node={node} />
          <ThresholdSegmentLine node={node} />
          <TimelineCard node={node} />
          <SeqNav node={node} swipeTarget={articleRef} />
          <AttachedEvents node={node} />
          {threshold && !inLadder && model.indexOf.has(threshold) ? (
            <p className="node-attach">
              <Icon name="link" size={14} />
              <span>
                {label('threshold')}：<a href={nodeHref(threshold)}>{thresholdTitle(model, threshold)}</a>
                {role >= 1 && role <= 4 ? (
                  <>
                    {' '}
                    <span className={`role-badge role-${role}`} title={ROLE_NOTE[role as 1 | 2 | 3 | 4]}>
                      {ROLE_LABEL[role as 1 | 2 | 3 | 4]}
                    </span>
                    <span className="muted">（{ROLE_NOTE[role as 1 | 2 | 3 | 4]}）</span>
                  </>
                ) : null}
              </span>
            </p>
          ) : threshold && !model.indexOf.has(threshold) && !model.timelinePos[node] ? (
            <p className="node-attach">
              <Icon name="link" size={14} />
              <span>
                {label('threshold')}：<a href={directionHref(threshold)}>{timelineTitle(model, threshold)}</a>
              </span>
            </p>
          ) : null}

          <div className="card reading">
            {shard.status === 'loading' ? (
              <div className="reading-skeleton">
                <span className="skeleton-line skeleton-label" />
                <Skeleton lines={4} label="正在载入节点内容" />
                <span className="skeleton-line skeleton-label" />
                <Skeleton lines={3} label="正在载入节点内容" />
              </div>
            ) : null}
            {shard.status === 'error' ? (
              <div className="notice notice-warn" role="alert">
                <Icon name="alert" size={16} />
                节点内容没能载入，可能是网络断了。请检查网络后刷新页面再试。
              </div>
            ) : null}
            {detail
              ? MAIN_FIELDS.map((k) => {
                  const v = text(detail[k]);
                  if (!v) return null;
                  if (k === 'perspective' && persp) {
                    return (
                      <Field key={k} label={label(k)}>
                        <a href={href(`perspective/${persp.num}`)}>
                          {persp.num} {persp.title}
                        </a>
                        {v.replace(/^\s*\d+\s*[^：:]*[：:]/, '：')}
                      </Field>
                    );
                  }
                  return (
                    <Field key={k} label={label(k)} lead={k === 'criteria'} tag={k === 'criteria' && isDraft(model, node) ? <DraftTag /> : undefined}>
                      {v}
                    </Field>
                  );
                })
              : null}
            {detail ? <OtherFields m={model} detail={detail} /> : null}
          </div>
          {isResist(model, node) ? (
            <div className="card resist-card">
              <ResistBlock node={node} />
            </div>
          ) : null}
        </div>
        <SideBar node={node} detail={detail} />
      </div>

      <LocalGraph node={node} />
      <PathTracer node={node} />
      <Related node={node} />
      <NodeVersionLine id={id} />
      <div className="comments-slot" data-slot="comments">
        <CommentSection target={nodeTarget(id)} groupsFor={id} />
      </div>
    </article>
  );
}

export function NodePage({ id }: { id: string }) {
  const { model } = useData();
  const i = model.indexOf.get(id);
  if (i === undefined) return <GoneNodePage id={id} />;
  return <NodeView node={i} key={i} />;
}

/** 门槛的节点页：这道门槛这一段（台阶、门槛、引出的事件）的一行汇总和入口。 */
function ThresholdSegmentLine({ node }: { node: number }) {
  const { model } = useData();
  const seg = useMemo(() => (model.bundle.nodes.type[node] === THRESHOLD_TYPE ? thresholdSegment(model, node) : null), [model, node]);
  return seg ? <SegmentLine seg={seg} label="这道门槛这一段" /> : null;
}
