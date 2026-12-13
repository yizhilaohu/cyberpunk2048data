/**
 * 分类表（data/taxonomy/taxonomy.json）的索引。核心库只读它，不改它。
 */

export interface TaxonomyIndex {
  /** 全部方向：技术方向和社会议题。 */
  directions: ReadonlyMap<string, { title: string; line: string }>;
  /** 旧编号 Z01–Z12 → 去向。 */
  legacy: ReadonlyMap<string, { to: string[]; rule: string }>;
  skills: ReadonlyMap<string, { title: string }>;
}

function arr(x: unknown): Record<string, unknown>[] {
  return Array.isArray(x) ? (x.filter((v) => typeof v === 'object' && v !== null) as Record<string, unknown>[]) : [];
}

export function loadTaxonomy(doc: unknown): TaxonomyIndex {
  const t = (typeof doc === 'object' && doc !== null ? doc : {}) as Record<string, unknown>;
  const directions = new Map<string, { title: string; line: string }>();
  for (const d of arr(t.directions)) directions.set(String(d.id), { title: String(d.title ?? ''), line: String(d.line ?? '') });
  const legacy = new Map<string, { to: string[]; rule: string }>();
  for (const l of arr(t.legacy_map)) {
    legacy.set(String(l.legacy), { to: Array.isArray(l.to) ? l.to.map(String) : [], rule: String(l.rule ?? '') });
  }
  const skills = new Map<string, { title: string }>();
  for (const s of arr(t.skills)) skills.set(String(s.id), { title: String(s.title ?? '') });
  if (directions.size === 0) throw new Error('分类表里没有 directions');
  return { directions, legacy, skills };
}

export function emptyTaxonomy(): TaxonomyIndex {
  return { directions: new Map(), legacy: new Map(), skills: new Map() };
}
