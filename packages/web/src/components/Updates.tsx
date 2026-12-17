/**
 * 顶栏的提醒：自己写的评论有了新回复或状态变了，顶栏出一个带数字的小红点；点开是一个列表
 * （哪条评论、谁回复了什么、新的状态、差异页链接），看过就清掉。
 * - 「新」是相对这台设备上次看的时间（存在本机，按身份分开）；从没看过就是全部别人的回复和状态变化。
 * - 只查自己的评论（数据库函数 my_comments，按当前身份）；还没有身份就不查（不会为了提醒去拿游客身份）。
 * - 评论服务连不上、还没升级：什么都不显示，不打扰。不做任何推送，只在打开网站时看。
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { useComments } from '../comments/CommentsContext.tsx';
import { targetHref } from '../comments/target.ts';
import { ACK_TEXT, type MyComment, type MyReply } from '../comments/types.ts';
import { href } from '../router.ts';
import { Icon } from './Icon.tsx';

export const SEEN_PREFIX = 'qidian.updates.seen.';
/** 多久再看一次（页面开着时）；回到这个标签页时也看一次。 */
const EVERY_MS = 3 * 60_000;

export function readSeen(userId: string): string | null {
  try {
    return localStorage.getItem(SEEN_PREFIX + userId);
  } catch {
    return null;
  }
}

export function writeSeen(userId: string, at: string): void {
  try {
    localStorage.setItem(SEEN_PREFIX + userId, at);
  } catch {
    // 本机存不了就算了：下次还会提醒
  }
}

/** 有动静的评论（新回复或状态变了）。 */
export const withUpdates = (items: readonly MyComment[]) => items.filter((c) => c.newReplies.length > 0 || c.statusChanged);

/** 这批动静里最晚的时间（看过以后记下它，不用本机时钟，免得时钟不准漏掉提醒）。 */
export function latestOf(items: readonly MyComment[]): string | null {
  let best: string | null = null;
  const take = (t: string | null | undefined) => {
    if (t && (!best || Date.parse(t) > Date.parse(best))) best = t;
  };
  for (const c of items) {
    for (const r of c.newReplies) take(r.createdAt);
    if (c.statusChanged) take(c.statusAt);
  }
  return best;
}

const who = (r: MyReply) => (r.byAdmin ? '管理员' : r.nickname.trim() || '有人');
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
const LINK = /https?:\/\/[^\s#]*#\/version\/[0-9a-f]{40}(?:\?focus=[\w,%-]*)?/g;

export function UpdatesBell() {
  const { api, session, status } = useComments();
  const [items, setItems] = useState<MyComment[]>([]);
  const [open, setOpen] = useState(false);
  /** 弹层的上沿（手机上弹层贴着屏幕两边，要放在铃铛下面，不盖住它）。 */
  const [top, setTop] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const userId = session?.userId ?? '';

  const load = useCallback(async () => {
    if (!api || !userId || status === 'off') return setItems([]);
    try {
      const since = readSeen(userId) ?? '1970-01-01T00:00:00Z';
      setItems(withUpdates(await api.myComments({ since, onlyChanged: true, limit: 50 })));
    } catch {
      // 连不上：不打扰
    }
  }, [api, userId, status]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), EVERY_MS);
    const onVis = () => document.visibilityState === 'visible' && void load();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [load]);

  // 点到外面、按 Esc 关上。
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!items.length && !open) return null;
  const toggle = () => {
    if (!open) {
      // 打开就算看过：记下这批里最晚的时间，红点清掉（列表在关上以前照常显示）。
      const at = latestOf(items);
      if (at && userId) writeSeen(userId, at);
      setTop(Math.round(box.current?.getBoundingClientRect().bottom ?? 0) + 6);
    } else setItems([]);
    setOpen(!open);
  };
  return (
    <div className="updates" ref={box}>
      <button type="button" className="pill updates-trigger" aria-expanded={open} aria-haspopup="dialog" aria-label={`我的评论有 ${items.length} 条新动静`} onClick={toggle}>
        <Icon name="bell" size={16} />
        {items.length && !open ? <span className="updates-dot num">{items.length > 99 ? '99+' : items.length}</span> : null}
      </button>
      {open ? (
        <div className="updates-pop" role="dialog" aria-label="我的评论的新动静" style={top ? ({ '--updates-top': `${top}px` } as CSSProperties) : undefined}>
          <p className="updates-title">我的评论的新动静</p>
          {items.length ? (
            <ul className="plain updates-list">
              {items.map((c) => (
                <li key={c.id} className="updates-item">
                  <a className="updates-comment" href={targetHref({ kind: c.targetKind, ids: c.targetIds })} onClick={() => setOpen(false)}>
                    「{cut(c.body, 50)}」
                  </a>
                  {c.statusChanged ? (
                    <p className="updates-line">
                      状态改成了 <strong>{c.status}</strong>
                      {c.authorAck ? <span className="muted">（{ACK_TEXT[c.authorAck]}）</span> : null}
                    </p>
                  ) : null}
                  {c.newReplies.slice(0, 3).map((r) => (
                    <p key={r.id} className="updates-line">
                      <span className="updates-who">{who(r)}</span>：{cut(r.body.replace(LINK, '（链接见下）').trim(), 80)}
                    </p>
                  ))}
                  {c.newReplies.length > 3 ? <p className="updates-line muted">还有 {c.newReplies.length - 3} 条回复</p> : null}
                  <p className="updates-links">
                    {c.resolvedCommit ? (
                      <a href={href(`version/${c.resolvedCommit}`, c.resolvedFocus.length ? { focus: c.resolvedFocus.join(',') } : undefined)} onClick={() => setOpen(false)}>
                        看这次改动
                      </a>
                    ) : null}
                    <a href={targetHref({ kind: c.targetKind, ids: c.targetIds })} onClick={() => setOpen(false)}>
                      {c.status === '已采纳' || c.status === '已解决' ? '去确认或回复' : '去看评论'}
                    </a>
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted small">都看过了。</p>
          )}
        </div>
      ) : null}
    </div>
  );
}
