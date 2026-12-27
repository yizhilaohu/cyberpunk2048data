/**
 * 一张卡：头部（第几张、编号、标签、标题、事实）、提示（写明是谁说的）、按卡的种类画的正文。
 * 正文照参考页：新节点是「来路 → 节点 → 去路」（每条线带理由）；挪年份的是先后图；删掉的线是「起点 → 终点」加删后还通不通；
 * 改过的字段逐字对比。清单里的文字都可能是外人写的：一律当纯文字显示（React 自己转义），链接只认 http、https。
 */
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { removedOverOrder, safeUrl, textDiff, type Card, type ChangeList, type EdgeLite, type Hint, type RemoveTarget, type SourceKind } from '@cyberpunk2048data/graph-core';
import { Icon } from '../components/Icon.tsx';
import { RelTag } from '../components/ui.tsx';
import { relationKey } from '../lib/vocab.ts';
import { CardComments } from './CommentParts.tsx';
import { removeTargetsOf, type CommentLinks } from './comments.ts';
import type { MarkStore } from './marks.ts';
import { cardState, edgeSide, HINT_LABEL, isRewired, recordFp, splitIds, STATE_TEXT, subRecords, type EdgeSide } from './model.ts';

// ---------------------------------------------------------------- 编号能点：浮层看一眼，能跳到它的卡

export interface RefApi {
  open(anchor: HTMLElement, id: string): void;
}
export const RefContext = createContext<RefApi>({ open: () => undefined });

export function RefBtn({ id, children }: { id: string; children?: ReactNode }) {
  const ref = useContext(RefContext);
  return (
    <button type="button" className="rv-ref" onClick={(e) => ref.open(e.currentTarget, id)}>
      {children ?? id}
    </button>
  );
}

/** 审核台给卡片的另外两样：相关的评论、从草稿里拿掉一处（不是进行中的草稿就没有）。 */
export interface DeskExtras {
  links: CommentLinks | null;
  /** 正在拿掉时 busy 为真。 */
  remove?: { busy: boolean; run(targets: RemoveTarget[], what: string): void };
}
export const ExtrasContext = createContext<DeskExtras>({ links: null });

/** 一段文字里出现的编号变成能点的。 */
export function IdText({ text, list }: { text: string | undefined; list: ChangeList }) {
  if (!text) return null;
  return (
    <>
      {splitIds(text, list).map((x, i) => (typeof x === 'string' ? <span key={i}>{x}</span> : <RefBtn key={i} id={x.id} />))}
    </>
  );
}

// ---------------------------------------------------------------- 小部件

const ST_CLASS = ['', 'is-add', 'is-mod', 'is-del'] as const;

export function StateChip({ st, text }: { st: 0 | 1 | 2 | 3; text?: string }) {
  if (!st) return null;
  return <span className={`rv-chip ${ST_CLASS[st]}`}>{text ?? STATE_TEXT[st]}</span>;
}

function show(v: unknown): string {
  if (v === undefined || v === null || v === '') return '（空）';
  if (Array.isArray(v)) return v.length ? v.join('、') : '（空）';
  return String(v);
}

export function TextDiff({ before, after, list }: { before: string; after: string; list: ChangeList }) {
  const seg = textDiff(before, after);
  return (
    <p className="rv-diff">
      {seg.map(([op, t], i) =>
        op === '=' ? (
          <span key={i}>
            <IdText text={t} list={list} />
          </span>
        ) : op === '+' ? (
          <ins key={i} className="rv-ins">
            <IdText text={t} list={list} />
          </ins>
        ) : (
          <del key={i} className="rv-del">
            {t}
          </del>
        ),
      )}
    </p>
  );
}

function Sec({ title, soft, children }: { title: string; soft?: boolean; children: ReactNode }) {
  return (
    <section className={`rv-sec${soft ? ' is-soft' : ''}`}>
      <h4>{title}</h4>
      {children}
    </section>
  );
}

const textOf = (r: Record<string, unknown> | undefined, k: string) => (r && typeof r[k] === 'string' ? (r[k] as string) : '');

function Para({ text, list }: { text: string; list: ChangeList }) {
  if (!text) return null;
  return (
    <p>
      <IdText text={text} list={list} />
    </p>
  );
}

function SafeLink({ url, children }: { url: string | undefined; children: ReactNode }) {
  const u = safeUrl(url);
  return u ? (
    <a href={u} target="_blank" rel="noreferrer noopener">
      {children}
    </a>
  ) : (
    <>{children}</>
  );
}

// ---------------------------------------------------------------- 标记：单条线的小旗、同意提示的按钮

interface MarkCtx {
  card: Card;
  list: ChangeList;
  marks: MarkStore | null;
  source: { kind: SourceKind; ref: string };
}

function flagged(m: MarkCtx, id: string): boolean {
  return m.marks?.verdict(recordFp(m.card, id)) === 'problem';
}

function toggleFlag(m: MarkCtx, id: string, note: string): boolean {
  const fp = recordFp(m.card, id);
  if (!fp || !m.marks) return false;
  const on = m.marks.verdict(fp) !== 'problem';
  const prev = m.marks.get(fp)?.note ?? '';
  const owner = m.card.records.find((r) => r.id === id)?.owner;
  m.marks.set(fp, { record: id, scope: 'record', source: owner ? { kind: m.source.kind, ref: owner } : m.source }, { verdict: on ? 'problem' : null, note: on ? prev || note : '' });
  return on;
}

export function FlagBtn({ m, id }: { m: MarkCtx; id: string }) {
  if (!m.marks || !recordFp(m.card, id)) return null;
  const on = flagged(m, id);
  return (
    <button type="button" className="rv-flagbtn" aria-pressed={on} title={on ? `${id} 已标成有问题，点一下取消` : '只把这一条标成有问题'} aria-label={`把 ${id} 标成有问题`} onClick={(e) => (e.stopPropagation(), toggleFlag(m, id, ''))}>
      <Icon name="flag" size={13} />
    </button>
  );
}

function FlagNote({ m, id }: { m: MarkCtx; id: string }) {
  const { remove } = useContext(ExtrasContext);
  const fp = recordFp(m.card, id);
  if (!m.marks || !fp || !flagged(m, id)) return null;
  const cur = m.marks.get(fp);
  const rec = m.card.records.find((r) => r.id === id);
  return (
    <>
      <input
        className="input rv-flagnote"
        placeholder="哪里不对（可不填）"
        aria-label={`${id} 哪里不对`}
        defaultValue={cur?.note ?? ''}
        maxLength={500}
        onChange={(e) => m.marks!.set(fp, { record: id, scope: 'record', source: m.source }, { note: e.target.value })}
      />
      {remove && rec?.kind === 'edge' ? (
        <button type="button" className="linkish rv-small" disabled={remove.busy} onClick={() => remove.run([{ kind: 'edge', id: rec.temp ?? rec.id }], `连线 ${rec.temp ?? rec.id}`)}>
          从草稿里拿掉这条线
        </button>
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------- 提示

export function Hints({ m }: { m: MarkCtx }) {
  const { card, list, marks } = m;
  // 数据库里的抽查意见（按指纹挂，内容改过就不再显示）：和清单自带的抽查意见一样显示。
  const db: Hint[] = [];
  for (const r of card.records) {
    for (const h of marks?.hintsOf(r.fp) ?? []) db.push({ by: 'check', code: `check-${h.grade}`, grade: h.grade, ...(r.id !== card.anchor ? { ref: r.id } : {}), text: `${r.temp ?? r.id} 抽查判为${h.grade === 'invalid' ? '不成立' : '偏弱'}${h.issue ? `（${h.issue}）` : ''}：${h.reason}` });
  }
  const all = [...card.hints, ...db];
  if (!all.length) return null;
  const subs = subRecords(card, list);
  return (
    <div className="rv-hints" role="note" aria-label="提示（只供参考，你标的是改动本身）">
      {all.map((h, i) => (
        <div key={i} className={`rv-hint is-${h.by}`}>
          <Icon name={h.by === 'rule' ? 'info' : 'flag'} size={15} />
          <div>
            <b>{HINT_LABEL[h.by]}</b>
            <p>
              <IdText text={h.text} list={list} />
            </p>
            {h.ref && subs.includes(h.ref) && marks && !h.code.startsWith('commented') ? <AgreeBtn m={m} id={h.ref} /> : null}
          </div>
        </div>
      ))}
    </div>
  );
}

function AgreeBtn({ m, id }: { m: MarkCtx; id: string }) {
  const on = flagged(m, id);
  return (
    <button type="button" className="btn btn-sm rv-agree" aria-pressed={on} onClick={() => toggleFlag(m, id, '同意提示的意见')}>
      {on ? `${id} 已标成有问题，点一下取消` : `同意，只把 ${id} 标成有问题`}
    </button>
  );
}

// ---------------------------------------------------------------- 头部的事实

function Facts({ card, list }: { card: Card; list: ChangeList }) {
  const r = card.record ?? {};
  const n = list.nodes[card.anchor];
  if (!card.type.startsWith('node')) return null;
  const yMin = r.year_min;
  const yMax = r.year_max;
  const terminalOf = Object.entries(list.endings)
    .filter(([id]) => list.cards.some((c) => c.type === 'ending' && c.anchor === id && (c.terminals?.after.includes(card.anchor) || c.terminals?.before.includes(card.anchor))))
    .map(([id]) => id);
  return (
    <div className="rv-facts num">
      {n?.year !== undefined ? (
        <span>
          <b>{n.y0 !== undefined ? `${n.y0} → ${n.year}` : n.year} 年</b>
          {typeof yMin === 'number' && typeof yMax === 'number' ? `（${yMin}–${yMax}）` : ''}
        </span>
      ) : null}
      {n?.type ? <span>{n.type}</span> : null}
      {n?.status ? <span>{n.status}</span> : null}
      {n?.home ? (
        <span>
          所属终局 <b>{`${n.home} ${list.endings[n.home] ?? ''}`.trim()}</b>
        </span>
      ) : null}
      {terminalOf.length ? <span>终点节点变动：{terminalOf.join('、')}</span> : null}
      {typeof r.threshold === 'string' && r.threshold ? (
        <span>
          所属门槛 <RefBtn id={r.threshold} />
        </span>
      ) : null}
      {n?.temp ? <span>草稿里的临时编号 {n.temp}（发布时才定正式编号）</span> : null}
    </div>
  );
}

function WhyView({ card, list, title = '为什么这样改' }: { card: Card; list: ChangeList; title?: string }) {
  const w = card.why;
  if (!w) return null;
  if (w.note) {
    return list.source.note ? (
      <Sec title={`${title}（来源的说明）`} soft>
        <p className="rv-pre">{list.source.note.length > 600 ? `${list.source.note.slice(0, 600)}……` : list.source.note}</p>
      </Sec>
    ) : null;
  }
  return (
    <Sec title={`${title}${w.stage ? `（${w.stage}）` : ''}`}>
      {w.text ? <Para text={w.text} list={list} /> : null}
      {w.ai ? (
        <p>
          <b>AI 的判断：</b>
          <IdText text={w.ai} list={list} />
        </p>
      ) : null}
    </Sec>
  );
}

/** 删除记录里「原依据（……）：……」抄的是原线的依据，卡片下面本来就写着，不重复一遍。 */
function withoutCopy(card: Card, basis: string | undefined): Card {
  const at = card.why?.text?.indexOf('原依据（') ?? -1;
  if (at < 0 || !basis || !card.why!.text!.slice(at).includes(basis.slice(0, 30))) return card;
  return { ...card, why: { ...card.why, text: card.why!.text!.slice(0, at).replace(/[；;\s]+$/, '') } };
}

function FieldDiffs({ card, list, skip = [] }: { card: Card; list: ChangeList; skip?: string[] }) {
  const fields = (card.fields ?? []).filter((f) => !skip.includes(f.field));
  if (!fields.length) return null;
  return (
    <>
      {fields.map((f) =>
        typeof f.before === 'string' || typeof f.after === 'string' ? (
          <Sec key={f.field} title={f.label}>
            <TextDiff before={typeof f.before === 'string' ? f.before : show(f.before)} after={typeof f.after === 'string' ? f.after : show(f.after)} list={list} />
          </Sec>
        ) : (
          <Sec key={f.field} title={f.label}>
            <p className="rv-swap num">
              <span className="rv-from">{show(f.before)}</span>
              <Icon name="arrow-right" size={16} />
              <span>{show(f.after)}</span>
            </p>
          </Sec>
        ),
      )}
    </>
  );
}

function NodeText({ card, list, with: keys }: { card: Card; list: ChangeList; with: ('criteria' | 'examples' | 'note' | 'status_basis' | 'agent_reason')[] }) {
  const r = card.record ?? {};
  const changed = new Set((card.fields ?? []).map((f) => f.field));
  const label = { criteria: '达成标准', examples: '可能的样子', note: '注意栏', status_basis: `现状的依据（${textOf(r, 'status') || '现状'}）`, agent_reason: '起草和复核的 AI 怎么说' } as const;
  return (
    <>
      {keys
        .filter((k) => textOf(r, k) && !changed.has(k))
        .map((k) => (
          <Sec key={k} title={label[k]} soft={k !== 'criteria'}>
            <Para text={textOf(r, k)} list={list} />
          </Sec>
        ))}
    </>
  );
}

// ---------------------------------------------------------------- 一条线：起点 → 终点

/** side 给了就只写那一边的年份（换了一头的线，改前改后各画一遍）；mark 是换掉的那一头、换上的那一头。 */
function EndBox({ id, list, side, mark }: { id: string; list: ChangeList; side?: 'before' | 'after'; mark?: 'gone' | 'new' }) {
  const n = list.nodes[id];
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const p = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const el = p.current;
    if (el) setLong(el.scrollHeight > el.clientHeight + 2);
  }, [n?.criteria]);
  if (!n) return <div className="rv-end">{id}</div>;
  const years = n.y0 === undefined || n.y0 === n.year ? (n.year ?? '') : side === 'before' ? n.y0 : side === 'after' ? n.year : `${n.y0} → ${n.year}`;
  return (
    <div className={`rv-end${mark ? ` is-${mark}` : ''}`}>
      <div className="rv-end-top num">
        <b>{years}</b>
        <span className="mono rv-end-id">{n.temp ?? id}</span>
        {n.type ? <span>{n.type}</span> : null}
        {n.status ? <span>{n.status}</span> : null}
        <StateChip st={n.st === 2 ? 0 : n.st} />
      </div>
      <RefBtn id={id}>
        <span className="rv-end-name">{n.name}</span>
      </RefBtn>
      {n.criteria ? (
        <p ref={p} className={`rv-end-crit${open ? ' is-open' : ''}`}>
          {n.criteria}
        </p>
      ) : null}
      {long || open ? (
        <button type="button" className="linkish rv-small" onClick={() => setOpen(!open)}>
          {open ? '收起' : '看全'}
        </button>
      ) : null}
    </div>
  );
}

const REL_DASH: Record<string, string | undefined> = { inh: '6 5', mut: '1.5 5' };

/** 一条线的先后，一句话：顺的、维持线（写明为什么不算倒）、真的倒着。 */
export function orderText(s: EdgeSide): string {
  const { fromYear: a, toYear: b } = s;
  switch (s.order) {
    case 'none':
      return '';
    case 'ok':
      return a === b ? `两头都是 ${a} 年，不算倒。` : `顺的：起点 ${a} 年在前，终点 ${b} 年在后。`;
    case 'keeps':
      return `维持线，不算倒：终点是持续型，从 ${b} 年起要一直保持；起点 ${a} 年才来，${s.rel === '促进' ? '是在帮它保持' : '威胁的是它能不能保持'}。`;
    case 'late':
      return `倒着的：起点 ${a} 年，比终点 ${b} 年晚 ${a! - b!} 年。`;
    case 'unknown':
      return `起点 ${a} 年比终点 ${b} 年晚。终点要是持续型就不算倒，这份简单清单里看不出来。`;
  }
}
const ORDER_SHORT = { none: '', ok: '', keeps: '维持线', late: '年份倒着', unknown: '起点更晚' } as const;

function OrderLine({ s }: { s: EdgeSide }) {
  const t = orderText(s);
  return t ? <p className={`rv-order is-${s.order} num`}>{t}</p> : null;
}

function Arrow({ s, st, down }: { s: EdgeSide; st: 0 | 1 | 2 | 3; down?: boolean }) {
  const rk = relationKey(s.rel);
  const excl = rk === 'mut';
  return (
    <div className={`rv-arrow is-${st} rel-${rk}${down ? ' is-down' : ''}`}>
      <span>{s.rel}</span>
      <svg viewBox="0 0 104 18" aria-hidden="true">
        <line x1="8" y1="9" x2={excl ? 96 : 86} y2="9" strokeDasharray={REL_DASH[rk]} strokeWidth={rk === 'pre' ? 3.4 : 2} />
        {excl ? null : <path d="M97 9l-12-6v12z" />}
        {st === 3 ? (
          <>
            <line className="cut" x1="42" y1="2" x2="56" y2="16" />
            <line className="cut" x1="56" y1="2" x2="42" y2="16" />
          </>
        ) : null}
      </svg>
      {!down && ORDER_SHORT[s.order] ? <small className={`is-${s.order}`}>{ORDER_SHORT[s.order]}</small> : null}
    </div>
  );
}

/** aside：这条线年份倒着，但删它另有理由：不标红，只用小字说一句，免得看成是为了年份删的。 */
export function EdgeView({ id, list, aside }: { id: string; list: ChangeList; aside?: boolean }) {
  const e = list.edges[id];
  if (!e) return <p className="muted">{id}</p>;
  const side = e.st === 3 ? 'before' : 'after';
  const s = edgeSide(e, list, side);
  const by = aside && s.order === 'late';
  return (
    <div>
      <div className="rv-edge">
        <EndBox id={s.from} list={list} {...(e.st === 3 ? { side } : {})} />
        <Arrow s={by ? { ...s, order: 'none' } : s} st={e.st} />
        <EndBox id={s.to} list={list} {...(e.st === 3 ? { side } : {})} />
      </div>
      {by ? <p className="rv-order num">{`年份原来也倒着（${s.fromYear} → ${s.toYear}），删它是因为上面的理由，不是因为年份。`}</p> : s.order === 'ok' ? null : <OrderLine s={s} />}
    </div>
  );
}

/** 换了起点或终点的线：换之前、换之后并排各画一遍，旧的一头划掉；下面写清楚各自谁先谁后。 */
function RewiredView({ id, list }: { id: string; list: ChangeList }) {
  const e = list.edges[id]!;
  const side = (which: 'before' | 'after') => {
    const s = edgeSide(e, list, which);
    const mark = which === 'before' ? ('gone' as const) : ('new' as const);
    return (
      <section className={`rv-rewire-side is-${which}`} aria-label={which === 'before' ? '换之前' : '换之后'}>
        <h5>{which === 'before' ? '换之前' : '换之后'}</h5>
        <EndBox id={s.from} list={list} side={which} {...(e.from0 !== undefined ? { mark } : {})} />
        <Arrow s={s} st={which === 'before' ? 0 : 2} down />
        <EndBox id={s.to} list={list} side={which} {...(e.to0 !== undefined ? { mark } : {})} />
        <OrderLine s={s} />
      </section>
    );
  };
  return (
    <div className="rv-rewire">
      {side('before')}
      {side('after')}
    </div>
  );
}

function EdgeFacts({ e, label, list, skip = [] }: { e: EdgeLite | undefined; label: string; list: ChangeList; skip?: string[] }) {
  if (!e) return null;
  const rows: [string, string | undefined][] = [
    [label, e.reason],
    ['依据种类', e.basis_type],
    ['依据', e.basis],
    ['反例', e.counterexample],
    ['注意栏', e.note],
    ['用途', e.purpose],
    ['AI 的理由', e.agent_reason],
  ];
  const keys: Record<string, string> = { [label]: 'reason', 依据种类: 'basis_type', 依据: 'basis', 反例: 'counterexample', 注意栏: 'note', 用途: 'purpose', 'AI 的理由': 'agent_reason' };
  const shown = rows.filter(([k, v]) => v && !skip.includes(keys[k]!));
  if (!shown.length) return null;
  return (
    <dl className="rv-kv">
      {shown.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>
            <IdText text={v} list={list} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Chain({ from, path, list }: { from: string; path: string[]; list: ChangeList }) {
  const out: ReactNode[] = [<NameBtn key="s" id={from} list={list} />];
  for (const id of path) {
    const e = list.edges[id];
    if (!e) continue;
    out.push(<RelTag key={`r${id}`} relation={e.rel} />, <Icon key={`i${id}`} name="chevron-right" size={13} />, <NameBtn key={`n${id}`} id={e.to} list={list} />);
  }
  return <div className="rv-chain">{out}</div>;
}

function NameBtn({ id, list, lead }: { id: string; list: ChangeList; lead?: string }) {
  const n = list.nodes[id];
  return (
    <RefBtn id={id}>
      <span className="rv-name">
        <span className="mono">{lead ?? (n?.year !== undefined ? String(n.year) : id)}</span>
        {n?.name ?? id}
      </span>
    </RefBtn>
  );
}

// ---------------------------------------------------------------- 来路 → 节点 → 去路

function Flow({ m, links }: { m: MarkCtx; links: { in: string[]; out: string[] } }) {
  const { card, list } = m;
  const wrap = useRef<HTMLDivElement>(null);
  const me = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const [more, setMore] = useState({ in: false, out: false });
  const n = list.nodes[card.anchor];
  const st = n?.st ?? cardState(card);
  const paint = () => {
    const w = wrap.current;
    const c = me.current;
    const s = svg.current;
    if (!w || !c || !s) return;
    while (s.firstChild) s.removeChild(s.firstChild);
    if (!c.offsetParent || getComputedStyle(c).display === 'none') return;
    const b = w.getBoundingClientRect();
    const mm = c.getBoundingClientRect();
    const cy = mm.top + mm.height / 2 - b.top;
    const css = getComputedStyle(document.documentElement);
    const color = ['--line-2', '--good', '--warn', '--crit'].map((k) => css.getPropertyValue(k).trim() || '#999');
    const NS = 'http://www.w3.org/2000/svg';
    for (const dir of ['in', 'out'] as const) {
      const rows = [...w.querySelectorAll<HTMLElement>(`.rv-flow-col.${dir} .rv-lk`)];
      rows.forEach((el, k) => {
        const e = list.edges[el.dataset.e ?? ''];
        if (!e) return;
        const r = el.getBoundingClientRect();
        const y = r.top + r.height / 2 - b.top;
        const spread = Math.min(mm.height - 14, rows.length * 9);
        const my = cy + (rows.length > 1 ? (k / (rows.length - 1) - 0.5) * spread : 0);
        const x1 = dir === 'in' ? r.right - b.left : mm.right - b.left;
        const x2 = dir === 'in' ? mm.left - b.left : r.left - b.left;
        const ya = dir === 'in' ? y : my;
        const yb = dir === 'in' ? my : y;
        const rk = relationKey(e.rel);
        const head = rk === 'mut' ? 0 : 6;
        const p = document.createElementNS(NS, 'path');
        p.setAttribute('d', `M${x1} ${ya}C${(x1 + x2) / 2} ${ya} ${(x1 + x2) / 2} ${yb} ${x2 - head} ${yb}`);
        p.setAttribute('fill', 'none');
        p.setAttribute('stroke', color[e.st] ?? color[0]!);
        p.setAttribute('stroke-width', rk === 'pre' ? '2.8' : '1.6');
        if (REL_DASH[rk]) p.setAttribute('stroke-dasharray', rk === 'inh' ? '5 4' : '1.5 4');
        s.appendChild(p);
        if (head) {
          const a = document.createElementNS(NS, 'path');
          a.setAttribute('d', `M${x2} ${yb}l-8 -4v8z`);
          a.setAttribute('fill', color[e.st] ?? color[0]!);
          s.appendChild(a);
        }
      });
    }
  };
  useLayoutEffect(() => {
    paint();
    const w = wrap.current;
    if (!w || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => paint());
    ro.observe(w);
    return () => ro.disconnect();
  });
  const col = (dir: 'in' | 'out', ids: string[]) => {
    const cap = Math.max(8, ids.filter((i) => list.edges[i]?.st).length);
    const shown = more[dir] ? ids : ids.slice(0, cap);
    return (
      <div className={`rv-flow-col ${dir}`}>
        <div className="rv-flow-h num">
          {dir === 'in' ? '来路' : '去路'} {ids.length} 条
        </div>
        {shown.map((id) => {
          const e = list.edges[id];
          if (!e) return null;
          // 这次改接走了的线（并掉的节点卡里有）：按原来的两头找对面。
          const here = e.from === card.anchor || e.to === card.anchor;
          const [f, t] = here ? [e.from, e.to] : [e.from0 ?? e.from, e.to0 ?? e.to];
          const other = dir === 'in' ? f : t === card.anchor ? f : t;
          const o = list.nodes[other];
          const issues = card.hints.filter((h) => h.ref === id && (h.by === 'check' || h.by === 'drafter'));
          return (
            <div key={id} className={`rv-lk is-${e.st}`} data-e={id}>
              <div className="rv-lk-top num">
                <RelTag relation={e.rel} />
                {o?.year !== undefined ? <span>{o.year} 年</span> : null}
                {o?.st === 1 ? <span className="rv-chip is-add">新</span> : null}
                {e.st === 3 ? <span className="rv-chip is-del">删掉</span> : null}
                {isRewired(e) ? <span className="rv-chip is-mod">{here ? '改接过来' : '改接走了'}</span> : null}
                {e.basis_type ? <span>{e.basis_type}</span> : null}
                <span className="mono muted">{e.temp ?? id}</span>
              </div>
              <RefBtn id={other}>
                <span className="rv-lk-name">{o?.name ?? other}</span>
              </RefBtn>
              {e.reason ? (
                <p className="rv-lk-why">
                  <IdText text={e.reason} list={list} />
                </p>
              ) : null}
              {issues.map((h, i) => (
                <p key={i} className="rv-lk-extra is-warn">
                  {HINT_LABEL[h.by]}：{h.text.replace(/^E\d+ /, '')}
                </p>
              ))}
              {e.st && e.st !== 3 ? <FlagBtn m={m} id={id} /> : null}
              <FlagNote m={m} id={id} />
            </div>
          );
        })}
        {!more[dir] && ids.length > cap ? (
          <button type="button" className="linkish rv-more" onClick={() => setMore({ ...more, [dir]: true })}>
            再看 {ids.length - cap} 条
          </button>
        ) : null}
      </div>
    );
  };
  return (
    <Sec title="来路和去路">
      <div className="rv-flow" ref={wrap}>
        <svg ref={svg} aria-hidden="true" />
        {col('in', links.in)}
        <div ref={me} className={`rv-flow-me is-${st}`}>
          {n?.name ?? card.title}
          {n?.year !== undefined ? <small className="num">{n.year} 年</small> : null}
        </div>
        {col('out', links.out)}
      </div>
    </Sec>
  );
}

// ---------------------------------------------------------------- 先后图

function Strip({ card, list }: { card: Card; list: ChangeList }) {
  const [all, setAll] = useState(false);
  const n = list.nodes[card.anchor];
  if (!n?.year || !card.links) return null;
  const y1 = n.year;
  const y0 = n.y0 ?? y1;
  const persistent = n.keep ?? /^\s*持续型/.test(textOf(card.record, 'note'));
  const rows: { id: string; dir: 'in' | 'out'; other: string; o0: number; o1: number; was: boolean; now: EdgeSide }[] = [];
  // 原来倒着、这次删掉或改接走了的线：不画，说一句。
  const goneLate = card.links.in.concat(card.links.out).filter((id) => list.edges[id]?.st === 3 && edgeSide(list.edges[id]!, list, 'before').order === 'late');
  const movedLate = (card.moved ?? []).filter((id) => list.edges[id] && edgeSide(list.edges[id]!, list, 'before').order === 'late');
  for (const [dir, ids] of [
    ['in', card.links.in],
    ['out', card.links.out],
  ] as const) {
    for (const id of ids) {
      const e = list.edges[id];
      if (!e || e.st === 3 || relationKey(e.rel) === 'mut') continue;
      const other = dir === 'in' ? e.from : e.to;
      const o = list.nodes[other];
      if (o?.year === undefined) continue;
      const o1 = o.year;
      const o0 = o.st === 1 ? o1 : (o.y0 ?? o1);
      rows.push({ id, dir, other, o0, o1, was: e.st !== 1 && edgeSide(e, list, 'before').order === 'late', now: edgeSide(e, list, 'after') });
    }
  }
  if (!rows.length) return null;
  const moved = card.type === 'node-year';
  type Row = (typeof rows)[number];
  // 三种分开画：真的倒着（红）、维持线（蓝，终点是持续型）、顺的（灰；这次挪顺了的是橙）。轻量清单里看不出是哪种的用紫圈。
  const kind = (r: Row): '' | 'bad' | 'keep' | 'hot' | 'unsure' => (r.now.order === 'late' ? 'bad' : r.now.order === 'keeps' ? 'keep' : r.now.order === 'unknown' ? 'unsure' : moved && r.was ? 'hot' : '');
  const hot = (r: Row) => kind(r) !== '';
  const dotOf = (r: Row) => (kind(r) ? ` ${kind(r)}` : '');
  rows.sort((a, b) => Number(hot(b)) - Number(hot(a)) || (a.dir === b.dir ? 0 : a.dir === 'in' ? -1 : 1) || a.o1 - b.o1);
  const years = rows.flatMap((r) => [r.o0, r.o1]).concat(y0, y1, persistent ? 2055 : y1);
  const lo = Math.min(...years) - 1;
  const hi = Math.min(2056, Math.max(...years) + 1);
  const X = (y: number) => ((y - lo) / Math.max(1, hi - lo)) * 100;
  const hotN = rows.filter(hot).length;
  const cap = Math.max(10, hotN);
  const shown = all ? rows : rows.slice(0, cap);
  const base = (
    <>
      {persistent ? <i className="rv-win" style={{ left: `${X(y1)}%`, width: `${X(2055) - X(y1)}%` }} /> : null}
      {y0 !== y1 ? <i className="rv-yl old" style={{ left: `${X(y0)}%` }} /> : null}
      <i className="rv-yl" style={{ left: `${X(y1)}%` }} />
    </>
  );
  const ticks: number[] = [];
  for (let y = Math.ceil(lo / 5) * 5; y <= hi; y += 5) if (Math.abs(X(y) - X(y1)) > 9) ticks.push(y);
  const count = (k: ReturnType<typeof kind>) => rows.filter((r) => kind(r) === k).length;
  const fixedN = count('hot');
  const keepN = count('keep');
  const unsureN = count('unsure');
  const badN = count('bad');
  const stillN = rows.filter((r) => kind(r) === 'bad' && r.was).length;
  const brokeN = badN - stillN;
  const lines = moved
    ? [fixedN ? `有 ${fixedN} 条线原来先后是倒的，挪了以后顺了` : '', stillN ? `${stillN} 条挪了以后还是倒的` : '', brokeN ? `挪了以后有 ${brokeN} 条原来顺的线倒了` : '']
    : [badN ? `有 ${badN} 条线是倒着的` : ''];
  if (goneLate.length) lines.push(`原来倒着的 ${goneLate.join('、')} 这次删掉了`);
  if (movedLate.length) lines.push(`原来倒着的 ${movedLate.join('、')} 这次改接到别的节点去了`);
  const said = lines.filter(Boolean).join('；');
  const quiet = moved ? '它自己的线原来就没有倒着的，挪了以后也没有，跟着相连的阶梯一起挪。' : persistent && !keepN && !unsureN ? '目前没有比它晚的来路。' : '';
  const keepText = keepN ? `有 ${keepN} 条是维持线，不算倒：终点是持续型，成立以后要一直保持，晚来的促进、抑制线作用在它能不能保持上。` : '';
  const unsureText = unsureN ? `有 ${unsureN} 条起点更晚：终点要是持续型就不算倒，这份简单清单里看不出来。` : '';
  const caption = [said ? `${said}。` : quiet && !unsureN ? quiet : '', keepText, unsureText].filter(Boolean).join('');
  return (
    <Sec title="和相连节点的先后">
      {caption ? <p className="rv-small muted rv-gap">{caption}</p> : null}
      <div className="rv-strip">
        <div className="rv-strip-row rv-strip-axis">
          <div />
          <div className="rv-track">
            {ticks.map((y) => (
              <span key={y} style={{ left: `${X(y)}%` }}>
                {y}
              </span>
            ))}
            <span className="on" style={{ left: `${X(y1)}%` }}>
              {y1}
            </span>
          </div>
        </div>
        {shown.map((r) => (
          <div key={r.id} className="rv-strip-row" title={`${r.id}：${orderText(r.now)}`}>
            <div className="rv-strip-lab">
              <span className="rv-dir">{r.dir === 'in' ? '来路' : '去路'}</span>
              <RefBtn id={r.other}>
                <span className="rv-strip-name">{list.nodes[r.other]?.name ?? r.other}</span>
              </RefBtn>
            </div>
            <div className="rv-track">
              {base}
              {r.o0 !== r.o1 ? (
                <>
                  <i className="rv-shift" style={{ left: `${X(Math.min(r.o0, r.o1))}%`, width: `${Math.abs(X(r.o1) - X(r.o0))}%` }} />
                  <i className="rv-dot was" style={{ left: `${X(r.o0)}%` }} />
                </>
              ) : null}
              <i className={`rv-dot${dotOf(r)}`} style={{ left: `${X(r.o1)}%` }} />
            </div>
          </div>
        ))}
        {!all && rows.length > cap ? (
          <button type="button" className="linkish rv-more" onClick={() => setAll(true)}>
            再看 {rows.length - cap} 条，先后本来就对
          </button>
        ) : null}
      </div>
      <div className="rv-strip-key">
        {y0 !== y1 ? (
          <span>
            <i className="rv-yl old" />
            原来 {y0} 年
          </span>
        ) : null}
        <span>
          <i className="rv-yl" />
          {y0 !== y1 ? '现在' : '它的年份'} {y1} 年
        </span>
        {persistent ? (
          <span>
            <i className="rv-win" />
            要一直保持的时段
          </span>
        ) : null}
        {(
          [
            ['hot', fixedN, '原来倒着、挪了以后顺了的线'],
            ['bad', badN, moved ? '挪了以后倒着的线' : '倒着的线'],
            ['keep', keepN, '维持线（不算倒）'],
            ['unsure', unsureN, '起点更晚的线'],
          ] as const
        ).map(([k, c, t]) =>
          c ? (
            <span key={k}>
              <i className={`rv-dot ${k}`} />
              {t}
            </span>
          ) : null,
        )}
        <span>
          <i className="rv-dot" />
          {hotN ? '别的相连节点' : '相连的节点'}
        </span>
        {rows.some((r) => r.o0 !== r.o1) ? (
          <span>
            <i className="rv-dot was" />
            对方原来的年份
          </span>
        ) : null}
      </div>
    </Sec>
  );
}

/** 原来连着这个节点、这次改接到别的节点去的线：每条一行，点编号看它的卡。 */
function MovedAway({ card, list, ids }: { card: Card; list: ChangeList; ids: string[] }) {
  return (
    <Sec title="这次改接到别的节点去的线">
      <ul className="plain rv-moved">
        {ids.map((id) => {
          const e = list.edges[id];
          if (!e) return null;
          const wasFrom = e.from0 === card.anchor;
          return (
            <li key={id}>
              <RefBtn id={id} /> 原来{wasFrom ? '从它出发' : '连到它'}，{wasFrom ? '起点' : '终点'}换成 <NameBtn id={wasFrom ? e.from : e.to} list={list} />
            </li>
          );
        })}
      </ul>
    </Sec>
  );
}

// ---------------------------------------------------------------- 引用、文献、墓碑、终局

function CitesTable({ m, ids }: { m: MarkCtx; ids: string[] }) {
  const { list } = m;
  return (
    <div className="rv-tbl-scroll">
      <table className="rv-tbl">
        <thead>
          <tr>
            <th scope="col">引用</th>
            <th scope="col">挂在</th>
            <th scope="col">引的文献</th>
            <th scope="col">年份</th>
            <th scope="col">用途</th>
            <th scope="col" aria-label="有问题" />
          </tr>
        </thead>
        <tbody>
          {ids.map((id) => {
            const c = list.citations[id];
            if (!c) return null;
            const s = list.sources[c.source];
            return (
              <tr key={id} className={`is-${c.st}`}>
                <td className="mono">
                  {id} <StateChip st={c.st} />
                </td>
                <td>
                  <RefBtn id={c.target}>{list.nodes[c.target]?.name ?? c.target}</RefBtn>
                </td>
                <td>
                  <SafeLink url={s?.url}>{s?.title ?? c.source}</SafeLink>
                  {c.locator ? <div className="muted rv-small">{c.locator}</div> : null}
                </td>
                <td className="num">{s?.year ?? ''}</td>
                <td>{[c.use, c.status].filter(Boolean).join(' · ')}</td>
                <td className="rv-flagcell">
                  <FlagBtn m={m} id={id} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function SourcesTable({ m, ids }: { m: MarkCtx; ids: string[] }) {
  const { list } = m;
  return (
    <div className="rv-tbl-scroll">
      <table className="rv-tbl">
        <thead>
          <tr>
            <th scope="col">文献</th>
            <th scope="col">题目</th>
            <th scope="col">年份</th>
            <th scope="col">作者或出处</th>
            <th scope="col" aria-label="有问题" />
          </tr>
        </thead>
        <tbody>
          {ids.map((id) => {
            const s = list.sources[id];
            if (!s) return null;
            return (
              <tr key={id}>
                <td className="mono">
                  {id} <StateChip st={s.st} />
                </td>
                <td>
                  <SafeLink url={s.url}>{s.title}</SafeLink>
                  {s.note ? <div className="muted rv-small">{s.note}</div> : null}
                </td>
                <td className="num">{s.year ?? ''}</td>
                <td>{s.author ?? ''}</td>
                <td className="rv-flagcell">
                  <FlagBtn m={m} id={id} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function TombView({ card, list }: { card: Card; list: ChangeList }) {
  return (
    <>
      {(card.tombs ?? []).map((t, i) => (
        <dl key={i} className="rv-kv">
          {(
            [
              ['记的是', `${textOf(t, 'kind')} ${textOf(t, 'id')}`],
              ['内容', textOf(t, 'content')],
              ['处理', textOf(t, 'action')],
              ['并进了', textOf(t, 'merged_into')],
              ['理由', textOf(t, 'change_log')],
              ['来源', textOf(t, 'source')],
            ] as const
          )
            .filter(([, v]) => v.trim())
            .map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>
                  <IdText text={v} list={list} />
                </dd>
              </div>
            ))}
        </dl>
      ))}
    </>
  );
}

function EndingView({ card, list }: { card: Card; list: ChangeList }) {
  const t = card.terminals;
  if (!t) return null;
  const L = (title: string, ids: string[], other: string[], cls: string) => (
    <section className="rv-sec">
      <h4>{title}</h4>
      <ul className="plain rv-end-list">
        {ids.map((i) => (
          <li key={i} className={!other.includes(i) ? cls : undefined}>
            <span className="mono muted">{i} </span>
            <RefBtn id={i}>{list.nodes[i]?.name ?? i}</RefBtn>
          </li>
        ))}
        {!ids.length ? <li className="muted">（没有）</li> : null}
      </ul>
    </section>
  );
  return (
    <div className="rv-end-lists">
      {L('原来的终点', t.before, t.after, 'rv-gone')}
      {L('现在的终点', t.after, t.before, 'rv-new')}
    </div>
  );
}

// ---------------------------------------------------------------- 卡片

export interface CardViewProps {
  card: Card;
  list: ChangeList;
  marks: MarkStore | null;
  source: { kind: SourceKind; ref: string };
  /** 头部的导航（逐条审时才有）。 */
  nav?: ReactNode;
  /** 铺在一页上时的标题级别。 */
  compact?: boolean;
}

export function CardView({ card, list, marks, source, nav, compact }: CardViewProps) {
  const m: MarkCtx = { card, list, marks, source };
  const extras = useContext(ExtrasContext);
  const targets = extras.remove ? removeTargetsOf(card) : [];
  const st = cardState(card);
  const owners = [...new Set(card.records.map((r) => r.owner).filter(Boolean))];
  const stale = marks?.staleOf(card.key, card.fp);
  const others = marks?.othersOf(card.fp) ?? [];
  const H = compact ? 'h3' : 'h2';
  return (
    <article className={`rv-detail${compact ? ' is-compact' : ''}`} aria-label={`${card.key} ${card.title}`}>
      <div className="rv-detail-head">
        {nav}
        <div className="rv-chips">
          <span className={`rv-chip ${['', 'is-add', 'is-mod', 'is-del'][st]}`}>{card.type === 'node-removed' && card.mergedInto ? '并掉' : STATE_TEXT[st]}</span>
          {owners.map((o) => (
            <span key={o} className="rv-chip" title="一摞 PR 一起审时，最后动它的那个">
              {o}
            </span>
          ))}
          {card.group ? <span className="rv-chip is-line">{card.group}</span> : null}
          {card.records.some((r) => r.main) ? <span className="rv-chip is-warn">main 也动过</span> : null}
          <span className="rv-id mono">{card.key}</span>
        </div>
        <H className="rv-title">{card.title}</H>
        {/* 换了起点或终点的线，这一句写在下面「换之前、换之后」的小标题里 */}
        {isRewired(list.edges[card.anchor]) && card.type === 'edge-modified' ? null : <p className="rv-summary">{card.summary}</p>}
        <Facts card={card} list={list} />
      </div>
      {stale && marks ? (
        <p className="rv-stale" role="status">
          <Icon name="info" size={14} /> 你以前标过「{stale.verdict ? { ok: '没问题', problem: '有问题', unsure: '拿不准' }[stale.verdict] : '说明'}」{stale.note ? `（${stale.note}）` : ''}，后来又改了，要重看。
        </p>
      ) : null}
      {others.length ? (
        <ul className="plain rv-others">
          {others.map((o, i) => (
            <li key={i}>
              <b>{o.label}</b>：{o.verdict ? { ok: '没问题', problem: '有问题', unsure: '拿不准' }[o.verdict] : '写了说明'}
              {o.note ? ` — ${o.note}` : ''}
            </li>
          ))}
        </ul>
      ) : null}
      <Hints m={m} />
      <Body m={m} />
      {extras.links ? <CardComments cardKey={card.key} links={extras.links} kind={source.kind} /> : null}
      {extras.remove && targets.length ? (
        <p className="rv-remove">
          <button type="button" className="btn btn-sm" disabled={extras.remove.busy} onClick={() => extras.remove!.run(targets, `${card.records[0]?.temp ?? card.key}「${card.title}」`)}>
            <Icon name="minus" size={14} /> 从草稿里拿掉这一处
          </button>
          <span className="muted rv-small">{card.type === 'node-added' ? '连着它的新线一起拿掉，' : ''}别的改动留着。</span>
        </p>
      ) : null}
    </article>
  );
}

function Body({ m }: { m: MarkCtx }) {
  const { card, list } = m;
  const e = list.edges[card.anchor];
  switch (card.type) {
    case 'node-added':
      return (
        <>
          <div className="rv-body">
            <NodeText card={card} list={list} with={['criteria', 'examples', 'note', 'status_basis']} />
            {card.cites?.length ? (
              <Sec title="挂在它上面的引用">
                <CitesTable m={m} ids={card.cites} />
              </Sec>
            ) : null}
          </div>
          {card.links ? (
            <div className="rv-body">
              <Flow m={m} links={card.links} />
            </div>
          ) : null}
          <div className="rv-body">
            <WhyView card={card} list={list} />
          </div>
        </>
      );
    case 'node-year':
    case 'node-fields':
      return (
        <>
          <div className="rv-body">
            {card.type === 'node-year'
              ? (() => {
                  const f = card.fields?.find((x) => x.field === 'year');
                  const dy = typeof f?.after === 'number' && typeof f.before === 'number' ? f.after - f.before : 0;
                  return (
                    <p className="rv-big num">
                      <span className="rv-from">{show(f?.before)}</span>
                      <Icon name="arrow-right" size={20} />
                      <span>{show(f?.after)}</span>
                      <small>
                        {dy > 0 ? '推后' : '提前'} {Math.abs(dy)} 年
                      </small>
                    </p>
                  );
                })()
              : null}
            <FieldDiffs card={card} list={list} skip={card.type === 'node-year' ? ['year'] : []} />
            <WhyView card={card} list={list} />
            {card.type === 'node-year' ? <Strip card={card} list={list} /> : null}
            {card.moved?.length ? <MovedAway card={card} list={list} ids={card.moved} /> : null}
          </div>
          <div className="rv-body">
            <NodeText card={card} list={list} with={['criteria', 'examples', 'note']} />
            {card.cites?.length ? (
              <Sec title="引用的改动">
                <CitesTable m={m} ids={card.cites} />
              </Sec>
            ) : null}
            {card.type === 'node-fields' && card.links ? <Strip card={card} list={list} /> : null}
          </div>
        </>
      );
    case 'node-removed':
      return (
        <>
          <div className="rv-body">
            {card.mergedInto ? (
              <p className="rv-big">
                <span className="rv-from">{card.anchor}</span>
                <Icon name="arrow-right" size={20} />
                <RefBtn id={card.mergedInto}>{`${card.mergedInto} ${list.nodes[card.mergedInto]?.name ?? ''}`}</RefBtn>
              </p>
            ) : null}
            <WhyView card={card} list={list} />
            <NodeText card={card} list={list} with={['criteria', 'note']} />
          </div>
          {card.links && (card.links.in.length || card.links.out.length) ? (
            <div className="rv-body">
              <Flow m={m} links={card.links} />
            </div>
          ) : null}
        </>
      );
    case 'edge-removed':
      return (
        <>
          {/* 先说为什么删：手机上一屏只放得下两头的节点，写在下面就看不到了 */}
          <div className="rv-body">
            <WhyView card={withoutCopy(card, e?.basis)} list={list} title="为什么删" />
            <EdgeView id={card.anchor} list={list} aside={!removedOverOrder(card.why)} />
            <EdgeFacts e={e} label="原来的理由" list={list} />
          </div>
          {card.replaced?.length ? (
            <div className="rv-body">
              {card.replaced.map((r) => (
                <div key={r}>
                  <div className="rv-edge-h">
                    <span className="rv-chip is-add">换成</span>
                    <span className="mono muted">{list.edges[r]?.temp ?? r}</span>
                    <FlagBtn m={m} id={r} />
                  </div>
                  <EdgeView id={r} list={list} />
                  <EdgeFacts e={list.edges[r]} label="新的理由" list={list} />
                  <FlagNote m={m} id={r} />
                </div>
              ))}
            </div>
          ) : null}
          <div className="rv-body">
            {card.path === undefined ? (
              <Sec title="删了以后">
                <p>它的一头这次也删掉了。</p>
              </Sec>
            ) : card.path ? (
              <Sec title="删了以后还走得到">
                <p className="rv-small muted rv-gap">沿别的线走 {card.path.length} 步：</p>
                <Chain from={e?.from ?? ''} path={card.path} list={list} />
              </Sec>
            ) : (
              <Sec title="删了以后">
                <p>沿前提、促进、抑制线走四步以内，两头已经不相连了。</p>
              </Sec>
            )}
          </div>
        </>
      );
    case 'edge-modified': {
      const rc = card.fields?.find((f) => f.field === 'relation');
      const rewired = isRewired(e);
      return (
        <div className="rv-body">
          {rewired ? (
            <Sec title={card.summary}>
              <RewiredView id={card.anchor} list={list} />
            </Sec>
          ) : (
            <>
              {rc ? (
                <p className="rv-big">
                  <span className="rv-from">{show(rc.before)}</span>
                  <Icon name="arrow-right" size={20} />
                  <span>{show(rc.after)}</span>
                </p>
              ) : null}
              <EdgeView id={card.anchor} list={list} />
            </>
          )}
          <EdgeFacts e={e} label="理由" list={list} skip={(card.fields ?? []).map((f) => f.field)} />
          <FieldDiffs card={card} list={list} skip={['relation', 'from', 'to']} />
          <WhyView card={card} list={list} />
        </div>
      );
    }
    case 'edge-added':
      return (
        <>
          <div className="rv-body">
            <EdgeView id={card.anchor} list={list} />
            <EdgeFacts e={e} label="理由" list={list} />
            <WhyView card={card} list={list} />
          </div>
          {card.refined ? (
            <div className="rv-body">
              <div className="rv-edge-h">
                它由这条旧线细化而来，旧线还在 <span className="mono muted">{card.refined}</span>
              </div>
              <EdgeView id={card.refined} list={list} />
            </div>
          ) : null}
        </>
      );
    case 'ending':
      return (
        <div className="rv-body">
          <EndingView card={card} list={list} />
          <FieldDiffs card={card} list={list} skip={['nodes']} />
        </div>
      );
    case 'refs':
      return (
        <div className="rv-body">
          {list.nodes[card.anchor]?.criteria ? (
            <Sec title="这个节点的达成标准" soft>
              <Para text={list.nodes[card.anchor]!.criteria!} list={list} />
            </Sec>
          ) : null}
          <CitesTable m={m} ids={card.cites ?? []} />
        </div>
      );
    case 'sources':
      return (
        <div className="rv-body">
          <SourcesTable m={m} ids={card.sources ?? []} />
        </div>
      );
    case 'tombstone':
      return (
        <div className="rv-body">
          <TombView card={card} list={list} />
        </div>
      );
  }
}

/** 一张卡进入视野时记下「看过」（列表里变淡）。 */
export function useSeen(marks: MarkStore | null, fp: string, active: boolean): void {
  useEffect(() => {
    if (active && marks) marks.markSeen(fp);
  }, [marks, fp, active]);
}
