/**
 * 文献建议（不依赖 React）：一条类型为「补充文献」的评论，另带一栏结构化内容。
 * 规则和数据库（supabase/migrations/20261215…）里的 app_private.reference_ok 一致；真正的把关在数据库里，这里先给提示。
 * 评论正文按固定格式由这里生成，不认识结构化栏的旧网页也能读懂。
 * 文献建议一律是「待核实」的候选：管理员把评论状态改成「已采纳」以后才显示「已核实采纳」。
 */

export const REFERENCE_KINDS = ['设想出处', '证据'] as const;
export type ReferenceKind = (typeof REFERENCE_KINDS)[number];

export interface Reference {
  /** 设想出处：这个设想最早从哪里来；证据：支持它的研究、数据、报道。 */
  kind: ReferenceKind;
  title: string;
  authors?: string;
  year?: number;
  /** 出处：期刊、会议、机构、书。 */
  venue?: string;
  /** 只当文字显示，网页上不做成链接。 */
  url?: string;
  doi?: string;
  /** 它支持的是对象里的哪句话。 */
  claim: string;
  note?: string;
}

/** 各栏的上限（和数据库一致）。加起来按固定格式生成的正文也不超过 2000 字。 */
export const REFERENCE_LIMITS = {
  title: 300,
  claim: 300,
  authors: 200,
  venue: 200,
  url: 500,
  doi: 100,
  note: 300,
  yearMin: 1500,
  yearMax: 2100,
} as const;

const FIELDS = ['kind', 'title', 'authors', 'year', 'venue', 'url', 'doi', 'claim', 'note'] as const;
const URL_RE = /^https?:\/\/\S+$/i;
const DOI_RE = /^10\.[0-9]{4,9}\/\S+$/i;

/** DOI 常被写成网址或带「doi:」前缀：去掉这些，只留 10.xxxx/… 的部分。 */
export function normalizeDoi(doi: string): string {
  return doi
    .trim()
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .trim();
}

/** 整理：去掉首尾空白，空的可选栏去掉，DOI 去掉网址前缀。 */
export function cleanReference(r: Reference): Reference {
  const out: Reference = { kind: r.kind, title: (r.title ?? '').trim(), claim: (r.claim ?? '').trim() };
  const opt = (v: string | undefined) => (v ?? '').trim();
  if (opt(r.authors)) out.authors = opt(r.authors);
  if (r.year !== undefined && r.year !== null) out.year = r.year;
  if (opt(r.venue)) out.venue = opt(r.venue);
  if (opt(r.url)) out.url = opt(r.url);
  if (opt(r.doi)) out.doi = normalizeDoi(r.doi!);
  if (opt(r.note)) out.note = opt(r.note);
  return out;
}

/** 检查一条文献建议（先整理过）。返回错误说明，没问题返回 null。 */
export function checkReference(r: Reference): string | null {
  if (!(REFERENCE_KINDS as readonly string[]).includes(r.kind)) return '种类只能是「设想出处」或「证据」。';
  const L = REFERENCE_LIMITS;
  if (!r.title.trim()) return '标题不能为空。';
  if (r.title.length > L.title) return `标题最多 ${L.title} 个字。`;
  if (!r.claim.trim()) return '要写明它支持的是对象里的哪句话。';
  if (r.claim.length > L.claim) return `「支持的说法」最多 ${L.claim} 个字。`;
  if ((r.authors ?? '').length > L.authors) return `作者最多 ${L.authors} 个字。`;
  if ((r.venue ?? '').length > L.venue) return `出处最多 ${L.venue} 个字。`;
  if ((r.url ?? '').length > L.url) return `网址最多 ${L.url} 个字。`;
  if ((r.doi ?? '').length > L.doi) return `DOI 最多 ${L.doi} 个字。`;
  if ((r.note ?? '').length > L.note) return `补充说明最多 ${L.note} 个字。`;
  if (r.year !== undefined && (!Number.isInteger(r.year) || r.year < L.yearMin || r.year > L.yearMax)) return `年份要是 ${L.yearMin}–${L.yearMax} 之间的整数。`;
  if (r.url && !URL_RE.test(r.url)) return '网址只能以 http:// 或 https:// 开头，中间不能有空格。';
  if (r.doi && !DOI_RE.test(r.doi)) return 'DOI 的样子不对（应该是 10.xxxx/… 这样）。';
  if (!r.url?.trim() && !r.doi?.trim() && !r.venue?.trim()) return '网址、DOI、出处至少要有一样。';
  return null;
}

/** 从数据库读出来的结构化栏 → 文献建议；样子不对时返回 null（数据库保证过，这里只是防万一）。 */
export function asReference(x: unknown): Reference | null {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return null;
  const o = x as Record<string, unknown>;
  if (!(REFERENCE_KINDS as readonly unknown[]).includes(o.kind) || typeof o.title !== 'string' || typeof o.claim !== 'string') return null;
  const out: Reference = { kind: o.kind as ReferenceKind, title: o.title, claim: o.claim };
  for (const k of FIELDS) {
    if (k === 'kind' || k === 'title' || k === 'claim') continue;
    const v = o[k];
    if (k === 'year') {
      if (typeof v === 'number') out.year = v;
    } else if (typeof v === 'string' && v) out[k] = v;
  }
  return out;
}

/** 按固定格式生成评论正文：第一行写明是文献建议和种类，下面一栏一行，没有的栏不写。 */
export function referenceBody(r: Reference): string {
  const lines = [`文献建议（${r.kind}）`, `标题：${r.title}`];
  if (r.authors) lines.push(`作者：${r.authors}`);
  if (r.year !== undefined) lines.push(`年份：${r.year}`);
  if (r.venue) lines.push(`出处：${r.venue}`);
  if (r.url) lines.push(`网址：${r.url}`);
  if (r.doi) lines.push(`DOI：${r.doi}`);
  lines.push(`支持的说法：${r.claim}`);
  if (r.note) lines.push(`补充说明：${r.note}`);
  return lines.join('\n');
}

/** 网页上的标记：管理员采纳以后才算核实过。 */
export function referenceState(status: string): '已核实采纳' | '待核实' {
  return status === '已采纳' ? '已核实采纳' : '待核实';
}
