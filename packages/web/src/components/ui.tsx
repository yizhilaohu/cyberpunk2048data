/**
 * 通用部件：卡片、标签、分段按钮、自绘复选框、展开收起、统计块、面包屑、空状态、骨架屏、高亮。
 * 样式在 styles/app.css，颜色全部走 tokens.css 的变量。
 */
import { createContext, Fragment, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useSelection } from '../data/SelectionContext.tsx';
import { TIER_LABEL, TIER_SHORT } from '../lib/relevance.ts';
import { terms } from '../lib/search.ts';
import type { CheckState } from '../lib/selection.ts';
import { relationKey, relationText, statusKey, typeKey } from '../lib/vocab.ts';
import { Icon, type IconName } from './Icon.tsx';

// ---------------------------------------------------------------- 卡片

export function Card({
  title,
  sub,
  actions,
  icon,
  children,
  className,
  id,
  flush,
  headId,
}: {
  title?: ReactNode;
  sub?: ReactNode;
  actions?: ReactNode;
  icon?: IconName;
  children?: ReactNode;
  className?: string;
  id?: string;
  /** 内容贴边（列表类），不留内边距。 */
  flush?: boolean;
  /** 标题的 id（页内锚点、aria-labelledby 用）；不给就自动生成。 */
  headId?: string;
}) {
  const autoId = useId();
  const hid = headId ?? autoId;
  return (
    <section className={`card${flush ? ' card-flush' : ''}${className ? ` ${className}` : ''}`} id={id} aria-labelledby={title ? hid : undefined}>
      {title || actions ? (
        <header className="card-head">
          <div className="card-title">
            {icon ? <Icon name={icon} className="card-icon" /> : null}
            {title ? <h2 id={hid}>{title}</h2> : null}
            {sub ? <span className="card-sub">{sub}</span> : null}
          </div>
          {actions ? <div className="card-actions">{actions}</div> : null}
        </header>
      ) : null}
      {children}
    </section>
  );
}

// ---------------------------------------------------------------- 标签

export type ChipTone = 'neutral' | 'accent' | 'solid' | 'sim' | 'good' | 'warn' | 'crit' | 'outline';

export function Chip({ tone = 'neutral', children, title, className }: { tone?: ChipTone; children: ReactNode; title?: string; className?: string }) {
  return (
    <span className={`chip chip-${tone}${className ? ` ${className}` : ''}`} title={title}>
      {children}
    </span>
  );
}

/** 节点类型：门槛用紫色（图的骨架），里程碑用灰底，事件用描边。 */
export function TypeChip({ type }: { type: string }) {
  if (!type) return null;
  const k = typeKey(type);
  const tone: ChipTone = k === 'th' ? 'sim' : k === 'ms' ? 'neutral' : 'outline';
  return (
    <Chip tone={tone} className={`type-${k}`}>
      {type}
    </Chip>
  );
}

/** 现状：圆点加文字。已达成绿、已起步黄、尚无迹象灰。 */
export function StatusDot({ status }: { status: string }) {
  if (!status) return null;
  return <span className={`status st-${statusKey(status)}`}>{status}</span>;
}

/** 包在里面的部分不显示相关度标签（概览页：选没选方向都一样）。 */
const HideTierContext = createContext(false);

export function HideTiers({ children }: { children: ReactNode }) {
  return <HideTierContext.Provider value={true}>{children}</HideTierContext.Provider>;
}

/**
 * 相关度：直接（实心主色）、关联（淡主色）、上下游（描边）。没选专业方向或无关时不显示。
 * 悬停显示为什么相关；点一下（手机上）展开同一句话。staticChip 用在链接里面（按钮不能套在链接里），只有悬停提示。
 */
export function TierChip({ node, short = true, staticChip = false }: { node: number; short?: boolean; staticChip?: boolean }) {
  const { has, tierOf, whyOf } = useSelection();
  const hidden = useContext(HideTierContext);
  const [open, setOpen] = useState(false);
  const id = useId();
  if (!has || hidden) return null;
  const t = tierOf(node);
  if (t === 0) return null;
  const k = t as 1 | 2 | 3;
  const tone: ChipTone = k === 1 ? 'solid' : k === 2 ? 'accent' : 'outline';
  const label = short ? TIER_SHORT[k] : TIER_LABEL[k];
  const why = whyOf(node).text;
  if (staticChip) {
    return (
      <Chip tone={tone} title={why} className={`tier tier-${k}`}>
        {label}
      </Chip>
    );
  }
  return (
    <span className="tier-wrap">
      <button
        type="button"
        className={`chip chip-${tone} tier tier-${k} tier-btn`}
        title={why}
        aria-expanded={open}
        aria-controls={id}
        aria-label={`${TIER_LABEL[k]}，为什么`}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen((o) => !o);
        }}
        onBlur={() => setOpen(false)}
      >
        {label}
      </button>
      {open ? (
        <span id={id} className="tier-pop" role="note">
          {why}
        </span>
      ) : null}
    </span>
  );
}

/** 关系：线型样例（颜色 + 粗实线/细实线/虚线）加文字，不只靠颜色区分。 */
export function RelTag({ relation, text }: { relation: string; text?: string }) {
  const k = relationKey(relation);
  return (
    <span className={`rel rel-${k}`} title={k === 'other' ? `数据里写的是「${relation}」` : undefined}>
      <svg className="rel-glyph" viewBox="0 0 22 8" aria-hidden="true" focusable="false">
        <line x1={k === 'mut' ? 5 : 1} y1="4" x2={k === 'mut' ? 17 : 21} y2="4" />
        {k === 'mut' ? <path className="rel-heads" d="M5 0.8 1.4 4 5 7.2M17 0.8 20.6 4 17 7.2" /> : null}
      </svg>
      <span>{text ?? relationText(relation)}</span>
    </span>
  );
}

// ---------------------------------------------------------------- 分段按钮

export function Seg<T extends string | number>({
  options,
  value,
  onChange,
  label,
  size = 'md',
}: {
  options: readonly { value: T; label: ReactNode; count?: number; title?: string }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
  size?: 'sm' | 'md';
}) {
  return (
    <div className={`seg seg-${size}`} role="group" aria-label={label}>
      {options.map((o) => (
        <button key={String(o.value)} type="button" aria-pressed={o.value === value} title={o.title} onClick={() => onChange(o.value)}>
          {o.label}
          {o.count !== undefined ? <span className="seg-count num">{o.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- 自绘复选框（底下是真的 input，键盘和读屏照常）

export function Check({
  state,
  onChange,
  children,
  labelledBy,
}: {
  state: CheckState;
  onChange: () => void;
  children?: ReactNode;
  labelledBy?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === 'some';
  }, [state]);
  return (
    <label className={`check check-${state}`}>
      <input
        ref={ref}
        type="checkbox"
        className="check-input"
        checked={state === 'all'}
        aria-checked={state === 'some' ? 'mixed' : state === 'all'}
        aria-labelledby={labelledBy}
        onChange={onChange}
      />
      <span className="check-box" aria-hidden="true">
        <svg viewBox="0 0 16 16" focusable="false">
          <path className="check-tick" d="M3.5 8.5l3 3 6-7" />
          <path className="check-dash" d="M4 8h8" />
        </svg>
      </span>
      {children ? <span className="check-label">{children}</span> : null}
    </label>
  );
}

// ---------------------------------------------------------------- 展开收起（高度动画，收起时内容不可聚焦）

export function Collapse({ open, children, id }: { open: boolean; children: ReactNode; id?: string }) {
  const [mounted, setMounted] = useState(open);
  const [shown, setShown] = useState(open);
  useEffect(() => {
    if (open) {
      setMounted(true);
      const r = requestAnimationFrame(() => setShown(true));
      return () => cancelAnimationFrame(r);
    }
    setShown(false);
    return undefined;
  }, [open]);
  if (!mounted) return null;
  return (
    <div className={`collapse${shown ? ' is-open' : ''}`} id={id} inert={!open}>
      <div className="collapse-inner">{children}</div>
    </div>
  );
}

/** 一段可以展开收起的内容：按钮带转动的箭头，内容高度有过渡；第一次展开时才渲染内容。 */
export function Fold({ label, defaultOpen = false, children, className }: { label: ReactNode; defaultOpen?: boolean; children: ReactNode; className?: string }) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  return (
    <div className={`fold${className ? ` ${className}` : ''}`}>
      <button type="button" className="expander-btn fold-btn" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}>
        <Icon name="chevron-right" size={14} className="chev" />
        {label}
      </button>
      <Collapse open={open} id={id}>
        {children}
      </Collapse>
    </div>
  );
}

// ---------------------------------------------------------------- 数字：变化时过渡

function reducedMotion(): boolean {
  return typeof window === 'undefined' || !window.matchMedia || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** 数字变化时在 200 毫秒内过渡；读屏和测试读 data-value 里的终值。 */
export function AnimatedNumber({ value }: { value: number }) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    if (reducedMotion() || from.current === value) {
      from.current = value;
      setShown(value);
      return;
    }
    const start = performance.now();
    const a = from.current;
    let raf = 0;
    const step = (t: number) => {
      const k = Math.min(1, (t - start) / 200);
      const eased = 1 - (1 - k) ** 3;
      setShown(Math.round(a + (value - a) * eased));
      if (k < 1) raf = requestAnimationFrame(step);
      else from.current = value;
    };
    raf = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(raf);
      from.current = value;
    };
  }, [value]);
  return (
    <span className="anum num" data-value={value}>
      <span aria-hidden="true">{shown}</span>
      <span className="visually-hidden">{value}</span>
    </span>
  );
}

export function StatTile({
  label,
  value,
  note,
  href,
  tone = 'plain',
}: {
  label: ReactNode;
  value: number;
  note?: ReactNode;
  href?: string;
  tone?: 'plain' | 'solid' | 'accent' | 'outline';
}) {
  const body = (
    <>
      <span className="stat-label">
        <span className={`stat-swatch stat-swatch-${tone}`} aria-hidden="true" />
        {label}
      </span>
      <span className="stat-value">
        <AnimatedNumber value={value} />
      </span>
      {note ? <span className="stat-note">{note}</span> : null}
    </>
  );
  return href ? (
    <a className="stat" href={href}>
      {body}
    </a>
  ) : (
    <div className="stat">{body}</div>
  );
}

// ---------------------------------------------------------------- 面包屑

export function Crumbs({ items }: { items: readonly (readonly [ReactNode, string | undefined])[] }) {
  return (
    <nav className="crumbs" aria-label="所在位置">
      <ol>
        {items.map(([label, href], k) => (
          <li key={k}>
            {href && k < items.length - 1 ? <a href={href}>{label}</a> : <span aria-current={k === items.length - 1 ? 'page' : undefined}>{label}</span>}
          </li>
        ))}
      </ol>
    </nav>
  );
}

// ---------------------------------------------------------------- 空状态、骨架屏、按键

export function Empty({ icon = 'info', title, children }: { icon?: IconName; title: ReactNode; children?: ReactNode }) {
  return (
    <div className="empty">
      <Icon name={icon} size={22} className="empty-icon" />
      <div>
        <div className="empty-title">{title}</div>
        {children ? <div className="empty-body">{children}</div> : null}
      </div>
    </div>
  );
}

export function Skeleton({ lines = 3, label = '正在载入' }: { lines?: number; label?: string }) {
  return (
    <div className="skeleton" role="status" aria-label={label}>
      {Array.from({ length: lines }, (_, i) => (
        <span key={i} className="skeleton-line" style={{ width: `${i === lines - 1 ? 62 : 100 - (i % 3) * 8}%` }} />
      ))}
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}

/** 把文字里命中搜索词的部分包上 <mark>（不分大小写，多个词都标）。 */
export function Highlight({ text, query }: { text: string; query: string }) {
  const ts = terms(query).filter((t) => t.length > 0);
  if (ts.length === 0 || !text) return <>{text}</>;
  const lower = text.toLowerCase();
  const marks: [number, number][] = [];
  for (const t of ts) {
    let at = lower.indexOf(t);
    while (at >= 0) {
      marks.push([at, at + t.length]);
      at = lower.indexOf(t, at + t.length);
    }
  }
  if (marks.length === 0) return <>{text}</>;
  marks.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const m of marks) {
    const last = merged[merged.length - 1];
    if (last && m[0] <= last[1]) last[1] = Math.max(last[1], m[1]);
    else merged.push([...m]);
  }
  const out: ReactNode[] = [];
  let pos = 0;
  merged.forEach(([a, b], k) => {
    if (a > pos) out.push(<Fragment key={`t${k}`}>{text.slice(pos, a)}</Fragment>);
    out.push(<mark key={`m${k}`}>{text.slice(a, b)}</mark>);
    pos = b;
  });
  if (pos < text.length) out.push(<Fragment key="end">{text.slice(pos)}</Fragment>);
  return <>{out}</>;
}

/** 文字截成多行，超出时给「展开」。 */
export function Clamp({ text, lines = 5 }: { text: string; lines?: number }) {
  const [open, setOpen] = useState(false);
  const [over, setOver] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el) setOver(el.scrollHeight > el.clientHeight + 2);
  }, [text]);
  return (
    <div>
      <div ref={ref} className={`clamp${open ? ' is-open' : ''}`} style={{ WebkitLineClamp: open ? 'unset' : lines }}>
        {text}
      </div>
      {over || open ? (
        <button type="button" className="linkish small" onClick={() => setOpen((o) => !o)}>
          {open ? '收起' : '展开全文'}
        </button>
      ) : null}
    </div>
  );
}
