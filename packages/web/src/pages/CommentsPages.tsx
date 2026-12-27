/**
 * 评论相关的几页：
 * - 最近的评论（#/comments）：可按方向、终局、类型、状态筛选；带 edge 参数时是某条连线的评论区。
 * - 评论篮（#/basket）：放进篮子的节点，2 个以上时对这一组写评论；带 ids 参数时看别人评论过的那一组。
 * - 管理（#/admin）：管理员登录；处理列表（筛选、改状态、隐藏、看隐藏的、导出 xlsx）；全站暂停开关。
 */
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { AdminKeysPanel, DraftPanel, useAdminClient } from '../admin/AdminGraph.tsx';
import { PageHead } from '../components/Common.tsx';
import { BasketToggle, CommentItem, CommentSection, CommentsOff, ListSkeleton, ReadFailed, TargetLink, useCommentList } from '../components/Comments.tsx';
import { GoneLine, GoneVotes } from '../components/Gone.tsx';
import { Icon } from '../components/Icon.tsx';
import { NodeRow } from '../components/NodeRow.tsx';
import { useToast } from '../components/Toast.tsx';
import { Card, Empty, Seg } from '../components/ui.tsx';
import { useComments } from '../comments/CommentsContext.tsx';
import { DEMO_ADMIN } from '../comments/config.ts';
import { ackText, downloadXlsx } from '../comments/export.ts';
import { goneText, KIND_LABEL, rowTarget, rowTouchesEnding, rowTouchesGroup, targetHref, targetLabel } from '../comments/target.ts';
import { COMMENT_STATUSES, COMMENT_TYPES, type CommentRow, CommentsError, isAgentSource, RATE_TEXT, type Target } from '../comments/types.ts';
import { useData, useHistory } from '../data/DataContext.tsx';
import { directionInfo, skillTitle, type GraphModel } from '../lib/model.ts';
import { href, replaceParams, useRoute } from '../router.ts';
import type { Progress } from '../review/in-progress.ts';
import { ReviewListLazy } from '../review/lazy.tsx';

function dirName(m: GraphModel, id: string): string {
  if (m.skillById.has(id)) return skillTitle(m, id);
  const d = directionInfo(m, id);
  return d.known ? d.title : id;
}

/** 评论列表里的一条：先写评论的是什么，回复写明是回复。 */
function RowTarget({ row, parent }: { row: CommentRow; parent?: CommentRow }) {
  const { model } = useData();
  const t = rowTarget(row);
  return (
    <>
      <span className="muted">{row.parentId ? '回复了' : '评论的是'}{KIND_LABEL[t.kind]}：</span>
      <GoneLine target={t} fallback={<TargetLink label={targetLabel(model, t)} to={targetHref(t)} />} />
      {parent && !parent.deleted ? <span className="cm-parent">「{parent.body.slice(0, 40)}{parent.body.length > 40 ? '…' : ''}」</span> : null}
    </>
  );
}

/** 列表正在重新读时的小标记（旧内容照常显示，不整页变灰）。 */
function Refreshing({ on }: { on: boolean }) {
  return on ? (
    <span className="cm-refreshing" role="status">
      <span className="cm-refreshing-dot" aria-hidden="true" />
      正在更新…
    </span>
  ) : null;
}

function Select({ label, value, onChange, options, all = '全部' }: { label: string; value: string; onChange(v: string): void; options: { value: string; label: string }[]; all?: string }) {
  return (
    <label className="cm-filter">
      <span>{label}</span>
      <select className="input input-sm" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{all}</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

// ---------------------------------------------------------------- 最近的评论

export function CommentsPage() {
  const { params } = useRoute();
  const edge = params.get('edge');
  return edge ? <EdgeComments id={edge} /> : <RecentComments />;
}

function EdgeComments({ id }: { id: string }) {
  const { model } = useData();
  const history = useHistory();
  const k = model.bundle.edges.id.indexOf(id);
  const target: Target = { kind: 'edge', ids: [id] };
  const e = model.bundle.edges;
  const gone = k < 0 ? goneText(model, history, 'edge', id) : '';
  const tomb = k < 0 ? history?.tomb('edge', id) : undefined;
  return (
    <div className="page">
      <PageHead
        crumbs={[['最近的评论', href('comments')], [id, undefined]]}
        icon="chat"
        title="评论这条连线"
        lead={k >= 0 ? targetLabel(model, target) : gone ? `${tomb?.name ? `${tomb.name}：` : ''}${gone}。评论照常保留。` : '数据里已经没有这条连线了，评论照常保留。'}
      >
        {k >= 0 ? (
          <p className="cm-edge-ends">
            从 <TargetLink label={model.bundle.nodes.name[e.from[k]!]!} to={`#/node/${model.bundle.nodes.id[e.from[k]!]}`} /> 到{' '}
            <TargetLink label={model.bundle.nodes.name[e.to[k]!]!} to={`#/node/${model.bundle.nodes.id[e.to[k]!]}`} />
          </p>
        ) : null}
      </PageHead>
      {k < 0 ? <GoneVotes target={target} /> : null}
      <CommentSection target={target} title="这条线的评论" hideReactions={k < 0} closed={k < 0 ? <span className="cm-closed-note">这条连线已经不在了，只能回复已有的评论。</span> : undefined} />
    </div>
  );
}

function RecentComments() {
  const { model } = useData();
  const { status } = useComments();
  const { params } = useRoute();
  const list$ = useCommentList(status === 'ready' ? { limit: 300 } : null);
  const rows = list$.rows;
  const f = { dir: params.get('dir') ?? '', ending: params.get('ending') ?? '', type: params.get('type') ?? '', status: params.get('status') ?? '' };
  const byId = useMemo(() => new Map((rows ?? []).map((r) => [r.id, r])), [rows]);
  const dirs = useMemo(() => [...new Set((rows ?? []).flatMap((r) => r.targetDirections))].map((d) => ({ value: d, label: dirName(model, d) })).sort((a, b) => a.label.localeCompare(b.label, 'zh')), [rows, model]);
  const shown = (rows ?? []).filter(
    (r) =>
      !r.deleted &&
      (!f.dir || r.targetDirections.includes(f.dir)) &&
      (!f.ending || rowTouchesEnding(model, r, f.ending)) &&
      (!f.type || (r.type ?? (byId.get(r.parentId ?? '')?.type ?? '')) === f.type) &&
      (!f.status || (r.parentId ? byId.get(r.parentId)?.status : r.status) === f.status),
  );
  return (
    <div className="page">
      <PageHead crumbs={[['概览', href('')], ['最近的评论', undefined]]} icon="chat" title="最近的评论" lead="所有人写的评论，最新的在前。点评论的对象去看原节点。" />
      {status === 'off' ? (
        <CommentsOff />
      ) : (
        <>
          <div className="cm-filters card" role="group" aria-label="筛选">
            <Select label="方向" value={f.dir} onChange={(v) => replaceParams({ dir: v || null })} options={dirs} />
            <Select label="终局" value={f.ending} onChange={(v) => replaceParams({ ending: v || null })} options={model.bundle.endings.map((d) => ({ value: d.id, label: `${d.id} ${d.name}` }))} />
            <Select label="类型" value={f.type} onChange={(v) => replaceParams({ type: v || null })} options={COMMENT_TYPES.map((t) => ({ value: t, label: t }))} />
            <Select label="状态" value={f.status} onChange={(v) => replaceParams({ status: v || null })} options={COMMENT_STATUSES.map((t) => ({ value: t, label: t }))} />
            <span className="cm-filter-n muted">
              <Refreshing on={list$.loading && rows !== null} />
              {rows === null ? '…' : <span className="num">{shown.length}</span>} 条
            </span>
          </div>
          {list$.error && !rows?.length ? (
            <ReadFailed error={list$.error} onRetry={list$.reload} busy={list$.loading} />
          ) : rows === null ? (
            <ListSkeleton lines={4} items />
          ) : shown.length === 0 ? (
            <Empty icon="chat" title={rows.length ? '没有符合条件的评论' : '还没有人写评论'}>
              {rows.length ? '换个条件试试。' : '在节点页、预览面板或逐张看的卡片上点「写评论」。'}
            </Empty>
          ) : (
            <ol className="plain cm-list cm-recent">
              {shown.map((r) => (
                <CommentItem key={r.id} row={r} showTarget={<RowTarget row={r} parent={r.parentId ? byId.get(r.parentId) : undefined} />} />
              ))}
            </ol>
          )}
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- 评论篮

export function BasketPage() {
  const { model } = useData();
  const { status, basket, clearBasket, toggleBasket } = useComments();
  const { params } = useRoute();
  const toast = useToast();
  const viewing = params.get('ids')?.split(',').filter(Boolean) ?? null;
  const ids = viewing ?? basket;
  const nodes = ids.map((id) => model.indexOf.get(id)).filter((i): i is number => i !== undefined);
  const missing = ids.filter((id) => !model.indexOf.has(id));
  const target: Target = { kind: 'group', ids };
  return (
    <div className="page">
      <PageHead
        crumbs={[['概览', href('')], [viewing ? '一组节点' : '评论篮', undefined]]}
        icon="basket"
        title={viewing ? `一组节点（${ids.length} 个）` : '评论篮'}
        lead={viewing ? '别人对这一组节点写的评论。' : '把几个节点放进篮子，就能对这一组一起写评论：例如「这几个其实是一回事」「这几个之间少了一条线」。在节点页、预览面板、逐张看的卡片和清单里都能放。'}
        actions={
          viewing ? (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                clearBasket();
                ids.forEach((id) => model.indexOf.has(id) && toggleBasket(id));
                toast('这一组放进你的评论篮了。');
              }}
            >
              <Icon name="basket" size={14} />
              放进我的评论篮
            </button>
          ) : basket.length ? (
            <button type="button" className="btn btn-sm btn-ghost" onClick={clearBasket}>
              清空
            </button>
          ) : null
        }
      />
      {status === 'off' ? <CommentsOff /> : null}
      {nodes.length ? (
        <Card icon="basket" title={`篮子里的节点（${nodes.length}）`} flush>
          <ul className="node-list" data-peek-list="">
            {nodes.map((n) => (
              <NodeRow key={n} node={n}>
                {viewing ? null : <BasketToggle id={model.bundle.nodes.id[n]!} compact />}
              </NodeRow>
            ))}
          </ul>
          {missing.length ? <p className="card-note">另有 {missing.length} 个编号在数据里已经没有了：{missing.join('、')}。</p> : null}
        </Card>
      ) : (
        <Empty icon="basket" title="评论篮是空的">
          在节点页或预览面板上点「放进评论篮」。
        </Empty>
      )}
      {status !== 'off' && ids.length >= 2 ? <CommentSection target={target} title="对这一组节点的评论" /> : status !== 'off' && ids.length === 1 ? <p className="muted">再放一个节点，就能对这一组写评论。</p> : null}
    </div>
  );
}

// ---------------------------------------------------------------- 管理

export function AdminPage() {
  const { status, session } = useComments();
  if (status === 'off') {
    return (
      <div className="page">
        <PageHead crumbs={[['概览', href('')], ['管理', undefined]]} icon="shield" title="管理" />
        <CommentsOff />
      </div>
    );
  }
  return session?.isAdmin ? <AdminTabs /> : <AdminLogin />;
}

type AdminTab = 'review' | 'comments' | 'draft' | 'keys';
const ADMIN_TABS: readonly [AdminTab, string][] = [
  ['review', '审核'],
  ['comments', '评论'],
  ['draft', '改图草稿'],
  ['keys', '管理员钥匙'],
];

/** 管理页的四块：审核（各个来源的修改逐条审）、评论管理、改图草稿（审阅发布）、管理员钥匙。地址里的 tab 参数记着在哪一块，不带就是审核。 */
function AdminTabs() {
  const route = useRoute();
  const t = route.params.get('tab');
  const tab: AdminTab = t === 'comments' || t === 'draft' || t === 'keys' ? t : 'review';
  const { api, session } = useComments();
  const admin = useAdminClient();
  const head = (title: string, lead?: string) => (
    <PageHead
      crumbs={[['概览', href('')], ['管理', undefined]]}
      icon="shield"
      title={title}
      lead={lead}
      actions={
        <>
          <span className="muted small">{session?.email}</span>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => void api!.signOut()}>
            退出登录
          </button>
        </>
      }
    />
  );
  const nav = (
    <nav className="admin-tabs" aria-label="管理">
      {ADMIN_TABS.map(([k, label]) => (
        <a key={k} href={href('admin', k === 'review' ? undefined : { tab: k })} className={k === tab ? 'is-on' : undefined} aria-current={k === tab ? 'page' : undefined}>
          {label}
        </a>
      ))}
    </nav>
  );
  if (tab === 'comments') return <AdminConsole nav={nav} />;
  if (tab === 'review') {
    return (
      <div className="page page-admin">
        {head('审核', '不管数据是怎么改的（草稿、PR、直接推的版本、命令行的清单文件），都在这里一处一处地看、标记。标记跟着改动走：草稿里标过，发布以后还在。')}
        {nav}
        <ReviewListLazy />
      </div>
    );
  }
  return (
    <div className="page page-admin">
      {head(tab === 'draft' ? '改图草稿' : '管理员钥匙', tab === 'draft' ? '你的 AI 助手经管理员钥匙改的草稿：在这里审阅，没问题就发布到 main。' : '给你自己的 AI 助手用的钥匙：带着它，助手能在草稿里改图，写的评论算你本人写的。')}
      {nav}
      {admin.loading ? <p className="muted">正在读取网站的配置……</p> : tab === 'draft' ? <DraftPanel client={admin.client} /> : <AdminKeysPanel client={admin.client} endpoint={admin.endpoint} />}
    </div>
  );
}

function AdminLogin() {
  const { api } = useComments();
  const toast = useToast();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!api) return;
    setBusy(true);
    setError(null);
    try {
      await api.signInAdmin(email, password);
      toast('已登录。');
    } catch (err) {
      setError(err instanceof CommentsError ? err.message : '没能登录，请稍后再试。');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="page page-narrow">
      <PageHead crumbs={[['概览', href('')], ['管理员登录', undefined]]} icon="shield" title="管理员登录" lead="账号由项目负责人预先建好，不开放注册。" />
      <form className="card admin-login" onSubmit={(e) => void submit(e)}>
        <label className="cm-field">
          <span>邮箱</span>
          <input className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </label>
        <label className="cm-field">
          <span>密码</span>
          <input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        {error ? (
          <p className="cm-error" role="alert">
            {error}
          </p>
        ) : null}
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? '正在登录…' : '登录'}
        </button>
        {api?.demo ? (
          <p className="card-note">
            演示模式（数据只在这个标签页里）：邮箱 <span className="mono">{DEMO_ADMIN.email}</span>，密码 <span className="mono">{DEMO_ADMIN.password}</span>。
          </p>
        ) : null}
      </form>
    </div>
  );
}

/** 管理员处理列表的筛选（不依赖 React，测试也用）。 */
export interface AdminFilter {
  dir: string;
  group: string;
  ending: string;
  type: string;
  status: string;
  from: string;
  to: string;
  author: string;
  hidden: 'all' | 'only' | 'none';
  /** 来源：全部、网页（含老数据）、经由 AI 助手。 */
  source: 'all' | 'web' | 'agent';
  /** 作者对回应的确认（看顶层评论）：已确认、有异议、没回应（管理员回应过、作者还没点）。可选，老的筛选条件里没有。 */
  ack?: '' | 'confirmed' | 'disputed' | 'none';
}

export const EMPTY_ADMIN_FILTER: AdminFilter = { dir: '', group: '', ending: '', type: '', status: '', from: '', to: '', author: '', hidden: 'all', source: 'all', ack: '' };

export function filterAdminRows(m: GraphModel, rows: readonly CommentRow[], f: AdminFilter): CommentRow[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const day = (iso: string) => {
    const d = new Date(iso);
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  };
  return rows.filter((r) => {
    const top = r.parentId ? byId.get(r.parentId) : r;
    if (f.dir && !r.targetDirections.includes(f.dir)) return false;
    if (f.group && !rowTouchesGroup(m, r, f.group)) return false;
    if (f.ending && !rowTouchesEnding(m, r, f.ending)) return false;
    if (f.type && (top?.type ?? '') !== f.type) return false;
    if (f.status && (top?.status ?? '') !== f.status) return false;
    if (f.from && day(r.createdAt) < f.from) return false;
    if (f.to && day(r.createdAt) > f.to) return false;
    if (f.author && !r.authorDirections.includes(f.author)) return false;
    if (f.hidden === 'only' && !r.hidden) return false;
    if (f.hidden === 'none' && r.hidden) return false;
    if (f.source === 'agent' && !isAgentSource(r.source)) return false;
    if (f.source === 'web' && isAgentSource(r.source)) return false;
    if (f.ack) {
      const a = top ? ackText(top) : '';
      if (a !== { confirmed: '已确认', disputed: '有异议', none: '没回应' }[f.ack]) return false;
    }
    return true;
  });
}

/** 还待处理的意见有没有人在改（草稿、PR）。用到的代码另成一块，读不到就不写。 */
function useProgress(rows: CommentRow[] | null): ReadonlyMap<string, Progress[]> {
  const { client, loading, endpoint } = useAdminClient();
  const { api } = useComments();
  const [map, setMap] = useState<ReadonlyMap<string, Progress[]>>(new Map());
  // 只在待处理的评论变了时重算，改一条别的状态不用再读一遍草稿。
  const key = useMemo(() => (rows ?? []).filter((r) => !r.parentId && !r.deleted && r.status === '待处理' && !r.local).map((r) => r.id).join(), [rows]);
  useEffect(() => {
    if (loading || !key || !rows || !api || api.demo) return;
    let alive = true;
    void import('../review/in-progress.ts')
      .then((m) => m.commentProgress(rows, client, m.progressReader(endpoint, api)))
      .then((x) => alive && setMap(x))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, client, loading, endpoint, api]);
  return map;
}

function AdminConsole({ nav }: { nav?: ReactNode }) {
  const { model } = useData();
  const { api, session, settings, applySettings, stats, statsState } = useComments();
  const history = useHistory();
  const toast = useToast();
  const list$ = useCommentList({ limit: 5000 });
  const rows = list$.rows;
  const [exporting, setExporting] = useState(false);
  const [f, setF] = useState<AdminFilter>(EMPTY_ADMIN_FILTER);
  const set = (k: keyof AdminFilter) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  const shown = useMemo(() => filterAdminRows(model, rows ?? [], f), [model, rows, f]);
  const byId = useMemo(() => new Map((rows ?? []).map((r) => [r.id, r])), [rows]);
  const dirs = useMemo(() => [...new Set((rows ?? []).flatMap((r) => r.targetDirections))].map((d) => ({ value: d, label: dirName(model, d) })).sort((a, b) => a.label.localeCompare(b.label, 'zh')), [rows, model]);
  const authors = useMemo(() => [...new Set((rows ?? []).flatMap((r) => r.authorDirections))].map((d) => ({ value: d, label: dirName(model, d) })).sort((a, b) => a.label.localeCompare(b.label, 'zh')), [rows, model]);
  const groups = useMemo(() => [...new Set(model.bundle.nodes.group.filter(Boolean))].sort().map((g) => ({ value: g, label: g })), [model]);
  const progress = useProgress(rows);
  const pending = (rows ?? []).filter((r) => !r.parentId && r.status === '待处理' && !r.deleted).length;

  const exportNow = async () => {
    if (!api || exporting) return;
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, '0');
    setExporting(true);
    try {
      // 两张表态表是全部的（不跟筛选）；明细取不到时表里写一行说明，评论照常导出。
      const details = await api.reactionDetails().catch((e: unknown) => (e instanceof CommentsError ? e.message : '没取到'));
      await downloadXlsx(model, shown, `评论导出-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}.xlsx`, { stats: statsState === 'ready' ? stats : undefined, details, history });
      toast(`导出了 ${shown.length} 条评论${typeof details === 'string' ? '（表态明细没取到，表里写了原因）' : `和 ${details.length} 条表态`}。`);
    } catch {
      toast('导出失败，请再试一次。', 'warn');
    } finally {
      setExporting(false);
    }
  };
  const togglePause = async () => {
    try {
      const next = !settings.paused;
      await api!.setPaused(next);
      applySettings({ ...settings, paused: next });
      toast(next ? '评论已暂停：游客现在不能评论和表态。' : '评论已恢复。');
    } catch (e) {
      toast(e instanceof CommentsError ? e.message : '没能改开关。', 'warn');
    }
  };
  const toggleRate = async () => {
    try {
      const next = !settings.rateLimited;
      await api!.setRateLimited(next);
      applySettings({ ...settings, rateLimited: next });
      toast(next ? '次数限制已打开。' : '次数限制已关掉：游客写评论不限次数。');
    } catch (e) {
      toast(e instanceof CommentsError ? e.message : '没能改开关。', 'warn');
    }
  };

  return (
    <div className="page page-admin">
      <PageHead
        crumbs={[['概览', href('')], ['管理', undefined]]}
        icon="shield"
        title="评论管理"
        lead={`共 ${rows?.length ?? 0} 条（含回复和隐藏的），其中待处理的顶层评论 ${pending} 条。`}
        actions={
          <>
            <span className="muted small">{session?.email}</span>
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => void api!.signOut()}>
              退出登录
            </button>
          </>
        }
      />
      {nav}
      <div className="card admin-switch">
        <label className="toggle-row">
          <input type="checkbox" checked={settings.paused} onChange={() => void togglePause()} />
          <span>
            <strong>暂停所有评论</strong>
            <span className="muted small">打开后游客不能评论和表态（管理员不受影响）。「只允许持邀请码的人评论」的开关在数据库里，现在{settings.inviteOnly ? '开着' : '关着'}。</span>
          </span>
        </label>
        <label className="toggle-row">
          <input type="checkbox" checked={settings.rateLimited === null || !!settings.rateLimited} disabled={typeof settings.rateLimited !== 'boolean'} onChange={() => void toggleRate()} />
          <span>
            <strong>限制游客写的次数</strong>
            <span className="muted small">
              {settings.rateLimited === undefined
                ? '还没读到现在开没开。一直这样的话，刷新一次再看。'
                : settings.rateLimited === null
                  ? `数据库还没升级（第八份迁移还没执行），现在一直限着：每人${RATE_TEXT}。`
                  : `平时关着，不限次数；有人刷屏时再打开。打开后每人${RATE_TEXT}（管理员不受影响）。`}
            </span>
          </span>
        </label>
      </div>
      <div className="cm-filters card" role="group" aria-label="筛选">
        <Select label="对象方向" value={f.dir} onChange={set('dir')} options={dirs} />
        <Select label="组" value={f.group} onChange={set('group')} options={groups} />
        <Select label="终局" value={f.ending} onChange={set('ending')} options={model.bundle.endings.map((d) => ({ value: d.id, label: `${d.id} ${d.name}` }))} />
        <Select label="类型" value={f.type} onChange={set('type')} options={COMMENT_TYPES.map((t) => ({ value: t, label: t }))} />
        <Select label="状态" value={f.status} onChange={set('status')} options={COMMENT_STATUSES.map((t) => ({ value: t, label: t }))} />
        <Select
          label="作者确认"
          value={f.ack ?? ''}
          onChange={(v) => setF((x) => ({ ...x, ack: v as AdminFilter['ack'] }))}
          options={[
            { value: 'confirmed', label: '已确认' },
            { value: 'disputed', label: '有异议' },
            { value: 'none', label: '没回应' },
          ]}
        />
        <Select label="评论者方向" value={f.author} onChange={set('author')} options={authors} />
        <label className="cm-filter">
          <span>从</span>
          <input className="input input-sm" type="date" value={f.from} onChange={(e) => set('from')(e.target.value)} />
        </label>
        <label className="cm-filter">
          <span>到</span>
          <input className="input input-sm" type="date" value={f.to} onChange={(e) => set('to')(e.target.value)} />
        </label>
        <span className="cm-filter">
          <span>隐藏的</span>
          <Seg
            size="sm"
            label="隐藏的评论"
            value={f.hidden}
            onChange={(v) => setF((x) => ({ ...x, hidden: v }))}
            options={[
              { value: 'all', label: '都看' },
              { value: 'only', label: '只看隐藏' },
              { value: 'none', label: '不看' },
            ]}
          />
        </span>
        <span className="cm-filter">
          <span>来源</span>
          <Seg
            size="sm"
            label="评论的来源"
            value={f.source}
            onChange={(v) => setF((x) => ({ ...x, source: v }))}
            options={[
              { value: 'all', label: '全部' },
              { value: 'web', label: '网页' },
              { value: 'agent', label: 'AI 助手' },
            ]}
          />
        </span>
      </div>
      <div className="admin-bar">
        <span>
          筛出 <span className="num">{shown.length}</span> 条
        </span>
        <button type="button" className="btn btn-sm" onClick={() => setF(EMPTY_ADMIN_FILTER)}>
          清除条件
        </button>
        <Refreshing on={list$.loading && rows !== null} />
        <button type="button" className="btn btn-sm btn-primary" disabled={!shown.length || exporting} onClick={() => void exportNow()} aria-describedby="admin-export-note">
          <Icon name="download" size={14} />
          {exporting ? '正在导出…' : '导出 xlsx'}
        </button>
        <span id="admin-export-note" className="admin-export-note muted small">
          「评论」表按当前筛选（{shown.length} 条）；「表态汇总」「表态明细」两张表总是全部。
        </span>
      </div>
      {list$.error && !rows?.length ? (
        <ReadFailed error={list$.error} onRetry={list$.reload} busy={list$.loading} />
      ) : rows === null ? (
        <ListSkeleton lines={4} items />
      ) : shown.length === 0 ? (
        <Empty icon="chat" title="没有符合条件的评论" />
      ) : (
        <ol className="plain cm-list cm-recent">
          {shown.map((r) => (
            <CommentItem
              key={r.id}
              row={r}
              showTarget={
                <>
                  <RowTarget row={r} parent={r.parentId ? byId.get(r.parentId) : undefined} />
                  {(progress.get(r.id) ?? []).map((p) => (
                    <a key={p.text} className="chip cm-progress" href={p.href}>
                      {p.text}
                    </a>
                  ))}
                </>
              }
            />
          ))}
        </ol>
      )}
    </div>
  );
}
