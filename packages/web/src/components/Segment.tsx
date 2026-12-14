/**
 * 「逐段看」的段卡片：对一小段图整体表态。
 *
 * - 顶上：进度、段的种类、标题、年份范围。
 * - 小图：这一段的节点按时间排开（宽屏从左到右，窄屏从上到下）；两头各放最多 3 个调淡的相邻门槛作背景。
 *   门槛段是「台阶 → … → 门槛」，门槛引出的事件另起一排；时间线段按年份排成一列，之间有线就画线、没有线只按年份排。
 *   线的颜色和线型沿用全站图例。点小方框开预览面板，不离开当前页。
 * - 提问「这一段整体上说得通吗？」合理 / 存疑。点存疑后就地展开：多选原因、在小图上点出有问题的节点、可选的一句话，再发送。
 *   只点了存疑、什么都不选也可以，存疑本身已经记下。手机上三步：点存疑 → 点一个原因 → 发送。
 * - 对一段的表态和评论都带上当时这一段的成员快照和数据版本（段是现算的，数据变了成员会变）。
 */
import { createPortal } from 'react-dom';
import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { useComments } from '../comments/CommentsContext.tsx';
import { segmentHref } from '../comments/target.ts';
import { MSG, nicknameReserved, REACTIONS, SEGMENT_REASONS, targetKey, type ReactionValue, type Target } from '../comments/types.ts';
import { useData } from '../data/DataContext.tsx';
import { useSelection } from '../data/SelectionContext.tsx';
import { ROLE_LABEL } from '../lib/derive.ts';
import { yearText } from '../lib/model.ts';
import { inhibitsOf, linkBetween, neighborThresholds, segmentDirections, segmentLinks, segmentOf, segmentYearsText, shownMembers, type Segment, type SegmentLink } from '../lib/segments.ts';
import { relationKey, relationText } from '../lib/vocab.ts';
import { nodeHref } from '../router.ts';
import { CommentsInline, CommentsOff, useSegmentSnapshot } from './Comments.tsx';
import { Icon } from './Icon.tsx';
import { useToast } from './Toast.tsx';
import { Collapse, RelTag, StatusDot, TypeChip } from './ui.tsx';

const KEY_ASKED = 'qidian.nickname.asked.v1';

export const segmentTarget = (seg: Segment | string): Target => ({ kind: 'segment', ids: [typeof seg === 'string' ? seg : seg.id] });

// ---------------------------------------------------------------- 小图

function NodeBox({ n, big, flagMode, flagged, onFlag, role, note }: { n: number; big?: boolean; flagMode: boolean; flagged: boolean; onFlag(id: string): void; role?: string; note?: ReactNode }) {
  const { model } = useData();
  const { mine } = useComments();
  const b = model.bundle.nodes;
  const id = b.id[n]!;
  const vote = mine.get(`node:${id}`);
  const inner = (
    <>
      {note ? <span className="sg-node-note">{note}</span> : null}
      <span className="sg-node-top">
        <TypeChip type={b.type[n]!} />
        <span className="num sg-node-year">{yearText(model, n)}</span>
        {role ? <span className="sg-node-role">{role}</span> : null}
      </span>
      <span className="sg-node-name">{b.name[n] || id}</span>
      <span className="sg-node-foot">
        <StatusDot status={b.status[n]!} />
        {flagged ? <span className="sg-flag-tag">有问题</span> : null}
      </span>
      {vote ? (
        <span className={`sg-node-vote is-${vote === '合理' ? 'agree' : 'doubt'}`} title={`您对这个节点表过态：${vote}`}>
          {vote}
        </span>
      ) : null}
    </>
  );
  return (
    <li className={`sg-node${big ? ' is-threshold' : ''}${flagged ? ' is-flagged' : ''}${flagMode ? ' is-picking' : ''}`} data-node={id}>
      {flagMode ? (
        <button type="button" className="sg-node-btn" aria-pressed={flagged} onClick={() => onFlag(id)} aria-label={`${flagged ? '取消标出' : '标出有问题'}：${b.name[n] || id}`}>
          {inner}
        </button>
      ) : (
        <a className="sg-node-btn" href={nodeHref(id)} aria-label={`预览：${b.name[n] || id}，${yearText(model, n)}`}>
          {inner}
        </a>
      )}
    </li>
  );
}

/** 两个方框之间的线：有线就按关系画（颜色和线型随图例），没线时用浅色点线，写明「下一级」或「按年份」。 */
function Connector({ link, fallback, reverse }: { link: SegmentLink | null; fallback: string; reverse?: boolean }) {
  if (!link) {
    return (
      <li className="sg-link rel-none" aria-hidden="true">
        <span className="sg-link-line" />
        <span className="sg-link-text">{fallback}</span>
      </li>
    );
  }
  const k = relationKey(link.relation);
  return (
    <li className={`sg-link rel-${k}${reverse ? ' is-reverse' : ''}`}>
      <span className="sg-link-line" />
      <span className="sg-link-text">
        {relationText(link.relation)}
        {reverse ? '（反向）' : ''}
      </span>
    </li>
  );
}

function Neighbors({ side, list, more }: { side: 'up' | 'down'; list: { node: number; relation: string }[]; more: number }) {
  const { model } = useData();
  const b = model.bundle.nodes;
  if (!list.length) return null;
  return (
    <div className={`sg-nb sg-nb-${side}`}>
      <span className="sg-nb-label">{side === 'up' ? '接在它前面的门槛' : '它通向的门槛'}</span>
      <ul className="plain sg-nb-list">
        {list.map((x) => (
          <li key={x.node} className={`sg-nb-box rel-${relationKey(x.relation)}`}>
            <a href={nodeHref(b.id[x.node]!)} className="sg-nb-name">
              {b.name[x.node] || b.id[x.node]}
            </a>
            <span className="sg-nb-meta">
              <span className="num">{yearText(model, x.node)}</span>
              <RelTag relation={x.relation} text={side === 'up' ? `${relationText(x.relation)}这一段` : `这一段${relationText(x.relation)}它`} />
            </span>
          </li>
        ))}
        {more ? <li className="sg-nb-more">另有 {more} 个</li> : null}
      </ul>
    </div>
  );
}

export function SegmentGraph({ seg, flagMode, flagged, onFlag }: { seg: Segment; flagMode: boolean; flagged: ReadonlySet<string>; onFlag(id: string): void }) {
  const { model } = useData();
  const b = model.bundle.nodes;
  const [all, setAll] = useState(false);
  const links = useMemo(() => segmentLinks(model, seg), [model, seg]);
  const nb = useMemo(() => neighborThresholds(model, seg), [model, seg]);
  const shown = shownMembers(seg, all);
  const visible = new Set(shown.nodes);
  const box = (n: number, extra: { big?: boolean; role?: string; note?: ReactNode } = {}) => <NodeBox key={n} n={n} flagMode={flagMode} flagged={flagged.has(b.id[n]!)} onFlag={onFlag} {...extra} />;
  /** 事件和门槛之间的线，写在事件方框顶上（事件之间互不相连，不画成一串）。 */
  const eventNote = (e: number): ReactNode => {
    const l = linkBetween(links, seg.threshold, e);
    if (!l) return <span className="sg-note-none">和门槛之间没有线</span>;
    return <RelTag relation={l.relation} text={l.from === seg.threshold ? `门槛${relationText(l.relation)}它` : `它${relationText(l.relation)}门槛`} />;
  };
  const conn = (a: number, c: number, fallback: string) => {
    const l = linkBetween(links, a, c);
    return <Connector key={`l${a}-${c}`} link={l} fallback={fallback} reverse={!!l && l.from === c && l.to === a} />;
  };

  let chain: number[];
  let events: number[] = [];
  if (seg.kind === 'threshold') {
    chain = [...seg.steps, seg.threshold];
    events = seg.events.filter((e) => visible.has(e));
  } else chain = shown.nodes;

  return (
    <div className={`sg-graph${flagMode ? ' is-picking' : ''}`}>
      <Neighbors side="up" list={nb.up} more={nb.upMore} />
      <ol className="plain sg-chain" aria-label={seg.kind === 'threshold' ? '台阶到门槛' : '按年份排的节点'}>
        {chain.map((n, k) => (
          <Fragment key={n}>
            {k > 0 ? conn(chain[k - 1]!, n, seg.kind === 'threshold' ? '下一级' : '按年份') : null}
            {box(n, { big: n === seg.threshold })}
          </Fragment>
        ))}
      </ol>
      {seg.kind === 'timeline' && shown.hidden ? (
        <button type="button" className="linkish small sg-more" onClick={() => setAll(true)}>
          还有 {shown.hidden} 个节点
        </button>
      ) : null}
      {events.length ? (
        <div className="sg-events">
          <span className="sg-events-label">
            <Icon name="branch" size={14} />
            门槛引出的事件
          </span>
          <ol className="plain sg-events-grid">
            {events.map((e) => {
              const role = model.bundle.derived.attachRole[e] as 0 | 1 | 2 | 3 | 4;
              const inh = inhibitsOf(model, e).length;
              return box(e, {
                role: role ? ROLE_LABEL[role] : undefined,
                note: (
                  <>
                    {eventNote(e)}
                    {inh ? <RelTag relation="抑制" text={`还抑制 ${inh} 个节点`} /> : null}
                  </>
                ),
              });
            })}
          </ol>
          {shown.hidden && seg.kind === 'threshold' ? (
            <button type="button" className="linkish small sg-more" onClick={() => setAll(true)}>
              还有 {shown.hidden} 个事件
            </button>
          ) : null}
        </div>
      ) : null}
      <Neighbors side="down" list={nb.down} more={nb.downMore} />
    </div>
  );
}

// ---------------------------------------------------------------- 表态和「哪里有问题」

function topReason(reasons: Record<string, number> | undefined): [string, number] | null {
  if (!reasons) return null;
  const list = Object.entries(reasons).sort((a, b) => b[1] - a[1] || SEGMENT_REASONS.indexOf(a[0] as never) - SEGMENT_REASONS.indexOf(b[0] as never));
  return list[0] ?? null;
}

function SegmentVote({ seg, flagged, clearFlags, detailOpen, setDetailOpen }: { seg: Segment; flagged: ReadonlySet<string>; clearFlags(): void; detailOpen: boolean; setDetailOpen(v: boolean): void }) {
  const { model } = useData();
  const { sel } = useSelection();
  const { status, api, stats, statsState, mine, react, createComment, settings, session, nickname, setNickname, dataVersion } = useComments();
  const toast = useToast();
  const target = useMemo(() => segmentTarget(seg), [seg]);
  const snapshot = useSegmentSnapshot(target);
  const key = targetKey(target);
  const s = stats.get(key) ?? { comments: 0, agree: 0, doubt: 0 };
  const my = mine.get(key) ?? null;
  const [tags, setTags] = useState<string[]>([]);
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
  const id = useId();
  if (status === 'off') return <CommentsOff compact />;
  const shownVote = my;
  const count = (v: ReactionValue) => (statsState !== 'ready' ? null : Math.max(0, v === '合理' ? s.agree : s.doubt));
  const paused = settings.paused && !session?.isAdmin;

  // 数字和按钮立刻变；后端拒绝了会退回去。
  const vote = (v: ReactionValue) => {
    if (!api || !snapshot) return;
    const next = shownVote === v ? null : v;
    setDetailOpen(next === '存疑');
    if (next !== '存疑') clearFlags();
    void react(target, next, { members: snapshot.members }).then((err) => {
      if (!err) return;
      toast(err, 'warn');
      setDetailOpen(false);
    });
  };

  const send = () => {
    if (!api || !snapshot) return;
    setError(null);
    if (trap) {
      // 诱捕字段被填了：多半是机器人。装作发出去了。
      setDetailOpen(false);
      return;
    }
    if (!tags.length && !flagged.size && !body.trim()) {
      setDetailOpen(false);
      toast('存疑已经记下了。');
      return;
    }
    const who = (asked ? nickname : nick).trim();
    if (!session?.isAdmin && nicknameReserved(who)) return setError(MSG.nickReserved);
    if (!asked) setNickname(nick);
    try {
      localStorage.setItem(KEY_ASKED, '1');
    } catch {
      /* 存不了就算了 */
    }
    // 立刻收起、立刻出现在这一段的评论里（发送中）；没发出去时那一条会标出来，可以重试。
    void createComment({
      target,
      type: '质疑',
      body: body.trim(),
      nickname: who,
      authorDirections: [...sel.directions, ...sel.skills].slice(0, 30),
      targetDirections: segmentDirections(model, seg),
      dataVersion,
      members: snapshot.members,
      tags,
      flaggedIds: [...flagged].filter((f) => snapshot.members.includes(f)),
    }).then((row) => toast(row ? '意见已发出，谢谢。' : '意见没发出去，可以在这一段的评论里点「重试」。', row ? undefined : 'warn'));
    setTags([]);
    setBody('');
    clearFlags();
    setDetailOpen(false);
  };

  const top = topReason(s.reasons);
  return (
    <div className="sg-vote">
      <p className="sg-q" id={`${id}-q`}>
        这一段整体上说得通吗？
      </p>
      <div className="sg-vote-btns" role="group" aria-labelledby={`${id}-q`}>
        {REACTIONS.map((v) => (
          <button
            key={v}
            type="button"
            className={`btn sg-vote-btn is-${v === '合理' ? 'agree' : 'doubt'}`}
            aria-pressed={shownVote === v}
            aria-expanded={v === '存疑' ? detailOpen : undefined}
            disabled={paused || status !== 'ready' || !snapshot}
            title={paused ? '评论现在暂停了' : shownVote === v ? '再点一次撤回' : undefined}
            onClick={() => vote(v)}
          >
            <Icon name={v === '合理' ? 'check' : 'alert'} size={16} />
            {v}
            {count(v) === null ? null : <span className="num sg-vote-n">{count(v)}</span>}
          </button>
        ))}
      </div>
      {s.agree + s.doubt || top ? (
        <p className="sg-summary">
          合理 <span className="num">{s.agree}</span> · 存疑 <span className="num">{s.doubt}</span>
          {top ? (
            <>
              {' '}· 被选得最多的原因：<strong>{top[0]}</strong>（<span className="num">{top[1]}</span> 人）
            </>
          ) : null}
        </p>
      ) : null}
      {paused ? <p className="cm-paused">评论现在暂停了，过一阵再来。</p> : null}
      <Collapse open={detailOpen}>
        {detailOpen ? (
          <form
            className="sg-detail"
            onSubmit={(e) => {
              e.preventDefault();
              send();
            }}
            aria-label="这一段哪里有问题"
          >
            <p className="sg-detail-head">哪里有问题？可以多选，也可以都不选。</p>
            <div className="sg-reasons" role="group" aria-label="哪里有问题">
              {SEGMENT_REASONS.map((r) => (
                <button key={r} type="button" className="cm-type" role="checkbox" aria-checked={tags.includes(r)} onClick={() => setTags((t) => (t.includes(r) ? t.filter((x) => x !== r) : [...t, r]))}>
                  {r}
                </button>
              ))}
            </div>
            <p className="sg-pick-hint">
              <Icon name="target" size={14} />
              在上面的小图上点出有问题的节点（再点取消）
              {flagged.size ? (
                <>
                  ：已点出 <span className="num">{flagged.size}</span> 个
                </>
              ) : '。'}
            </p>
            <label htmlFor={`${id}-body`} className="visually-hidden">
              具体意见
            </label>
            <textarea
              id={`${id}-body`}
              className="input cm-textarea"
              rows={2}
              value={body}
              maxLength={2000}
              placeholder="可选：一句话说说具体哪里不对。"
              onChange={(e) => {
                setBody(e.target.value);
                if (error && error !== MSG.nickReserved) setError(null);
              }}
            />
            {!asked ? (
              <div className="cm-nick">
                <label htmlFor={`${id}-nick`}>称呼</label>
                <input
                  id={`${id}-nick`}
                  className="input"
                  value={nick}
                  maxLength={24}
                  placeholder="可不填，不填显示为「游客-XXXX」"
                  onChange={(e) => {
                    setNick(e.target.value);
                    // 称呼被拦以后，改到能用了提示马上消失；还不能用就留着
                    if (error === MSG.nickReserved && (session?.isAdmin || !nicknameReserved(e.target.value))) setError(null);
                  }}
                  aria-invalid={error === MSG.nickReserved}
                />
              </div>
            ) : null}
            <div className="cm-trap" aria-hidden="true">
              <label>
                网址
                <input tabIndex={-1} autoComplete="off" value={trap} onChange={(e) => setTrap(e.target.value)} name="website" />
              </label>
            </div>
            <div className="cm-composer-foot">
              {error ? (
                <span className="cm-error cm-foot-error" role="alert">
                  {error}
                </span>
              ) : (
                <span className="cm-as">存疑已经记下；下面这些是补充。</span>
              )}
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setDetailOpen(false)}>
                收起
              </button>
              <button type="submit" className="btn btn-sm btn-primary">
                发送
              </button>
            </div>
            <p className="cm-notice">评论公开可见；不要写个人隐私；称呼会显示出来。平台不收集邮箱和电话。</p>
          </form>
        ) : null}
      </Collapse>
    </div>
  );
}

// ---------------------------------------------------------------- 段卡片

export function SegmentCard({ seg, progress, className = '', showComments = true }: { seg: Segment; progress?: { at: number; total: number }; className?: string; showComments?: boolean }) {
  const [detailOpen, setDetailOpen] = useState(false);
  const [flagged, setFlagged] = useState<Set<string>>(() => new Set());
  const titleId = useId();
  const toggle = (id: string) =>
    setFlagged((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  return (
    <article className={`sgcard card ${className}`} aria-labelledby={titleId} aria-roledescription="段卡片" data-segment={seg.id}>
      <div className="sg-top">
        {progress ? (
          <span className="sg-progress">
            第 <span className="num">{progress.at + 1}</span> / <span className="num">{progress.total}</span> 段
          </span>
        ) : null}
        <span className={`chip ${seg.kind === 'threshold' ? 'chip-sim' : 'chip-accent'} sg-kind`}>{seg.kindLabel}</span>
        <span className="num sg-years">{segmentYearsText(seg)}</span>
        <span className="mono muted sg-id">{seg.id}</span>
      </div>
      <h2 className="sg-title" id={titleId}>
        {seg.title}
      </h2>
      <p className="sg-note">
        {seg.kind === 'threshold'
          ? `${seg.steps.length ? `${seg.steps.length} 级台阶通向门槛` : '没有台阶'}${seg.events.length ? `，门槛引出 ${seg.events.length} 个事件` : ''}。点一个方框先看预览。`
          : '方向时间线不是阶梯：相邻两张之间不一定有线，也不表示一级接一级。点一个方框先看预览。'}
      </p>
      <SegmentGraph seg={seg} flagMode={detailOpen} flagged={flagged} onFlag={toggle} />
      <SegmentVote seg={seg} flagged={flagged} clearFlags={() => setFlagged(new Set())} detailOpen={detailOpen} setDetailOpen={setDetailOpen} />
      {showComments ? (
        <div className="sg-comments">
          <CommentsInline target={segmentTarget(seg)} hideReactions label="这一段的评论" />
        </div>
      ) : null}
    </article>
  );
}

// ---------------------------------------------------------------- 一行汇总、抽屉

/** 门槛的节点页、方向页的时间线上：这一段的一行汇总和入口。 */
export function SegmentLine({ seg, label }: { seg: Segment; label?: string }) {
  const { status, stats } = useComments();
  const s = stats.get(`segment:${seg.id}`);
  return (
    <p className="sg-line">
      <Icon name="stairs" size={14} />
      <span className="sg-line-text">
        {label ?? '这一段'}：<span className="num">{seg.nodes.length}</span> 个节点
        {status !== 'off' && s && (s.agree || s.doubt || s.comments) ? (
          <>
            {' '}· 合理 <span className="num">{s.agree}</span> · 存疑 <span className="num">{s.doubt}</span>
            {s.comments ? (
              <>
                {' '}· 评论 <span className="num">{s.comments}</span>
              </>
            ) : null}
          </>
        ) : null}
      </span>
      <a className="sg-line-go" href={segmentHref(seg.id)} data-full="">
        整体看这一段
        <Icon name="arrow-right" size={14} />
      </a>
    </p>
  );
}

/** 节点卡片上的「看它所在的这一段」：在当前位置打开这一段的卡片，关掉回到原来那张节点卡。 */
export function SegmentEntry({ node }: { node: number }) {
  const { model } = useData();
  const seg = useMemo(() => segmentOf(model, node), [model, node]);
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => {
    setOpen(false);
    setTimeout(() => opener.current?.focus(), 0);
  }, []);
  if (!seg) return null;
  return (
    <>
      <button type="button" ref={opener} className="btn btn-sm sg-entry" onClick={() => setOpen(true)} aria-haspopup="dialog">
        <Icon name="stairs" size={14} />
        看它所在的这一段
        <span className="sg-entry-title">{seg.title}</span>
      </button>
      {open ? (
        <SegmentDrawer seg={seg} onClose={close} />
      ) : null}
    </>
  );
}

export function SegmentDrawer({ seg, onClose }: { seg: Segment; onClose(): void }) {
  const panel = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const r = requestAnimationFrame(() => setShown(true));
    panel.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      // 预览面板开着时 Esc 先关预览。
      if (e.key === 'Escape' && !document.querySelector('.peek.is-open')) {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      cancelAnimationFrame(r);
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);
  // 放到 body 下面：节点卡有进场动画（transform），放在卡里面的话「固定在屏幕上」会变成固定在卡上。
  return createPortal(
    <div className={`sg-drawer-layer${shown ? ' is-open' : ''}`}>
      <div className="sg-drawer-scrim" onClick={onClose} aria-hidden="true" />
      <div className="sg-drawer" role="dialog" aria-modal="true" aria-label={`这一段：${seg.title}`} tabIndex={-1} ref={panel}>
        <div className="sg-drawer-bar">
          <span className="sg-drawer-kicker">它所在的这一段</span>
          <a className="btn btn-sm btn-ghost" href={segmentHref(seg.id)} data-full="">
            打开这一段的页面
          </a>
          <button type="button" className="icon-btn" aria-label="关掉，回到节点卡" title="关掉（Esc）" onClick={onClose}>
            <Icon name="x" size={16} />
          </button>
        </div>
        <SegmentCard seg={seg} className="sgcard-in-drawer" />
      </div>
    </div>,
    document.body,
  );
}
