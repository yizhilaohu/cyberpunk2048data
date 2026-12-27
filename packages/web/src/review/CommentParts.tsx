/**
 * 审核台里和评论有关的几块（只给登录的管理员看，评论者那边不变）：
 * - CardComments：卡片上碰到它的评论和原话；
 * - MissedComments：关联了、却没有一处改动碰到的评论（总览、铺开的那一页最上面）；
 * - VersionComments：版本页上「这个版本动过、还待处理的评论」，勾选以后回应（和发布草稿时同一套 respondTo）。
 */
import { useEffect, useMemo, useState } from 'react';
import type { ChangeList } from '@cyberpunk2048data/graph-core';
import { Icon } from '../components/Icon.tsx';
import { useToast } from '../components/Toast.tsx';
import { useComments } from '../comments/CommentsContext.tsx';
import { rowTarget, targetHref, targetLabel } from '../comments/target.ts';
import { displayName, type CommentRow } from '../comments/types.ts';
import { useData } from '../data/DataContext.tsx';
import { commentIdsIn, DEFAULT_REPLY, focusFor, LINK_TOKEN, RESPONSE_STATUSES, respondTo, type ResponseSetting } from '../lib/comment-loop.ts';
import { siteAddress } from '../pages/AgentPage.tsx';
import { changesOf, linkComments, type CommentLinks } from './comments.ts';
import type { PrReader } from './github.ts';
import { usePrReader } from './use-reader.ts';

const day = (iso: string) => (iso ? new Date(iso).toLocaleDateString('zh-CN') : '');

/** 一条评论：谁、什么时候、评论的是什么、现在的状态，和原话（外人写的，只当纯文字）。 */
function Quote({ c, chips }: { c: CommentRow; chips?: string[] }) {
  const { model } = useData();
  const t = rowTarget(c);
  return (
    <div className="rv-cm">
      <p className="rv-cm-head">
        <span className={`rv-chip${c.status === '待处理' ? ' is-warn' : ''}`}>{c.status}</span>
        {(chips ?? []).map((x) => (
          <span key={x} className="rv-chip is-line">
            {x}
          </span>
        ))}
        {c.hidden ? <span className="rv-chip">已隐藏</span> : null}
        <b>{displayName(c)}</b>
        <span className="muted">
          {day(c.createdAt)}
          {c.type ? ` · ${c.type}` : ''} · 说的是 <a href={targetHref(t)}>{targetLabel(model, t)}</a>
        </span>
      </p>
      <p className="rv-pre">{c.body}</p>
    </div>
  );
}

const SHOWN = 3;

export function CardComments({ cardKey, links, kind }: { cardKey: string; links: CommentLinks; kind: string }) {
  const [all, setAll] = useState(false);
  const rows = links.byCard.get(cardKey) ?? [];
  if (!rows.length) return null;
  const word = kind === 'draft' ? '这份草稿要回应的' : kind === 'pr' ? 'PR 说明里写着的' : '说明里写着的';
  return (
    <section className="rv-body rv-cms" aria-label="相关的评论">
      <div className="rv-sec">
        <h4>相关的评论（{rows.length} 条）</h4>
        {(all ? rows : rows.slice(0, SHOWN)).map((c) => (
          <Quote key={c.id} c={c} {...(links.linked.has(c.id) ? { chips: [word] } : {})} />
        ))}
        {!all && rows.length > SHOWN ? (
          <button type="button" className="linkish rv-more" onClick={() => setAll(true)}>
            再看 {rows.length - SHOWN} 条
          </button>
        ) : null}
      </div>
    </section>
  );
}

/** 关联了、却没有一处改动碰到的评论：可能漏改了，也可能改在了别的地方。 */
export function MissedComments({ links, kind }: { links: CommentLinks | null; kind: string }) {
  if (!links || (!links.missed.length && !links.unknown.length)) return null;
  const what = kind === 'draft' ? '这份草稿' : kind === 'pr' ? '这个 PR ' : '这次修改';
  return (
    <section className="rv-alert is-note" aria-label="没有改到的评论">
      {links.missed.length ? (
        <>
          <p>
            <Icon name="chat" size={16} /> {what}关联了下面 {links.missed.length} 条评论，却没有一处改动碰到它们说的对象：看看是漏改了，还是改在了别的地方。
          </p>
          {links.missed.map((c) => (
            <Quote key={c.id} c={c} />
          ))}
        </>
      ) : null}
      {links.unknown.length ? <p>另有 {links.unknown.length} 条关联的评论读不到（可能已经删掉，或者编号不对）：{links.unknown.map((x) => x.slice(0, 8)).join('、')}。</p> : null}
    </section>
  );
}

// ---------------------------------------------------------------- 版本页：回应还待处理的评论

/** 提交说明里提到的 PR 编号（合并提交的「Merge pull request #10」、压缩合并的「(#10)」）。 */
export function pullsIn(text: string): number[] {
  const out = new Set<number>();
  for (const m of text.matchAll(/(?:pull request #|\(#)(\d{1,7})\b/g)) out.add(Number(m[1]));
  return [...out].slice(0, 15);
}

export interface VersionRespond {
  commit: string;
  short: string;
  date: string;
  /** 提交说明（标题和正文）。 */
  message: string;
}

export function VersionComments({ v, list, rows, onDone, reader: given }: { v: VersionRespond; list: ChangeList; rows: readonly CommentRow[]; onDone(): void; reader?: PrReader }) {
  const { api } = useComments();
  const toast = useToast();
  const reader = usePrReader(given);
  // PR 说明里写着「评论：<编号>」的：预先勾上。先看提交说明本身，再去读它提到的 PR。
  const [fromPr, setFromPr] = useState<string[]>([]);
  useEffect(() => {
    const ns = pullsIn(v.message);
    if (!reader || !ns.length) return;
    let alive = true;
    void Promise.all(ns.map((n) => reader.pull(n).then((p) => commentIdsIn(p.body), () => []))).then((xs) => alive && setFromPr([...new Set(xs.flat())]));
    return () => {
      alive = false;
    };
  }, [reader, v.message]);
  const named = useMemo(() => new Set([...commentIdsIn(v.message), ...fromPr]), [v.message, fromPr]);
  const links = useMemo(() => linkComments(list, rows, [...named]), [list, rows, named]);
  const todo = useMemo(
    () =>
      rows
        .filter((c) => !c.parentId && !c.deleted && c.status === '待处理' && c.resolvedCommit !== v.commit && (links.cardsOf.has(c.id) || named.has(c.id)))
        .sort((a, b) => Number(named.has(b.id)) - Number(named.has(a.id)) || (a.createdAt < b.createdAt ? 1 : -1)),
    [rows, links, named, v.commit],
  );
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [setting, setSetting] = useState<Required<Pick<ResponseSetting, 'status' | 'text'>>>({ status: '已采纳', text: DEFAULT_REPLY });
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  if (!api || !todo.length) return null;
  const on = (id: string) => picked[id] ?? named.has(id);
  const chosen = todo.filter((c) => on(c.id));
  const run = async () => {
    setBusy(true);
    const changed = changesOf(list);
    const failed: Record<string, string> = {};
    let ok = 0;
    for (const c of chosen) {
      const existing = await api.list({ targetKey: c.targetKey, limit: 500 }).catch(() => [] as CommentRow[]);
      const r = await respondTo(api, c, { site: siteAddress(), commit: v.commit, setting: { ...setting, focus: focusFor(c, changed) }, existing, dataVersion: v.commit });
      if (r.ok) ok++;
      else failed[c.id] = r.error ?? '没能完成';
    }
    setErrors(failed);
    setBusy(false);
    const n = Object.keys(failed).length;
    toast(n ? `回应了 ${ok} 条，${n} 条没成功（原因写在下面，可以再点一次，做好的不会重复发）。` : `回应了 ${ok} 条评论。`, n ? 'warn' : undefined);
    if (ok) onDone();
  };
  return (
    <section className="card rv-respond" aria-label="这个版本动过、还待处理的评论">
      <h3>这个版本动过、还待处理的评论（{todo.length} 条）</h3>
      <p className="muted small">
        这一版动过它们说的对象，它们还没有回应。勾上这一版真的照着改了的，每条会改成下面选的状态，并以你的名义发一条带差异页链接的回复，请评论者确认。
        {named.size ? '提交说明或 PR 说明里写了「评论：编号」的已经先勾上。' : ''}
      </p>
      <ul className="plain rv-respond-list">
        {todo.map((c) => (
          <li key={c.id}>
            <input type="checkbox" checked={on(c.id)} disabled={busy} aria-label={`回应「${c.body.slice(0, 30)}」`} onChange={(e) => setPicked({ ...picked, [c.id]: e.target.checked })} />
            <div>
              <Quote c={c} chips={[...(named.has(c.id) ? ['说明里写着'] : []), ...(links.cardsOf.has(c.id) ? [] : ['这一版没有改到它说的对象']), ...(Date.parse(c.createdAt) > Date.parse(v.date) ? ['写在这一版以后'] : [])]} />
              {links.cardsOf.has(c.id) ? <p className="muted small">碰到它的改动：{links.cardsOf.get(c.id)!.slice(0, 6).join('、')}{links.cardsOf.get(c.id)!.length > 6 ? ` 等 ${links.cardsOf.get(c.id)!.length} 处` : ''}</p> : null}
              {errors[c.id] ? <p className="cm-error">{errors[c.id]}</p> : null}
            </div>
          </li>
        ))}
      </ul>
      <div className="rv-respond-form">
        <label className="cm-filter">
          <span>改成</span>
          <select className="input input-sm" value={setting.status} disabled={busy} onChange={(e) => setSetting({ ...setting, status: e.target.value as (typeof RESPONSE_STATUSES)[number] })}>
            {RESPONSE_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <label className="cm-field">
          <span className="small">
            回复文字（<span className="mono">{LINK_TOKEN}</span> 换成差异页链接）
          </span>
          <textarea className="input" rows={3} maxLength={1500} value={setting.text} disabled={busy} onChange={(e) => setSetting({ ...setting, text: e.target.value })} />
        </label>
        <button type="button" className="btn btn-primary" disabled={busy || !chosen.length} onClick={() => void run()}>
          {busy ? '正在回应…' : `回应勾选的 ${chosen.length} 条`}
        </button>
      </div>
    </section>
  );
}

