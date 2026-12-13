/**
 * 编号的自然排序：N2 < N10 < N3001 < N10001；E001 < E1000 < E10001。
 * 数字段按数值比，数值相同再按原字符串比（所以 N01 和 N1 也有确定的先后）。
 */

const TOKEN = /(\d+)|(\D+)/g;

function tokenize(id: string): (string | number)[] {
  const out: (string | number)[] = [];
  for (const m of id.matchAll(TOKEN)) {
    if (m[1] !== undefined) out.push(Number(m[1]));
    else out.push(m[2] ?? '');
  }
  return out;
}

const cache = new Map<string, (string | number)[]>();

function tokens(id: string): (string | number)[] {
  let t = cache.get(id);
  if (t === undefined) {
    t = tokenize(id);
    if (cache.size > 200_000) cache.clear();
    cache.set(id, t);
  }
  return t;
}

export function compareIds(a: string, b: string): number {
  if (a === b) return 0;
  const ta = tokens(a);
  const tb = tokens(b);
  const n = Math.min(ta.length, tb.length);
  for (let i = 0; i < n; i++) {
    const x = ta[i]!;
    const y = tb[i]!;
    if (x === y) continue;
    const xn = typeof x === 'number';
    const yn = typeof y === 'number';
    if (xn && yn) return (x as number) - (y as number);
    if (xn !== yn) return xn ? -1 : 1;
    return (x as string) < (y as string) ? -1 : 1;
  }
  if (ta.length !== tb.length) return ta.length - tb.length;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** 按 id 字段自然排序（稳定排序，编号相同的记录保持原先后）。 */
export function sortById<T extends { id?: unknown }>(records: readonly T[]): T[] {
  return [...records].sort((a, b) => compareIds(String(a.id ?? ''), String(b.id ?? '')));
}

/** 编号开头的字母部分，例如 "D12" → "D"，"CIT0001" → "CIT"。 */
export function idPrefix(id: string): string {
  const m = /^[A-Za-z]+/.exec(id);
  return m ? m[0] : '';
}
