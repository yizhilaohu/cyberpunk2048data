/**
 * 修改清单的生成器：改前、改后两份数据 + 来源说明 → 一份清单（格式见 types.ts）。
 * 纯函数，不依赖 DOM、Node、Deno；改图草稿（接入点）、PR（浏览器的后台线程）、版本（构建网站时）、命令行都用它。
 *
 * 分卡（照参考页）：
 *   新节点            它自己，加上连着它的新线、挂在它上面的引用
 *   删掉、并掉的节点    理由、并进了谁、连带删了（或改连了）哪些线
 *   挪了年份的旧节点    先后图要的来路去路；同一个节点别的字段的改动也在这张卡里
 *   改了别的字段的旧节点  逐字对比
 *   删掉的线          理由、换成了哪条新线（新线的 refined_from 写着它）、删后两头四步以内还有没有别的路
 *   改过的线、旧节点之间新加的线、终局（终点节点变了的）
 *   只动了文献、引用、墓碑的：引用按挂在哪个节点上分卡，文献按种类和年份分卡，对不上号的墓碑一条一张
 * 每条改动过的记录至少有一张卡盖到（结尾再查一遍，漏了就是错）。
 */
import { compareIds } from '../ids.ts';
import { diffEntity, diffLog, type EntityDiff, type FieldChange } from '../diff.ts';
import { GraphIndex, EXCLUSION } from '../graph.ts';
import { serializeRecord } from '../jsonl.ts';
import { getId, getInt, getList, getStr, type Dataset, type Rec } from '../model.ts';
import type { Schema } from '../schema.ts';
import type { Issue } from '../validate/types.ts';
import { edgeOrder, isPersistentNote } from '../order.ts';
import { cardFingerprint, Fingerprints, type NewRecord } from './fingerprint.ts';
import {
  CHANGES_FORMAT,
  CHANGES_VERSION,
  type Card,
  type CardRecord,
  type ChangeAlert,
  type ChangeIssue,
  type ChangeList,
  type ChangeSource,
  type ChangeState,
  type CheckHint,
  type CitationLite,
  type EdgeLite,
  type EntityCounts,
  type FieldDiff,
  type Hint,
  type NodeLite,
  type RecordKind,
  type SourceLite,
  type Why,
} from './types.ts';
import { storedForm } from './stored.ts';

export interface ChangeInput {
  before: Dataset;
  after: Dataset;
  /** 两边用的字段表；改动里连字段表也改了时两边各给各的。 */
  schema: Schema | { before: Schema; after: Schema };
  source: ChangeSource;
  generatedAt?: string;
  /** 改动里不是数据的文件（只有知道文件清单的来源才给）。 */
  files?: readonly string[];
  /** 改动里连这些表也改了：schema/fields.json、schema/vocab.json、data/taxonomy/taxonomy.json……（总览里写明）。 */
  schemaChanged?: readonly string[];
  /** 两边的体检结果（调用方用和接入点、命令行同一套口径算好传进来）；不给就不列体检问题。 */
  issues?: { before: readonly Issue[]; after: readonly Issue[] };
  /** 抽查意见（AI 的），显示为「抽查意见，只供参考」。 */
  hints?: readonly CheckHint[];
  /** 一摞 PR 一起审：记录（kind:id；墓碑是 tombstone:+第几条）→ 最后动它的阶段。 */
  owners?: ReadonlyMap<string, string>;
  /** main 在合并基点以后也动过的记录（kind:id）。 */
  mainTouched?: ReadonlySet<string>;
  /** 草稿：暂定的正式编号 → 临时编号（+N1）。 */
  temp?: Readonly<Record<string, string>>;
}

/** 删线后看两头还通不通：沿前提、促进、抑制线走几步以内。 */
export const PATH_DEPTH = 4;
/** 年份挪了几年以上要提醒。 */
export const YEAR_SHIFT_ALERT = 3;
export const ISSUES_LISTED = 500;
const UNREVIEWED = '未经独立复核';
/** 依据种类是这几个（或空）的线，删了不算「删了团队给过依据的线」。 */
const NO_EVIDENCE = new Set(['无依据', '按定义', '待补', '']);
const YEAR_FROM = 2026;
const YEAR_TO = 2055;

const STATE_NUM: Record<ChangeState, 1 | 2 | 3> = { added: 1, modified: 2, removed: 3 };

const str = (r: Rec | undefined, k: string): string => (r ? (getStr(r, k) ?? '') : '');

function byFirstId(records: readonly Rec[]): Map<string, Rec> {
  const m = new Map<string, Rec>();
  for (const r of records) {
    const id = getId(r);
    if (!m.has(id)) m.set(id, r);
  }
  return m;
}

function emptyCounts(before: number, after: number, d: EntityDiff): EntityCounts {
  return { before, after, added: d.added.length, modified: d.modified.length, removed: d.removed.length };
}

/** 「新写的文字」：新加的记录是它的全部文字；改过的字段，改后接在改前后面的只算接上的那一段，否则算改后的全文。 */
export function newTexts(before: Rec | undefined, after: Rec): { field: string; text: string }[] {
  const out: { field: string; text: string }[] = [];
  for (const [k, v] of Object.entries(after)) {
    if (typeof v !== 'string' || !v) continue;
    const o = before?.[k];
    if (o === v) continue;
    if (typeof o === 'string' && o && v.startsWith(o)) {
      if (v.length > o.length) out.push({ field: k, text: v.slice(o.length) });
    } else out.push({ field: k, text: v });
  }
  return out;
}

/** 一段文字里某个词前后的一小段，提示里引用原话用。 */
function snippet(text: string, word: string, span = 28): string {
  const chars = [...text];
  const at = [...text.slice(0, Math.max(0, text.indexOf(word)))].length;
  const a = Math.max(0, at - span);
  const b = Math.min(chars.length, at + [...word].length + span);
  return `${a > 0 ? '……' : ''}${chars.slice(a, b).join('')}${b < chars.length ? '……' : ''}`;
}

/** 改动记录 → 阶段名、做了什么、AI 的判断（去掉「未经独立复核」，它几乎每条都有，只在总览里写一句总数）。 */
export function parseChangeLog(raw: string): Why {
  let t = raw.trim().replace(/^[；;。\s]+|[；;。\s]+$/g, '');
  const why: Why = {};
  const m = /^([^（：；。]{2,16})（(\d{4}-\d\d-\d\d)[^）]*）[：；]?/.exec(t);
  if (m) {
    why.stage = m[1]!;
    t = t.slice(m[0].length);
  }
  const clean = (s: string) =>
    s
      .split(UNREVIEWED)
      .join('')
      .replace(/[；;]{2,}/g, '；')
      .replace(/^[；;。，\s]+|[；;。，\s]+$/g, '');
  const k = t.indexOf('代理判断：');
  const what = clean(k >= 0 ? t.slice(0, k) : t);
  const ai = k >= 0 ? clean(t.slice(k + '代理判断：'.length)) : '';
  if (what) why.text = what;
  if (ai) why.ai = ai;
  return why;
}

const ABOUT_ORDER = /年份|颠倒|倒着|时间顺序|排顺|早于|晚于/;
/**
 * 倒着的线被删，是不是冲着年份先后删的：没写理由，或者理由说的就是年份。
 * 说的是别的（和哪条重复、关系说不通），挪年份也救不回来，不提示。「原依据」后面抄的是原线的出处，不看。
 */
export function removedOverOrder(reason: string): boolean {
  const why = parseChangeLog(reason);
  if (!why.text && !why.ai) return true;
  return ABOUT_ORDER.test([why.stage, why.text?.split('原依据')[0], why.ai].join('；'));
}

/** 「删之前年份是倒着的」的提示文字（完整清单和网站的轻量清单共用）。 */
export function removedForOrderText(id: string, from: number, to: number): string {
  return `${id ? `${id} ` : ''}删之前它的年份是倒着的（${from} → ${to}）。关系要是说得通，先看能不能挪年份或换个台阶，不必删。`;
}

/** 沿前提、促进、抑制线（不走互斥）从 a 走到 b，depth 步以内的一条路（连线编号）；走不通回 null。 */
function shortPath(index: GraphIndex, a: string, b: string, depth: number): string[] | null {
  if (!index.nodeById.has(a) || !index.nodeById.has(b)) return null;
  const prev = new Map<string, [string, string] | null>([[a, null]]);
  let frontier = [a];
  for (let d = 0; d < depth && frontier.length; d++) {
    const next: string[] = [];
    for (const x of frontier) {
      for (const e of index.outEdges(x)) {
        const y = str(e, 'to');
        if (prev.has(y)) continue;
        prev.set(y, [x, getId(e)]);
        if (y === b) {
          const path: string[] = [];
          let c = y;
          for (let p = prev.get(c); p; p = prev.get(c)) {
            path.push(p[1]);
            c = p[0];
          }
          return path.reverse();
        }
        next.push(y);
      }
    }
    frontier = next;
  }
  return null;
}

/** 每个终局：沿前提、促进线能走到它的终点节点的全部节点。 */
function upstream(index: GraphIndex): Map<string, Set<string>> {
  const into = new Map<string, string[]>();
  for (const e of index.edgeById.values()) {
    const rel = str(e, 'relation');
    if (rel !== '前提' && rel !== '促进') continue;
    const to = str(e, 'to');
    const l = into.get(to);
    if (l) l.push(str(e, 'from'));
    else into.set(to, [str(e, 'from')]);
  }
  const out = new Map<string, Set<string>>();
  for (const [id, end] of index.endingById) {
    const seen = new Set(getList(end, 'nodes'));
    const stack = [...seen];
    while (stack.length) {
      for (const y of into.get(stack.pop()!) ?? []) {
        if (!seen.has(y)) {
          seen.add(y);
          stack.push(y);
        }
      }
    }
    out.set(id, seen);
  }
  return out;
}

const issueKey = (i: Issue) => `${i.rule}|${i.id ?? ''}|${i.message}`;

/** 组名的先后：开头的数字按数值比（「10 xx」排在「9 xx」后面）。 */
const groupOrder = (a: string, b: string) => compareIds(a, b);

const EDGE_SHOW = ['reason', 'basis_type', 'basis', 'counterexample', 'note', 'purpose', 'agent_reason'] as const;
const SOURCE_SHOW = ['title', 'type', 'author', 'url', 'event', 'note'] as const;
const CITE_SHOW = ['source', 'target', 'use', 'locator', 'quote', 'status', 'added_by'] as const;

export function buildChangeList(input: ChangeInput): ChangeList {
  const { source } = input;
  const SB = 'entities' in input.schema ? input.schema : input.schema.before;
  const SA = 'entities' in input.schema ? input.schema : input.schema.after;
  const before = storedForm(input.before, SB);
  const after = storedForm(input.after, SA);
  const E = SA.entities;

  // ---------------------------------------------------------------- 比较
  const dN = diffEntity(E.node, before.nodes, after.nodes);
  const dE = diffEntity(E.edge, before.edges, after.edges);
  const dX = diffEntity(E.ending, before.endings, after.endings);
  const dS = diffEntity(E.source, before.sources, after.sources);
  const dC = diffEntity(E.citation, before.citations, after.citations);
  const dT = diffLog(E.tombstone, before.tombstones, after.tombstones);

  const nB = byFirstId(before.nodes);
  const nA = byFirstId(after.nodes);
  const eB = byFirstId(before.edges);
  const eA = byFirstId(after.edges);
  const xB = byFirstId(before.endings);
  const xA = byFirstId(after.endings);
  const sB = byFirstId(before.sources);
  const sA = byFirstId(after.sources);
  const cB = byFirstId(before.citations);
  const cA = byFirstId(after.citations);
  const gB = new GraphIndex(before);
  const gA = new GraphIndex(after);

  // ---------------------------------------------------------------- 提醒放在总览最上面的
  const alerts: ChangeAlert[] = [];
  const KIND_TEXT: Record<string, string> = { node: '节点', edge: '连线', ending: '终局', source: '文献', citation: '引用' };
  for (const [k, d] of [
    ['node', dN],
    ['edge', dE],
    ['ending', dX],
    ['source', dS],
    ['citation', dC],
  ] as const) {
    const b = d.duplicates.before;
    const a = d.duplicates.after;
    if (!b.length && !a.length) continue;
    const list = (xs: string[]) => `${xs.slice(0, 20).join('、')}${xs.length > 20 ? ` 等 ${xs.length} 个` : ''}`;
    alerts.push({
      level: 'error',
      code: 'duplicate-id',
      text: `${KIND_TEXT[k]}编号重复（${[b.length ? `改前：${list(b)}` : '', a.length ? `改后：${list(a)}` : ''].filter(Boolean).join('；')}）。这些编号没有比较，也不在下面的卡片里，先把重复改掉。`,
    });
  }
  if (dT.removed.length) alerts.push({ level: 'error', code: 'tombstones-shrank', text: `墓碑记录少了 ${dT.removed.length} 条。墓碑是日志，只许往后加，不许删改；少了的列在「墓碑」卡里。` });
  else {
    const T = E.tombstone;
    const prefix = before.tombstones.every((t, i) => after.tombstones[i] !== undefined && serializeRecord(T, t) === serializeRecord(T, after.tombstones[i]!));
    if (!prefix) alerts.push({ level: 'warning', code: 'tombstones-reordered', text: '墓碑记录的先后变了（条数没少）。墓碑是日志，只许往后加。' });
  }
  for (const f of input.schemaChanged ?? []) {
    alerts.push({ level: 'info', code: 'schema-changed', text: `这次也改了 ${f}：改前、改后的数据各用各的表读，比较按改后的字段表。` });
  }

  // ---------------------------------------------------------------- 指纹
  const newRecords: NewRecord[] = [
    ...dN.added.map((rec) => ({ kind: 'node' as const, rec })),
    ...dE.added.map((rec) => ({ kind: 'edge' as const, rec })),
    ...dX.added.map((rec) => ({ kind: 'ending' as const, rec })),
    ...dS.added.map((rec) => ({ kind: 'source' as const, rec })),
    ...dC.added.map((rec) => ({ kind: 'citation' as const, rec })),
  ];
  const fps = new Fingerprints(newRecords);
  const temp = input.temp ?? {};
  const owners = input.owners;
  const mainTouched = input.mainTouched;

  /** 全部改动过的记录：kind:id（墓碑是 tombstone:+n / tombstone:-n）→ 卡片里的一行。 */
  const recs = new Map<string, CardRecord>();
  const addRec = (kind: RecordKind, id: string, state: ChangeState, fp: string, n?: number) => {
    const key = kind === 'tombstone' ? `tombstone:${state === 'removed' ? '-' : '+'}${n}` : `${kind}:${id}`;
    const r: CardRecord = { kind, id, state, fp };
    if (n !== undefined) r.n = n;
    if (temp[id] && state === 'added') r.temp = temp[id];
    const o = owners?.get(key);
    if (o) r.owner = o;
    if (mainTouched?.has(key)) r.main = true;
    recs.set(key, r);
    return key;
  };
  const changes = new Map<string, FieldChange[]>();
  for (const [kind, d] of [
    ['node', dN],
    ['edge', dE],
    ['ending', dX],
    ['source', dS],
    ['citation', dC],
  ] as const) {
    for (const r of d.added) addRec(kind, getId(r), 'added', fps.addedOf(r));
    for (const r of d.removed) addRec(kind, getId(r), 'removed', fps.removed(kind, r));
    for (const m of d.modified) {
      addRec(kind, m.id, 'modified', fps.modified(kind, m.id, m.changes));
      changes.set(`${kind}:${m.id}`, m.changes);
    }
  }
  const tombAdded = dT.added;
  tombAdded.forEach((t, n) => addRec('tombstone', getId(t), 'added', fps.tombstone(t, true), n));
  dT.removed.forEach((t, n) => addRec('tombstone', getId(t), 'removed', fps.tombstone(t, false), n));
  const stateOf = (kind: RecordKind, id: string): 0 | 1 | 2 | 3 => {
    const r = recs.get(`${kind}:${id}`);
    return r ? STATE_NUM[r.state] : 0;
  };

  // 墓碑按它记的记录分：节点 / 连线的编号 → 这次新加的第几条。
  const tombOf = new Map<string, number[]>();
  tombAdded.forEach((t, n) => {
    const kind = str(t, 'kind') === '节点' ? 'node' : str(t, 'kind') === '连线' ? 'edge' : 'other';
    const k = `${kind}:${getId(t)}`;
    const l = tombOf.get(k);
    if (l) l.push(n);
    else tombOf.set(k, [n]);
  });
  const lastTomb = (kind: 'node' | 'edge', id: string): Rec | undefined => {
    const l = tombOf.get(`${kind}:${id}`);
    return l?.length ? tombAdded[l[l.length - 1]!] : undefined;
  };

  // ---------------------------------------------------------------- 卡片
  const cards: Card[] = [];
  const covered = new Set<string>();
  const needNodes = new Set<string>();
  const needEdges = new Set<string>();
  const needSources = new Set<string>();
  const needCites = new Set<string>();

  const nodeOf = (id: string) => nA.get(id) ?? nB.get(id);
  const edgeOf = (id: string) => eA.get(id) ?? eB.get(id);
  const nodeName = (id: string) => str(nodeOf(id), 'name') || id;
  const edgeTitle = (e: Rec | undefined) => (e ? `${nodeName(str(e, 'from'))} ${str(e, 'relation')} ${nodeName(str(e, 'to'))}` : '');
  const fieldLabel = (kind: RecordKind, key: string) => {
    if (key.startsWith('extra.')) return key.slice(6);
    return SA.entities[kind].byKey.get(key)?.label ?? SB.entities[kind].byKey.get(key)?.label ?? key;
  };
  const fieldDiffs = (kind: RecordKind, id: string): FieldDiff[] =>
    (changes.get(`${kind}:${id}`) ?? []).map((c) => {
      const f: FieldDiff = { field: c.field, label: fieldLabel(kind, c.field) };
      if (c.before !== undefined) f.before = c.before;
      if (c.after !== undefined) f.after = c.after;
      return f;
    });

  /** 「为什么这样改」。 */
  const whyOf = (kind: RecordKind, id: string): Why | undefined => {
    const key = `${kind}:${id}`;
    const r = recs.get(key);
    let why: Why = {};
    if (r?.state === 'removed' && (kind === 'node' || kind === 'edge')) {
      const t = lastTomb(kind, id);
      if (t && str(t, 'change_log')) why = parseChangeLog(str(t, 'change_log'));
    } else if (r?.state === 'modified') {
      const bR = kind === 'node' ? nB.get(id) : kind === 'edge' ? eB.get(id) : undefined;
      const aR = kind === 'node' ? nA.get(id) : kind === 'edge' ? eA.get(id) : undefined;
      const b = str(bR, 'change_log');
      const a = str(aR, 'change_log');
      if (a && a !== b) why = parseChangeLog(a.startsWith(b) ? a.slice(b.length) : a);
      const ar = str(aR, 'agent_reason');
      if (ar && ar !== str(bR, 'agent_reason') && !why.ai) why.ai = ar;
    } else if (r?.state === 'added') {
      const aR = kind === 'node' ? nA.get(id) : kind === 'edge' ? eA.get(id) : undefined;
      if (str(aR, 'change_log')) why = parseChangeLog(str(aR, 'change_log'));
      const ar = str(aR, 'agent_reason');
      if (ar && !why.ai) why.ai = ar;
    }
    if (!why.text && !why.ai) {
      if (!source.note) return undefined;
      return { note: true };
    }
    return why;
  };

  const sortLinks = (ids: string[], self: string) =>
    [...new Set(ids)].sort((a, b) => {
      const ea = edgeOf(a)!;
      const eb = edgeOf(b)!;
      const ca = stateOf('edge', a) ? 0 : 1;
      const cb = stateOf('edge', b) ? 0 : 1;
      if (ca !== cb) return ca - cb;
      const other = (e: Rec) => (str(e, 'from') === self ? str(e, 'to') : str(e, 'from'));
      const ya = getInt(nodeOf(other(ea)) ?? {}, 'year') ?? 0;
      const yb = getInt(nodeOf(other(eb)) ?? {}, 'year') ?? 0;
      return ya - yb || compareIds(a, b);
    });
  /** 一个节点的来路、去路：改后的图里连着它的线，加上这次删掉的连着它的线（互斥放在去路里）。 */
  const linksOf = (id: string): { in: string[]; out: string[] } => {
    const inn: string[] = [];
    const out: string[] = [];
    const take = (e: Rec) => {
      const eid = getId(e);
      if (str(e, 'relation') === EXCLUSION) out.push(eid);
      else if (str(e, 'to') === id) inn.push(eid);
      else out.push(eid);
    };
    for (const e of [...gA.inEdges(id), ...gA.outEdges(id), ...gA.exclusionEdges(id)]) take(e);
    for (const e of [...gB.inEdges(id), ...gB.outEdges(id), ...gB.exclusionEdges(id)]) if (stateOf('edge', getId(e)) === 3) take(e);
    const links = { in: sortLinks(inn, id), out: sortLinks(out, id) };
    for (const x of [...links.in, ...links.out]) needEdges.add(x);
    return links;
  };

  // 改过的线里换了一头的：原来那头的节点 → 这些线（改过的旧节点卡上列出来，免得看着像是没动过）。
  const movedAway = new Map<string, string[]>();
  for (const m of dE.modified) {
    const e = eA.get(m.id)!;
    for (const c of m.changes) {
      if ((c.field === 'from' || c.field === 'to') && typeof c.before === 'string' && str(e, 'from') !== c.before && str(e, 'to') !== c.before) push(movedAway, c.before, m.id);
    }
  }

  const pushCard = (card: Omit<Card, 'fp' | 'hints' | 'records'> & { keys: string[] }) => {
    const keys = [...new Set(card.keys)].filter((k) => recs.has(k));
    for (const k of keys) covered.add(k);
    const records = keys.map((k) => recs.get(k)!);
    const { keys: _k, ...rest } = card;
    void _k;
    const anchorRec = records[0];
    const c: Card = { ...rest, fp: cardFingerprint(card.type, records.map((r) => r.fp)), records, hints: [] };
    if (anchorRec?.owner) c.owner = anchorRec.owner;
    cards.push(c);
    return c;
  };
  const nodeMeta = (id: string) => {
    const r = nodeOf(id);
    needNodes.add(id);
    const m: Pick<Card, 'group' | 'year' | 'ending'> = {};
    if (str(r, 'group')) m.group = str(r, 'group');
    const y = r ? getInt(r, 'year') : undefined;
    if (y !== undefined) m.year = y;
    if (str(r, 'home_ending')) m.ending = str(r, 'home_ending');
    return m;
  };

  // 新线 refined_from 写着哪条线：写的是这次删掉的，就是「换成」；写的是还在的旧线，就是「由它细化而来」。
  const replacedBy = new Map<string, string[]>();
  const refinedFrom = new Map<string, string>();
  for (const e of dE.added) {
    const ids = [...str(e, 'refined_from').matchAll(/E\d+/g)].map((m) => m[0]);
    for (const old of ids) {
      if (stateOf('edge', old) === 3) {
        const l = replacedBy.get(old);
        if (l) l.push(getId(e));
        else replacedBy.set(old, [getId(e)]);
      } else if (eA.has(old) && !refinedFrom.has(getId(e))) refinedFrom.set(getId(e), old);
    }
  }
  const replacements = new Set([...replacedBy.values()].flat());

  // 引用、文献：按挂在哪个节点上分。
  const citesByTarget = new Map<string, string[]>();
  for (const d of [dC.added, dC.removed]) for (const r of d) push(citesByTarget, str(r, 'target'), getId(r));
  for (const m of dC.modified) push(citesByTarget, str(cA.get(m.id) ?? cB.get(m.id), 'target'), m.id);
  const citeKeys = (target: string) => {
    const ids = citesByTarget.get(target) ?? [];
    const keys: string[] = [];
    for (const c of ids) {
      keys.push(`citation:${c}`);
      needCites.add(c);
      const s = str(cA.get(c) ?? cB.get(c), 'source');
      if (s) {
        needSources.add(s);
        if (stateOf('source', s)) keys.push(`source:${s}`);
      }
    }
    return { ids, keys };
  };

  // 1. 新节点
  const newNodes = new Set(dN.added.map(getId));
  for (const r of dN.added) {
    const id = getId(r);
    const links = linksOf(id);
    const newEdges = [...links.in, ...links.out].filter((x) => stateOf('edge', x) === 1);
    const cite = citeKeys(id);
    const c = pushCard({
      key: id,
      type: 'node-added',
      anchor: id,
      title: str(r, 'name') || id,
      summary: `${links.in.length} 条来路 · ${links.out.length} 条去路`,
      ...nodeMeta(id),
      record: r,
      links,
      keys: [`node:${id}`, ...newEdges.map((x) => `edge:${x}`), ...cite.keys],
    });
    if (cite.ids.length) c.cites = cite.ids;
    const w = whyOf('node', id);
    if (w) c.why = w;
  }

  // 2. 删掉、并掉的节点：连着它删掉的线、合并时改连到目标的线都在这张卡里。
  const removedNodes = new Set(dN.removed.map(getId));
  const repointed = new Map<string, string>(); // 改连了的线 → 并掉的节点
  for (const m of dE.modified) {
    for (const ch of m.changes) {
      if ((ch.field === 'from' || ch.field === 'to') && typeof ch.before === 'string' && removedNodes.has(ch.before)) repointed.set(m.id, ch.before);
    }
  }
  for (const r of dN.removed) {
    const id = getId(r);
    const t = lastTomb('node', id);
    const merged = t && str(t, 'action') === '合并' ? str(t, 'merged_into') : '';
    const cascade = dE.removed.filter((e) => str(e, 'from') === id || str(e, 'to') === id).map(getId);
    const moved = [...repointed].filter(([, n]) => n === id).map(([e]) => e);
    const links = linksOf(id);
    for (const e of moved) if (!links.in.includes(e) && !links.out.includes(e)) (str(eB.get(e), 'to') === id ? links.in : links.out).push(e);
    for (const x of moved) needEdges.add(x);
    const tombKeys = [...(tombOf.get(`node:${id}`) ?? []), ...cascade.flatMap((e) => tombOf.get(`edge:${e}`) ?? [])].map((n) => `tombstone:+${n}`);
    // 连带删掉的线要是有新线替它（refined_from 写着它），新线也放进来。
    const reps = cascade.flatMap((e) => replacedBy.get(e) ?? []);
    for (const x of reps) needEdges.add(x);
    const cite = citeKeys(id);
    const bits = [merged ? `并进 ${merged}` : '整个删掉', cascade.length ? `连带删了 ${cascade.length} 条线` : '', moved.length ? `${moved.length} 条线改连到 ${merged}` : ''].filter(Boolean);
    const c = pushCard({
      key: id,
      type: 'node-removed',
      anchor: id,
      title: str(r, 'name') || id,
      summary: bits.join('，'),
      ...nodeMeta(id),
      record: r,
      links,
      keys: [`node:${id}`, ...cascade.map((e) => `edge:${e}`), ...moved.map((e) => `edge:${e}`), ...reps.map((e) => `edge:${e}`), ...tombKeys, ...cite.keys],
    });
    if (reps.length) c.replaced = reps;
    if (merged) {
      c.mergedInto = merged;
      needNodes.add(merged);
    }
    if (cite.ids.length) c.cites = cite.ids;
    const w = whyOf('node', id);
    if (w) c.why = w;
  }

  // 3. 改过的旧节点
  for (const m of dN.modified) {
    const id = m.id;
    const r = nA.get(id)!;
    const yc = m.changes.find((c) => c.field === 'year');
    const links = linksOf(id);
    const cite = citeKeys(id);
    const labels = m.changes.map((c) => fieldLabel('node', c.field));
    const summary = yc ? `${String(yc.before ?? '?')} → ${String(yc.after ?? '?')}` : `改了${labels.slice(0, 4).join('、')}${labels.length > 4 ? ` 等 ${labels.length} 项` : ''}`;
    const c = pushCard({ key: id, type: yc ? 'node-year' : 'node-fields', anchor: id, title: str(r, 'name') || id, summary, ...nodeMeta(id), record: r, fields: fieldDiffs('node', id), links, keys: [`node:${id}`, ...cite.keys] });
    const moved = movedAway.get(id);
    if (moved) {
      c.moved = [...moved].sort(compareIds);
      for (const x of moved) needEdges.add(x);
    }
    if (cite.ids.length) c.cites = cite.ids;
    const w = whyOf('node', id);
    if (w) c.why = w;
  }

  const edgeMeta = (e: Rec) => {
    const m: Pick<Card, 'group' | 'year' | 'ending'> = {};
    if (str(e, 'group')) m.group = str(e, 'group');
    const from = nodeOf(str(e, 'from'));
    const y = from ? getInt(from, 'year') : undefined;
    if (y !== undefined) m.year = y;
    if (str(from, 'home_ending')) m.ending = str(from, 'home_ending');
    needEdges.add(getId(e));
    return m;
  };
  const coveredEdge = (id: string) => covered.has(`edge:${id}`);

  // 4. 删掉的线（连着删掉的节点的已经在节点卡里）
  const paths = new Map<string, string[] | null>();
  for (const e of dE.removed) {
    const id = getId(e);
    const from = str(e, 'from');
    const to = str(e, 'to');
    const both = nA.has(from) && nA.has(to);
    const p = both && str(e, 'relation') !== EXCLUSION ? shortPath(gA, from, to, PATH_DEPTH) : both ? null : undefined;
    if (p !== undefined) paths.set(id, p);
    if (removedNodes.has(from) || removedNodes.has(to)) continue;
    const rep = replacedBy.get(id) ?? [];
    for (const x of rep) needEdges.add(x);
    for (const x of p ?? []) needEdges.add(x);
    const c = pushCard({
      key: id,
      type: 'edge-removed',
      anchor: id,
      title: edgeTitle(e),
      summary: rep.length ? `换成 ${rep.join('、')}` : p ? '删掉，仍有别的路' : '直接删掉',
      ...edgeMeta(e),
      record: e,
      keys: [`edge:${id}`, ...(tombOf.get(`edge:${id}`) ?? []).map((n) => `tombstone:+${n}`), ...rep.map((x) => `edge:${x}`)],
    });
    if (rep.length) c.replaced = rep;
    if (p !== undefined) c.path = p;
    needNodes.add(from).add(to);
    const w = whyOf('edge', id);
    if (w) c.why = w;
  }

  /** 换了起点或终点的线：「起点从〈旧名字〉换成〈新名字〉」；没换就是空串。 */
  const rewiredText = (b: Rec, a: Rec): string => {
    const side = (k: 'from' | 'to', name: string) => (str(b, k) !== str(a, k) ? `${name}从〈${nodeName(str(b, k))}〉换成〈${nodeName(str(a, k))}〉` : '');
    const parts = [side('from', '起点'), side('to', '终点')].filter(Boolean);
    if (parts.length && str(b, 'relation') !== str(a, 'relation')) parts.push(`关系从「${str(b, 'relation') || '（空）'}」改成「${str(a, 'relation') || '（空）'}」`);
    return parts.join('，');
  };

  // 5. 改过的线（合并时改连的已经在节点卡里）
  for (const m of dE.modified) {
    if (coveredEdge(m.id)) continue;
    const e = eA.get(m.id)!;
    const rc = m.changes.find((c) => c.field === 'relation');
    const labels = m.changes.map((c) => fieldLabel('edge', c.field));
    const c = pushCard({
      key: m.id,
      type: 'edge-modified',
      anchor: m.id,
      title: edgeTitle(e),
      summary: rewiredText(eB.get(m.id)!, e) || (rc ? `${String(rc.before ?? '（空）')} → ${String(rc.after ?? '（空）')}` : `改了${labels.slice(0, 4).join('、')}${labels.length > 4 ? ` 等 ${labels.length} 项` : ''}`),
      ...edgeMeta(e),
      record: e,
      fields: fieldDiffs('edge', m.id),
      keys: [`edge:${m.id}`],
    });
    needNodes.add(str(e, 'from')).add(str(e, 'to'));
    const w = whyOf('edge', m.id);
    if (w) c.why = w;
  }

  // 6. 旧节点之间新加的线（替旧线的已经在删线卡里）
  for (const e of dE.added) {
    const id = getId(e);
    if (newNodes.has(str(e, 'from')) || newNodes.has(str(e, 'to')) || replacements.has(id) || coveredEdge(id)) continue;
    const ref = refinedFrom.get(id);
    const c = pushCard({ key: id, type: 'edge-added', anchor: id, title: edgeTitle(e), summary: ref ? `由 ${ref} 细化而来，原线保留` : '旧节点之间新加的线', ...edgeMeta(e), record: e, keys: [`edge:${id}`] });
    if (ref) {
      c.refined = ref;
      needEdges.add(ref);
    }
    needNodes.add(str(e, 'from')).add(str(e, 'to'));
    const w = whyOf('edge', id);
    if (w) c.why = w;
  }
  // 两头都是新节点、又不是谁的替线的新线，已经在新节点卡里；以防万一，没盖到的单独一张。
  for (const e of dE.added) {
    const id = getId(e);
    if (coveredEdge(id)) continue;
    pushCard({ key: id, type: 'edge-added', anchor: id, title: edgeTitle(e), summary: '新加的线', ...edgeMeta(e), record: e, keys: [`edge:${id}`] });
    needNodes.add(str(e, 'from')).add(str(e, 'to'));
  }
  for (const e of dE.removed) {
    const id = getId(e);
    if (coveredEdge(id)) continue;
    pushCard({ key: id, type: 'edge-removed', anchor: id, title: edgeTitle(e), summary: '删掉', ...edgeMeta(e), record: e, keys: [`edge:${id}`, ...(tombOf.get(`edge:${id}`) ?? []).map((n) => `tombstone:+${n}`)] });
  }

  // 7. 终局
  const endingName = (id: string) => str(xA.get(id) ?? xB.get(id), 'name');
  for (const [state, list] of [
    ['added', dX.added.map(getId)],
    ['removed', dX.removed.map(getId)],
    ['modified', dX.modified.map((m) => m.id)],
  ] as const) {
    for (const id of list) {
      const b = getList(xB.get(id) ?? {}, 'nodes');
      const a = getList(xA.get(id) ?? {}, 'nodes');
      const lost = b.filter((x) => !a.includes(x));
      const gained = a.filter((x) => !b.includes(x));
      for (const x of [...b, ...a]) needNodes.add(x);
      const bits = state === 'added' ? ['新加的终局'] : state === 'removed' ? ['整个终局删掉了'] : [lost.length ? `终点节点少了 ${lost.join('、')}` : '', gained.length ? `多了 ${gained.join('、')}` : ''].filter(Boolean);
      const c = pushCard({
        key: `ending:${id}`,
        type: 'ending',
        anchor: id,
        title: `${id} ${endingName(id)}`.trim(),
        summary: bits.join('，') || '改了名称或家族',
        ending: id,
        record: (xA.get(id) ?? xB.get(id))!,
        terminals: { before: b, after: a },
        keys: [`ending:${id}`],
      });
      if (state === 'modified') c.fields = fieldDiffs('ending', id);
    }
  }

  // 8. 引用：挂在没卡的节点（或连线、终局）上的，一个对象一张。
  for (const target of [...citesByTarget.keys()].sort(compareIds)) {
    const cite = citeKeys(target);
    if (cite.keys.every((k) => covered.has(k))) continue;
    const meta = nA.has(target) || nB.has(target) ? nodeMeta(target) : {};
    const c = pushCard({ key: `refs:${target}`, type: 'refs', anchor: target, title: nodeOf(target) ? nodeName(target) : target, summary: `${cite.ids.length} 条引用有改动`, ...meta, keys: cite.keys });
    c.cites = cite.ids;
  }

  // 9. 文献：没被上面的卡盖到的，按种类和年份分。
  const loose = new Map<string, string[]>();
  for (const kind of ['added', 'removed', 'modified'] as const) {
    for (const id of kind === 'modified' ? dS.modified.map((m) => m.id) : dS[kind].map(getId)) {
      if (covered.has(`source:${id}`)) continue;
      const r = sA.get(id) ?? sB.get(id);
      push(loose, `${str(r, 'type') || '未分类'}|${r ? (getInt(r, 'year') ?? '') : ''}`, id);
    }
  }
  for (const k of [...loose.keys()].sort()) {
    const [type, year] = k.split('|') as [string, string];
    const ids = loose.get(k)!.sort(compareIds);
    for (const s of ids) needSources.add(s);
    const c = pushCard({ key: `sources:${type}:${year || '无年份'}`, type: 'sources', anchor: ids[0]!, title: `文献 · ${type}${year ? ` · ${year} 年` : ''}`, summary: `${ids.length} 条文献有改动`, keys: ids.map((s) => `source:${s}`) });
    c.sources = ids;
    if (year) c.year = Number(year);
  }

  // 10. 对不上号的墓碑（它记的记录在这次改动里没有出现，或者墓碑少了）。
  tombAdded.forEach((t, n) => {
    if (covered.has(`tombstone:+${n}`)) return;
    pushCard({ key: `tomb:+${n}`, type: 'tombstone', anchor: getId(t), title: `墓碑 ${getId(t)}`, summary: `新加了一条「${str(t, 'action') || '删除'}」，它记的${str(t, 'kind') || '记录'}在改前、改后都不在`, tombs: [t], keys: [`tombstone:+${n}`] });
  });
  dT.removed.forEach((t, n) => {
    pushCard({ key: `tomb:-${n}`, type: 'tombstone', anchor: getId(t), title: `墓碑 ${getId(t)}`, summary: '少了一条（墓碑只许加）', tombs: [t], keys: [`tombstone:-${n}`] });
  });

  // ---------------------------------------------------------------- 提示
  const recKey = (r: CardRecord) => (r.kind === 'tombstone' ? `tombstone:${r.state === 'removed' ? '-' : '+'}${r.n}` : `${r.kind}:${r.id}`);
  const byRecord = new Map<string, Card[]>();
  for (const c of cards) for (const r of c.records) push(byRecord, recKey(r), c);
  const cardsWith = (key: string): readonly Card[] => byRecord.get(key) ?? [];
  const hint = (c: Card, given: Hint) => {
    const h = { ...given };
    if (h.ref && h.ref === c.anchor) delete h.ref;
    if (!c.hints.some((x) => x.code === h.code && x.text === h.text)) c.hints.push(h);
  };
  const cardByKey = new Map(cards.map((c) => [c.key, c]));

  // 终局的终点节点变了
  for (const c of cards) {
    if (c.type !== 'ending' || !c.terminals) continue;
    const { before: b, after: a } = c.terminals;
    const state = c.records[0]?.state;
    if (state === 'added') hint(c, { by: 'rule', code: 'ending-added', text: `新加了终局 ${c.anchor}` });
    else if (state === 'removed') hint(c, { by: 'rule', code: 'ending-removed', text: `终局 ${c.anchor} 整个删掉了` });
    else {
      const lost = b.filter((x) => !a.includes(x));
      const gained = a.filter((x) => !b.includes(x));
      if (lost.length) hint(c, { by: 'rule', code: 'ending-terminal', text: `终局 ${c.anchor} 的终点节点少了 ${lost.join('、')}` });
      if (gained.length) hint(c, { by: 'rule', code: 'ending-terminal', text: `终局 ${c.anchor} 的终点节点多了 ${gained.join('、')}` });
    }
  }
  // 删了团队给过依据的线：没换新线，四步内也没有别的路。
  for (const e of dE.removed) {
    const id = getId(e);
    const bt = str(e, 'basis_type');
    if (NO_EVIDENCE.has(bt) || replacedBy.has(id) || paths.get(id)) continue;
    for (const c of cardsWith(`edge:${id}`)) hint(c, { by: 'rule', code: 'evidence-cut', ref: id, text: `${id} 团队给过依据（${bt}），删了以后两头${paths.has(id) ? ` ${PATH_DEPTH} 步以内不再相连` : '有一头不在了'}，也没有换新线` });
  }
  // 删之前年份是倒着的线（互斥线、维持线不算；按改前的年份和注意栏）：关系说得通就该先挪年份、再换台阶，都不行才删。
  // 删除理由说的是别的事的，不提示。
  for (const e of dE.removed) {
    const id = getId(e);
    if (!removedOverOrder(str(lastTomb('edge', id), 'change_log'))) continue;
    const from = nB.get(str(e, 'from'));
    const to = nB.get(str(e, 'to'));
    const y0 = from && getInt(from, 'year');
    const y1 = to && getInt(to, 'year');
    if (edgeOrder(str(e, 'relation'), y0, y1, isPersistentNote(str(to, 'note'))) !== 'late') continue;
    for (const c of cardsWith(`edge:${id}`)) hint(c, { by: 'rule', code: 'removed-for-order', ref: id, text: removedForOrderText(id === c.anchor ? '' : id, y0!, y1!) });
  }
  // 节点因此断了去路（终点节点不算）、断了来路
  const lostOut: string[] = [];
  const lostIn: string[] = [];
  for (const [id] of nA) {
    if (!nB.has(id)) continue;
    if (gB.outEdges(id).length && !gA.outEdges(id).length && !gA.isTerminal(id)) lostOut.push(id);
    if (gB.inEdges(id).length && !gA.inEdges(id).length) lostIn.push(id);
  }
  for (const [list, code, word] of [
    [lostOut, 'lost-out', '去路'],
    [lostIn, 'lost-in', '来路'],
  ] as const) {
    for (const id of list) {
      needNodes.add(id);
      const was = (code === 'lost-out' ? gB.outEdges(id) : gB.inEdges(id)).map(getId);
      const gone = was.filter((x) => stateOf('edge', x));
      const text = `${id}「${nodeName(id)}」${was.length === 1 ? `唯一的${word}没了` : `的 ${was.length} 条${word}都没了`}，它现在没有${word}`;
      for (const x of gone) for (const c of cardsWith(`edge:${x}`)) hint(c, { by: 'rule', code, about: id, ref: x, text });
      const own = cardByKey.get(id);
      if (own) hint(own, { by: 'rule', code, about: id, text });
    }
  }
  // 整个删掉的节点
  for (const r of dN.removed) {
    const t = lastTomb('node', getId(r));
    if (t && str(t, 'action') === '合并') continue;
    const c = cardByKey.get(getId(r));
    if (c) hint(c, { by: 'rule', code: 'node-removed', text: `${getId(r)} 整个节点被删掉了` });
  }
  // 年份挪了 3 年以上；关系变了
  for (const m of dN.modified) {
    const yc = m.changes.find((c) => c.field === 'year');
    if (!yc || typeof yc.before !== 'number' || typeof yc.after !== 'number') continue;
    const dy = yc.after - yc.before;
    if (Math.abs(dy) >= YEAR_SHIFT_ALERT) hint(cardByKey.get(m.id)!, { by: 'rule', code: 'year-shift', text: `年份${dy > 0 ? '推后' : '提前'}了 ${Math.abs(dy)} 年（${yc.before} → ${yc.after}）` });
  }
  for (const m of dE.modified) {
    const rc = m.changes.find((c) => c.field === 'relation');
    if (!rc) continue;
    for (const c of cardsWith(`edge:${m.id}`)) hint(c, { by: 'rule', code: 'relation-changed', ref: m.id, text: `${m.id} 的关系从「${String(rc.before ?? '（空）')}」改成了「${String(rc.after ?? '（空）')}」` });
  }
  // 新节点的现状不是「尚无迹象」
  for (const r of dN.added) {
    const s = str(r, 'status');
    if (s && s !== '尚无迹象') hint(cardByKey.get(getId(r))!, { by: 'rule', code: 'status-started', text: `新节点的现状是「${s}」，不是「尚无迹象」：看看现状的依据站不站得住` });
  }
  // 新写的文字里的「把握低」「请负责人」；顺带数「未经独立复核」。
  let unreviewed = 0;
  const scan = (kind: RecordKind, key: string, id: string, b: Rec | undefined, a: Rec) => {
    const texts = newTexts(b, a);
    if ((kind === 'node' || kind === 'edge') && texts.some((t) => t.text.includes(UNREVIEWED))) unreviewed++;
    for (const [word, by, code] of [
      ['把握低', 'drafter', 'low-confidence'],
      ['请负责人', 'ask', 'ask-owner'],
    ] as const) {
      const t = texts.find((x) => x.text.includes(word));
      if (!t) continue;
      const where = kind === 'tombstone' ? `删 ${id} 的理由里` : `${id} 的${fieldLabel(kind, t.field)}里`;
      for (const c of cardsWith(key)) hint(c, { by, code, ref: id, text: `${where}写着：${snippet(t.text, word)}` });
    }
  };
  for (const [kind, d, bm, am] of [
    ['node', dN, nB, nA],
    ['edge', dE, eB, eA],
    ['ending', dX, xB, xA],
    ['source', dS, sB, sA],
    ['citation', dC, cB, cA],
  ] as const) {
    for (const r of d.added) scan(kind, `${kind}:${getId(r)}`, getId(r), undefined, r);
    for (const m of d.modified) scan(kind, `${kind}:${m.id}`, m.id, bm.get(m.id), am.get(m.id)!);
  }
  tombAdded.forEach((t, n) => scan('tombstone', `tombstone:+${n}`, getId(t), undefined, t));
  // main 在合并基点以后也动过
  for (const c of cards) {
    const hit = c.records.filter((r) => r.main);
    if (hit.length) hint(c, { by: 'rule', code: 'main-moved', text: `main 在合并基点以后也动过 ${hit.map((r) => r.id).join('、')}，并入时可能冲突` });
  }
  // 抽查意见
  const GRADE = { invalid: '不成立', weak: '偏弱' } as const;
  for (const h of input.hints ?? []) {
    const id = h.record.trim();
    const kinds: RecordKind[] = /^N/.test(id) ? ['node'] : /^E/.test(id) ? ['edge'] : ['ending', 'source', 'citation'];
    for (const kind of kinds) {
      const r = recs.get(`${kind}:${id}`);
      if (!r || (h.fp && h.fp !== r.fp)) continue;
      for (const c of cardsWith(`${kind}:${id}`)) {
        hint(c, { by: 'check', code: `check-${h.grade}`, grade: h.grade, ref: id, text: `${id} 抽查判为${GRADE[h.grade]}${h.issue ? `（${h.issue}）` : ''}：${h.reason}` });
      }
    }
  }

  // ---------------------------------------------------------------- 总览
  const cutoff: { node: string; ending: string }[] = [];
  if (gB.endingById.size && gA.endingById.size) {
    const U0 = upstream(gB);
    const U1 = upstream(gA);
    for (const [id, r] of nA) {
      if (!nB.has(id) || stateOf('node', id)) continue;
      const home = str(r, 'home_ending');
      if (!home) continue;
      if (U0.get(home)?.has(id) && U1.get(home) && !U1.get(home)!.has(id)) cutoff.push({ node: id, ending: home });
    }
    cutoff.sort((a, b) => compareIds(a.ending, b.ending) || compareIds(a.node, b.node));
    for (const x of cutoff) needNodes.add(x.node);
  }

  let issues: ChangeIssue[] = [];
  let issuesTotal = 0;
  if (input.issues) {
    const known = new Set(input.issues.before.map(issueKey));
    const fresh = input.issues.after.filter((i) => !known.has(issueKey(i)));
    issuesTotal = fresh.length;
    const rank = { error: 0, warning: 1, info: 2 } as const;
    issues = [...fresh]
      .sort((a, b) => rank[a.level] - rank[b.level])
      .slice(0, ISSUES_LISTED)
      .map((i) => ({ level: i.level, rule: i.rule, ...(i.id ? { id: i.id } : {}), message: i.message }));
  }

  // 每组每年的节点数
  const groups = [...new Set([...before.nodes, ...after.nodes].map((n) => str(n, 'group')).filter(Boolean))].sort(groupOrder);
  const gi = new Map(groups.map((g, i) => [g, i]));
  const NY = YEAR_TO - YEAR_FROM + 1;
  const grid = () => groups.map(() => new Array<number>(NY).fill(0));
  const years = { from: YEAR_FROM, to: YEAR_TO, groups, before: grid(), after: grid(), added: grid(), modified: grid() };
  const yi = (y: number | undefined) => Math.min(NY - 1, Math.max(0, (y ?? YEAR_FROM) - YEAR_FROM));
  for (const n of nB.values()) {
    const g = gi.get(str(n, 'group'));
    if (g !== undefined) years.before[g]![yi(getInt(n, 'year'))]!++;
  }
  for (const [id, n] of nA) {
    const g = gi.get(str(n, 'group'));
    if (g === undefined) continue;
    const k = yi(getInt(n, 'year'));
    years.after[g]![k]!++;
    const s = stateOf('node', id);
    if (s === 1) years.added[g]![k]!++;
    else if (s === 2) years.modified[g]![k]!++;
  }

  // ---------------------------------------------------------------- 表：卡片上要显示的节点、连线、文献、引用
  for (const id of needEdges) {
    for (const e of [eA.get(id), eB.get(id)]) if (e) needNodes.add(str(e, 'from')).add(str(e, 'to'));
  }
  for (const id of needCites) {
    const r = cA.get(id) ?? cB.get(id);
    if (r && (nA.has(str(r, 'target')) || nB.has(str(r, 'target')))) needNodes.add(str(r, 'target'));
  }
  const nodes: Record<string, NodeLite> = {};
  for (const id of [...needNodes].filter(Boolean).sort(compareIds)) {
    const r = nodeOf(id);
    if (!r) continue;
    const n: NodeLite = { name: str(r, 'name') || id, st: stateOf('node', id) };
    const y = getInt(r, 'year');
    if (y !== undefined) n.year = y;
    for (const [k, f] of [
      ['type', 'node_type'],
      ['status', 'status'],
      ['group', 'group'],
      ['criteria', 'criteria'],
      ['home', 'home_ending'],
    ] as const) {
      const v = str(r, f);
      if (v) n[k] = v;
    }
    const yc = changes.get(`node:${id}`)?.find((c) => c.field === 'year');
    if (yc && typeof yc.before === 'number') n.y0 = yc.before;
    const keep = isPersistentNote(str(r, 'note'));
    if (keep) n.keep = true;
    if (n.st === 2 && isPersistentNote(str(nB.get(id), 'note')) !== keep) n.keep0 = !keep;
    if (temp[id] && n.st === 1) n.temp = temp[id];
    nodes[id] = n;
  }
  const edges: Record<string, EdgeLite> = {};
  for (const id of [...needEdges].sort(compareIds)) {
    const e = edgeOf(id);
    if (!e) continue;
    const l: EdgeLite = { from: str(e, 'from'), rel: str(e, 'relation'), to: str(e, 'to'), st: stateOf('edge', id) };
    const was = l.st === 2 ? eB.get(id) : undefined;
    if (was) {
      if (str(was, 'from') !== l.from) l.from0 = str(was, 'from');
      if (str(was, 'relation') !== l.rel) l.rel0 = str(was, 'relation');
      if (str(was, 'to') !== l.to) l.to0 = str(was, 'to');
    }
    if (l.st) {
      for (const k of EDGE_SHOW) {
        const v = str(e, k);
        if (v) l[k] = v;
      }
      const o = owners?.get(`edge:${id}`);
      if (o) l.owner = o;
      if (temp[id] && l.st === 1) l.temp = temp[id];
    }
    edges[id] = l;
  }
  const sources: Record<string, SourceLite> = {};
  for (const id of [...needSources].sort(compareIds)) {
    const r = sA.get(id) ?? sB.get(id);
    if (!r) continue;
    const s: SourceLite = { title: str(r, 'title') || id, st: stateOf('source', id) };
    const y = getInt(r, 'year');
    if (y !== undefined) s.year = y;
    for (const k of SOURCE_SHOW) if (k !== 'title' && str(r, k)) s[k] = str(r, k);
    sources[id] = s;
  }
  const citations: Record<string, CitationLite> = {};
  for (const id of [...needCites].sort(compareIds)) {
    const r = cA.get(id) ?? cB.get(id);
    if (!r) continue;
    const c: CitationLite = { source: str(r, 'source'), target: str(r, 'target'), st: stateOf('citation', id) };
    for (const k of CITE_SHOW) if (k !== 'source' && k !== 'target' && str(r, k)) c[k] = str(r, k);
    citations[id] = c;
  }
  const endings: Record<string, string> = {};
  for (const [id, r] of [...xB, ...xA]) endings[id] = str(r, 'name');

  const list: ChangeList = {
    format: CHANGES_FORMAT,
    version: CHANGES_VERSION,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    source,
    counts: {
      nodes: emptyCounts(nB.size, nA.size, dN),
      edges: emptyCounts(eB.size, eA.size, dE),
      endings: emptyCounts(xB.size, xA.size, dX),
      sources: emptyCounts(sB.size, sA.size, dS),
      citations: emptyCounts(cB.size, cA.size, dC),
      tombstones: { before: before.tombstones.length, after: after.tombstones.length, added: dT.added.length, removed: dT.removed.length },
    },
    alerts,
    files: [...(input.files ?? [])],
    years,
    issues,
    issuesTotal,
    checked: !!input.issues,
    cutoff,
    unreviewed,
    changed: recs.size,
    nodes,
    edges,
    endings,
    sources,
    citations,
    cards,
  };
  return list;
}

function push<K, V>(m: Map<K, V[]>, k: K, v: V): void {
  const l = m.get(k);
  if (l) l.push(v);
  else m.set(k, [v]);
}

/** 清单里没被任何卡片盖到的改动（应当总是空的；测试和自检用）。 */
export function uncoveredRecords(list: ChangeList, all: readonly { kind: RecordKind; id: string }[]): string[] {
  const seen = new Set<string>();
  for (const c of list.cards) for (const r of c.records) seen.add(`${r.kind}:${r.id}`);
  return all.filter((x) => !seen.has(`${x.kind}:${x.id}`)).map((x) => `${x.kind}:${x.id}`);
}

