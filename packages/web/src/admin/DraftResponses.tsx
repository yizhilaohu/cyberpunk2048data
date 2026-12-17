/**
 * 改图草稿里「回应评论」的两块：
 * - LinkedComments：草稿关联的评论（摘要、作者、对象、现在的状态）；每条可改发布后的状态（已采纳 / 已解决）、改回复文字、这次不回应。
 *   设置存在草稿里（接入点的 admin/draft/responses、admin/draft/responds），发布时接入点再补上差异页标出的编号。
 * - ResponsesPanel：发布后以管理员在网站上的登录身份回应每条评论（发一条带差异页链接的回复、改状态、记下回应），走行级权限；
 *   哪条没成功列出来，可以一键补做——刷新页面以后也能补（从最近发布的草稿里找出还没记下这次回应的评论）。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useToast } from '../components/Toast.tsx';
import { useComments } from '../comments/CommentsContext.tsx';
import { rowTarget, targetLabel } from '../comments/target.ts';
import { CommentsError, displayName, type CommentRow, type CommentsApi } from '../comments/types.ts';
import { useData } from '../data/DataContext.tsx';
import { DEFAULT_REPLY, jobsFromHistory, LINK_TOKEN, RESPONSE_STATUSES, runJob, unresponded, type JobOutcome, type ResponseJob, type ResponseSetting } from '../lib/comment-loop.ts';
import type { DraftMeta } from '../lib/graph-edit.ts';
import { siteAddress } from '../pages/AgentPage.tsx';
import { href } from '../router.ts';
import { AdminError, type AdminClient, type DraftListItem } from './client.ts';

export type { ResponseJob } from '../lib/comment-loop.ts';

const errText = (e: unknown) => (e instanceof AdminError || e instanceof CommentsError ? e.message : '没能完成，请稍后再试。');
const excerpt = (s: string, n = 120) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** 读几条评论（读不到就是空的，页面上写明）。 */
function useRows(api: CommentsApi | null, ids: readonly string[]) {
  const key = ids.join(',');
  const [rows, setRows] = useState<CommentRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    if (!api || !key) {
      setRows([]);
      return;
    }
    api
      .getMany(key.split(','))
      .then((r) => alive && (setRows(r), setError(null)))
      .catch((e: unknown) => alive && (setRows([]), setError(errText(e))));
    return () => {
      alive = false;
    };
  }, [api, key]);
  return { rows, error };
}

type Edit = { status: (typeof RESPONSE_STATUSES)[number]; text: string };
const editOf = (s: ResponseSetting | undefined): Edit => ({ status: s?.status ?? '已采纳', text: s?.text ?? DEFAULT_REPLY });

/** 草稿关联的评论和每条的回应设置。dirty 变了告诉草稿面板（设置没保存时不让发布）。 */
export function LinkedComments({ client, draft, onSaved, onDirty }: { client: AdminClient; draft: DraftMeta; onSaved(): Promise<void> | void; onDirty(dirty: boolean): void }) {
  const { api } = useComments();
  const { model } = useData();
  const toast = useToast();
  const { rows, error } = useRows(api, draft.responds_to);
  const saved = useMemo(() => Object.fromEntries(draft.responds_to.map((id) => [id, editOf(draft.responses?.[id])])), [draft]);
  const [edits, setEdits] = useState<Record<string, Edit>>(saved);
  const [busy, setBusy] = useState(false);
  useEffect(() => setEdits(saved), [saved]);
  const dirty = draft.responds_to.some((id) => edits[id] && (edits[id]!.status !== saved[id]!.status || edits[id]!.text !== saved[id]!.text));
  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  if (!draft.responds_to.length) return null;
  const byId = new Map((rows ?? []).map((r) => [r.id, r]));

  const save = async () => {
    setBusy(true);
    try {
      await client.setResponses(draft.rev, Object.fromEntries(Object.entries(edits).map(([id, e]) => [id, { status: e.status, text: e.text }])));
      toast('回应设置已保存。');
      await onSaved();
    } catch (e) {
      toast(errText(e), 'warn');
    } finally {
      setBusy(false);
    }
  };
  const drop = async (id: string) => {
    if (!confirm('这次发布不回应这条评论？（只从这份草稿里去掉，评论本身不动。）')) return;
    setBusy(true);
    try {
      await client.setRespondsTo(draft.rev, draft.responds_to.filter((x) => x !== id));
      toast('这条评论这次不回应了。');
      await onSaved();
    } catch (e) {
      toast(errText(e), 'warn');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card draft-linked" aria-label="关联的评论">
      <h3>发布后回应这些评论（{draft.responds_to.length} 条）</h3>
      <p className="muted small">
        发布成功后，每条评论会改成下面选的状态，并以你的名义发一条回复，附上这次改动的差异页链接（回复文字里的 <span className="mono">{LINK_TOKEN}</span> 换成链接；删掉了就把链接接在最后）。评论者可以点「确认，没问题」或「还有问题」。
      </p>
      {error ? <p className="cm-error">{error}</p> : null}
      {rows === null ? <p className="muted small">正在读取评论…</p> : null}
      <ul className="plain draft-linked-list">
        {draft.responds_to.map((id) => {
          const c = byId.get(id);
          const e = edits[id] ?? editOf(undefined);
          const set = (patch: Partial<Edit>) => setEdits((x) => ({ ...x, [id]: { ...e, ...patch } }));
          return (
            <li key={id} className="draft-linked-item">
              {c ? (
                <p className="draft-linked-head">
                  <strong>{displayName(c)}</strong>
                  <span className="muted small"> 评论了 {targetLabel(model, rowTarget(c))} · 现在「{c.status}」{c.deleted ? ' · 已删除' : ''}</span>
                  <span className="draft-linked-body">「{excerpt(c.body)}」</span>
                </p>
              ) : rows ? (
                <p className="muted small">读不到这条评论（{id.slice(0, 8)}，可能已被删除）：发布时会跳过。</p>
              ) : null}
              <div className="draft-linked-form">
                <label className="cm-filter">
                  <span>发布后改成</span>
                  <select className="input input-sm" value={e.status} onChange={(ev) => set({ status: ev.target.value as Edit['status'] })} disabled={busy}>
                    {RESPONSE_STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </label>
                <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={() => void drop(id)}>
                  这次不回应
                </button>
              </div>
              <label className="cm-field">
                <span className="small">回复文字</span>
                <textarea className="input" rows={3} maxLength={1500} value={e.text} onChange={(ev) => set({ text: ev.target.value })} disabled={busy} />
              </label>
            </li>
          );
        })}
      </ul>
      {dirty ? (
        <div className="draft-linked-save">
          <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => void save()}>
            {busy ? '正在保存…' : '保存回应设置'}
          </button>
          <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={() => setEdits(saved)}>
            还原
          </button>
          <span className="muted small">保存以后才能发布。</span>
        </div>
      ) : null}
    </section>
  );
}

/**
 * 发布以后的回应：just 是刚发布的那份（发布后马上做）；history 里的已发布草稿用来补做。
 * 每份草稿列出还没回应上的评论和上次的错误，一键补做。
 */
export function ResponsesPanel({ just, history, onDone }: { just: ResponseJob | null; history: readonly DraftListItem[] | null; onDone?(): void }) {
  const { api } = useComments();
  const toast = useToast();
  const [outcomes, setOutcomes] = useState<Record<number, JobOutcome>>({});
  const [pending, setPending] = useState<Record<number, CommentRow[]>>({});
  const [busy, setBusy] = useState<number | null>(null);
  const jobs = useMemo(() => {
    const m = new Map<number, ResponseJob>();
    for (const j of jobsFromHistory(history ?? [])) m.set(j.draftId, just && j.draftId !== just.draftId && !(j.newer ?? []).includes(just.commit) ? { ...j, newer: [just.commit, ...(j.newer ?? [])] } : j);
    // 刚发布的那份最新：之后没有别的。
    if (just) m.set(just.draftId, { ...just, newer: [] });
    return [...m.values()];
  }, [just, history]);

  // 找出还没回应上的评论（静默：读不到就不显示）。
  const scan = useCallback(async () => {
    if (!api) return;
    const next: Record<number, CommentRow[]> = {};
    for (const j of jobs) {
      try {
        next[j.draftId] = unresponded(await api.getMany(j.respondsTo), j.respondsTo, j.commit, j.newer);
      } catch {
        // 评论服务连不上：不打扰
      }
    }
    setPending(next);
  }, [api, jobs]);

  const run = useCallback(
    async (job: ResponseJob, quiet = false) => {
      if (!api) return;
      setBusy(job.draftId);
      try {
        const out = await runJob(api, job, siteAddress());
        setOutcomes((x) => ({ ...x, [job.draftId]: out }));
        const failed = out.results.filter((r) => !r.ok).length;
        const done = out.results.length - failed;
        if (failed) toast(`有 ${failed} 条评论没能回应上，可以在下面补做。`, 'warn');
        else if (done || !quiet) toast(done ? `回应了 ${done} 条评论。` : '这份草稿的评论都已经回应过了。');
      } catch (e) {
        toast(`没能回应评论：${errText(e)}（发布本身已经成功，可以在下面补做。）`, 'warn');
      } finally {
        setBusy(null);
        await scan();
        onDone?.();
      }
    },
    [api, toast, scan, onDone],
  );

  // 刚发布的那份：马上回应一次。
  const justId = just ? `${just.draftId}:${just.commit}` : '';
  useEffect(() => {
    if (just) void run(just, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [justId]);
  useEffect(() => {
    if (!just) void scan();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobs]);

  const open = jobs.filter((j) => (pending[j.draftId]?.length ?? 0) > 0 || outcomes[j.draftId]?.results.some((r) => !r.ok));
  if (!open.length) return null;
  return (
    <section className="card draft-responses" role="status" aria-label="评论回应">
      <h3>评论回应还没做完</h3>
      <p className="muted small">图已经发布到 main（不会回滚）；下面这些评论还没改状态或没发回复。原因排除后点「补做」，已经做好的不会重复发。</p>
      <ul className="plain">
        {open.map((j) => {
          const errs = new Map((outcomes[j.draftId]?.results ?? []).filter((r) => !r.ok).map((r) => [r.id, r.error ?? '']));
          const rows = pending[j.draftId] ?? [];
          const ids = [...new Set([...rows.map((r) => r.id), ...errs.keys()])];
          const byId = new Map(rows.map((r) => [r.id, r]));
          return (
            <li key={j.draftId} className="draft-responses-job">
              <p>
                草稿 #{j.draftId}（提交 <a href={href(`version/${j.commit}`)} className="mono">{j.commit.slice(0, 7)}</a>）：{ids.length} 条评论没回应上
              </p>
              <ul className="small">
                {ids.map((id) => (
                  <li key={id}>
                    {byId.get(id) ? `「${excerpt(byId.get(id)!.body, 40)}」` : id.slice(0, 8)}
                    {errs.get(id) ? <span className="cm-error"> · {errs.get(id)}</span> : null}
                  </li>
                ))}
              </ul>
              <button type="button" className="btn btn-sm btn-primary" disabled={busy !== null} onClick={() => void run(j)}>
                {busy === j.draftId ? '正在回应…' : '补做'}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
