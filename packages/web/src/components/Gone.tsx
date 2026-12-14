/**
 * 已经不在数据里的对象：并入别的节点的、删掉的。评论还在，要能看到、知道它去了哪里。
 * - GoneLine：评论列表里「评论的是……」那一行（并入的链接到现在的节点）。
 * - GoneNodePage / GoneEndingPage：打开旧节点、旧终局的网址时的页面（说明去向，评论照常列出、照常能回复）。
 * - GoneVotes：不在了的对象原来的表态（只读，不能再投）。
 */
import type { ReactNode } from 'react';
import { useComments } from '../comments/CommentsContext.tsx';
import { targetKey, type Target } from '../comments/types.ts';
import { CommentSection, nodeTarget } from './Comments.tsx';
import { NotFound, PageHead } from './Common.tsx';
import { useData, useHistory } from '../data/DataContext.tsx';
import { href, nodeHref } from '../router.ts';

/** 对象不在数据里、又有墓碑记录时，写明去向；否则显示 fallback。 */
export function GoneLine({ target, fallback }: { target: Target; fallback: ReactNode }) {
  const { model } = useData();
  const h = useHistory();
  const id = target.ids[0] ?? '';
  if (target.kind !== 'node' && target.kind !== 'edge' && target.kind !== 'ending') return <>{fallback}</>;
  const st = h?.stateOf(target.kind, id);
  if (!st || st.state === 'alive' || st.state === 'unknown') return <>{fallback}</>;
  const name = st.tomb.name || id;
  const self = target.kind === 'node' ? (
    <a href={nodeHref(id)} data-full="" className="cm-target-link">
      {name}
    </a>
  ) : (
    <span className="cm-target-link">{name}</span>
  );
  if (st.state === 'merged') {
    const fin = h!.finalTarget(st.into) ?? st.into;
    const i = model.indexOf.get(fin);
    return (
      <span className="cm-gone">
        {self}
        <span className="cm-gone-what">
          {id} 已并入{' '}
          <a href={nodeHref(fin)}>
            {fin}
            {i === undefined ? '' : `《${model.bundle.nodes.name[i]}》`}
          </a>
        </span>
      </span>
    );
  }
  return (
    <span className="cm-gone">
      {self}
      <span className="cm-gone-what is-deleted">
        {id} 已删除（{st.tomb.why || '没有记下原因'}）
      </span>
    </span>
  );
}

/** 不在了的对象原来的表态：只显示，不能再投（对象已经没有了）。没有人表过态时不显示。 */
export function GoneVotes({ target }: { target: Target }) {
  const { status, stats, statsState } = useComments();
  const s = stats.get(targetKey(target));
  if (status === 'off' || statsState !== 'ready' || !s || !(s.agree || s.doubt)) return null;
  return (
    <p className="cm-merged-votes gone-votes">
      原来的表态（已不能再投）：合理 <span className="num">{s.agree}</span> · 存疑 <span className="num">{s.doubt}</span>
    </p>
  );
}

/** 打开一个已经不在数据里的节点：说明去向，评论照常列出。没有墓碑记录时就是「没有找到」。 */
export function GoneNodePage({ id }: { id: string }) {
  const { model } = useData();
  const h = useHistory();
  if (!h)
    return (
      <div className="page">
        <PageHead crumbs={[['概览', href('')], [id, undefined]]} title={id} lead="正在查这个编号去了哪里……" />
      </div>
    );
  const st = h.stateOf('node', id);
  if (st.state !== 'merged' && st.state !== 'deleted') return <NotFound what={`节点 ${id}`} />;
  const fin = st.state === 'merged' ? (h.finalTarget(st.into) ?? st.into) : '';
  const fi = fin ? model.indexOf.get(fin) : undefined;
  return (
    <div className="page">
      <PageHead
        crumbs={[['概览', href('')], [id, undefined]]}
        icon="alert"
        title={st.tomb.name || id}
        lead={
          st.state === 'merged' ? (
            <>
              {id} 已并入{' '}
              <a href={nodeHref(fin)} data-full="">
                {fin}
                {fi === undefined ? '' : `《${model.bundle.nodes.name[fi]}》`}
              </a>
              。下面是当初对 {id} 写的评论；并入后的节点页上也会列出它们。
            </>
          ) : (
            <>{id} 已删除。下面是当初对它写的评论，照常保留。</>
          )
        }
      />
      {st.tomb.why ? (
        <p className="card gone-why">
          <strong>{st.state === 'merged' ? '为什么并入' : '为什么删除'}：</strong>
          {st.tomb.why}
        </p>
      ) : null}
      <GoneVotes target={nodeTarget(id)} />
      <CommentSection
        target={nodeTarget(id)}
        title={`对 ${id} 的评论`}
        hideReactions
        closed={
          st.state === 'merged' ? (
            <span className="cm-closed-note">
              这个节点已并入{' '}
              <a href={nodeHref(fin)} data-full="">
                {fin}
              </a>
              ，新的意见请写到那里。
            </span>
          ) : (
            <span className="cm-closed-note">这个节点已删除，只能回复已有的评论。</span>
          )
        }
      />
    </div>
  );
}

/** 打开一个已经不在数据里的终局：写明已删除和原因，评论照常列出。 */
export function GoneEndingPage({ id }: { id: string }) {
  const h = useHistory();
  const target: Target = { kind: 'ending', ids: [id] };
  if (!h)
    return (
      <div className="page">
        <PageHead crumbs={[['终局', href('endings')], [id, undefined]]} title={id} lead="正在查这个编号去了哪里……" />
      </div>
    );
  const st = h.stateOf('ending', id);
  if (st.state !== 'deleted' && st.state !== 'merged') return <NotFound what={`终局 ${id}`} />;
  return (
    <div className="page">
      <PageHead crumbs={[['终局', href('endings')], [id, undefined]]} icon="alert" title={st.tomb.name || id} lead={<>{id} 已删除。下面是当初对它写的评论，照常保留。</>} />
      {st.tomb.why ? (
        <p className="card gone-why">
          <strong>为什么删除：</strong>
          {st.tomb.why}
        </p>
      ) : null}
      <GoneVotes target={target} />
      <CommentSection target={target} title={`对 ${id} 的评论`} hideReactions closed={<span className="cm-closed-note">这个终局已删除，只能回复已有的评论。</span>} />
    </div>
  );
}
