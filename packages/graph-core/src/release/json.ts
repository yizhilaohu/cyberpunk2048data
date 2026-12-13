/**
 * 发布包里用到的两种 JSON 写法。
 *
 * 1. 规范写法（算内容校验值用）：键按 Unicode 码位排序，不留空白，非 ASCII 字符原样（UTF-8）。
 *    与 Python 标准库的 json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":")) 逐字节相同，
 *    所以上游的导入脚本不用任何第三方库就能独立核对。为保证两边一致，只允许整数（不允许小数、NaN、Infinity），
 *    字符串里不许有不成对的代理字符。
 * 2. 文件写法（scenario-graph.json 用）：外层缩进两格，记录数组里一条记录一行，记录内的键按给定的先后。
 *    这样上游把快照提交进它的仓库后，版本之间的 diff 是一条记录一行。
 */

export class CanonicalJsonError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CanonicalJsonError';
  }
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

function str(s: string, where: string): string {
  if (LONE_SURROGATE.test(s)) throw new CanonicalJsonError(`${where}：字符串里有不成对的代理字符`);
  // JSON.stringify 与 Python json.dumps(ensure_ascii=False) 的转义规则相同：
  // " \ 和 \b \f \n \r \t 用短写法，其余 U+0000–U+001F 写成小写的 \u00xx，其它字符原样。
  return JSON.stringify(s);
}

function num(n: number, where: string): string {
  if (!Number.isSafeInteger(n)) throw new CanonicalJsonError(`${where}：只允许整数，遇到 ${n}`);
  return String(n);
}

/** 按 Unicode 码位比较（Python 的字符串比较就是这样；JS 默认按 UTF-16 码元，补充平面字符会排错）。 */
export function compareCodePoints(a: string, b: string): number {
  const x = Array.from(a);
  const y = Array.from(b);
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i++) {
    const d = x[i]!.codePointAt(0)! - y[i]!.codePointAt(0)!;
    if (d !== 0) return d;
  }
  return x.length - y.length;
}

/** 规范写法。undefined 的键省掉（与只含 JSON 值的对象一致）。 */
export function canonicalJson(value: unknown, where = '内容'): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      return num(value, where);
    case 'string':
      return str(value, where);
    case 'object': {
      if (Array.isArray(value)) return `[${value.map((v, i) => canonicalJson(v, `${where}[${i}]`)).join(',')}]`;
      const obj = value as Record<string, unknown>;
      const keys = Object.keys(obj)
        .filter((k) => obj[k] !== undefined)
        .sort(compareCodePoints);
      return `{${keys.map((k) => `${str(k, where)}:${canonicalJson(obj[k], `${where}.${k}`)}`).join(',')}}`;
    }
    default:
      throw new CanonicalJsonError(`${where}：不能写成 JSON 的值（${typeof value}）`);
  }
}

/** 按插入先后写一个对象或数组，紧凑、不排序（用于一行一条记录）。数字样的键也保持先后。 */
export function compactJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(compactJson).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${compactJson(obj[k])}`)
    .join(',')}}`;
}

/** 文件写法里的“有序对象”：用数组保存键值对，避免 JS 对象把数字样的键提到前面。 */
export type Ordered = { readonly __ordered: true; entries: [string, unknown][] };

export function ordered(entries: [string, unknown][]): Ordered {
  return { __ordered: true, entries };
}

/** 记录数组：每个元素单独一行，紧凑写出。 */
export type RecordList = { readonly __records: true; items: unknown[] };

export function records(items: unknown[]): RecordList {
  return { __records: true, items };
}

function isOrdered(v: unknown): v is Ordered {
  return typeof v === 'object' && v !== null && (v as { __ordered?: unknown }).__ordered === true;
}

function isRecords(v: unknown): v is RecordList {
  return typeof v === 'object' && v !== null && (v as { __records?: unknown }).__records === true;
}

/** 文件写法：Ordered 展开成缩进的对象，RecordList 一条一行，其它值紧凑写出。末尾带换行。 */
export function prettyJson(value: unknown): string {
  return write(value, '') + '\n';
}

function write(value: unknown, indent: string): string {
  const inner = indent + '  ';
  if (isOrdered(value)) {
    const items = value.entries.filter(([, v]) => v !== undefined);
    if (items.length === 0) return '{}';
    return `{\n${items.map(([k, v]) => `${inner}${JSON.stringify(k)}: ${write(v, inner)}`).join(',\n')}\n${indent}}`;
  }
  if (isRecords(value)) {
    if (value.items.length === 0) return '[]';
    return `[\n${value.items.map((v) => inner + compactJson(v)).join(',\n')}\n${indent}]`;
  }
  return compactJson(value);
}

/** 把文件写法里的标记结构还原成普通 JSON 值（算校验值、测试用）。 */
export function plain(value: unknown): unknown {
  if (isOrdered(value)) return Object.fromEntries(value.entries.filter(([, v]) => v !== undefined).map(([k, v]) => [k, plain(v)]));
  if (isRecords(value)) return value.items.map(plain);
  if (Array.isArray(value)) return value.map(plain);
  return value;
}
