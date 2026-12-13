/**
 * 相关度（不依赖 React）。三档互不重叠，按顺序归档：
 *
 * 1. 直接相关：节点的主方向或副方向在所选方向里，或节点的技能在所选技能里。
 * 2. 关联相关：还没归档的节点，主方向经「方向×技能关联表」与所选技能相连。
 *    关联表有噪声（每个方向的历史事件中位只有 8 条），只认够格的关联：
 *    - 统计出来的技能：共现次数 ≥ 2，且占该方向全部技能标签的比例 ≥ 20%；
 *    - 分类表规定的技能（社会议题的相关技能、并入 Z 类时给方向补的技能）不是统计结果，直接算数。
 * 3. 上下游相关：还没归档的节点，是前两档某个节点的一跳来路或去路（前提、促进、抑制和认不出的关系都算；
 *    互斥线没有方向，不是来路也不是去路，不算）。
 */
import type { Affinity, AffinitySkill } from './bundle.ts';
import { MUTEX_RELATION } from './vocab.ts';

export const AFFINITY_MIN_COUNT = 2;
export const AFFINITY_MIN_WEIGHT = 0.2;

/** 0 无关，1 直接相关，2 关联相关，3 上下游相关。 */
export type Tier = 0 | 1 | 2 | 3;

export const TIER_LABEL: Record<1 | 2 | 3, string> = { 1: '直接相关', 2: '关联相关', 3: '上下游相关' };
export const TIER_SHORT: Record<1 | 2 | 3, string> = { 1: '直接', 2: '关联', 3: '上下游' };

export interface SelectionSets {
  directions: ReadonlySet<string>;
  skills: ReadonlySet<string>;
}

/** 这条「方向—技能」关联够不够格。 */
export function affinityPasses(s: AffinitySkill): boolean {
  if (s.curated) return true;
  return s.count !== null && s.count >= AFFINITY_MIN_COUNT && s.weight !== null && s.weight >= AFFINITY_MIN_WEIGHT;
}

/** 方向 → 它够格的关联技能。 */
export function strongSkills(affinity: Affinity, direction: string): string[] {
  return (affinity[direction]?.skills ?? []).filter(affinityPasses).map((s) => s.skill);
}

/** 技能 → 经够格关联连到它的方向。 */
export function directionsOfSkill(affinity: Affinity, skill: string): string[] {
  const out: string[] = [];
  for (const [dir, entry] of Object.entries(affinity)) {
    if (entry.skills.some((s) => s.skill === skill && affinityPasses(s))) out.push(dir);
  }
  return out.sort();
}

/** 所选技能经够格关联带出的方向 → 带出它的那些所选技能。所选方向本身也会出现在这里（如果它也连着所选技能）。 */
export function linkedDirections(affinity: Affinity, skills: ReadonlySet<string>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (skills.size === 0) return out;
  for (const dir of Object.keys(affinity).sort()) {
    const hit = affinity[dir]!.skills.filter((s) => skills.has(s.skill) && affinityPasses(s)).map((s) => s.skill);
    if (hit.length) out.set(dir, hit);
  }
  return out;
}

export interface RelevanceGraph {
  direction: readonly string[];
  secondary: readonly (readonly string[])[];
  skills: readonly (readonly string[])[];
  edgeFrom: readonly number[];
  edgeTo: readonly number[];
  /** 连线的关系；不给时都当作有方向的线。 */
  edgeRel?: readonly string[];
}

/** 互斥：两个节点不能同时成立，没有方向，不是路。 */
export { MUTEX_RELATION };

export interface RelevanceResult {
  /** 按节点序号的档位。 */
  tier: Uint8Array;
  counts: { direct: number; linked: number; adjacent: number };
  /** 关联相关带出的方向（不含已选的方向）→ 带出它的技能、它带来的关联相关节点数。 */
  brought: { direction: string; skills: string[]; nodes: number }[];
}

export function isEmptySelection(sel: SelectionSets): boolean {
  return sel.directions.size === 0 && sel.skills.size === 0;
}

export function computeRelevance(g: RelevanceGraph, affinity: Affinity, sel: SelectionSets): RelevanceResult {
  const n = g.direction.length;
  const tier = new Uint8Array(n);
  const counts = { direct: 0, linked: 0, adjacent: 0 };
  if (isEmptySelection(sel)) return { tier, counts, brought: [] };

  for (let i = 0; i < n; i++) {
    if (
      sel.directions.has(g.direction[i]!) ||
      (g.secondary[i] ?? []).some((d) => sel.directions.has(d)) ||
      (g.skills[i] ?? []).some((k) => sel.skills.has(k))
    ) {
      tier[i] = 1;
      counts.direct++;
    }
  }

  const linked = linkedDirections(affinity, sel.skills);
  const perDir = new Map<string, number>();
  if (linked.size) {
    for (let i = 0; i < n; i++) {
      if (tier[i] !== 0) continue;
      const d = g.direction[i]!;
      if (linked.has(d)) {
        tier[i] = 2;
        counts.linked++;
        perDir.set(d, (perDir.get(d) ?? 0) + 1);
      }
    }
  }

  for (let k = 0; k < g.edgeFrom.length; k++) {
    if (g.edgeRel?.[k] === MUTEX_RELATION) continue;
    const a = g.edgeFrom[k]!;
    const b = g.edgeTo[k]!;
    const ta = tier[a]!;
    const tb = tier[b]!;
    if ((ta === 1 || ta === 2) && tb === 0) {
      tier[b] = 3;
      counts.adjacent++;
    } else if ((tb === 1 || tb === 2) && ta === 0) {
      tier[a] = 3;
      counts.adjacent++;
    }
  }

  const brought = [...linked.entries()]
    .filter(([d]) => !sel.directions.has(d))
    .map(([direction, skills]) => ({ direction, skills, nodes: perDir.get(direction) ?? 0 }));
  return { tier, counts, brought };
}

/** 开着的档位（1 直接、2 关联、3 上下游）。默认只开直接相关：关联是按历史年表推出来的，可能不准。 */
export type TierSet = ReadonlySet<number>;
export const DEFAULT_TIERS: TierSet = new Set([1]);

export function inTiers(tier: number, tiers: TierSet): boolean {
  return tier !== 0 && tiers.has(tier);
}

/** 本机存的写法「1,3」→ 档位集合；认不出或一个都没有时用默认。 */
export function parseTiers(raw: string | null | undefined): TierSet {
  const set = new Set((raw ?? '').split(',').map(Number).filter((t) => t === 1 || t === 2 || t === 3));
  return set.size ? set : DEFAULT_TIERS;
}

export function formatTiers(tiers: TierSet): string {
  return [...tiers].filter((t) => t === 1 || t === 2 || t === 3).sort().join(',');
}

/** 页面的范围：mine = 按「我的方向」页开着的档位收窄；all = 全图。 */
export type Scope = 'mine' | 'all';
