/** OOXML 里用到的 XML 转义与反转义。 */

const ENTITY = /&(?:#(\d+)|#x([0-9a-fA-F]+)|(amp|lt|gt|quot|apos));/g;
const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** 码位超出 Unicode 范围（如 &#x110000;）的字符引用原样保留，不抛错。 */
export function decodeEntities(s: string): string {
  if (s.indexOf('&') < 0) return s;
  return s.replace(ENTITY, (m, dec: string | undefined, hex: string | undefined, name: string | undefined) => {
    if (dec !== undefined || hex !== undefined) {
      const cp = dec !== undefined ? Number(dec) : parseInt(hex!, 16);
      return Number.isSafeInteger(cp) && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    }
    return NAMED[name!]!;
  });
}

/**
 * Excel 用 _xHHHH_ 表示 XML 里放不下的字符（例如控制字符），_x005F_ 表示下划线本身。
 * 一次替换从左往右扫，_x005F_ 吃掉的下划线不会再参与后面的匹配，正好符合规范。
 */
const OOXML_ESCAPE = /_x([0-9A-Fa-f]{4})_/g;

export function decodeOoxmlEscapes(s: string): string {
  if (s.indexOf('_x') < 0) return s;
  return s.replace(OOXML_ESCAPE, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

/** 单元格文字：XML 实体 → 字符，再处理 _xHHHH_。 */
export function decodeText(raw: string): string {
  return decodeOoxmlEscapes(decodeEntities(raw));
}

// 要写成 _xHHHH_ 的字符：XML 1.0 不允许的字符，加上回车。
// 回车虽然合法，但 XML 解析器会把字面的 CRLF、CR 规范成 LF，Excel、WPS、openpyxl 读到的就不是我们写的了；
// Excel 自己也把回车写成 _x000D_。制表和换行原样写。
const ESCAPED_CHARS = /[\u0000-\u0008\u000B\u000C\u000D\u000E-\u001F\uFFFE\uFFFF]/g;
// 用前瞻而不是把整段吃掉：相邻的两段（如 _x005F_x0041_）共用中间的下划线，每个开头的下划线都要保护。
const LITERAL_ESCAPE_LIKE = /_(?=x[0-9A-Fa-f]{4}_)/g;

/** 写单元格文字：先把字面上像 _xHHHH_ 的串保护起来，再把非法字符和回车写成 _xHHHH_，最后做 XML 转义。 */
export function encodeText(s: string): string {
  let t = s;
  if (t.indexOf('_x') >= 0) t = t.replace(LITERAL_ESCAPE_LIKE, '_x005F_');
  t = t.replace(ESCAPED_CHARS, (c) => `_x${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}_`);
  return escapeXml(t);
}

export function escapeXml(s: string): string {
  return s.replace(/[&<>]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;'));
}

export function escapeAttr(s: string): string {
  return s.replace(/[&<>"]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&quot;'));
}

const ATTR = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/** 解析一个标签里的属性。键保留命名空间前缀（如 r:id）。 */
export function parseAttrs(tag: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const a of tag.matchAll(ATTR)) m.set(a[1]!, decodeEntities(a[2] ?? a[3] ?? ''));
  return m;
}

/** 取属性：先精确匹配，再按“任意前缀:本地名”匹配（例如 r:id、ns0:id）。 */
export function attr(attrs: Map<string, string>, local: string, prefixed = false): string | undefined {
  if (!prefixed) return attrs.get(local);
  for (const [k, v] of attrs) if (k.endsWith(`:${local}`)) return v;
  return undefined;
}

/** 列号（从 0 开始）→ 列字母：0 → A，26 → AA。 */
export function columnLetters(index: number): string {
  let n = index + 1;
  let s = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** 单元格引用 "AB12" → [列号从 0 开始, 行号从 1 开始]。 */
export function parseCellRef(ref: string): [number, number] | undefined {
  const m = /^\$?([A-Za-z]+)\$?(\d+)$/.exec(ref);
  if (!m) return undefined;
  let col = 0;
  for (const ch of m[1]!.toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64);
  return [col - 1, Number(m[2])];
}
