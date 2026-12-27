/**
 * 管理页里改图的两块（管理员用 Supabase 账号登录后才看得到）：
 * - 「改图草稿」：审阅进行中的草稿——每一步、按新加/删除/修改上色的局部图、审核台（review/，一处改动一张卡，逐条标）、校验、说明、回应的评论；
 *   撤掉一步、丢弃、发布（发布由接入点用服务器端的 GitHub 令牌写成 main 上的一个提交）。草稿由管理员的 AI 助手经管理员钥匙去改，
 *   这里不做手动改字段。
 * - 「管理员钥匙」：生成（再输一次密码，另登录一份独立的会话）、只显示一次、看最后使用时间、作废。
 * 两块都调接入点的管理地址；网站没配置接入点时说明一句，不出现点不动的按钮。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { RemoveTarget } from '@cyberpunk2048data/graph-core';
import { Icon } from '../components/Icon.tsx';
import { useToast } from '../components/Toast.tsx';
import { Empty } from '../components/ui.tsx';
import { useComments } from '../comments/CommentsContext.tsx';
import { agentPrompt } from '../lib/agent-remote.ts';
import type { DraftReview } from '../lib/graph-edit.ts';
import { reviewChangeGraph } from '../lib/change-graph.ts';
import { ChangeGraph } from '../components/ChangeGraph.tsx';
import { parseSiteFile, SITE_FILE } from '../lib/site.ts';
import { steady } from '../lib/steady.ts';
import { CopyBlock, siteAddress } from '../pages/AgentPage.tsx';
import type { DeskExtras } from '../review/CardView.tsx';
import type { DeskStatus } from '../review/Host.tsx';
import type { LightInput } from '../review/light.ts';
import { ReviewDeskLazy } from '../review/lazy.tsx';
import { LinkedComments, ResponsesPanel, type ResponseJob } from './DraftResponses.tsx';
import { AdminError, createAdminClient, type AdminClient, type AdminKeyRow, type DraftListItem, type ReviewReply } from './client.ts';

/** 接入点的网址（从网站的公开配置读）。skip 为真时不读（调用方已经有了要用的东西）。 */
export function useAgentEndpoint(skip = false): { endpoint: string; loading: boolean } {
  const [info, setInfo] = useState<string | null>(skip ? '' : null);
  useEffect(() => {
    if (skip) return;
    let alive = true;
    steady(`${siteAddress()}${SITE_FILE}`, { cache: 'no-cache' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: unknown) => alive && setInfo(parseSiteFile(j).agent?.url ?? ''))
      .catch(() => alive && setInfo(''));
    return () => {
      alive = false;
    };
  }, [skip]);
  return { endpoint: info ?? '', loading: info === null };
}

/** 管理页用的接入点客户端：网站配了接入点、评论服务能给登录令牌时才有。 */
export function useAdminClient(given?: AdminClient | null): { client: AdminClient | null; endpoint: string; loading: boolean } {
  const { api } = useComments();
  const { endpoint, loading } = useAgentEndpoint();
  const client = useMemo(() => (given !== undefined ? given : endpoint && api && !api.demo ? createAdminClient({ endpoint, token: () => api.accessToken() }) : null), [given, endpoint, api]);
  return { client, endpoint, loading: given !== undefined ? false : loading };
}

const NO_ENDPOINT = '网站还没配置远程接入点（构建时没设 SUPABASE_PROJECT_REF），改图草稿和管理员钥匙暂时用不了。';
const DEMO = '演示模式没有接入点：改图草稿和管理员钥匙要在正式的网站上用。';

function Unavailable() {
  const { api } = useComments();
  return <Empty icon="info" title={api?.demo ? DEMO : NO_ENDPOINT} />;
}

const errText = (e: unknown) => (e instanceof AdminError ? e.message : '没能完成，请稍后再试。');
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('zh-CN', { hour12: false }) : '');

// ---------------------------------------------------------------- 管理员钥匙

export function AdminKeysPanel({ client, endpoint }: { client: AdminClient | null; endpoint: string }) {
  const { api, session } = useComments();
  const toast = useToast();
  const [rows, setRows] = useState<AdminKeyRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [label, setLabel] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!client) return;
    try {
      setRows(await client.keys());
      setError(null);
    } catch (e) {
      setError(errText(e));
    }
  }, [client]);
  useEffect(() => void load(), [load]);

  if (!client) return <Unavailable />;

  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (!api?.separateSession || !session?.email) return;
    setBusy(true);
    setError(null);
    try {
      const dump = await api.separateSession(session.email, password);
      const key = await client.createKey(label.trim(), dump);
      setFresh(key);
      setPassword('');
      setLabel('');
      await load();
    } catch (err) {
      setError(err instanceof AdminError ? err.message : err instanceof Error && err.message ? err.message : '没能生成，请稍后再试。');
    } finally {
      setBusy(false);
    }
  };
  const revoke = async (r: AdminKeyRow) => {
    if (!confirm(`作废「${r.label || `钥匙 #${r.id}`}」？作废后用它接入的助手立刻失去管理员的工具，不能恢复。`)) return;
    try {
      await client.revokeKey(r.id);
      toast('已作废。');
      await load();
    } catch (e) {
      toast(errText(e), 'warn');
    }
  };

  return (
    <div className="admin-keys">
      <section className="card admin-keys-new">
        <h2>生成管理员钥匙</h2>
        <p className="muted small">
          把钥匙交给你自己的 AI 助手，它就能在草稿里改图（改完到「改图草稿」里审阅、发布），写的评论算你本人写的。钥匙在这个浏览器里生成，只显示这一次；接入点只存它的散列。
          为了给钥匙一份独立的登录（和这里的登录互不影响），请再输一次密码。
        </p>
        <form className="admin-keys-form" onSubmit={(e) => void create(e)}>
          <label className="cm-field">
            <span>名字（可不填，例如「笔记本上的 Claude」）</span>
            <input className="input" value={label} maxLength={40} onChange={(e) => setLabel(e.target.value)} />
          </label>
          <label className="cm-field">
            <span>密码</span>
            <input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          </label>
          <button type="submit" className="btn btn-primary" disabled={busy || !password}>
            {busy ? '正在生成…' : '生成'}
          </button>
        </form>
        {error ? (
          <p className="cm-error" role="alert">
            {error}
          </p>
        ) : null}
        {fresh ? (
          <div className="admin-keys-fresh" role="status">
            <p className="agent-warn">
              <Icon name="info" size={14} /> 这把钥匙只显示这一次，关掉就看不到了。它等于你的管理员身份：不要发给别人、不要贴进评论。
            </p>
            <CopyBlock label="管理员钥匙" text={fresh} />
            <CopyBlock label="发给你的 AI 助手的一句话" text={agentPrompt({ endpoint, key: fresh })} hint="助手会读接入说明，替你把连接器配好（改配置前先问你）。" />
            <button type="button" className="btn btn-sm" onClick={() => setFresh(null)}>
              我已经存好了
            </button>
          </div>
        ) : null}
      </section>
      <section className="card">
        <h2>我的管理员钥匙</h2>
        {rows === null ? (
          <p className="muted">正在读取…</p>
        ) : rows.length === 0 ? (
          <p className="muted">还没有。</p>
        ) : (
          <table className="admin-table">
            <thead>
              <tr>
                <th>名字</th>
                <th>生成于</th>
                <th>最后使用</th>
                <th>状态</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className={r.revoked_at ? 'is-revoked' : undefined}>
                  <td>{r.label || `钥匙 #${r.id}`}</td>
                  <td>{when(r.created_at)}</td>
                  <td>{r.last_used_at ? when(r.last_used_at) : '没用过'}</td>
                  <td>{r.revoked_at ? `已作废（${when(r.revoked_at)}）` : '有效'}</td>
                  <td>
                    {r.revoked_at ? null : (
                      <button type="button" className="btn btn-sm btn-ghost" onClick={() => void revoke(r)}>
                        作废
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- 草稿

/** 草稿的局部图：和版本差异页同一个部件（components/ChangeGraph.tsx）。 */
function DraftGraph({ review }: { review: DraftReview }) {
  const graph = useMemo(() => reviewChangeGraph(review), [review]);
  return <ChangeGraph graph={graph} />;
}

/** 老接入点没给修改清单时：由按记录的改前改后拼一份轻量的（拼的工作在审核台那块代码里做）。 */
export function draftLight(r: DraftReview): LightInput | null {
  if (!r.draft) return null;
  const d = r.draft;
  return {
    records: [...r.nodes.map((x) => ({ ...x, kind: 'node' as const })), ...r.edges.map((x) => ({ ...x, kind: 'edge' as const })), ...r.endings.map((x) => ({ ...x, kind: 'ending' as const }))],
    tombstones: r.tombstones,
    context: r.graph.context,
    names: Object.fromEntries(r.graph.nodes.map((n) => [n.id, n.name])),
    ends: Object.fromEntries(r.graph.edges.map((e) => [e.id, [e.from, e.relation, e.to] as [string, string, string]])),
    source: {
      kind: 'draft',
      ref: String(d.id),
      title: d.note ? d.note.split('\n')[0]!.slice(0, 200) : `改图草稿 #${d.id}`,
      ...(d.note ? { note: d.note } : {}),
      before: { label: r.snapshot ? `底图 ${r.snapshot.slice(0, 7)}` : '底图', ...(r.snapshot ? { commit: r.snapshot } : {}) },
      after: { label: `草稿 #${d.id} 第 ${d.rev} 版` },
    },
  };
}

/** 发布前要再确认的话：标着有问题的逐条列出来。 */
export function problemsText(s: DeskStatus): string {
  const line = (p: DeskStatus['problems'][number]) => `· ${p.id}「${p.title.slice(0, 40)}」${p.by ? `（${p.by}标的）` : ''}${p.note ? `：${p.note.slice(0, 80)}` : ''}`;
  const more = s.problems.length > 10 ? `\n……还有 ${s.problems.length - 10} 处` : '';
  return `这份草稿里有 ${s.problems.length} 处标着「有问题」：\n${s.problems.slice(0, 10).map(line).join('\n')}${more}\n\n可以先在卡片上点「从草稿里拿掉这一处」。还是要照这样发布吗？`;
}

/** 草稿的审核台：接入点给的修改清单，老接入点没有就拼一份。 */
function DraftDesk({ review, onStatus, remove }: { review: ReviewReply; onStatus(s: DeskStatus): void; remove: DeskExtras['remove'] }) {
  const light = useMemo(() => draftLight(review), [review]);
  return (
    <section className="draft-desk" aria-label="逐条审改动">
      <ReviewDeskLazy raw={review.changes ?? undefined} light={light} linked={review.draft?.responds_to} onStatus={onStatus} remove={remove} />
    </section>
  );
}

export function DraftPanel({ client }: { client: AdminClient | null }) {
  const toast = useToast();
  const [r, setR] = useState<ReviewReply | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [problems, setProblems] = useState<{ title: string; messages: string[] } | null>(null);
  const [history, setHistory] = useState<DraftListItem[] | null>(null);
  const [dirty, setDirty] = useState(false);
  const [just, setJust] = useState<ResponseJob | null>(null);
  // 审核台上标了什么（发布前核对）：标记一变就更新，不用重画这一页。
  const desk = useRef<DeskStatus | null>(null);
  const onStatus = useCallback((s: DeskStatus) => void (desk.current = s), []);

  const load = useCallback(async () => {
    if (!client) return;
    try {
      const [rev, list] = await Promise.all([client.review(), client.drafts().catch(() => null)]);
      setR(rev);
      setHistory(list);
      setError(null);
    } catch (e) {
      setError(errText(e));
    }
  }, [client]);
  useEffect(() => void load(), [load]);
  const rev = r?.draft?.rev;
  const removeOne = useCallback(
    async (targets: RemoveTarget[], what: string) => {
      if (!client || rev === undefined) return;
      if (!confirm(`从草稿里拿掉 ${what}？别的改动留着。`)) return;
      setBusy('remove');
      setProblems(null);
      try {
        await client.removeChange(rev, targets);
        toast('拿掉了，剩下的已经重新算过。');
      } catch (e) {
        if (e instanceof AdminError && e.messages.length) {
          setProblems({ title: e.message, messages: e.messages });
          toast('没有拿掉：有别的步骤和它连着，写在这一页上面。', 'warn');
        } else toast(errText(e), 'warn');
      } finally {
        setBusy(null);
        await load();
      }
    },
    [client, rev, toast, load],
  );
  const remove = useMemo(() => ({ busy: busy !== null, run: (t: RemoveTarget[], what: string) => void removeOne(t, what) }), [busy, removeOne]);

  if (!client) return <Unavailable />;
  if (error && !r) {
    return (
      <div className="card">
        <p className="cm-error" role="alert">
          {error}
        </p>
        <button type="button" className="btn btn-sm" onClick={() => void load()}>
          重试
        </button>
      </div>
    );
  }
  if (!r) return <p className="muted">正在读取草稿…</p>;

  const act = async (what: string, fn: () => Promise<unknown>, done: string) => {
    setBusy(what);
    setProblems(null);
    try {
      await fn();
      toast(done);
    } catch (e) {
      if (e instanceof AdminError && e.messages.length) setProblems({ title: e.message, messages: e.messages });
      else toast(errText(e), 'warn');
    } finally {
      setBusy(null);
      await load();
    }
  };
  const d = r.draft;
  const publish = async () => {
    if (!d) return;
    const s = desk.current;
    if (s?.syncing) return toast('正在读审核标记，读完再点一次发布。', 'warn');
    if (s?.problems.length && !confirm(problemsText(s))) return;
    // 没看完只提醒、不拦；全铺在一页上的小草稿不为没标记提醒。
    const left = s && !s.compact && s.hintedLeft ? `\n\n还有 ${s.hintedLeft} 张带提示的卡没标。` : '';
    if (!confirm(`发布到 main？会生成一个提交：${r.summary.nodes.added + r.summary.nodes.removed + r.summary.nodes.modified} 个节点、${r.summary.edges.added + r.summary.edges.removed + r.summary.edges.modified} 条线有改动。网站随后自动重新发布。${left}`)) return;
    setBusy('publish');
    setProblems(null);
    try {
      const out = await client.publish(d.rev);
      toast(out.message);
      // 发布成功：接着以管理员的登录身份回应关联的评论（见 ResponsesPanel）。
      if (out.responds_to?.length) setJust({ draftId: out.draft_id ?? d.id, commit: out.commit, respondsTo: out.responds_to, responses: out.responses ?? {} });
    } catch (e) {
      if (e instanceof AdminError && e.messages.length) setProblems({ title: e.message, messages: e.messages });
      else toast(errText(e), 'warn');
    } finally {
      setBusy(null);
      await load();
    }
  };

  return (
    <div className="draft-panel">
      <ResponsesPanel just={just} history={history} onDone={() => void load()} />
      {!d ? (
        <Empty icon="info" title="没有进行中的草稿">
          草稿由你的 AI 助手经管理员钥匙去改（「管理员钥匙」里生成），改完回到这里审阅、发布。也可以在「更新记录」里撤销某个版本，生成一份反向的草稿。
        </Empty>
      ) : (
        <>
          <section className="card draft-head">
            <div className="draft-head-row">
              <h2>草稿 #{d.id}</h2>
              <span className="muted small">
                {r.ops.length} 步 · 更新于 {when(d.updated_at)} · 开始时的数据版本 <span className="mono">{d.base_commit ? d.base_commit.slice(0, 7) : '本地'}</span>
              </span>
            </div>
            <p className="draft-counts">
              节点：新加 {r.summary.nodes.added}，删除 {r.summary.nodes.removed}，修改 {r.summary.nodes.modified} · 连线：新加 {r.summary.edges.added}，删除 {r.summary.edges.removed}，修改 {r.summary.edges.modified}
              {r.summary.endings.added + r.summary.endings.removed + r.summary.endings.modified ? ` · 终局改动 ${r.summary.endings.added + r.summary.endings.removed + r.summary.endings.modified}` : ''} · 追加墓碑 {r.summary.tombstones}
            </p>
            {d.note ? <p className="draft-note">说明：{d.note}</p> : <p className="muted small">还没写说明（让助手用 draft_set_note 写；发布时放在提交说明里）。</p>}
            <div className="draft-actions">
              <button type="button" className="btn btn-primary" disabled={!r.publishable || !r.publish.configured || !!busy || dirty} title={dirty ? '回应评论的设置还没保存' : undefined} onClick={() => void publish()}>
                {busy === 'publish' ? '正在发布…' : '发布'}
              </button>
              <button type="button" className="btn btn-sm" disabled={!r.ops.length || !!busy} onClick={() => void act('undo', () => client.undo(d.rev), '撤掉了最后一步。')}>
                撤掉最后一步
              </button>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                disabled={!!busy}
                onClick={() => {
                  if (confirm('丢弃整份草稿？全部步骤都不要了（留档，但不能再改）。')) void act('discard', () => client.discard(d.rev), '草稿已丢弃。');
                }}
              >
                丢弃草稿
              </button>
              <button type="button" className="btn btn-sm btn-ghost" disabled={!!busy} onClick={() => void load()}>
                刷新
              </button>
            </div>
            {!r.publish.configured ? <p className="agent-warn">{r.publish.message}</p> : null}
            {r.blockers.length && r.publish.configured ? (
              <ul className="draft-blockers">
                {r.blockers.map((b) => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
            ) : null}
            {problems ? (
              <div className="draft-problems" role="alert">
                <p>{problems.title}</p>
                <ul>
                  {problems.messages.slice(0, 30).map((m) => (
                    <li key={m}>{m}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </section>

          <LinkedComments client={client} draft={d} onSaved={load} onDirty={setDirty} />

          {r.conflicts.length || r.validation.errors.length || r.validation.warnings.length ? (
            <section className="card draft-check">
              <h3>检查（只列这份草稿新带来的）</h3>
              {r.conflicts.length ? (
                <ul className="draft-errors">
                  {r.conflicts.map((c) => (
                    <li key={c.index}>
                      冲突 · 第 {c.index + 1} 步：{c.message}
                    </li>
                  ))}
                </ul>
              ) : null}
              {r.validation.errors.length ? (
                <ul className="draft-errors">
                  {r.validation.errors.map((i, k) => (
                    <li key={k}>错误：{i.message}</li>
                  ))}
                </ul>
              ) : null}
              {r.validation.warnings.length ? (
                <ul className="draft-warnings">
                  {r.validation.warnings.map((i, k) => (
                    <li key={k}>警告：{i.message}</li>
                  ))}
                </ul>
              ) : null}
            </section>
          ) : (
            <p className="draft-ok">
              <Icon name="check" size={14} /> 校验没有发现这份草稿新带来的错误或警告。
            </p>
          )}

          <DraftGraph review={r} />

          <DraftDesk review={r} onStatus={onStatus} remove={remove} />

          {r.effects.length ? (
            <section className="card">
              <h3>顺带发生的</h3>
              <ul className="small">
                {r.effects.map((e, k) => (
                  <li key={k}>
                    第 {e.index + 1} 步：{e.message}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <section className="card">
            <h3>每一步</h3>
            <ol className="draft-ops small">
              {r.ops.map((o) => (
                <li key={o.index}>{o.text}</li>
              ))}
            </ol>
          </section>
        </>
      )}
      {history?.some((h) => h.status !== 'open') ? (
        <section className="card">
          <h3>以前的草稿</h3>
          <ul className="small draft-history">
            {history
              .filter((h) => h.status !== 'open')
              .map((h) => (
                <li key={h.id}>
                  #{h.id} · {h.status === 'published' ? `已发布${h.published_commit ? `（${h.published_commit.slice(0, 7)}）` : ''}` : '已丢弃'} · {h.op_count} 步 · {when(h.closed_at)}
                  {h.note ? ` · ${h.note.slice(0, 60)}` : ''}
                </li>
              ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
