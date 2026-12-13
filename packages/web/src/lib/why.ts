/**
 * 「为什么相关」（不依赖 React）。档位按 relevance.ts 的规则算；这里只解释已经归到的那一档：
 *
 * - 直接：节点自己的主方向、副方向或技能，就在所选里面（全部列出）。
 * - 关联：节点的主方向在「方向×技能关联表」里和所选的某个技能够格地连着；写出共现次数（来自打包时算好的关联表）。
 *   分类表规定的关联（社会议题的相关技能等）没有次数，写「分类表规定」。
 * - 上下游：它是前两档哪些节点的来路或去路（互斥线不算），列前两个，再写一共几个。
 *
 * 关联表的次数是打包时就有的；拼成哪句话取决于访客选了什么，所以在浏览器里现拼。
 */
import type { Affinity } from './bundle.ts';
import { affinityPasses, MUTEX_RELATION, type SelectionSets } from './relevance.ts';

export interface WhyGraph {
  direction: readonly string[];
  secondary: readonly (readonly string[])[];
  skills: readonly (readonly string[])[];
  edgeFrom: readonly number[];
  edgeTo: readonly number[];
  edgeRel: readonly string[];
  /** 节点 → 以它为终点的连线；节点 → 以它为起点的连线。 */
  inEdges: readonly (readonly number[])[];
  outEdges: readonly (readonly number[])[];
}

export type WhyHit = { kind: 'direction' | 'secondary' | 'skill'; id: string };
export type WhyLink = { skill: string; count: number | null; curated: boolean };
export type WhyVia = { node: number; side: 'in' | 'out'; relation: string };

export type Why =
  | { tier: 1; hits: WhyHit[] }
  | { tier: 2; direction: string; links: WhyLink[] }
  | { tier: 3; via: WhyVia[]; total: number }
  | null;

/** 列出上下游原因时最多举几个例子。 */
export const WHY_EXAMPLES = 2;

export function whyRelevant(g: WhyGraph, affinity: Affinity, sel: SelectionSets, tier: ArrayLike<number>, i: number): Why {
  const t = tier[i] ?? 0;
  if (t === 1) {
    const hits: WhyHit[] = [];
    if (sel.directions.has(g.direction[i]!)) hits.push({ kind: 'direction', id: g.direction[i]! });
    for (const d of g.secondary[i] ?? []) if (sel.directions.has(d) && d !== g.direction[i]) hits.push({ kind: 'secondary', id: d });
    for (const k of g.skills[i] ?? []) if (sel.skills.has(k)) hits.push({ kind: 'skill', id: k });
    return { tier: 1, hits };
  }
  if (t === 2) {
    const d = g.direction[i]!;
    const links = (affinity[d]?.skills ?? [])
      .filter((s) => sel.skills.has(s.skill) && affinityPasses(s))
      .map((s) => ({ skill: s.skill, count: s.count, curated: s.curated && s.count === null }))
      .sort((a, b) => (b.count ?? -1) - (a.count ?? -1));
    return { tier: 2, direction: d, links };
  }
  if (t === 3) {
    const via: WhyVia[] = [];
    const seen = new Set<number>();
    const consider = (k: number, other: number, side: 'in' | 'out') => {
      const r = g.edgeRel[k]!;
      if (r === MUTEX_RELATION || seen.has(other)) return;
      const ot = tier[other] ?? 0;
      if (ot !== 1 && ot !== 2) return;
      seen.add(other);
      via.push({ node: other, side, relation: r });
    };
    // side 'out'：线从相关节点指向它，它是那个节点的去路；side 'in'：它指向相关节点，它是那个节点的来路。
    for (const k of g.inEdges[i] ?? []) consider(k, g.edgeFrom[k]!, 'out');
    for (const k of g.outEdges[i] ?? []) consider(k, g.edgeTo[k]!, 'in');
    via.sort((a, b) => a.node - b.node);
    return { tier: 3, via: via.slice(0, WHY_EXAMPLES), total: via.length };
  }
  return null;
}

export interface WhyNames {
  direction(id: string): string;
  skill(id: string): string;
  node(i: number): string;
}

const KIND_TEXT: Record<WhyHit['kind'], string> = { direction: '主方向', secondary: '副方向', skill: '技能' };

/** 一句人话。 */
export function whyText(why: Why, names: WhyNames): string {
  if (!why) return '';
  if (why.tier === 1) {
    if (why.hits.length === 0) return '直接相关。';
    return `直接：${why.hits.map((h) => `它的${KIND_TEXT[h.kind]}「${h.kind === 'skill' ? names.skill(h.id) : names.direction(h.id)}」是你选的`).join('；')}。`;
  }
  if (why.tier === 2) {
    const parts = why.links.map((l) =>
      l.curated || l.count === null ? `按分类表的规定和你选的「${names.skill(l.skill)}」相关` : `在历史年表里和你选的「${names.skill(l.skill)}」一起出现过 ${l.count} 次`,
    );
    return `关联：它的主方向「${names.direction(why.direction)}」${parts.join('，又')}。它自己没带这个技能，这是推出来的，可能不准。`;
  }
  const ex = why.via.map((v) => `「${names.node(v.node)}」的${v.side === 'out' ? '去路' : '来路'}`).join('、');
  return `上下游：它是${ex}${why.total > why.via.length ? `等 ${why.total} 个相关节点的来路或去路` : ''}。`;
}
