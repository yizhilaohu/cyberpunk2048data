/**
 * 节点预览：在任何清单和局部图里点节点，先从右侧滑出预览（手机上是底部抽屉），不离开当前页面。
 *
 * 做法是在 document 上接住点到 `#/node/…` 链接的单击（不带修饰键、链接没写 data-full），改成打开预览。
 * 预览开着时，上下键在「点它的那一栏」（最近的 [data-peek-list]，没有就是整个正文）的节点链接之间移动，Esc 关闭。
 * 想直接进完整页面：按住 Cmd/Ctrl 点、或点预览里的「打开完整页面」。
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useData, useShard } from '../data/DataContext.tsx';
import { linkGroups, type Link } from '../lib/graph.ts';
import { ROLE_LABEL, ROLE_NOTE } from '../lib/derive.ts';
import { directionInfo, isDraft, isResist, sequenceOf, skillTitle, thresholdTitle, yearText } from '../lib/model.ts';
import { MUTEX_RELATION, RELATIONS, relationKey } from '../lib/vocab.ts';
import { directionHref, endingHref, nodeHref, skillHref, useRoute } from '../router.ts';
import { Icon } from './Icon.tsx';
import { DraftTag, ResistBlock } from './Reading.tsx';
import { useSwipe } from './useSwipe.ts';
import { Kbd, RelTag, Skeleton, StatusDot, TierChip, TypeChip } from './ui.tsx';
import { BasketToggle, CommentsInline, nodeTarget } from './Comments.tsx';

interface PeekValue {
  /** 正在预览的节点编号。 */
  id: string | null;
  open(id: string): void;
  close(): void;
}

const PeekContext = createContext<PeekValue>({ id: null, open: () => undefined, close: () => undefined });

export function usePeek(): PeekValue {
  return useContext(PeekContext);
}

const NODE_LINK = /^#\/node\/([^?#/]+)/;

function nodeIdOf(a: Element): string | null {
  const m = NODE_LINK.exec(a.getAttribute('href') ?? '');
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]!);
  } catch {
    return m[1]!;
  }
}

function isTyping(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (el as HTMLElement).isContentEditable;
}

function narrow(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia('(max-width: 720px)').matches;
}

function reduced(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** 一栏里可预览的节点链接，按页面上的先后，同一个节点只算第一次出现。 */
function peekables(root: Element): HTMLAnchorElement[] {
  const seen = new Set<string>();
  const out: HTMLAnchorElement[] = [];
  for (const a of root.querySelectorAll<HTMLAnchorElement>('a[href^="#/node/"]:not([data-full])')) {
    const id = nodeIdOf(a);
    if (!id || seen.has(id) || a.getClientRects().length === 0) continue;
    seen.add(id);
    out.push(a);
  }
  return out;
}

function markRow(a: HTMLAnchorElement | null): void {
  for (const el of document.querySelectorAll('[data-peeked]')) el.removeAttribute('data-peeked');
  if (!a || !a.isConnected) return;
  const row = a.closest('[data-peek-row]') ?? a.closest('li') ?? a;
  row.setAttribute('data-peeked', '');
}

export function PeekProvider({ children }: { children: ReactNode }) {
  const route = useRoute();
  const { model } = useData();
  const modelRef = useRef(model);
  modelRef.current = model;
  const [id, setId] = useState<string | null>(null);
  const listEl = useRef<Element | null>(null);
  const anchorEl = useRef<HTMLAnchorElement | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const focusPanel = useRef(false);
  const path = route.path.join('/');

  const close = useCallback(() => {
    setId(null);
    markRow(null);
    const a = anchorEl.current;
    if (a?.isConnected && panelRef.current?.contains(document.activeElement)) a.focus({ preventScroll: true });
  }, []);

  const open = useCallback((next: string) => setId(next), []);

  // 换页面就收起。
  useEffect(() => {
    setId(null);
    markRow(null);
  }, [path]);

  // 接住点到节点链接的单击。
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.('a[href]');
      if (!(a instanceof HTMLAnchorElement) || a.hasAttribute('data-full') || a.target) return;
      const next = nodeIdOf(a);
      if (!next) return;
      // 已经不在数据里的节点（删掉的、并入别的）：去完整页面，那里写明去向。
      if (!modelRef.current.indexOf.has(next)) return;
      // 已经在这个节点的完整页面上，不必再预览它自己。
      if (location.hash.replace(/^#\/?/, '').split('?')[0] === `node/${encodeURIComponent(next)}`) return;
      e.preventDefault();
      if (!panelRef.current?.contains(a)) {
        listEl.current = a.closest('[data-peek-list]') ?? document.getElementById('main');
        anchorEl.current = a;
        markRow(a);
      }
      // 键盘回车触发的单击（detail 为 0）和手机上：把焦点交给预览，Esc 再还回来。
      focusPanel.current = e.detail === 0 || narrow();
      setId(next);
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, []);

  // Esc 关闭；上下键在这一栏里换一个节点。
  useEffect(() => {
    if (!id) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
        return;
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      if (isTyping(document.activeElement) || document.activeElement?.closest('[role="listbox"],[role="menu"]')) return;
      const root = listEl.current?.isConnected ? listEl.current : document.getElementById('main');
      if (!root) return;
      const list = peekables(root);
      if (list.length === 0) return;
      e.preventDefault();
      const at = list.findIndex((a) => nodeIdOf(a) === id);
      const k = at < 0 ? 0 : Math.max(0, Math.min(list.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)));
      const a = list[k]!;
      anchorEl.current = a;
      markRow(a);
      a.scrollIntoView({ block: 'nearest', behavior: reduced() ? 'auto' : 'smooth' });
      if (!panelRef.current?.contains(document.activeElement)) a.focus({ preventScroll: true });
      setId(nodeIdOf(a));
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [id, close]);

  const value = useMemo(() => ({ id, open, close }), [id, open, close]);
  return (
    <PeekContext.Provider value={value}>
      {children}
      <PeekPanel id={id} onClose={close} panelRef={panelRef} focusPanel={focusPanel} />
    </PeekContext.Provider>
  );
}

function PeekPanel({
  id,
  onClose,
  panelRef,
  focusPanel,
}: {
  id: string | null;
  onClose(): void;
  panelRef: RefObject<HTMLDivElement | null>;
  focusPanel: RefObject<boolean>;
}) {
  const { model } = useData();
  // 收起时先播完滑出的动画再卸掉，期间仍显示最后一个节点。
  const [shownId, setShownId] = useState<string | null>(id);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (id) {
      setShownId(id);
      const r = requestAnimationFrame(() => setVisible(true));
      return () => cancelAnimationFrame(r);
    }
    setVisible(false);
    const t = setTimeout(() => setShownId(null), reduced() ? 0 : 220);
    return () => clearTimeout(t);
  }, [id]);

  useEffect(() => {
    if (id && focusPanel.current) {
      focusPanel.current = false;
      requestAnimationFrame(() => panelRef.current?.querySelector<HTMLElement>('.peek-close')?.focus());
    }
  }, [id, panelRef, focusPanel]);

  // 手机上的底部抽屉：按住顶上的把手或标题行往下拖，跟手移动；拖过 80 像素松手就关闭。
  const [drag, setDrag] = useState<number | null>(null);
  const swipe = useMemo(
    () => ({
      only: '.peek-grip, .peek-top',
      onDrag: (dy: number | null) => setDrag(dy !== null && narrow() ? dy : null),
      onDown: () => {
        if (narrow()) onClose();
      },
    }),
    [onClose],
  );
  useSwipe(panelRef, swipe);

  const node = shownId ? model.indexOf.get(shownId) : undefined;
  if (shownId === null) return null;
  return (
    <>
      <div className={`peek-scrim${visible && id ? ' is-open' : ''}`} onClick={onClose} aria-hidden="true" />
      <aside
        ref={panelRef}
        style={drag !== null ? { transform: `translateY(${drag}px)`, transition: 'none' } : undefined}
        className={`peek${visible && id ? ' is-open' : ''}${drag !== null ? ' is-dragging' : ''}`}
        role="dialog"
        aria-modal={narrow() ? true : undefined}
        aria-labelledby="peek-title"
      >
        <div className="peek-grip" aria-hidden="true" title="往下拖可以关闭" />
        {node === undefined ? (
          <div className="peek-body">
            <div className="peek-top">
              <span className="mono muted">{shownId}</span>
              <CloseButton onClose={onClose} />
            </div>
            <h2 id="peek-title" className="peek-name">
              没有找到这个节点
            </h2>
            <p className="muted">编号可能写错了，或者节点已经被删除、合并。</p>
          </div>
        ) : (
          <PeekBody node={node} onClose={onClose} />
        )}
      </aside>
    </>
  );
}

function CloseButton({ onClose }: { onClose(): void }) {
  return (
    <button type="button" className="icon-btn peek-close" aria-label="关闭预览（Esc）" title="关闭（Esc）" onClick={onClose}>
      <Icon name="x" />
    </button>
  );
}

/** 按关系数条数：三种有向关系按先后，认不出的几种合成一个「其它关系」。 */
export function relationCounts(links: Link[]): [string, number][] {
  const m = new Map<string, number>();
  let other: string | null = null;
  for (const l of links) {
    let r = l.relation;
    if (relationKey(r) === 'other') r = other ??= r;
    m.set(r, (m.get(r) ?? 0) + 1);
  }
  const known = RELATIONS.filter((r) => m.has(r)).map((r) => [r, m.get(r)!] as [string, number]);
  const rest = [...m.entries()].filter(([r]) => !(RELATIONS as readonly string[]).includes(r));
  return [...known, ...rest];
}

function FlowRow({ label, links, note }: { label: string; links: Link[]; note?: string }) {
  const parts = note ? [] : relationCounts(links);
  return (
    <div className="peek-flow">
      <span className="peek-flow-label">
        {label}
        <span className="num">{links.length}</span>
      </span>
      <span className="peek-flow-parts">
        {note ? <RelTag relation={MUTEX_RELATION} text={note} /> : parts.length === 0 ? <span className="muted">没有</span> : null}
        {parts.map(([r, c]) => (
          <span key={r} className="peek-flow-part">
            <RelTag relation={r} />
            <span className="num">{c}</span>
          </span>
        ))}
      </span>
    </div>
  );
}

function PeekBody({ node, onClose }: { node: number; onClose(): void }) {
  const { model, criteria } = useData();
  const b = model.bundle.nodes;
  const id = b.id[node]!;
  const shard = useShard(id);
  const label = (k: string) => model.fieldLabel.get(k) ?? k;
  const fromDetail = shard.status === 'ready' ? shard.shard.nodes[id]?.criteria : undefined;
  const crit = criteria?.[node] || (typeof fromDetail === 'string' ? fromDetail : Array.isArray(fromDetail) ? fromDetail.join('、') : '');
  const { ins, outs, mutex } = linkGroups(model, node);
  const seq = sequenceOf(model, node);
  const th = b.threshold[node];
  const role = model.bundle.derived.attachRole[node] ?? 0;
  const dir = directionInfo(model, b.direction[node]!);
  const skills = b.skills[node] ?? [];
  const endings = model.endingsOf[node] ?? [];

  return (
    <div className="peek-body">
      <div className="peek-top">
        <span className="peek-code mono">{id}</span>
        <CloseButton onClose={onClose} />
      </div>
      <div className="peek-chips">
        <TypeChip type={b.type[node]!} />
        <StatusDot status={b.status[node]!} />
        <TierChip node={node} short={false} />
      </div>
      <h2 id="peek-title" className="peek-name">
        {b.name[node] || id}
      </h2>
      <dl className="peek-meta">
        <div>
          <dt>{label('year')}</dt>
          <dd className="num">{yearText(model, node, true)}</dd>
        </div>
        {b.group[node] ? (
          <div>
            <dt>{label('group')}</dt>
            <dd>{b.group[node]}</dd>
          </div>
        ) : null}
        {b.category[node] ? (
          <div>
            <dt>{label('category')}</dt>
            <dd>{b.category[node]}</dd>
          </div>
        ) : null}
        {seq ? (
          <div>
            <dt>{seq.kind === 'ladder' ? '阶梯' : '方向时间线'}</dt>
            <dd>
              {seq.title} · 第 <span className="num">{seq.at + 1}</span>/<span className="num">{seq.nodes.length}</span> {seq.kind === 'ladder' ? '级' : '张'}
            </dd>
          </div>
        ) : null}
        {th && role >= 1 && role <= 4 ? (
          <div>
            <dt>挂在</dt>
            <dd>
              {thresholdTitle(model, th)}{' '}
              <span className={`role-badge role-${role}`} title={ROLE_NOTE[role as 1 | 2 | 3 | 4]}>
                {ROLE_LABEL[role as 1 | 2 | 3 | 4]}
              </span>
            </dd>
          </div>
        ) : null}
      </dl>

      <section className="peek-section">
        <h3>
          {label('criteria')}
          {isDraft(model, node) ? <DraftTag /> : null}
        </h3>
        {crit ? <p className="peek-criteria">{crit}</p> : shard.status === 'error' ? <p className="muted">没能载入，请稍后再试。</p> : shard.status === 'loading' ? <Skeleton lines={3} /> : <p className="muted">没有写。</p>}
      </section>

      <section className="peek-section">
        <h3>来路和去路</h3>
        <FlowRow label="来路" links={ins} />
        <FlowRow label="去路" links={outs} />
        {mutex.length ? <FlowRow label="与它互斥" links={mutex} note="不分方向，不是路" /> : null}
      </section>

      {isResist(model, node) ? (
        <section className="peek-section">
          <ResistBlock node={node} compact />
        </section>
      ) : null}

      <section className="peek-section">
        <h3>方向和技能</h3>
        <div className="chip-row">
          <a className="chip chip-accent chip-link" href={directionHref(b.direction[node]!)}>
            {dir.known ? dir.title : dir.id}
          </a>
          {(b.secondary[node] ?? []).map((d) => (
            <a key={d} className="chip chip-neutral chip-link" href={directionHref(d)}>
              {directionInfo(model, d).title}
            </a>
          ))}
          {skills.map((k) => (
            <a key={k} className="chip chip-outline chip-link" href={skillHref(k)}>
              {skillTitle(model, k)}
            </a>
          ))}
        </div>
      </section>

      {endings.length ? (
        <section className="peek-section">
          <h3>它是这些终局的终点</h3>
          <div className="chip-row">
            {endings.map((di) => {
              const d = model.bundle.endings[di]!;
              return (
                <a key={d.id} className="chip chip-sim chip-link" href={endingHref(d.id)}>
                  <Icon name="flag" size={14} />
                  {d.name}
                </a>
              );
            })}
          </div>
        </section>
      ) : null}

      <section className="peek-section peek-comments">
        <CommentsInline target={nodeTarget(id)} />
        <BasketToggle id={id} />
      </section>

      <div className="peek-foot">
        <a className="btn btn-primary btn-block" href={nodeHref(id)} data-full="">
          打开完整页面
          <Icon name="arrow-right" size={16} />
        </a>
        <p className="peek-hint">
          <Kbd>↑</Kbd>
          <Kbd>↓</Kbd> 换一个 · <Kbd>Esc</Kbd> 关闭
        </p>
      </div>
    </div>
  );
}
