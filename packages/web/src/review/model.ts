/**
 * 审核台的纯函数（不依赖 React）：分批、筛选、搜索、「点没问题等于同意了什么」、导出意见的文字、按编号找卡。
 * 清单的格式见 graph-core 的 changes/types.ts。
 */
import { edgeOrder, type Card, type ChangeList, type EdgeLite, type EdgeOrder, type Hint, type HintBy } from '@cyberpunk2048data/graph-core';
import type { IconName } from '../components/Icon.tsx';

/** 提示是谁说的：界面上每条提示都写明，标记标的是改动本身。 */
export const HINT_LABEL: Record<HintBy, string> = {
  rule: '提醒',
  check: '抽查意见，只供参考',
  ask: '请你确认',
  drafter: '起草它的 AI 的意见，只供参考',
};

/** 卡片数不超过这个，就直接铺在一页上（平时改一两处的草稿不用多点几下）。 */
export const COMPACT_MAX = 12;

export type Verdict = 'ok' | 'problem' | 'unsure';
export const VERDICT_TEXT: Record<Verdict, string> = { ok: '没问题', problem: '有问题', unsure: '拿不准' };
export const VERDICT_KEY: Record<Verdict, string> = { ok: '1', problem: '2', unsure: '3' };

export const STATE_TEXT = ['没动', '新加', '改过', '删掉'] as const;
const CARD_STATE: Record<Card['type'], 1 | 2 | 3> = {
  'node-added': 1,
  'node-removed': 3,
  'node-year': 2,
  'node-fields': 2,
  'edge-removed': 3,
  'edge-modified': 2,
  'edge-added': 1,
  ending: 2,
  refs: 2,
  sources: 2,
  tombstone: 2,
};
/** 卡片的颜色：新加 1、改过 2、删掉 3（终局、引用、文献按主记录的改法）。 */
export function cardState(c: Card): 1 | 2 | 3 {
  const r = c.records[0];
  if ((c.type === 'ending' || c.type === 'refs' || c.type === 'sources' || c.type === 'tombstone') && r) return r.state === 'added' ? 1 : r.state === 'removed' ? 3 : 2;
  return CARD_STATE[c.type];
}

// ---------------------------------------------------------------- 分批

export interface Batch {
  key: string;
  name: string;
  icon: IconName;
  /** 怎么看这一批（列表上方的一句话）。 */
  how: string;
  test(c: Card): boolean;
  /** 列表里的分组：[排序用的数, 组名]。 */
  group(c: Card, list: ChangeList): [number, string];
}

/** 提示的先后（「先看这些」按它分组）。 */
const HINT_RANK: [string, string][] = [
  ['ask-owner', '记录里请你确认的'],
  ['check-invalid', '抽查判为不成立的'],
  ['evidence-cut', '团队给过依据、删后断开的线'],
  ['removed-for-order', '删之前年份倒着的线：先看能不能挪年份、换台阶'],
  ['lost-out', '删掉的是某个节点仅有的去路'],
  ['lost-in', '删掉的是某个节点仅有的来路'],
  ['ending-terminal', '终点节点变了的终局'],
  ['ending-removed', '删掉的终局'],
  ['ending-added', '新加的终局'],
  ['node-removed', '整个删掉的节点'],
  ['commented-gone', '要删掉或并掉、上面有评论的'],
  ['relation-changed', '关系变了的线'],
  ['main-moved', 'main 也动过、并入时可能冲突的'],
  ['low-confidence', '起草时写着「把握低」的'],
  ['year-shift', '年份挪了 3 年以上的'],
  ['status-started', '现状不是「尚无迹象」的新节点'],
  ['check-weak', '抽查判为偏弱的'],
  ['commented', '上面有评论的'],
];
const rankOf = (code: string) => {
  const i = HINT_RANK.findIndex(([k]) => k === code);
  return i < 0 ? HINT_RANK.length : i;
};
export function topHint(c: Card): Hint | undefined {
  return [...c.hints].sort((a, b) => rankOf(a.code) - rankOf(b.code))[0];
}
export const hintGroupName = (code: string) => HINT_RANK.find(([k]) => k === code)?.[1] ?? '其他提示';

const endingOrder = (e: string) => (e ? e.charCodeAt(0) * 1000 + (Number(e.slice(1)) || 0) : 1e9);
const endingName = (list: ChangeList, e: string) => (e ? `${e} ${list.endings[e] ?? ''}`.trim() : '没写所属终局');

export const BATCHES: readonly Batch[] = [
  {
    key: 'focus',
    name: '先看这些',
    icon: 'flag',
    how: '带提示的卡都挑出来放在这里。你标的是改动本身；提示有的是规则算的，有的是 AI 说的，只供参考。没列进来的只是没有提示，不等于没问题。',
    test: (c) => c.hints.length > 0,
    group: (c) => {
      const h = topHint(c);
      return h ? [rankOf(h.code), hintGroupName(h.code)] : [99, '其他'];
    },
  },
  {
    key: 'node-added',
    name: '新节点和它们的线',
    icon: 'plus',
    how: '看三件事：达成标准能不能判定，年份合不合理，每条线的理由成不成立。哪条线不对，点它右上角的小旗，只标那一条。',
    test: (c) => c.type === 'node-added',
    group: (c, l) => [endingOrder(c.ending ?? ''), endingName(l, c.ending ?? '')],
  },
  {
    key: 'node-year',
    name: '挪了年份的旧节点',
    icon: 'calendar',
    how: '看新年份合不合理。先后图里的竖线是这个节点的年份：来路要在线的左边，去路要在右边。',
    test: (c) => c.type === 'node-year',
    group: (c) => {
      const f = c.fields?.find((x) => x.field === 'year');
      const dy = typeof f?.after === 'number' && typeof f.before === 'number' ? f.after - f.before : 0;
      return [-Math.abs(dy) * 10 - (dy > 0 ? 1 : 0), `${dy > 0 ? '推后' : '提前'} ${Math.abs(dy)} 年`];
    },
  },
  {
    key: 'node-fields',
    name: '改了别的字段的旧节点',
    icon: 'edit',
    how: '红色是删掉的字，绿色是新加的字。看改了以后意思对不对。',
    test: (c) => c.type === 'node-fields',
    group: (c) => {
      const labels = (c.fields ?? []).map((f) => f.label).join('、');
      return [0, `改了${labels || '字段'}`];
    },
  },
  {
    key: 'removed',
    name: '删掉的节点和线',
    icon: 'minus',
    how: '绿色的是替它的新线；没有绿色的就是直接删了。看删的理由站不站得住，删了以后两头还通不通。',
    test: (c) => c.type === 'node-removed' || c.type === 'edge-removed',
    group: (c) => (c.type === 'node-removed' ? [0, c.mergedInto ? '并掉的节点' : '整个删掉的节点'] : c.replaced?.length ? [2, '换成了新线'] : c.path ? [3, '删掉，仍有别的路'] : [1, '直接删掉，两头不再相连']),
  },
  {
    key: 'edge-added',
    name: '旧节点之间新加的线',
    icon: 'link',
    how: '看这条关系本身成不成立。',
    test: (c) => c.type === 'edge-added',
    group: (c) => (c.refined ? [1, '由旧线细化而来，旧线还在'] : [0, '新加的线']),
  },
  {
    key: 'edge-modified',
    name: '改过的线',
    icon: 'edit',
    how: '关系变了的、换了起点或终点的要细看；只改了注意栏的可以抽几条看，没问题就整批标。',
    test: (c) => c.type === 'edge-modified',
    group: (c) => (c.fields?.some((f) => f.field === 'relation') ? [0, '改了关系'] : c.fields?.some((f) => f.field === 'from' || f.field === 'to') ? [1, '换了起点或终点'] : [2, `改了${(c.fields ?? []).map((f) => f.label).join('、')}`]),
  },
  {
    key: 'ending',
    name: '终局',
    icon: 'target',
    how: '看去掉或加上一个终点以后，终局的意思有没有变。',
    test: (c) => c.type === 'ending',
    group: () => [0, '终局'],
  },
  {
    key: 'refs',
    name: '文献和引用',
    icon: 'book',
    how: '引用按挂在哪个节点上分卡，文献按种类和年份分卡。哪一条不对，点那一行的小旗。',
    test: (c) => c.type === 'refs' || c.type === 'sources',
    group: (c) => (c.type === 'refs' ? [0, '节点上的引用'] : [1, '文献']),
  },
  {
    key: 'tombstone',
    name: '墓碑',
    icon: 'info',
    how: '它记的记录在改前、改后都不在（中间加过又删了），或者墓碑少了（墓碑只许加）。',
    test: (c) => c.type === 'tombstone',
    group: () => [0, '墓碑'],
  },
  {
    key: 'all',
    name: '全部',
    icon: 'layers',
    how: '',
    test: () => true,
    group: (c) => {
      const i = BATCHES.findIndex((b) => b.key !== 'focus' && b.key !== 'all' && b.test(c));
      return [i, BATCHES[i]?.name ?? '其他'];
    },
  },
];

export const batchOf = (key: string | null | undefined): Batch => BATCHES.find((b) => b.key === key) ?? BATCHES[BATCHES.length - 1]!;

/** 这份清单里有卡的批（全部总是有）。 */
export function batchesFor(list: ChangeList): { batch: Batch; cards: Card[] }[] {
  return BATCHES.map((batch) => ({ batch, cards: list.cards.filter(batch.test) })).filter((x) => x.cards.length > 0 || x.batch.key === 'all');
}

// ---------------------------------------------------------------- 一条线改前、改后的先后

/** unknown：轻量清单里看不出终点是不是持续型，只说起点更晚，不说倒了。 */
export type SideOrder = EdgeOrder | 'unknown';
export interface EdgeSide {
  from: string;
  rel: string;
  to: string;
  fromYear: number | undefined;
  toYear: number | undefined;
  order: SideOrder;
}

/** 一条线改前或改后的两头、关系和先后（两头的年份、是不是持续型也按那一边算）。 */
export function edgeSide(e: EdgeLite, list: Pick<ChangeList, 'nodes' | 'partial'>, side: 'before' | 'after'): EdgeSide {
  const was = side === 'before';
  const from = (was ? e.from0 : undefined) ?? e.from;
  const to = (was ? e.to0 : undefined) ?? e.to;
  const rel = (was ? e.rel0 : undefined) ?? e.rel;
  const year = (id: string) => (was ? list.nodes[id]?.y0 : undefined) ?? list.nodes[id]?.year;
  const t = list.nodes[to];
  const keep = (was ? t?.keep0 : undefined) ?? t?.keep;
  const fromYear = year(from);
  const toYear = year(to);
  let order: SideOrder = edgeOrder(rel, fromYear, toYear, !!keep);
  if (order === 'late' && list.partial && keep === undefined && rel !== '前提') order = 'unknown';
  return { from, rel, to, fromYear, toYear, order };
}

/** 换了起点或终点的线。 */
export const isRewired = (e: EdgeLite | undefined): e is EdgeLite => !!e && (e.from0 !== undefined || e.to0 !== undefined);

// ---------------------------------------------------------------- 卡片里能单独标的记录

/** 卡片里能单独标成「有问题」的那几条：新节点的新线、替旧线的新线、引用卡和文献卡的每一行。 */
export function subRecords(c: Card, list: ChangeList): string[] {
  if (c.type === 'node-added') return c.records.filter((r) => r.kind === 'edge' && r.state === 'added').map((r) => r.id);
  if (c.type === 'edge-removed' || c.type === 'node-removed') return c.replaced ?? [];
  if (c.type === 'refs') return c.cites ?? [];
  if (c.type === 'sources') return c.sources ?? [];
  void list;
  return [];
}

/** 卡片里一条记录的指纹（单条标记按它认）。 */
export function recordFp(c: Card, id: string): string | undefined {
  return c.records.find((r) => r.id === id && r.kind !== 'tombstone')?.fp;
}

// ---------------------------------------------------------------- 点「没问题」等于同意了什么

const TYPE_AGREE: Record<Card['type'], string> = {
  'node-added': '同意加这个节点',
  'node-removed': '同意删掉这个节点',
  'node-year': '同意这样挪年份',
  'node-fields': '同意这样改',
  'edge-removed': '同意删掉这条线',
  'edge-modified': '同意这样改这条线',
  'edge-added': '同意加这条线',
  ending: '同意这样改终局',
  refs: '同意这些引用',
  sources: '同意这些文献',
  tombstone: '同意这条墓碑',
};

/** 改过的线：换了起点、终点或关系的，把换了什么说出来；别的字段跟在后面。 */
function editMeans(c: Card, e: EdgeLite | undefined): string {
  if (!e) return '';
  const end = (name: string, was: string | undefined, now: string) => (was !== undefined ? `把${name}从 ${was || '（空）'} 换成 ${now || '（空）'}` : '');
  const bits = [end('起点', e.from0, e.from), end('终点', e.to0, e.to), e.rel0 !== undefined ? `把关系从「${e.rel0 || '（空）'}」改成「${e.rel || '（空）'}」` : ''].filter(Boolean);
  if (!bits.length) return '';
  const rest = (c.fields ?? []).filter((f) => !['from', 'to', 'relation', 'change_log'].includes(f.field)).map((f) => f.label);
  return `同意${bits.join('、')}${rest.length ? `，${rest.join('、')}也照这样改` : ''}`;
}

/**
 * 按钮上方的那一行：点「没问题」等于同意了什么。被单独标成有问题的线不算在内；提示点了名、又没单独标的写出来；
 * 卡片自己被提示点了名的，写明「不采纳上面的意见」。
 */
export function okMeans(c: Card, list: ChangeList, flagged: (id: string) => boolean): string {
  const subs = subRecords(c, list);
  const off = subs.filter(flagged);
  const left = subs.length - off.length;
  const named = [...new Set(c.hints.filter((h) => (h.by === 'check' || h.by === 'drafter' || h.by === 'ask') && h.ref && subs.includes(h.ref) && !flagged(h.ref)).map((h) => h.ref!))];
  // 没点名哪条线的意见（说的是这张卡本身）：AI 的意见，点「没问题」就是不采纳；要你确认的，点了就是确认过了。
  const ownRef = (h: Hint) => !h.ref || h.ref === c.anchor;
  const own = c.hints.some((h) => (h.by === 'check' || h.by === 'drafter') && ownRef(h));
  const asked = c.hints.some((h) => h.by === 'ask' && ownRef(h));
  let t = TYPE_AGREE[c.type];
  if (c.type === 'node-added') t = left ? `同意加这个节点和 ${left} 条新线` : '同意加这个节点';
  else if (c.type === 'node-removed' && c.mergedInto) t = `同意把这个节点并进 ${c.mergedInto}`;
  else if ((c.type === 'edge-removed' || c.type === 'node-removed') && subs.length) t = left ? `${TYPE_AGREE[c.type]}、换成 ${left} 条新线` : TYPE_AGREE[c.type];
  else if (c.type === 'refs' || c.type === 'sources') t = left ? `${TYPE_AGREE[c.type]}（${left} 条）` : `${TYPE_AGREE[c.type]}`;
  else if (c.type === 'node-year') {
    const f = c.fields?.find((x) => x.field === 'year');
    if (f) t = `同意从 ${String(f.before ?? '?')} 年挪到 ${String(f.after ?? '?')} 年`;
  }
  else if (c.type === 'edge-modified') t = editMeans(c, list.edges[c.anchor]) || t;
  const byCheck = named.length > 0 && c.hints.filter((h) => h.ref && named.includes(h.ref) && h.by !== 'rule').every((h) => h.by === 'check');
  return `没问题 = ${t}${named.length ? `，包括${byCheck ? '抽查' : '提示'}点名的 ${named.join('、')}` : ''}${off.length ? `，${off.join('、')} 除外` : ''}${own ? '，不采纳上面的意见' : ''}${asked ? '，上面要你确认的也确认过了' : ''}。`;
}

// ---------------------------------------------------------------- 搜索、找卡

const hayCache = new WeakMap<Card, string>();
export function hay(c: Card, list: ChangeList): string {
  let t = hayCache.get(c);
  if (t === undefined) {
    const rec = c.record ?? {};
    const ids = c.records.map((r) => `${r.id} ${r.temp ?? ''}`).join(' ');
    const links = c.links ? [...c.links.in, ...c.links.out].join(' ') : '';
    const crit = typeof rec.criteria === 'string' ? rec.criteria : '';
    const ends = (edgeEnds(c, list) ?? []).map((x) => `${x} ${list.nodes[x]?.name ?? ''}`).join(' ');
    t = `${c.key} ${c.anchor} ${c.title} ${c.summary} ${ids} ${links} ${crit} ${ends}`.toLowerCase();
    hayCache.set(c, t);
  }
  return t;
}

/** 一个编号在哪张卡里：自己的卡；不然是盖到它的卡；再不然是连着它的线所在的卡。找不到回 undefined。 */
/** 连线卡的两头（新加、删掉的在 record 里，改过的查连线表；换了一头的，原来那头也算）。 */
function edgeEnds(c: Card, list: ChangeList): string[] | null {
  if (!c.type.startsWith('edge-')) return null;
  const e = list.edges[c.anchor];
  const from = e?.from ?? (typeof c.record?.from === 'string' ? c.record.from : '');
  const to = e?.to ?? (typeof c.record?.to === 'string' ? c.record.to : '');
  return [from, to, e?.from0, e?.to0].filter((x): x is string => !!x);
}

const ownsId = (c: Card, x: string) => c.key === x || c.anchor === x || c.records.some((r) => r.id === x || r.temp === x);

export function cardFor(list: ChangeList, id: string): Card | undefined {
  const x = id.trim();
  if (!x) return undefined;
  return (
    list.cards.find((c) => c.key === x || c.anchor === x) ??
    list.cards.find((c) => ownsId(c, x)) ??
    list.cards.find((c) => edgeEnds(c, list)?.includes(x) || c.mergedInto === x) ??
    list.cards.find((c) => !!c.links && [...c.links.in, ...c.links.out].some((e) => list.edges[e]?.from === x || list.edges[e]?.to === x))
  );
}

/**
 * focus 里的编号落到哪几张卡：先是含有这条记录的卡，再是一头连着它的线、并进它的节点（和原来差异页「连着它的线放在前面」一样）。
 * 都没有（例如是没改的节点、只连着新节点的线）就找连着它的卡。
 */
export function focusCards(list: ChangeList, focus: ReadonlySet<string>): Card[] {
  const ids = [...focus].map((x) => x.trim()).filter(Boolean);
  if (!ids.length) return [];
  const own: Card[] = [];
  const near: Card[] = [];
  for (const c of list.cards) {
    if (ids.some((x) => ownsId(c, x))) own.push(c);
    else if (ids.some((x) => edgeEnds(c, list)?.includes(x) || c.mergedInto === x)) near.push(c);
  }
  if (own.length || near.length) return [...own, ...near];
  const out: Card[] = [];
  for (const x of ids) {
    const c = cardFor(list, x);
    if (c && !out.includes(c)) out.push(c);
  }
  return out;
}

// ---------------------------------------------------------------- 筛选

export interface Filters {
  owner: string;
  ending: string;
  group: string;
  mark: '' | 'none' | 'bad' | 'ok';
  hint: '' | 'yes' | 'no';
  /** 有没有相关的评论；open 是还有没处理的。 */
  comment: '' | 'yes' | 'open' | 'no';
  q: string;
}
export const NO_FILTERS: Filters = { owner: '', ending: '', group: '', mark: '', hint: '', comment: '', q: '' };

export function cardOwners(c: Card): string[] {
  return [...new Set(c.records.map((r) => r.owner).filter((x): x is string => !!x))];
}

export function applyFilters(cards: readonly Card[], list: ChangeList, f: Filters, markOf: (c: Card) => Verdict | null, subFlagged: (c: Card) => boolean, commentsOf: (c: Card) => readonly { status: string }[] = () => []): Card[] {
  const q = f.q.trim().toLowerCase();
  return cards.filter((c) => {
    if (f.owner && !cardOwners(c).includes(f.owner)) return false;
    if (f.ending && (c.ending ?? '') !== f.ending) return false;
    if (f.group && (c.group ?? '') !== f.group) return false;
    if (f.hint === 'yes' && !c.hints.length) return false;
    if (f.hint === 'no' && c.hints.length) return false;
    if (f.comment) {
      const cs = commentsOf(c);
      if (f.comment === 'no' ? cs.length > 0 : f.comment === 'open' ? !cs.some((x) => x.status === '待处理') : !cs.length) return false;
    }
    const v = markOf(c);
    if (f.mark === 'none' && v) return false;
    if (f.mark === 'ok' && v !== 'ok') return false;
    if (f.mark === 'bad' && v !== 'problem' && v !== 'unsure' && !subFlagged(c)) return false;
    if (q && !hay(c, list).includes(q)) return false;
    return true;
  });
}

/** 一批里按分组、先新后旧、年份、编号排好。 */
export function sortCards(cards: readonly Card[], batch: Batch, list: ChangeList): { card: Card; group: string }[] {
  const num = (k: string) => Number(/\d+/.exec(k)?.[0] ?? 0);
  return cards
    .map((card) => ({ card, g: batch.group(card, list) }))
    .sort((a, b) => a.g[0] - b.g[0] || (a.g[1] < b.g[1] ? -1 : a.g[1] > b.g[1] ? 1 : 0) || (a.card.year ?? 0) - (b.card.year ?? 0) || num(a.card.key) - num(b.card.key) || (a.card.key < b.card.key ? -1 : 1))
    .map((x) => ({ card: x.card, group: x.g[1] }));
}

// ---------------------------------------------------------------- 导出意见

export interface ExportMark {
  verdict: Verdict | null;
  note: string;
}

/** 导出的文字：有问题、拿不准、只写了说明的逐条列；没问题的按批合并。 */
export function exportText(list: ChangeList, cardMark: (c: Card) => ExportMark | undefined, recordMark: (c: Card, id: string) => ExportMark | undefined): string {
  const describe = (c: Card) => `${c.key}「${c.title}」（${c.summary}${cardOwners(c).length ? `，${cardOwners(c).join('、')}` : ''}）`;
  const lines = [`审核意见：${list.source.title}`, `${list.source.before.label} → ${list.source.after.label}`, ''];
  const by: Record<'problem' | 'unsure' | 'note', string[]> = { problem: [], unsure: [], note: [] };
  const ok: Card[] = [];
  for (const c of list.cards) {
    const m = cardMark(c);
    if (m?.verdict === 'problem' || m?.verdict === 'unsure') by[m.verdict].push(`- ${describe(c)}${m.note ? `：${m.note}` : ''}`);
    else if (m?.verdict === 'ok') ok.push(c);
    else if (m?.note) by.note.push(`- ${describe(c)}：${m.note}`);
    for (const id of subRecords(c, list)) {
      const r = recordMark(c, id);
      if (r?.verdict === 'problem') by.problem.push(`- ${id}（在 ${c.key} 的卡里）${r.note ? `：${r.note}` : ''}`);
    }
  }
  const part = (t: string, xs: string[]) => {
    if (!xs.length) return;
    lines.push(`${t}（${xs.length}）`, ...[...new Set(xs)], '');
  };
  part('有问题', by.problem);
  part('拿不准', by.unsure);
  part('只写了说明', by.note);
  if (ok.length) {
    lines.push(`没问题（${ok.length}）`);
    const okSet = new Set(ok);
    for (const b of BATCHES.filter((x) => x.key !== 'focus' && x.key !== 'all')) {
      const all = list.cards.filter(b.test);
      const yes = all.filter((c) => okSet.has(c));
      if (!yes.length) continue;
      const rest = all.filter((c) => !okSet.has(c)).map((c) => c.key);
      lines.push(!rest.length ? `- ${b.name}：整批 ${yes.length} 张` : rest.length * 3 < yes.length ? `- ${b.name}：${yes.length} 张，除了 ${rest.join(' ')}` : `- ${b.name}：${yes.length} 张，${yes.map((c) => c.key).join(' ')}`);
      for (const c of yes) {
        const m = cardMark(c);
        if (m?.note) lines.push(`  - ${describe(c)}：${m.note}`);
      }
    }
  }
  return lines.length > 3 ? `${lines.join('\n').trim()}\n` : '还没有标记。\n';
}

/** 带编号的文字：切成文字和编号（编号是清单里有的节点、连线、终局）。 */
const ID_RX = /(?<![A-Za-z0-9-])(?:([NE]\d{1,6})|([A-I]\d{1,2}))(?![A-Za-z0-9-])/g;
export function splitIds(text: string, list: ChangeList): (string | { id: string })[] {
  const out: (string | { id: string })[] = [];
  let at = 0;
  for (const m of text.matchAll(ID_RX)) {
    const id = m[1] ?? m[2]!;
    const known = m[1] ? !!(list.nodes[id] || list.edges[id]) : !!list.endings[id];
    if (!known) continue;
    out.push(text.slice(at, m.index), { id });
    at = m.index + id.length;
  }
  out.push(text.slice(at));
  return out.filter((x) => x !== '');
}
