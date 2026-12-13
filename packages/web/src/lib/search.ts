/**
 * 搜索与筛选（不依赖 React）。4,649 条在浏览器里逐条做子串匹配，一次几毫秒。
 *
 * 排序：
 * 0. 整个搜索词就是某个节点的编号；
 * 1. 每个词都出现在名字里（名字以搜索词开头的在前，名字短的在前）；
 * 2. 每个词都出现在名字或编号里；
 * 3. 有的词只出现在达成标准里。
 * 同一档里按节点序号（也就是编号）排。
 */
import type { NodeColumns } from './bundle.ts';

/** 统一写法：全角字母数字和空格转半角，英文转小写，连续空白并成一个。 */
export function normalize(s: string): string {
  let out = '';
  for (const ch of s) {
    const c = ch.charCodeAt(0);
    if (c === 0x3000) out += ' ';
    else if (c >= 0xff01 && c <= 0xff5e) out += String.fromCharCode(c - 0xfee0);
    else out += ch;
  }
  return out.toLowerCase().replace(/\s+/g, ' ').trim();
}

export function terms(query: string): string[] {
  const q = normalize(query);
  return q === '' ? [] : [...new Set(q.split(' '))];
}

export interface SearchIndex {
  ids: string[];
  names: string[];
  /** 还没取到达成标准时为 null，只搜名字和编号。 */
  criteria: string[] | null;
}

export function buildSearchIndex(ids: readonly string[], names: readonly string[], criteria?: readonly string[] | null): SearchIndex {
  return {
    ids: ids.map(normalize),
    names: names.map(normalize),
    criteria: criteria ? criteria.map(normalize) : null,
  };
}

export type HitWhere = 'id' | 'name' | 'criteria';

export interface Hit {
  node: number;
  rank: 0 | 1 | 2 | 3;
  where: HitWhere;
}

export function search(index: SearchIndex, query: string, keep?: (i: number) => boolean): Hit[] {
  const ts = terms(query);
  if (ts.length === 0) return [];
  const whole = normalize(query);
  const hits: (Hit & { sub: number })[] = [];
  const n = index.ids.length;
  for (let i = 0; i < n; i++) {
    if (keep && !keep(i)) continue;
    const id = index.ids[i]!;
    const name = index.names[i]!;
    if (id === whole) {
      hits.push({ node: i, rank: 0, where: 'id', sub: 0 });
      continue;
    }
    let inName = true;
    let inNameOrId = true;
    let all = true;
    for (const t of ts) {
      const a = name.includes(t);
      const b = a || id.includes(t);
      const c = b || (index.criteria !== null && index.criteria[i]!.includes(t));
      if (!a) inName = false;
      if (!b) inNameOrId = false;
      if (!c) {
        all = false;
        break;
      }
    }
    if (!all) continue;
    if (inName) hits.push({ node: i, rank: 1, where: 'name', sub: (name.startsWith(whole) ? 0 : 100_000) + name.length });
    else if (inNameOrId) hits.push({ node: i, rank: 2, where: 'id', sub: 0 });
    else hits.push({ node: i, rank: 3, where: 'criteria', sub: 0 });
  }
  hits.sort((a, b) => a.rank - b.rank || a.sub - b.sub || a.node - b.node);
  return hits.map(({ node, rank, where }) => ({ node, rank, where }));
}

/** 在文字里找第一个命中的词，截一段带上下文的片段。 */
export function snippet(text: string, query: string, radius = 30): { before: string; hit: string; after: string } | null {
  const ts = terms(query);
  const lower = text.toLowerCase();
  // 片段只用于显示，在原文（只转小写，长度不变）里找位置。
  for (const t of ts) {
    const at = lower.indexOf(t);
    if (at < 0) continue;
    const start = Math.max(0, at - radius);
    const end = Math.min(text.length, at + t.length + radius);
    return {
      before: (start > 0 ? '…' : '') + text.slice(start, at),
      hit: text.slice(at, at + t.length),
      after: text.slice(at + t.length, end) + (end < text.length ? '…' : ''),
    };
  }
  return null;
}

// ---- 筛选 ----

export interface NodeFilter {
  types: string[];
  statuses: string[];
  categories: string[];
  groups: string[];
  /** 主方向或副方向在这些方向里。 */
  directions: string[];
  yearFrom: number | null;
  yearTo: number | null;
}

export const EMPTY_FILTER: NodeFilter = { types: [], statuses: [], categories: [], groups: [], directions: [], yearFrom: null, yearTo: null };

export function isEmptyFilter(f: NodeFilter): boolean {
  return (
    f.types.length === 0 &&
    f.statuses.length === 0 &&
    f.categories.length === 0 &&
    f.groups.length === 0 &&
    f.directions.length === 0 &&
    f.yearFrom === null &&
    f.yearTo === null
  );
}

/** 返回一个判断函数；各条件之间是「且」，同一条件里多个取值是「或」。 */
export function filterPredicate(nodes: NodeColumns, f: NodeFilter): (i: number) => boolean {
  const types = new Set(f.types);
  const statuses = new Set(f.statuses);
  const categories = new Set(f.categories);
  const groups = new Set(f.groups);
  const dirs = new Set(f.directions);
  return (i) => {
    if (types.size && !types.has(nodes.type[i]!)) return false;
    if (statuses.size && !statuses.has(nodes.status[i]!)) return false;
    if (categories.size && !categories.has(nodes.category[i]!)) return false;
    if (groups.size && !groups.has(nodes.group[i]!)) return false;
    if (dirs.size && !dirs.has(nodes.direction[i]!) && !(nodes.secondary[i] ?? []).some((d) => dirs.has(d))) return false;
    const y = nodes.year[i];
    if (f.yearFrom !== null && (y === null || y === undefined || y < f.yearFrom)) return false;
    if (f.yearTo !== null && (y === null || y === undefined || y > f.yearTo)) return false;
    return true;
  };
}

/** 筛选条件 ↔ 链接参数。 */
export function filterToParams(f: NodeFilter, p: URLSearchParams): void {
  const set = (k: string, v: string[]) => {
    if (v.length) p.set(k, v.join(','));
  };
  set('type', f.types);
  set('status', f.statuses);
  set('cat', f.categories);
  set('group', f.groups);
  set('dir', f.directions);
  if (f.yearFrom !== null) p.set('from', String(f.yearFrom));
  if (f.yearTo !== null) p.set('to', String(f.yearTo));
}

export function filterFromParams(p: URLSearchParams): NodeFilter {
  const list = (k: string) => (p.get(k) ?? '').split(',').filter((x) => x !== '');
  const num = (k: string) => {
    const v = p.get(k);
    if (v === null || v.trim() === '') return null;
    const n = Number(v);
    return Number.isInteger(n) ? n : null;
  };
  return {
    types: list('type'),
    statuses: list('status'),
    categories: list('cat'),
    groups: list('group'),
    directions: list('dir'),
    yearFrom: num('from'),
    yearTo: num('to'),
  };
}
