/**
 * 读外来的清单文件和抽查意见：文件可能是任何人做的，格式不对就明白报错（说清哪里不对），
 * 链接只认 http、https（别的写法一律去掉），字符串超长就截断，不让一份坏文件拖垮页面。
 */
import { FINGERPRINT } from './hash.ts';
import { CARD_TYPES, CHANGES_FORMAT, CHANGES_VERSION, SOURCE_KINDS, type Card, type ChangeList, type CheckHint, type HintBy, type RecordKind } from './types.ts';

export class ChangeListError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ChangeListError';
  }
}

/** 清单文件最大多少字节（审核台打开前先查）。 */
export const CHANGES_MAX_BYTES = 80 * 1024 * 1024;
const MAX_CARDS = 60_000;
const MAX_TEXT = 20_000;

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const RECORD_KINDS: readonly RecordKind[] = ['node', 'edge', 'ending', 'tombstone', 'source', 'citation'];
const STATES = ['added', 'removed', 'modified'];
const HINT_BY: readonly HintBy[] = ['rule', 'check', 'ask', 'drafter'];

/** 只认 http、https 的网址；别的（javascript:、data:、相对地址……）回空串。 */
export function safeUrl(v: unknown): string {
  if (typeof v !== 'string') return '';
  const s = v.trim();
  if (!/^https?:\/\//i.test(s)) return '';
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : '';
  } catch {
    return '';
  }
}

function text(v: unknown, max = MAX_TEXT): string {
  if (typeof v !== 'string') return typeof v === 'number' && Number.isFinite(v) ? String(v) : '';
  return v.length > max ? `${v.slice(0, max)}……（太长，后面截掉了）` : v;
}

/** 把对象里的每个字符串值截到上限、网址字段只留 http(s)，别的种类的值去掉（表格里的一行）。 */
function cleanRow(o: unknown, urlKeys: readonly string[] = []): Record<string, unknown> | null {
  if (!isObj(o)) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) {
    if (urlKeys.includes(k)) {
      const u = safeUrl(v);
      if (u) out[k] = u;
    } else if (typeof v === 'string') out[k] = text(v);
    else if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) out[k] = v;
    else if (Array.isArray(v)) out[k] = v.filter((x) => typeof x === 'string').map((x) => text(x, 2000));
  }
  return out;
}

function table<T>(raw: unknown, where: string, urlKeys: readonly string[] = []): Record<string, T> {
  if (raw === undefined) return {};
  if (!isObj(raw)) throw new ChangeListError(`${where} 不是对象`);
  const out: Record<string, T> = {};
  for (const [k, v] of Object.entries(raw)) {
    const row = cleanRow(v, urlKeys);
    if (row) out[text(k, 100)] = row as T;
  }
  return out;
}

function parseCard(raw: unknown, i: number): Card {
  const where = `第 ${i + 1} 张卡`;
  if (!isObj(raw)) throw new ChangeListError(`${where}不是对象`);
  if (typeof raw.key !== 'string' || !raw.key || raw.key.length > 300) throw new ChangeListError(`${where}缺 key`);
  if (!CARD_TYPES.includes(raw.type as Card['type'])) throw new ChangeListError(`${where}（${raw.key}）的类型不认识：${String(raw.type).slice(0, 40)}`);
  if (typeof raw.fp !== 'string' || !FINGERPRINT.test(raw.fp)) throw new ChangeListError(`${where}（${raw.key}）的指纹格式不对`);
  if (!Array.isArray(raw.records) || !raw.records.length) throw new ChangeListError(`${where}（${raw.key}）没有记录`);
  const records = raw.records.map((r, k) => {
    if (!isObj(r) || !RECORD_KINDS.includes(r.kind as RecordKind) || typeof r.id !== 'string' || !STATES.includes(r.state as string) || typeof r.fp !== 'string' || !FINGERPRINT.test(r.fp)) {
      throw new ChangeListError(`${where}（${raw.key}）的第 ${k + 1} 条记录格式不对`);
    }
    const out: Card['records'][number] = { kind: r.kind as RecordKind, id: text(r.id, 100), state: r.state as 'added', fp: r.fp };
    if (typeof r.n === 'number' && Number.isInteger(r.n)) out.n = r.n;
    if (typeof r.temp === 'string') out.temp = text(r.temp, 40);
    if (typeof r.owner === 'string') out.owner = text(r.owner, 100);
    if (r.main === true) out.main = true;
    return out;
  });
  const hints = Array.isArray(raw.hints)
    ? raw.hints.filter(isObj).map((h) => {
        const by = HINT_BY.includes(h.by as HintBy) ? (h.by as HintBy) : 'rule';
        const out: Card['hints'][number] = { by, code: text(h.code, 60), text: text(h.text, 4000) };
        if (typeof h.ref === 'string') out.ref = text(h.ref, 100);
        if (typeof h.about === 'string') out.about = text(h.about, 100);
        if (h.grade === 'invalid' || h.grade === 'weak') out.grade = h.grade;
        return out;
      })
    : [];
  const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map((x) => text(x, 100)) : undefined);
  const card: Card = { key: raw.key, type: raw.type as Card['type'], fp: raw.fp, anchor: text(raw.anchor, 100), title: text(raw.title, 2000), summary: text(raw.summary, 2000), records, hints };
  if (typeof raw.group === 'string') card.group = text(raw.group, 100);
  if (typeof raw.year === 'number' && Number.isFinite(raw.year)) card.year = raw.year;
  if (typeof raw.ending === 'string') card.ending = text(raw.ending, 100);
  if (typeof raw.owner === 'string') card.owner = text(raw.owner, 100);
  if (isObj(raw.why)) {
    const w: NonNullable<Card['why']> = {};
    if (typeof raw.why.text === 'string') w.text = text(raw.why.text);
    if (typeof raw.why.ai === 'string') w.ai = text(raw.why.ai);
    if (typeof raw.why.stage === 'string') w.stage = text(raw.why.stage, 100);
    if (raw.why.note === true) w.note = true;
    card.why = w;
  }
  const rec = cleanRow(raw.record, ['url']);
  if (rec) card.record = rec;
  if (Array.isArray(raw.fields)) {
    card.fields = raw.fields.filter(isObj).map((f) => {
      const out: NonNullable<Card['fields']>[number] = { field: text(f.field, 100), label: text(f.label, 100) };
      const v = (x: unknown) => (typeof x === 'string' ? text(x) : typeof x === 'number' ? x : Array.isArray(x) ? x.filter((y) => typeof y === 'string') : undefined);
      if (v(f.before) !== undefined) out.before = v(f.before);
      if (v(f.after) !== undefined) out.after = v(f.after);
      return out;
    });
  }
  if (isObj(raw.links)) card.links = { in: ids(raw.links.in) ?? [], out: ids(raw.links.out) ?? [] };
  if (ids(raw.moved)) card.moved = ids(raw.moved)!;
  if (typeof raw.mergedInto === 'string') card.mergedInto = text(raw.mergedInto, 100);
  if (ids(raw.replaced)) card.replaced = ids(raw.replaced)!;
  if (raw.path === null) card.path = null;
  else if (ids(raw.path)) card.path = ids(raw.path)!;
  if (typeof raw.refined === 'string') card.refined = text(raw.refined, 100);
  if (isObj(raw.terminals)) card.terminals = { before: ids(raw.terminals.before) ?? [], after: ids(raw.terminals.after) ?? [] };
  if (ids(raw.cites)) card.cites = ids(raw.cites)!;
  if (ids(raw.sources)) card.sources = ids(raw.sources)!;
  if (Array.isArray(raw.tombs)) card.tombs = raw.tombs.map((t) => cleanRow(t)).filter((t): t is Record<string, unknown> => !!t);
  return card;
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
function counts(raw: unknown) {
  const o = isObj(raw) ? raw : {};
  return { before: num(o.before), after: num(o.after), added: num(o.added), modified: num(o.modified), removed: num(o.removed) };
}
const grid = (v: unknown): number[][] => (Array.isArray(v) ? v.map((row) => (Array.isArray(row) ? row.map(num) : [])) : []);

/** 读一份清单（文本或已经解析的 JSON）。格式不对就抛 ChangeListError，消息说清哪里不对。 */
export function parseChangeList(input: string | unknown): ChangeList {
  let raw: unknown = input;
  if (typeof input === 'string') {
    if (input.length > CHANGES_MAX_BYTES) throw new ChangeListError(`文件太大（超过 ${CHANGES_MAX_BYTES / 1024 / 1024} MB）。`);
    try {
      raw = JSON.parse(input);
    } catch {
      throw new ChangeListError('不是 JSON 文件（或者文件不完整）。');
    }
  }
  if (!isObj(raw)) throw new ChangeListError('文件的最外层不是一个对象。');
  if (raw.format !== CHANGES_FORMAT) throw new ChangeListError(`不是修改清单（format 应当是 ${CHANGES_FORMAT}）。用 pnpm cli changes 出的文件才能在这里打开。`);
  if (typeof raw.version !== 'number' || raw.version > CHANGES_VERSION) throw new ChangeListError(`清单的版本（${String(raw.version)}）比这个网站认得的（${CHANGES_VERSION}）新，请刷新网站或升级命令行。`);
  if (!isObj(raw.source)) throw new ChangeListError('缺来源说明（source）。');
  const s = raw.source;
  if (!SOURCE_KINDS.includes(s.kind as ChangeList['source']['kind'])) throw new ChangeListError('来源的种类不认识。');
  const side = (v: unknown) => {
    const o = isObj(v) ? v : {};
    const out: { label: string; commit?: string } = { label: text(o.label, 300) };
    if (typeof o.commit === 'string' && /^[0-9a-f]{7,40}$/.test(o.commit)) out.commit = o.commit;
    return out;
  };
  const source: ChangeList['source'] = { kind: s.kind as ChangeList['source']['kind'], ref: text(s.ref, 300), title: text(s.title, 500), before: side(s.before), after: side(s.after) };
  if (typeof s.note === 'string' && s.note) source.note = text(s.note);
  const url = safeUrl(s.url);
  if (url) source.url = url;
  if (s.mode === 'single' || s.mode === 'stack') source.mode = s.mode;
  if (Array.isArray(s.stages)) source.stages = s.stages.filter(isObj).map((x) => ({ ref: text(x.ref, 100), title: text(x.title, 500) }));
  if (!Array.isArray(raw.cards)) throw new ChangeListError('缺卡片（cards）。');
  if (raw.cards.length > MAX_CARDS) throw new ChangeListError(`卡片太多（${raw.cards.length} 张，最多 ${MAX_CARDS}）。`);
  const cards = raw.cards.map(parseCard);
  const keys = new Set<string>();
  for (const c of cards) {
    if (keys.has(c.key)) throw new ChangeListError(`有两张卡的 key 一样：${c.key}`);
    keys.add(c.key);
  }
  const c = isObj(raw.counts) ? raw.counts : {};
  const t = isObj(c.tombstones) ? c.tombstones : {};
  const y = isObj(raw.years) ? raw.years : {};
  const list: ChangeList = {
    format: CHANGES_FORMAT,
    version: raw.version,
    generatedAt: text(raw.generatedAt, 40),
    source,
    counts: {
      nodes: counts(c.nodes),
      edges: counts(c.edges),
      endings: counts(c.endings),
      sources: counts(c.sources),
      citations: counts(c.citations),
      tombstones: { before: num(t.before), after: num(t.after), added: num(t.added), removed: num(t.removed) },
    },
    alerts: Array.isArray(raw.alerts) ? raw.alerts.filter(isObj).map((a) => ({ level: a.level === 'error' || a.level === 'warning' ? a.level : 'info', code: text(a.code, 60), text: text(a.text, 4000) })) : [],
    files: Array.isArray(raw.files) ? raw.files.filter((x): x is string => typeof x === 'string').slice(0, 5000).map((x) => text(x, 500)) : [],
    years: {
      from: num(y.from) || 2026,
      to: num(y.to) || 2055,
      groups: Array.isArray(y.groups) ? y.groups.map((g) => text(g, 100)) : [],
      before: grid(y.before),
      after: grid(y.after),
      added: grid(y.added),
      modified: grid(y.modified),
    },
    issues: Array.isArray(raw.issues)
      ? raw.issues.filter(isObj).map((i) => ({ level: i.level === 'error' || i.level === 'warning' ? i.level : 'info', rule: text(i.rule, 100), ...(typeof i.id === 'string' ? { id: text(i.id, 100) } : {}), message: text(i.message, 2000) }))
      : [],
    issuesTotal: num(raw.issuesTotal),
    checked: raw.checked === true,
    cutoff: Array.isArray(raw.cutoff) ? raw.cutoff.filter(isObj).map((x) => ({ node: text(x.node, 100), ending: text(x.ending, 100) })) : [],
    unreviewed: num(raw.unreviewed),
    changed: num(raw.changed),
    ...(raw.partial === true ? { partial: true } : {}),
    nodes: table(raw.nodes, 'nodes'),
    edges: table(raw.edges, 'edges'),
    endings: isObj(raw.endings) ? Object.fromEntries(Object.entries(raw.endings).map(([k, v]) => [text(k, 100), text(v, 300)])) : {},
    sources: table(raw.sources, 'sources', ['url']),
    citations: table(raw.citations, 'citations'),
    cards,
  };
  return list;
}

/**
 * 读抽查意见文件：JSON 数组，或一行一条的 JSONL。每条 { record, grade, reason, issue? }，
 * grade 写 invalid / weak，或「不成立」/「偏弱」。格式不对的行明白报出是第几行。
 */
export function parseCheckHints(textIn: string): CheckHint[] {
  const t = textIn.trim();
  if (!t) return [];
  let rows: unknown[];
  if (t.startsWith('[')) {
    try {
      rows = JSON.parse(t) as unknown[];
    } catch {
      throw new ChangeListError('抽查意见文件不是合法的 JSON 数组。');
    }
    if (!Array.isArray(rows)) throw new ChangeListError('抽查意见文件应当是数组。');
  } else {
    rows = t.split('\n').map((line, i) => {
      if (!line.trim()) return null;
      try {
        return JSON.parse(line) as unknown;
      } catch {
        throw new ChangeListError(`抽查意见文件第 ${i + 1} 行不是合法的 JSON。`);
      }
    });
  }
  const GRADES: Record<string, CheckHint['grade']> = { invalid: 'invalid', weak: 'weak', 不成立: 'invalid', 偏弱: 'weak' };
  const out: CheckHint[] = [];
  rows.forEach((r, i) => {
    if (r === null) return;
    if (!isObj(r) || typeof r.record !== 'string' || !r.record.trim()) throw new ChangeListError(`抽查意见第 ${i + 1} 条缺 record（记录编号）。`);
    const grade = GRADES[String(r.grade ?? '')];
    if (!grade) throw new ChangeListError(`抽查意见第 ${i + 1} 条的 grade 要写 invalid、weak、不成立或偏弱。`);
    const h: CheckHint = { record: text(r.record, 100).trim(), grade, reason: text(r.reason ?? r.why, 2000) };
    if (typeof r.issue === 'string' && r.issue) h.issue = text(r.issue, 200);
    if (typeof r.fp === 'string' && FINGERPRINT.test(r.fp)) h.fp = r.fp;
    out.push(h);
  });
  return out;
}
