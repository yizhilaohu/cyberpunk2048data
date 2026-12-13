/**
 * 确定的序列化：同样的数据写两次，文件逐字节相同。
 *
 * - 一行一条记录（JSON Lines），UTF-8，行尾 \n，文件末尾有换行；零条记录时文件为空。
 * - 键的顺序 = 字段表里 stored 字段的顺序；空值（空字符串、空数组）不写。
 * - 字段表不认识的键（手改或旧版本留下的）不丢：按字符串顺序排在已知字段后面，校验器会报出来。
 * - Excel 里平台不认识的栏放在最后的 "extra" 对象里，键的顺序按工作簿布局里登记的先后。
 * - 不用 JSON.stringify 整个对象：JS 对象会把 "2024" 这类数字样的键提到最前面，键序就不由我们控制了。
 */
import { EXTRA_KEY, type EntityDef } from './schema.ts';
import { isEmptyValue, type Rec } from './model.ts';

function kv(key: string, value: unknown): string {
  return `${JSON.stringify(key)}:${JSON.stringify(value)}`;
}

function serializeExtra(extra: Record<string, unknown>, order: readonly string[]): string | undefined {
  const keys = Object.keys(extra).filter((k) => !isEmptyValue(extra[k]));
  if (keys.length === 0) return undefined;
  const rank = new Map(order.map((k, i) => [k, i]));
  keys.sort((a, b) => {
    const ra = rank.get(a);
    const rb = rank.get(b);
    if (ra !== undefined && rb !== undefined) return ra - rb;
    if (ra !== undefined) return -1;
    if (rb !== undefined) return 1;
    return a < b ? -1 : a > b ? 1 : 0;
  });
  return `{${keys.map((k) => kv(k, String(extra[k]))).join(',')}}`;
}

/** 把一条记录写成一行 JSON（不含换行）。 */
export function serializeRecord(entity: EntityDef, rec: Rec, extraOrder: readonly string[] = []): string {
  const parts: string[] = [];
  const known = new Set<string>([EXTRA_KEY]);
  for (const f of entity.storedFields) {
    known.add(f.key);
    const v = rec[f.key];
    if (isEmptyValue(v)) continue;
    parts.push(kv(f.key, v));
  }
  // 派生栏和投影栏的键如果出现在记录里，不落盘。
  for (const f of entity.fields) known.add(f.key);
  const unknown = Object.keys(rec)
    .filter((k) => !known.has(k) && !isEmptyValue(rec[k]))
    .sort();
  for (const k of unknown) parts.push(kv(k, rec[k]));
  const extra = rec[EXTRA_KEY];
  if (typeof extra === 'object' && extra !== null && !Array.isArray(extra)) {
    const s = serializeExtra(extra as Record<string, unknown>, extraOrder);
    if (s !== undefined) parts.push(`${JSON.stringify(EXTRA_KEY)}:${s}`);
  }
  return `{${parts.join(',')}}`;
}

export function serializeRecords(entity: EntityDef, records: readonly Rec[], extraOrder: readonly string[] = []): string {
  if (records.length === 0) return '';
  let out = '';
  for (const r of records) out += serializeRecord(entity, r, extraOrder) + '\n';
  return out;
}

export class ParseError extends Error {
  constructor(
    message: string,
    readonly file: string,
    readonly line: number,
  ) {
    super(`${file} 第 ${line} 行：${message}`);
    this.name = 'ParseError';
  }
}

/** 读 JSON Lines。空行跳过；每行必须是一个 JSON 对象。 */
export function parseRecords(text: string, file = '(未命名)'): Rec[] {
  const out: Rec[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i]!;
    if (line.endsWith('\r')) line = line.slice(0, -1);
    if (line.trim() === '') continue;
    let v: unknown;
    try {
      v = JSON.parse(line);
    } catch (e) {
      throw new ParseError(`不是合法的 JSON（${(e as Error).message}）`, file, i + 1);
    }
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new ParseError('不是一个 JSON 对象', file, i + 1);
    out.push(v as Rec);
  }
  return out;
}

/** 写普通 JSON 文件（清单、元数据）：两格缩进，末尾换行。键序由调用方构造对象时决定。 */
export function stringifyJsonFile(value: unknown): string {
  return JSON.stringify(value, null, 2) + '\n';
}
