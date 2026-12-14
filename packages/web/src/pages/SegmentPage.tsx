/**
 * 一段的页面（#/segment/T:N013、#/segment/L:ZA2:mid）：段卡片（小图、表态、存疑的原因）和这一段的评论。
 * 方便分享，也方便从评论列表点过来。数据变了、这一段已经不在了：说明一句，评论照常列出。
 */
import { useMemo } from 'react';
import { PageHead } from '../components/Common.tsx';
import { CommentSection } from '../components/Comments.tsx';
import { SegmentCard, segmentTarget } from '../components/Segment.tsx';
import { useData } from '../data/DataContext.tsx';
import { phaseNodes, segmentById, type Phase } from '../lib/segments.ts';
import { directionHref, href, nodeHref } from '../router.ts';

export function SegmentPage({ id }: { id: string }) {
  const { model } = useData();
  const seg = useMemo(() => segmentById(model, id), [model, id]);
  const crumbs = [['逐张看', href('cards')], ['一段', undefined]] as const;
  if (!seg) {
    // 时间线的这个阶段还有节点、只是不到两个：不再算一段（不是数据删掉了）。
    const g = /^L:([A-Za-z0-9_.-]{1,30}):(near|mid|far)$/.exec(id);
    const ti = g ? model.timelineByKey.get(g[1]!) : undefined;
    const left = g && ti !== undefined ? phaseNodes(model, ti, g[2] as Phase).length : 0;
    return (
      <div className="page">
        <PageHead
          crumbs={crumbs}
          icon="stairs"
          title={left ? `这个阶段（${id}）不再算作一段` : `这一段（${id}）现在不在了`}
          lead={
            left
              ? '方向时间线的这个阶段现在只有 1 个节点，对一个节点请直接在它的节点页上表态和评论。当初对这一段写的评论照常保留在下面，可以回复。'
              : '数据更新后，这道门槛或这条时间线的这个阶段已经没有节点了。当初对它写的评论照常保留在下面，可以回复。'
          }
        />
        <CommentSection target={{ kind: 'segment', ids: [id] }} title="对这一段的评论" hideReactions closed={<span className="cm-closed-note">不再收新的评论，只能回复已有的评论。</span>} />
      </div>
    );
  }
  const back =
    seg.kind === 'threshold' ? (
      <a href={nodeHref(model.bundle.nodes.id[seg.threshold]!)} data-full="">
        看这道门槛的节点页
      </a>
    ) : seg.direction ? (
      <a href={directionHref(seg.direction)}>看这个方向</a>
    ) : null;
  return (
    <div className="page page-segment">
      <PageHead crumbs={crumbs} icon="stairs" title="整体看这一段" lead={<>对这一小段图整体表个态：缺一步、顺序不对、年份整体偏早，都可以在这里说。{back ? <> {back}。</> : null}</>} />
      <SegmentCard seg={seg} showComments={false} />
      <CommentSection target={segmentTarget(seg)} title="对这一段的评论" hideReactions />
    </div>
  );
}
