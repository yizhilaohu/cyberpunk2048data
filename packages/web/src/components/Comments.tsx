/**
 * 评论的界面部件：评论区（列表 + 写评论）、一条评论、写评论的框、合理/存疑表态、评论数小标记、评论篮按钮和浮条。
 *
 * - 内容一律按纯文本显示（React 默认转义，不解析 HTML 或 Markdown，也不把网址变成链接）。
 * - 写评论要顺手：手机上 点「写评论」→ 选类型并输入（第一次的称呼也在这一步）→ 发送，三步。
 * - 前端的诱捕字段和最短填写时间只是挡掉最省事的机器人；真正的限频和权限在数据库里。
 */
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { useComments } from '../comments/CommentsContext.tsx';
import { localTime } from '../comments/export.ts';
import { targetDirections } from '../comments/target.ts';
import { COMMENT_STATUSES, COMMENT_TYPES, CommentsError, displayName, LIMITS, REACTIONS, targetKey, type CommentRow, type CommentStatus, type CommentType, type ReactionValue, type Target } from '../comments/types.ts';
import { useData } from '../data/DataContext.tsx';
import { useSelection } from '../data/SelectionContext.tsx';
import { directionInfo, skillTitle } from '../lib/model.ts';
import { href, nodeHref, useRoute } from '../router.ts';
import { Icon } from './Icon.tsx';
import { useToast } from './Toast.tsx';
import { Collapse } from './ui.tsx';

/** 前端的防机器人设置（测试里可以把最短填写时间调成 0）。 */
export const commentGuards = { minFillMs: 2500 };

const KEY_ASKED = 'qidian.nickname.asked.v1';

export const NOTICE = '评论公开可见；不要写个人隐私；称呼会显示出来。平台不收集邮箱和电话。';

function errorText(e: unknown): string {
  if (e instanceof CommentsError) return e.message;
  return '没能完成，请稍后再试。';
}

/** 「3 分钟前」「昨天」这类说法，悬停看完整时间。 */
export function relTime(iso: string, now = Date.now()): string {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return iso;
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return '刚刚';
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} 天前`;
  return localTime(iso).slice(0, 10);
}

/** 评论区没开时的说明。 */
export function CommentsOff({ compact = false }: { compact?: boolean }) {
  return (
    <p className={`cm-off${compact ? ' is-compact' : ''}`}>
      <Icon name="chat" size={16} />
      评论暂未开放。
    </p>
  );
}

/** 评论数和表态数的小标记：都为零时不显示。 */
export function CommentBadge({ target }: { target: Target }) {
  const { status, stats } = useComments();
  if (status === 'off') return null;
  const s = stats.get(targetKey(target));
  if (!s || (!s.comments && !s.agree && !s.doubt)) return null;
  const parts = [s.comments ? `${s.comments} 条评论` : '', s.agree ? `${s.agree} 人觉得合理` : '', s.doubt ? `${s.doubt} 人存疑` : ''].filter(Boolean);
  return (
    <span className="cm-badge" title={parts.join('，')} aria-label={parts.join('，')}>
      {s.comments ? (
        <span className="cm-badge-n">
          <Icon name="chat" size={12} />
          <span className="num">{s.comments}</span>
        </span>
      ) : null}
      {s.agree ? <span className="cm-badge-agree num">合理 {s.agree}</span> : null}
      {s.doubt ? <span className="cm-badge-doubt num">存疑 {s.doubt}</span> : null}
    </span>
  );
}

/** 合理 / 存疑：每人每个对象一票，再点一次撤回，点另一个就改投。 */
export function ReactionBar({ target }: { target: Target }) {
  const { status, api, stats, mine, refresh, settings, session } = useComments();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [optimistic, setOptimistic] = useState<{ value: ReactionValue | null } | null>(null);
  if (status === 'off') return null;
  const key = targetKey(target);
  const s = stats.get(key) ?? { comments: 0, agree: 0, doubt: 0 };
  const server = mine.get(key) ?? null;
  const my = optimistic ? optimistic.value : server;
  const count = (v: ReactionValue) => {
    let n = v === '合理' ? s.agree : s.doubt;
    if (optimistic) n += (my === v ? 1 : 0) - (server === v ? 1 : 0);
    return Math.max(0, n);
  };
  const paused = settings.paused && !session?.isAdmin;
  const vote = async (v: ReactionValue) => {
    if (!api || busy) return;
    const next = my === v ? null : v;
    setOptimistic({ value: next });
    setBusy(true);
    try {
      await api.ensureGuest();
      await api.react(target, next);
      refresh();
    } catch (e) {
      toast(errorText(e), 'warn');
    } finally {
      setBusy(false);
      setOptimistic(null);
    }
  };
  return (
    <span className="cm-react" role="group" aria-label="表态：合理还是存疑">
      {REACTIONS.map((v) => (
        <button
          key={v}
          type="button"
          className={`cm-react-btn is-${v === '合理' ? 'agree' : 'doubt'}`}
          aria-pressed={my === v}
          disabled={paused || status !== 'ready'}
          title={paused ? '评论现在暂停了' : my === v ? '再点一次撤回' : `觉得${v}`}
          onClick={() => void vote(v)}
        >
          <Icon name={v === '合理' ? 'check' : 'alert'} size={14} />
          {v}
          <span className="num">{count(v)}</span>
        </button>
      ))}
    </span>
  );
}

/** 把节点放进 / 拿出评论篮。 */
export function BasketToggle({ id, compact = false }: { id: string; compact?: boolean }) {
  const { status, inBasket, toggleBasket, basket } = useComments();
  const toast = useToast();
  if (status === 'off') return null;
  const on = inBasket(id);
  return (
    <button
      type="button"
      className={`btn btn-sm btn-ghost cm-basket-btn${on ? ' is-on' : ''}${compact ? ' is-compact' : ''}`}
      aria-pressed={on}
      title={on ? '从评论篮里拿出来' : '放进评论篮，凑一组节点一起评论'}
      aria-label={on ? '从评论篮里拿出来' : '放进评论篮'}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        toggleBasket(id);
        if (!on) toast(basket.length + 1 >= 2 ? `评论篮里有 ${basket.length + 1} 个节点，可以对这一组写评论了。` : '放进评论篮了。再放一个，就能对这一组写评论。');
      }}
    >
      <Icon name="basket" size={14} />
      {compact ? null : on ? '在评论篮里' : '放进评论篮'}
    </button>
  );
}

/** 评论篮有东西时，左下角一个小浮条。 */
export function BasketBar() {
  const { status, basket, clearBasket } = useComments();
  const first = useRoute().path[0] ?? '';
  // 起步页、选方向页底下有固定的按钮条，评论篮页本身就是篮子：这几页不显示。
  if (status === 'off' || basket.length === 0 || first === 'start' || first === 'select' || first === 'basket') return null;
  return (
    <div className="cm-basket-bar" role="region" aria-label="评论篮">
      <a className="cm-basket-go" href={href('basket')}>
        <Icon name="basket" size={16} />
        评论篮 <span className="num">{basket.length}</span>
        <span className="cm-basket-hint">{basket.length >= 2 ? '去写评论' : '再放一个'}</span>
      </a>
      <button type="button" className="icon-btn" aria-label="清空评论篮" title="清空评论篮" onClick={clearBasket}>
        <Icon name="x" size={14} />
      </button>
    </div>
  );
}

/** 评论者的专业方向：方向或技能的名字，最多写两个。 */
function AuthorDirs({ ids }: { ids: string[] }) {
  const { model } = useData();
  if (!ids.length) return null;
  const name = (id: string) => (model.skillById.has(id) ? skillTitle(model, id) : directionInfo(model, id).title);
  return (
    <span className="cm-dirs" title={ids.map(name).join('、')}>
      {ids.slice(0, 2).map(name).join('、')}
      {ids.length > 2 ? ` 等 ${ids.length} 个` : ''}
    </span>
  );
}

/** 写评论或回复的框。 */
export function Composer({ target, parentId, onDone, onCancel, autoFocus = true }: { target?: Target; parentId?: string; onDone?: (row: CommentRow) => void; onCancel?: () => void; autoFocus?: boolean }) {
  const { api, session, settings, nickname, setNickname, refresh, dataVersion } = useComments();
  const { model } = useData();
  const { sel } = useSelection();
  const toast = useToast();
  const id = useId();
  const opened = useRef(Date.now());
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  // 展开时把光标放进输入框；不让浏览器为此滚动（框还在展开的过渡里，滚动会让它上半截被裁掉一下）。
  useEffect(() => {
    if (autoFocus) bodyRef.current?.focus({ preventScroll: true });
  }, [autoFocus]);
  const [type, setType] = useState<CommentType>('其他');
  const [body, setBody] = useState('');
  const [nick, setNick] = useState(nickname);
  const [trap, setTrap] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [asked] = useState(() => {
    try {
      return localStorage.getItem(KEY_ASKED) === '1' || !!nickname;
    } catch {
      return !!nickname;
    }
  });
  const [showNick, setShowNick] = useState(!asked);
  const reply = !!parentId;
  const paused = settings.paused && !session?.isAdmin;
  const len = body.trim().length;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!api || busy) return;
    setError(null);
    if (!len) return setError('写点内容再发吧。');
    if (len > LIMITS.body) return setError(`内容最多 ${LIMITS.body} 个字，现在 ${len} 个。`);
    if (Date.now() - opened.current < commentGuards.minFillMs) return setError('发得太快了，再看一眼内容？');
    if (trap) {
      // 诱捕字段被填了：多半是机器人。装作发出去了，其实什么也不做。
      setBody('');
      onCancel?.();
      return;
    }
    setBusy(true);
    try {
      await api.ensureGuest();
      if (showNick) setNickname(nick);
      try {
        localStorage.setItem(KEY_ASKED, '1');
      } catch {
        /* 存不了就算了 */
      }
      const row = await api.create({
        target,
        parentId,
        type: reply ? undefined : type,
        body,
        nickname: (showNick ? nick : nickname).trim(),
        authorDirections: [...sel.directions, ...sel.skills].slice(0, LIMITS.authorDirections),
        targetDirections: target ? targetDirections(model, target) : [],
        dataVersion,
      });
      setBody('');
      toast(reply ? '回复已发出。' : '评论已发出，所有人都看得到。');
      refresh();
      onDone?.(row);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  if (paused) {
    return (
      <p className="cm-paused" role="status">
        <Icon name="info" size={14} />
        评论现在暂停了，过一阵再来。
      </p>
    );
  }
  return (
    <form className={`cm-composer${reply ? ' is-reply' : ''}`} onSubmit={(e) => void submit(e)} aria-label={reply ? '写回复' : '写评论'}>
      {!reply ? (
        <div className="cm-types" role="radiogroup" aria-label="评论类型">
          {COMMENT_TYPES.map((t) => (
            <button key={t} type="button" role="radio" aria-checked={type === t} className="cm-type" onClick={() => setType(t)}>
              {t}
            </button>
          ))}
        </div>
      ) : null}
      <label htmlFor={`${id}-body`} className="visually-hidden">
        {reply ? '回复内容' : '评论内容'}
      </label>
      <textarea
        id={`${id}-body`}
        className="input cm-textarea"
        rows={reply ? 2 : 3}
        ref={bodyRef}
        value={body}
        maxLength={LIMITS.body + 200}
        placeholder={reply ? '写回复……' : '具体说说：哪里不对、为什么、有什么依据。'}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void submit(e);
          if (e.key === 'Escape') onCancel?.();
        }}
      />
      {showNick ? (
        <div className="cm-nick">
          <label htmlFor={`${id}-nick`}>称呼</label>
          <input id={`${id}-nick`} className="input" value={nick} maxLength={LIMITS.nickname} placeholder="可不填，不填显示为「游客-XXXX」" onChange={(e) => setNick(e.target.value)} autoComplete="nickname" />
        </div>
      ) : null}
      {/* 诱捕字段：人看不到、读屏也跳过，机器人常会填上。 */}
      <div className="cm-trap" aria-hidden="true">
        <label>
          网址
          <input tabIndex={-1} autoComplete="off" value={trap} onChange={(e) => setTrap(e.target.value)} name="website" />
        </label>
      </div>
      {error ? (
        <p className="cm-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="cm-composer-foot">
        <span className={`cm-count num${len > LIMITS.body ? ' is-over' : ''}`}>
          {len} / {LIMITS.body}
        </span>
        <span className="cm-as">
          {!showNick ? (
            <>
              以「{nickname.trim() || (session ? displayName({ nickname: '', authorId: session.userId }) : '游客')}」的身份发言
              <button type="button" className="linkish small" onClick={() => setShowNick(true)}>
                改称呼
              </button>
            </>
          ) : null}
        </span>
        {onCancel ? (
          <button type="button" className="btn btn-sm btn-ghost" onClick={onCancel}>
            取消
          </button>
        ) : null}
        <button type="submit" className="btn btn-sm btn-primary" disabled={busy || !len}>
          {busy ? '正在发送…' : reply ? '回复' : '发送'}
        </button>
      </div>
      {!reply ? <p className="cm-notice">{NOTICE}</p> : null}
    </form>
  );
}

/** 一条评论（和它下面的回复）。 */
export function CommentItem({ row, replies = [], showTarget }: { row: CommentRow; replies?: CommentRow[]; showTarget?: React.ReactNode }) {
  const { api, session, refresh, dataVersion } = useComments();
  const toast = useToast();
  const [mode, setMode] = useState<'view' | 'edit' | 'reply' | 'confirm'>('view');
  const [draft, setDraft] = useState(row.body);
  const [busy, setBusy] = useState(false);
  const mineRow = session?.userId === row.authorId;
  const admin = !!session?.isAdmin;
  const top = !row.parentId;

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
      toast(ok);
      setMode('view');
      refresh();
    } catch (e) {
      toast(errorText(e), 'warn');
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className={`cm-item${top ? '' : ' is-reply'}${row.hidden ? ' is-hidden' : ''}${row.deleted ? ' is-deleted' : ''}`} data-comment={row.id}>
      <div className="cm-head">
        {top && row.type ? <span className="chip chip-outline cm-type-chip">{row.type}</span> : null}
        {top && row.status !== '待处理' ? <span className={`chip cm-status is-${COMMENT_STATUSES.indexOf(row.status)}`}>{row.status}</span> : null}
        <span className="cm-name">{displayName(row)}</span>
        {mineRow ? <span className="cm-you">（我）</span> : null}
        <AuthorDirs ids={row.authorDirections} />
        <time className="cm-time" dateTime={row.createdAt} title={localTime(row.createdAt)}>
          {relTime(row.createdAt)}
        </time>
        {row.editedAt && !row.deleted ? <span className="cm-edited">已编辑</span> : null}
        {row.dataVersion && row.dataVersion !== dataVersion ? <span className="cm-version" title="写这条评论时网站上的数据版本">数据 {row.dataVersion}</span> : null}
        {row.hidden ? <span className="cm-hidden-tag">{admin ? '已隐藏' : '已隐藏（只有你和管理员看得到）'}</span> : null}
      </div>
      {showTarget ? <div className="cm-target">{showTarget}</div> : null}
      {mode === 'edit' ? (
        <form
          className="cm-edit"
          onSubmit={(e) => {
            e.preventDefault();
            void act(() => api!.edit(row.id, draft), '改好了。');
          }}
        >
          <label className="visually-hidden" htmlFor={`edit-${row.id}`}>
            改评论
          </label>
          <textarea id={`edit-${row.id}`} className="input cm-textarea" rows={3} value={draft} autoFocus onChange={(e) => setDraft(e.target.value)} maxLength={LIMITS.body + 200} />
          <div className="cm-composer-foot">
            <span className="cm-count num">
              {draft.trim().length} / {LIMITS.body}
            </span>
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setMode('view')}>
              取消
            </button>
            <button type="submit" className="btn btn-sm btn-primary" disabled={busy || !draft.trim()}>
              保存
            </button>
          </div>
        </form>
      ) : row.deleted ? (
        <p className="cm-body is-deleted">（已删除）</p>
      ) : (
        <p className="cm-body">{row.body}</p>
      )}
      {!row.deleted && mode !== 'edit' ? (
        <div className="cm-actions">
          {top && api ? (
            <button type="button" className="linkish small" aria-expanded={mode === 'reply'} onClick={() => setMode(mode === 'reply' ? 'view' : 'reply')}>
              <Icon name="reply" size={13} />
              回复
            </button>
          ) : null}
          {mineRow ? (
            <>
              <button
                type="button"
                className="linkish small"
                onClick={() => {
                  setDraft(row.body);
                  setMode('edit');
                }}
              >
                改
              </button>
              {mode === 'confirm' ? (
                <span className="cm-confirm" role="group" aria-label="确认删除">
                  确定删除？
                  <button type="button" className="linkish small is-danger" onClick={() => void act(() => api!.remove(row.id), '删掉了。')}>
                    删除
                  </button>
                  <button type="button" className="linkish small" onClick={() => setMode('view')}>
                    不删了
                  </button>
                </span>
              ) : (
                <button type="button" className="linkish small" onClick={() => setMode('confirm')}>
                  删除
                </button>
              )}
            </>
          ) : null}
          {admin ? (
            <span className="cm-admin">
              {top ? (
                <label className="cm-status-pick">
                  <span className="visually-hidden">状态</span>
                  <select className="input input-sm" value={row.status} disabled={busy} onChange={(e) => void act(() => api!.setStatus(row.id, e.target.value as CommentStatus), `改成「${e.target.value}」了。`)}>
                    {COMMENT_STATUSES.map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                </label>
              ) : null}
              <button type="button" className="linkish small" disabled={busy} onClick={() => void act(() => api!.setHidden(row.id, !row.hidden), row.hidden ? '取消隐藏了。' : '隐藏了，只有作者和管理员看得到。')}>
                {row.hidden ? '取消隐藏' : '隐藏'}
              </button>
            </span>
          ) : null}
        </div>
      ) : null}
      <Collapse open={mode === 'reply'}>{mode === 'reply' ? <Composer parentId={row.id} onDone={() => setMode('view')} onCancel={() => setMode('view')} /> : null}</Collapse>
      {replies.length ? (
        <ol className="plain cm-replies">
          {replies.map((r) => (
            <CommentItem key={r.id} row={r} />
          ))}
        </ol>
      ) : null}
    </li>
  );
}

/** 把一串评论整理成「顶层评论 + 它的回复」。删掉的顶层评论没有回复时不显示。 */
export function threads(rows: readonly CommentRow[]): { top: CommentRow; replies: CommentRow[] }[] {
  const byParent = new Map<string, CommentRow[]>();
  for (const r of rows) {
    if (!r.parentId) continue;
    let list = byParent.get(r.parentId);
    if (!list) byParent.set(r.parentId, (list = []));
    list.push(r);
  }
  const asc = (a: CommentRow, b: CommentRow) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0);
  return rows
    .filter((r) => !r.parentId)
    .map((top) => ({ top, replies: (byParent.get(top.id) ?? []).filter((r) => !r.deleted).sort(asc) }))
    .filter((t) => !t.top.deleted || t.replies.length > 0)
    .sort((a, b) => -asc(a.top, b.top));
}

/** 一个对象的评论区：标题、表态、写评论、列表（已解决的默认折叠）。 */
export function CommentSection({ target, title = '评论', compact = false, groupsFor }: { target: Target; title?: string; compact?: boolean; groupsFor?: string }) {
  const { status, api, rev, stats } = useComments();
  const key = targetKey(target);
  const [rows, setRows] = useState<CommentRow[] | null>(null);
  const [groupRows, setGroupRows] = useState<CommentRow[]>([]);
  const [writing, setWriting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const headId = useId();

  useEffect(() => {
    if (!api) return;
    let alive = true;
    setError(null);
    api.list({ targetKey: key }).then(
      (r) => alive && setRows(r),
      (e) => alive && (setError(errorText(e)), setRows([])),
    );
    if (groupsFor) api.list({ inGroupWith: groupsFor, limit: 50 }).then((r) => alive && setGroupRows(r.filter((x) => !x.parentId && !x.deleted)), () => undefined);
    return () => {
      alive = false;
    };
  }, [api, key, rev, groupsFor]);

  const list = useMemo(() => threads(rows ?? []), [rows]);
  const open = list.filter((t) => t.top.status !== '已解决');
  const solved = list.filter((t) => t.top.status === '已解决');
  const n = stats.get(key)?.comments ?? list.reduce((a, t) => a + (t.top.deleted ? 0 : 1) + t.replies.length, 0);

  return (
    <section className={`card cm-section${compact ? ' is-compact' : ''}`} aria-labelledby={headId}>
      <header className="cm-section-head">
        <h2 id={headId} className="cm-title">
          <Icon name="chat" size={18} />
          {title}
          {status !== 'off' ? <span className="num cm-title-n">{n}</span> : null}
        </h2>
        <ReactionBar target={target} />
        {status === 'ready' && !writing ? (
          <button type="button" className="btn btn-sm btn-primary cm-write" onClick={() => setWriting(true)}>
            <Icon name="chat" size={14} />
            写评论
          </button>
        ) : null}
      </header>
      {status === 'off' ? (
        <CommentsOff compact={compact} />
      ) : status === 'loading' ? (
        <p className="muted small">正在连接评论服务……</p>
      ) : status === 'error' ? (
        <p className="cm-error">评论服务连不上，请稍后再试。</p>
      ) : (
        <>
          <Collapse open={writing}>{writing ? <Composer target={target} onDone={() => setWriting(false)} onCancel={() => setWriting(false)} /> : null}</Collapse>
          {error ? <p className="cm-error">{error}</p> : null}
          {rows === null ? (
            <ListSkeleton lines={2} />
          ) : list.length === 0 && !writing ? (
            <p className="cm-empty">还没有评论。您熟悉这一块的话，写一句就很有用。</p>
          ) : (
            <ol className="plain cm-list">
              {open.map((t) => (
                <CommentItem key={t.top.id} row={t.top} replies={t.replies} />
              ))}
            </ol>
          )}
          {solved.length ? <SolvedFold items={solved} /> : null}
          {groupRows.length ? (
            <p className="cm-groups">
              <Icon name="basket" size={14} />
              另有 <span className="num">{groupRows.length}</span> 条评论是对含有它的一组节点写的：
              {groupRows.slice(0, 3).map((g, k) => (
                <span key={g.id}>
                  {k ? '、' : ''}
                  <a href={href('basket', { ids: g.targetIds.join(',') })}>{g.type}（{g.targetIds.length} 个节点）</a>
                </span>
              ))}
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}

/** 评论还没载入时的骨架。 */
export function ListSkeleton({ lines = 3 }: { lines?: number }) {
  const widths = ['60%', '85%', '45%', '75%', '55%'];
  return (
    <div className="skeleton cm-skeleton" role="status" aria-label="正在载入评论">
      {Array.from({ length: lines }, (_, k) => (
        <span key={k} className="skeleton-line" style={{ width: widths[k % widths.length] }} />
      ))}
    </div>
  );
}

function SolvedFold({ items }: { items: { top: CommentRow; replies: CommentRow[] }[] }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="cm-solved">
      <button type="button" className="expander-btn" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}>
        <Icon name="chevron-right" size={14} className="chev" />
        已解决的 <span className="num">{items.length}</span> 条
      </button>
      <Collapse open={open} id={id}>
        <ol className="plain cm-list">
          {items.map((t) => (
            <CommentItem key={t.top.id} row={t.top} replies={t.replies} />
          ))}
        </ol>
      </Collapse>
    </div>
  );
}

/** 节点卡、预览面板上的一行：评论数、表态，点「评论」展开评论区。 */
export function CommentsInline({ target }: { target: Target }) {
  const { status } = useComments();
  const [open, setOpen] = useState(false);
  const id = useId();
  if (status === 'off') return <CommentsOff compact />;
  return (
    <div className="cm-inline">
      <div className="cm-inline-row">
        <button type="button" className="btn btn-sm cm-inline-open" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}>
          <Icon name="chat" size={14} />
          评论
          <CommentBadge target={target} />
        </button>
        <ReactionBar target={target} />
      </div>
      <Collapse open={open} id={id}>
        {open ? <CommentSection target={target} compact /> : null}
      </Collapse>
    </div>
  );
}

/** 节点的评论对象。 */
export const nodeTarget = (id: string): Target => ({ kind: 'node', ids: [id] });

/** 节点页上指向节点的链接（评论列表里用）。 */
export function TargetLink({ label, to }: { label: string; to: string }) {
  return (
    <a href={to} className="cm-target-link" data-full={to.startsWith('#/node/') ? undefined : ''}>
      {label}
    </a>
  );
}

export { nodeHref };
