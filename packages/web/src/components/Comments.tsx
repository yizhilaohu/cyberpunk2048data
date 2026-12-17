/**
 * 评论的界面部件：评论区（列表 + 写评论）、一条评论、写评论的框、合理/存疑表态、评论数小标记、评论篮按钮和浮条。
 *
 * - 内容一律按纯文本显示（React 默认转义，不解析 HTML 或 Markdown，也不把网址变成链接）。
 * - 写评论要顺手：手机上 点「写评论」→ 选类型并输入（第一次的称呼也在这一步）→ 发送，三步。
 * - 前端的诱捕字段和最短填写时间只是挡掉最省事的机器人；真正的限频和权限在数据库里。
 */
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { applyPatch, rowMatches, useComments } from '../comments/CommentsContext.tsx';
import { localTime } from '../comments/export.ts';
import { referenceBody, referenceState, type Reference } from '../comments/reference.ts';
import { KIND_LABEL, targetDirections } from '../comments/target.ts';
import { ACK_TEXT, ACKABLE, COMMENT_STATUSES, COMMENT_TYPES, CommentsError, displayName, isAgentSource, LIMITS, MSG, nicknameReserved, REACTIONS, targetKey, type CommentRow, type CommentStatus, type CommentType, type ListQuery, type ReactionValue, type SegmentSnapshot, type Target } from '../comments/types.ts';
import { segmentById } from '../lib/segments.ts';
import { useData, useHistory } from '../data/DataContext.tsx';
import { useSelection } from '../data/SelectionContext.tsx';
import { directionInfo, skillTitle } from '../lib/model.ts';
import { href, nodeHref, useRoute } from '../router.ts';
import { Icon } from './Icon.tsx';
import { useToast } from './Toast.tsx';
import { Collapse } from './ui.tsx';
// 评论排成串（顶层加回复）的算法在 comments/threads.ts（不依赖 React，MCP 服务也用），这里原样转出。
import { threads } from '../comments/threads.ts';

export { threads };

/** 前端的防机器人设置（测试里可以把最短填写时间调成 0）。 */
export const commentGuards = { minFillMs: 2500 };

const KEY_ASKED = 'qidian.nickname.asked.v1';

export const NOTICE = '评论公开可见；不要写个人隐私；称呼会显示出来。平台不收集邮箱和电话。';

/** 对一段表态或评论时要带的快照：现在这一段的成员（按显示的先后）和数据版本。不是段时为 undefined；数据里已没有这一段时为 null。 */
export function useSegmentSnapshot(target: Target): SegmentSnapshot | null | undefined {
  const { model } = useData();
  const { dataVersion } = useComments();
  return useMemo(() => {
    if (target.kind !== 'segment') return undefined;
    const seg = segmentById(model, target.ids[0] ?? '');
    return seg ? { members: seg.nodes.map((i) => model.bundle.nodes.id[i]!), dataVersion } : null;
  }, [model, target, dataVersion]);
}

const listCache = new WeakMap<object, Map<string, CommentRow[]>>();

/**
 * 一个评论列表：从后端读一次，之后按本机的写操作就地更新（不重新读）；换了账号、点「重试」才重新读。
 * 还在发送或没发出去的评论也并进来。q 为 null 时不读。
 */
export function useCommentList(q: ListQuery | null): { rows: CommentRow[] | null; error: CommentsError | null; loading: boolean; reload(): void } {
  const { api, rev, subscribe, localRows, session } = useComments();
  const qKey = q ? JSON.stringify(q) : '';
  // 同一个列表上次读到的内容：再打开时先显示它（标「正在更新」），读到新的再换。
  // 管理员（看得到隐藏的）和游客分开存；游客、没身份算同一个（拿到游客身份不用重读）。
  const cacheKey = `${session && !session.isAnonymous ? session.userId : ''}|${qKey}`;
  const qRef = useRef(q);
  qRef.current = q;
  const [attempt, setAttempt] = useState(0);
  const [st, setSt] = useState<{ key: string; rows: CommentRow[] | null; error: CommentsError | null; loading: boolean }>(() => ({ key: qKey, rows: (api && listCache.get(api)?.get(cacheKey)) || null, error: null, loading: true }));
  const cacheRef = useRef(cacheKey);
  cacheRef.current = cacheKey;
  useEffect(() => {
    if (!api || !st.rows || st.key !== qKey) return;
    let per = listCache.get(api);
    if (!per) listCache.set(api, (per = new Map()));
    per.set(cacheRef.current, st.rows.filter((r) => !r.local));
  }, [api, st, qKey]);
  useEffect(() => {
    const query = qRef.current;
    if (!api || !query) return;
    let alive = true;
    setSt((s) => (s.key === qKey ? { ...s, error: null, loading: true } : { key: qKey, rows: listCache.get(api)?.get(cacheRef.current) ?? null, error: null, loading: true }));
    api.list(query).then(
      (rows) => {
        if (!alive) return;
        const extra = localRows().filter((r) => rowMatches(query, r) && !rows.some((x) => x.id === r.id));
        setSt({ key: qKey, rows: [...extra, ...rows], error: null, loading: false });
      },
      (e) => {
        if (!alive) return;
        const err = e instanceof CommentsError ? e : new CommentsError('network', MSG.readFail);
        setSt((s) => ({ key: qKey, rows: s.key === qKey ? s.rows : null, error: err, loading: false }));
      },
    );
    return () => {
      alive = false;
    };
  }, [api, qKey, rev, attempt, localRows]);
  useEffect(
    () =>
      subscribe((p) => {
        const query = qRef.current;
        if (!query) return;
        // 列表还没读到（或读不出来）时，本机刚发的评论也要能看到（发送中、没发出去可以重试）。
        setSt((s) => (s.rows ? { ...s, rows: applyPatch(s.rows, p, query) } : p.op === 'upsert' && rowMatches(query, p.row) ? { ...s, rows: [p.row] } : s));
      }),
    [subscribe],
  );
  const same = st.key === qKey;
  return { rows: same ? st.rows : null, error: same ? st.error : null, loading: !same || st.loading, reload: () => setAttempt((a) => a + 1) };
}

/** 评论读不出来：说清楚原因（多半是网络），给个「重试」，并说明图谱照常能看。不显示「还没有评论」，也不一直转圈。 */
export function ReadFailed({ error, onRetry, busy = false }: { error: CommentsError | null; onRetry(): void; busy?: boolean }) {
  const text = !error || error.code === 'network' ? MSG.readFail : error.message;
  return (
    <div className="cm-readfail" role="alert">
      <p className="cm-readfail-main">
        <Icon name="alert" size={16} />
        {text}
      </p>
      <p className="cm-readfail-note">{MSG.readFailNote}</p>
      <button type="button" className="btn btn-sm" onClick={onRetry} disabled={busy}>
        <Icon name="restart" size={14} />
        {busy ? '正在重试…' : '重试'}
      </button>
    </div>
  );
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
  const { status, stats, statsState, mine, react, settings, session } = useComments();
  const snapshot = useSegmentSnapshot(target);
  const toast = useToast();
  if (status === 'off') return null;
  const key = targetKey(target);
  const s = stats.get(key) ?? { comments: 0, agree: 0, doubt: 0 };
  const my = mine.get(key) ?? null;
  // 汇总还没读到、读不出来时不显示数字（显示 0 会误导）。
  const count = (v: ReactionValue) => (statsState !== 'ready' ? null : Math.max(0, v === '合理' ? s.agree : s.doubt));
  const paused = settings.paused && !session?.isAdmin;
  const vote = (v: ReactionValue) => {
    // 数字和按钮立刻变；后端拒绝了会退回去，并说一句为什么。
    void react(target, my === v ? null : v, snapshot ? { members: snapshot.members } : undefined).then((err) => err && toast(err, 'warn'));
  };
  return (
    <span className="cm-react" role="group" aria-label="表态：合理还是存疑">
      {REACTIONS.map((v) => (
        <button
          key={v}
          type="button"
          className={`cm-react-btn is-${v === '合理' ? 'agree' : 'doubt'}`}
          aria-pressed={my === v}
          disabled={paused || status !== 'ready' || snapshot === null}
          title={paused ? '评论现在暂停了' : my === v ? '再点一次撤回' : `觉得${v}`}
          onClick={() => vote(v)}
        >
          <Icon name={v === '合理' ? 'check' : 'alert'} size={14} />
          {v}
          {count(v) === null ? null : <span className="num">{count(v)}</span>}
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
export function Composer({ target, parent, onDone, onCancel, autoFocus = true }: { target?: Target; parent?: CommentRow; onDone?: () => void; onCancel?: () => void; autoFocus?: boolean }) {
  const { api, session, settings, nickname, setNickname, createComment, dataVersion } = useComments();
  const parentId = parent?.id;
  const { model } = useData();
  const { sel } = useSelection();
  const toast = useToast();
  const id = useId();
  const snapshot = useSegmentSnapshot(target ?? { kind: 'node', ids: [] });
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

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!api) return;
    setError(null);
    const who = (showNick ? nick : nickname).trim();
    if (!len) return setError('写点内容再发吧。');
    if (len > LIMITS.body) return setError(`内容最多 ${LIMITS.body} 个字，现在 ${len} 个。`);
    if (!session?.isAdmin && nicknameReserved(who)) {
      setShowNick(true);
      return setError(MSG.nickReserved);
    }
    if (Date.now() - opened.current < commentGuards.minFillMs) return setError('发得太快了，再看一眼内容？');
    if (trap) {
      // 诱捕字段被填了：多半是机器人。装作发出去了，其实什么也不做。
      setBody('');
      onCancel?.();
      return;
    }
    if (showNick) setNickname(nick);
    try {
      localStorage.setItem(KEY_ASKED, '1');
    } catch {
      /* 存不了就算了 */
    }
    // 立刻出现在列表里（发送中）；框马上收起。没发出去时列表里那一条会标出来，可以重试。
    void createComment(
      {
        target: parent ? undefined : target,
        parentId,
        type: reply ? undefined : type,
        body,
        nickname: who,
        authorDirections: [...sel.directions, ...sel.skills].slice(0, LIMITS.authorDirections),
        targetDirections: target ? targetDirections(model, target) : [],
        dataVersion,
        ...(snapshot ? { members: snapshot.members } : {}),
      },
      parent,
    ).then((row) => {
      if (!row) toast(reply ? '回复没发出去，可以在下面点「重试」。' : '评论没发出去，可以在列表里点「重试」。', 'warn');
    });
    setBody('');
    onDone?.();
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
    <form className={`cm-composer${reply ? ' is-reply' : ''}`} onSubmit={submit} aria-label={reply ? '写回复' : '写评论'}>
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
        onChange={(e) => {
          setBody(e.target.value);
          // 改了内容，关于内容的提示就收起来（称呼的提示看称呼）
          if (error && error !== MSG.nickReserved) setError(null);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit(e);
          if (e.key === 'Escape') onCancel?.();
        }}
      />
      {showNick ? (
        <div className="cm-nick">
          <label htmlFor={`${id}-nick`}>称呼</label>
          <input
            id={`${id}-nick`}
            className="input"
            value={nick}
            maxLength={LIMITS.nickname}
            placeholder="可不填，不填显示为「游客-XXXX」"
            onChange={(e) => {
              setNick(e.target.value);
              // 称呼被拦以后，改到能用了提示马上消失；还不能用就留着
              if (error === MSG.nickReserved && (session?.isAdmin || !nicknameReserved(e.target.value))) setError(null);
            }}
            autoComplete="nickname"
            aria-invalid={error === MSG.nickReserved}
          />
        </div>
      ) : null}
      {/* 诱捕字段：人看不到、读屏也跳过，机器人常会填上。 */}
      <div className="cm-trap" aria-hidden="true">
        <label>
          网址
          <input tabIndex={-1} autoComplete="off" value={trap} onChange={(e) => setTrap(e.target.value)} name="website" />
        </label>
      </div>
      <div className="cm-composer-foot">
        <span className={`cm-count num${len > LIMITS.body ? ' is-over' : ''}`}>
          {len} / {LIMITS.body}
        </span>
        {/* 提示放在按钮同一行（原来「以谁的身份发言」的位置），出现和消失时「发送」不跟着上下跳 */}
        {error ? (
          <span className="cm-error cm-foot-error" role="alert">
            {error}
          </span>
        ) : (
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
        )}
        {onCancel ? (
          <button type="button" className="btn btn-sm btn-ghost" onClick={onCancel}>
            取消
          </button>
        ) : null}
        <button type="submit" className="btn btn-sm btn-primary" disabled={!len}>
          {reply ? '回复' : '发送'}
        </button>
      </div>
      {!reply ? <p className="cm-notice">{NOTICE}</p> : null}
    </form>
  );
}

/** 写这条评论之后，对象自己的内容改过没有（老评论没有指纹的不标；对象已不在数据里的也不标，另有说明）。 */
export function useChangedSince(row: CommentRow): string | null {
  const h = useHistory();
  const { model } = useData();
  return useMemo(() => {
    if (row.parentId || row.local) return null;
    const id = row.targetIds[0] ?? '';
    if (row.targetKind === 'segment') {
      if (!row.members.length) return null;
      const seg = segmentById(model, id);
      if (!seg) return null;
      const now = seg.nodes.map((i) => model.bundle.nodes.id[i]!);
      return now.length === row.members.length && now.every((x, k) => x === row.members[k]) ? null : '写这条评论之后，这一段的节点变过';
    }
    if (!row.targetFp || !h) return null;
    const cur = h.fp(row.targetKind, id);
    if (!cur || cur === row.targetFp) return null;
    return `写这条评论之后，这个${KIND_LABEL[row.targetKind]}改过`;
  }, [row, h, model]);
}

/** 一条评论（和它下面的回复）。origin 是「原来评的是 N123」这类说明（并入的节点的评论）。 */
export function CommentItem({ row, replies = [], showTarget, origin }: { row: CommentRow; replies?: CommentRow[]; showTarget?: React.ReactNode; origin?: React.ReactNode }) {
  const { api, session, editComment, removeComment, setCommentStatus, setCommentHidden, retryComment, discardComment, ackComment } = useComments();
  const toast = useToast();
  const changed = useChangedSince(row);
  const [mode, setMode] = useState<'view' | 'edit' | 'reply' | 'confirm'>('view');
  const [disputed, setDisputed] = useState(false);
  const [draft, setDraft] = useState(row.body);
  const mineRow = !!session && session.userId === row.authorId;
  const admin = !!session?.isAdmin;
  const top = !row.parentId;
  const pending = row.local?.state === 'sending' || row.local?.state === 'saving';
  const failed = row.local?.state === 'failed';

  /** 先在本机生效，失败时退回并说一句。 */
  const act = (p: Promise<string | null>) => {
    setMode('view');
    void p.then((err) => err && toast(err, 'warn'));
  };

  return (
    <li className={`cm-item${top ? '' : ' is-reply'}${row.hidden ? ' is-hidden' : ''}${row.deleted ? ' is-deleted' : ''}${pending ? ' is-pending' : ''}${failed ? ' is-failed' : ''}`} data-comment={row.id}>
      <div className="cm-head">
        {top && row.type ? <span className="chip chip-outline cm-type-chip">{row.type}</span> : null}
        {top && row.status !== '待处理' ? <span className={`chip cm-status is-${COMMENT_STATUSES.indexOf(row.status)}`}>{row.status}</span> : null}
        {/* 管理员没填称呼时，名字就是标记本身，不重复写两遍 */}
        {row.byAdmin && !row.nickname.trim() ? null : <span className="cm-name">{displayName(row)}</span>}
        {row.byAdmin ? (
          <span className="cm-admin-badge" title="这条是管理员写的（由评论服务标上，别人冒充不了）">
            <Icon name="shield" size={12} />
            管理员
          </span>
        ) : null}
        {isAgentSource(row.source) ? (
          <span className="cm-agent-badge" title="这条是访客经自己的 AI 助手写的（由接入工具自己声明，方便筛选，不是防伪）">
            经由 AI 助手
          </span>
        ) : null}
        {mineRow ? <span className="cm-you">（我）</span> : null}
        <AuthorDirs ids={row.authorDirections} />
        {row.local?.state === 'sending' ? (
          <span className="cm-sending" role="status">
            发送中…
          </span>
        ) : row.local?.state === 'saving' ? (
          <span className="cm-sending" role="status">
            保存中…
          </span>
        ) : failed ? null : (
          <time className="cm-time" dateTime={row.createdAt} title={localTime(row.createdAt)}>
            {relTime(row.createdAt)}
          </time>
        )}
        {row.editedAt && !row.deleted ? <span className="cm-edited">已编辑</span> : null}
        {changed ? (
          <span className="cm-changed" title={`写的时候数据版本是 ${row.dataVersion || '（没记）'}`}>
            {changed}
          </span>
        ) : null}
        {row.hidden ? <span className="cm-hidden-tag">{admin ? '已隐藏' : '已隐藏（只有你和管理员看得到）'}</span> : null}
      </div>
      {origin ? <div className="cm-origin">{origin}</div> : null}
      {showTarget ? <div className="cm-target">{showTarget}</div> : null}
      {top && (row.tags.length || row.flaggedIds.length || (admin && row.members.length)) ? <SegmentDetailLine row={row} members={admin} /> : null}
      {mode === 'edit' ? (
        <form
          className="cm-edit"
          onSubmit={(e) => {
            e.preventDefault();
            if (draft.trim()) act(editComment(row, draft));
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
            <button type="submit" className="btn btn-sm btn-primary" disabled={!draft.trim()}>
              保存
            </button>
          </div>
        </form>
      ) : row.deleted ? (
        <p className="cm-body is-deleted">（已删除）</p>
      ) : row.reference ? (
        <>
          <ReferenceCard reference={row.reference} status={row.status} />
          {/* 正文是按固定格式生成的，和上面的内容一样；作者改过正文时才另外显示 */}
          {row.body.trim() !== referenceBody(row.reference) ? <p className="cm-body">{row.body}</p> : null}
        </>
      ) : (
        <p className="cm-body">{row.body}</p>
      )}
      {top && !row.deleted && !row.local ? (
        <AckLine
          row={row}
          mine={mineRow}
          onAck={(v) => {
            if (v === 'disputed') {
              // 状态回到「待处理」，接着请作者写一句哪里还不对。
              setDisputed(true);
              setMode('reply');
            }
            void ackComment(row, v).then((err) => {
              if (err) {
                setDisputed(false);
                toast(err, 'warn');
              } else toast(v === 'confirmed' ? '已确认，谢谢！' : '已告诉管理员还有问题，状态回到「待处理」。');
            });
          }}
        />
      ) : null}
      {disputed && mode === 'reply' ? <p className="cm-ack-hint">请在下面写一句哪里还不对，管理员会再看。</p> : null}
      {failed ? (
        <div className="cm-failed" role="alert">
          <span>没发出去：{row.local?.error ?? MSG.generic}</span>
          <button type="button" className="linkish small" onClick={() => retryComment(row.id)}>
            重试
          </button>
          <button type="button" className="linkish small" onClick={() => discardComment(row.id)}>
            放弃
          </button>
        </div>
      ) : null}
      {!row.deleted && !row.local && mode !== 'edit' ? (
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
                  <button type="button" className="linkish small is-danger" onClick={() => act(removeComment(row))}>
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
                  <select className="input input-sm" value={row.status} onChange={(e) => act(setCommentStatus(row, e.target.value as CommentStatus))}>
                    {COMMENT_STATUSES.map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                </label>
              ) : null}
              <button type="button" className="linkish small" onClick={() => act(setCommentHidden(row, !row.hidden))}>
                {row.hidden ? '取消隐藏' : '隐藏'}
              </button>
            </span>
          ) : null}
        </div>
      ) : null}
      <Collapse open={mode === 'reply'}>
        {mode === 'reply' ? (
          <Composer
            parent={row}
            onDone={() => {
              setMode('view');
              setDisputed(false);
            }}
            onCancel={() => {
              setMode('view');
              setDisputed(false);
            }}
          />
        ) : null}
      </Collapse>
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

/**
 * 回应和作者的确认：
 * - 作者点过的，所有人都看得到「作者已确认」或「作者认为还有问题」；
 * - 管理员发布后记下了回应的，给一个看改动的链接；
 * - 作者本人、状态是「已采纳」或「已解决」时，可以点「确认，没问题」或「还有问题」（只能作者本人，数据库里也这么查）。
 */
export function AckLine({ row, mine, onAck }: { row: CommentRow; mine: boolean; onAck(v: 'confirmed' | 'disputed'): void }) {
  const can = mine && ACKABLE.includes(row.status);
  const ack = row.authorAck ?? '';
  if (!can && !ack && !row.resolvedCommit) return null;
  return (
    <div className={`cm-ack${ack ? ` is-${ack}` : ''}`}>
      {ack ? (
        <span className="cm-ack-tag">
          <Icon name={ack === 'confirmed' ? 'check' : 'info'} size={12} />
          {ACK_TEXT[ack]}
        </span>
      ) : null}
      {row.resolvedCommit ? (
        <a className="small" href={href(`version/${row.resolvedCommit}`, row.resolvedFocus?.length ? { focus: row.resolvedFocus.join(',') } : undefined)}>
          看这次改动
        </a>
      ) : null}
      {can ? (
        <span className="cm-ack-actions" role="group" aria-label="确认回应">
          {ack !== 'confirmed' ? (
            <button type="button" className="btn btn-sm btn-primary" onClick={() => onAck('confirmed')}>
              确认，没问题
            </button>
          ) : null}
          <button type="button" className="btn btn-sm" onClick={() => onAck('disputed')}>
            还有问题
          </button>
        </span>
      ) : null}
    </div>
  );
}

/** 对一段的评论：选的原因和在小图上点出的节点。 */
function SegmentDetailLine({ row, members = false }: { row: CommentRow; members?: boolean }) {
  const { model } = useData();
  const name = (id: string) => {
    const i = model.indexOf.get(id);
    return i === undefined ? `${id}（数据里已没有）` : model.bundle.nodes.name[i] || id;
  };
  return (
    <div className="cm-seg-detail">
      {row.tags.length ? (
        <span className="cm-seg-tags">
          {row.tags.map((t) => (
            <span key={t} className="chip chip-warn">
              {t}
            </span>
          ))}
        </span>
      ) : null}
      {members && row.members.length ? (
        <span className="cm-seg-members" title="写这条评论时这一段的成员">
          当时的成员：<span className="mono">{row.members.join('、')}</span>
        </span>
      ) : null}
      {row.flaggedIds.length ? (
        <span className="cm-seg-flagged">
          点出的节点：
          {row.flaggedIds.map((id, k) => (
            <span key={id}>
              {k ? '、' : ''}
              <a href={nodeHref(id)}>{name(id)}</a>
            </span>
          ))}
        </span>
      ) : null}
    </div>
  );
}

/**
 * 文献建议排成一小块：种类、标题、作者、年份、出处、网址、DOI、它支持的说法。
 * 一律标「待核实」，管理员把状态改成「已采纳」后才是「已核实采纳」。网址只当文字显示，不做成链接
 * （游客和 AI 助手都能写，做成链接就是给垃圾链接开门），可以选中复制。
 */
export function ReferenceCard({ reference: r, status }: { reference: Reference; status: string }) {
  const state = referenceState(status);
  const rows: [string, string][] = [];
  if (r.authors) rows.push(['作者', r.authors]);
  if (r.year !== undefined) rows.push(['年份', String(r.year)]);
  if (r.venue) rows.push(['出处', r.venue]);
  return (
    <div className="cm-ref">
      <div className="cm-ref-head">
        <Icon name="book" size={13} />
        <span className="cm-ref-kind">文献建议 · {r.kind}</span>
        <span className={`cm-ref-state${state === '已核实采纳' ? ' is-ok' : ''}`}>{state}</span>
      </div>
      <p className="cm-ref-title">{r.title}</p>
      {rows.length || r.url || r.doi ? (
        <dl className="cm-ref-meta">
          {rows.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
          {r.url ? (
            <div>
              <dt>网址</dt>
              <dd className="cm-ref-url mono">{r.url}</dd>
            </div>
          ) : null}
          {r.doi ? (
            <div>
              <dt>DOI</dt>
              <dd className="mono">{r.doi}</dd>
            </div>
          ) : null}
        </dl>
      ) : null}
      <p className="cm-ref-claim">
        <span className="muted">支持的说法：</span>
        {r.claim}
      </p>
      {r.note ? <p className="cm-ref-note">{r.note}</p> : null}
    </div>
  );
}

/**
 * 一个对象的评论区：标题、表态、写评论、列表（已解决的默认折叠）。节点的评论区还带上并入它的节点的评论和表态。
 * closed：对象已经不在了（删除、并入别的节点），不再收新的顶层评论，只能回复；在「写评论」的位置放这句说明。
 */
export function CommentSection({
  target,
  title = '评论',
  compact = false,
  groupsFor,
  hideReactions = false,
  closed,
}: {
  target: Target;
  title?: string;
  compact?: boolean;
  groupsFor?: string;
  hideReactions?: boolean;
  closed?: React.ReactNode;
}) {
  const { status, stats, statsState } = useComments();
  const h = useHistory();
  const key = targetKey(target);
  // 并入这个节点的旧节点：它们的评论也列在这里，标「原来评的是 N123」。
  const merged = useMemo(() => (target.kind === 'node' && h ? h.mergedInto(target.ids[0] ?? '') : []), [target, h]);
  const keys = useMemo(() => [key, ...merged.map((id) => targetKey({ kind: 'node', ids: [id] }))], [key, merged]);
  const list$ = useCommentList(status === 'ready' ? (keys.length > 1 ? { targetKeys: keys } : { targetKey: key }) : null);
  const groups$ = useCommentList(status === 'ready' && groupsFor ? { inGroupWith: groupsFor, limit: 50 } : null);
  const groupRows = useMemo(() => (groups$.rows ?? []).filter((x) => !x.parentId && !x.deleted), [groups$.rows]);
  const [writing, setWriting] = useState(false);
  const headId = useId();

  const rows = list$.rows;
  const list = useMemo(() => threads(rows ?? []), [rows]);
  const open = list.filter((t) => t.top.status !== '已解决');
  const solved = list.filter((t) => t.top.status === '已解决');
  const counted = statsState === 'ready' ? keys.reduce((a, k) => a + (stats.get(k)?.comments ?? 0), 0) : null;
  const n = counted ?? (rows ? list.reduce((a, t) => a + (t.top.deleted ? 0 : 1) + t.replies.length, 0) : null);
  const origin = (r: CommentRow) =>
    r.targetKey === key ? undefined : (
      <>
        原来评的是{' '}
        <a href={`#/node/${r.targetIds[0]}`} data-full="">
          {r.targetIds[0]}
        </a>
        （已并入这里）
      </>
    );
  const mergedVotes = merged
    .map((id) => ({ id, s: stats.get(targetKey({ kind: 'node', ids: [id] })) }))
    .filter((x) => x.s && (x.s.agree || x.s.doubt));

  return (
    <section className={`card cm-section${compact ? ' is-compact' : ''}`} aria-labelledby={headId}>
      <header className="cm-section-head">
        <h2 id={headId} className="cm-title">
          <Icon name="chat" size={18} />
          {title}
          {status !== 'off' && n !== null ? <span className="num cm-title-n">{n}</span> : null}
        </h2>
        {hideReactions ? null : <ReactionBar target={target} />}
        {closed && status !== 'off' ? (
          <span className="cm-closed">{closed}</span>
        ) : status === 'ready' && !writing ? (
          <button type="button" className="btn btn-sm btn-primary cm-write" onClick={() => setWriting(true)}>
            <Icon name="chat" size={14} />
            写评论
          </button>
        ) : null}
      </header>
      {mergedVotes.length && !hideReactions ? (
        <p className="cm-merged-votes">
          并入这里的节点原来的表态（分开算）：
          {mergedVotes.map(({ id, s }, k) => (
            <span key={id}>
              {k ? '；' : ''}
              {id} 合理 <span className="num">{s!.agree}</span> · 存疑 <span className="num">{s!.doubt}</span>
            </span>
          ))}
        </p>
      ) : null}
      {status === 'off' ? (
        <CommentsOff compact={compact} />
      ) : status === 'loading' ? (
        <p className="muted small">正在连接评论服务……</p>
      ) : status === 'error' ? (
        <p className="cm-error">评论服务连不上，请稍后再试。</p>
      ) : (
        <>
          <Collapse open={writing && !closed}>{writing && !closed ? <Composer target={target} onDone={() => setWriting(false)} onCancel={() => setWriting(false)} /> : null}</Collapse>
          {list$.error && !rows?.length ? (
            <ReadFailed error={list$.error} onRetry={list$.reload} busy={list$.loading} />
          ) : rows === null ? (
            <ListSkeleton lines={2} />
          ) : list.length === 0 && !writing ? (
            <p className="cm-empty">{closed ? '还没有评论。' : '还没有评论。您熟悉这一块的话，写一句就很有用。'}</p>
          ) : (
            <ol className="plain cm-list">
              {open.map((t) => (
                <CommentItem key={t.top.id} row={t.top} replies={t.replies} origin={origin(t.top)} />
              ))}
            </ol>
          )}
          {list$.error && rows?.length ? <ReadFailed error={list$.error} onRetry={list$.reload} busy={list$.loading} /> : null}
          {solved.length ? <SolvedFold items={solved} origin={origin} /> : null}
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

/** 评论还没载入时的骨架。items 时画成一条条评论的样子（整页的列表用）。 */
export function ListSkeleton({ lines = 3, items = false }: { lines?: number; items?: boolean }) {
  const widths = ['60%', '85%', '45%', '75%', '55%'];
  if (items)
    return (
      <div className="cm-skeleton-items" role="status" aria-label="正在载入评论">
        {Array.from({ length: lines }, (_, k) => (
          <div key={k} className="cm-skeleton-item">
            <span className="skeleton-line" style={{ width: '28%' }} />
            <span className="skeleton-line" style={{ width: widths[k % widths.length] }} />
            <span className="skeleton-line" style={{ width: widths[(k + 2) % widths.length] }} />
          </div>
        ))}
      </div>
    );
  return (
    <div className="skeleton cm-skeleton" role="status" aria-label="正在载入评论">
      {Array.from({ length: lines }, (_, k) => (
        <span key={k} className="skeleton-line" style={{ width: widths[k % widths.length] }} />
      ))}
    </div>
  );
}

function SolvedFold({ items, origin }: { items: { top: CommentRow; replies: CommentRow[] }[]; origin?: (r: CommentRow) => React.ReactNode }) {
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
            <CommentItem key={t.top.id} row={t.top} replies={t.replies} origin={origin?.(t.top)} />
          ))}
        </ol>
      </Collapse>
    </div>
  );
}

/** 节点卡、预览面板上的一行：评论数、表态，点「评论」展开评论区。 */
export function CommentsInline({ target, hideReactions = false, label = '评论' }: { target: Target; hideReactions?: boolean; label?: string }) {
  const { status } = useComments();
  const [open, setOpen] = useState(false);
  const id = useId();
  if (status === 'off') return <CommentsOff compact />;
  return (
    <div className="cm-inline">
      <div className="cm-inline-row">
        <button type="button" className="btn btn-sm cm-inline-open" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}>
          <Icon name="chat" size={14} />
          {label}
          <CommentBadge target={target} />
        </button>
        {hideReactions ? null : <ReactionBar target={target} />}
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
