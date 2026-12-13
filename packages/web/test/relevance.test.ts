import { describe, expect, it } from 'vitest';
import {
  affinityPasses,
  computeRelevance,
  directionsOfSkill,
  DEFAULT_TIERS,
  formatTiers,
  inTiers,
  parseTiers,
  linkedDirections,
  strongSkills,
  type RelevanceGraph,
} from '../src/lib/relevance.ts';
import { fixtureBundle } from './fixtures.ts';

const { index } = fixtureBundle();

function graph(): RelevanceGraph {
  return {
    direction: index.nodes.direction,
    secondary: index.nodes.secondary,
    skills: index.nodes.skills,
    edgeFrom: index.edges.from,
    edgeTo: index.edges.to,
  };
}

function idsWithTier(tier: Uint8Array, t: number): string[] {
  return index.nodes.id.filter((_, i) => tier[i] === t);
}

const sel = (directions: string[], skills: string[] = []) => ({ directions: new Set(directions), skills: new Set(skills) });

describe('关联门槛', () => {
  it('共现次数不少于 2、占比不少于 20% 才算；分类表规定的直接算', () => {
    expect(affinityPasses({ skill: 'K', count: 1, weight: 0.9, curated: false })).toBe(false);
    expect(affinityPasses({ skill: 'K', count: 2, weight: 0.19, curated: false })).toBe(false);
    expect(affinityPasses({ skill: 'K', count: 2, weight: 0.2, curated: false })).toBe(true);
    expect(affinityPasses({ skill: 'K', count: null, weight: null, curated: true })).toBe(true);
    expect(affinityPasses({ skill: 'K', count: null, weight: 0.5, curated: false })).toBe(false);
  });

  it('按门槛列出方向的关联技能和技能的关联方向', () => {
    expect(strongSkills(index.affinity, 'D3')).toEqual(['K1']);
    expect(strongSkills(index.affinity, 'D4')).toEqual([]);
    expect(directionsOfSkill(index.affinity, 'K2')).toEqual(['D2']);
    expect(directionsOfSkill(index.affinity, 'K3')).toEqual(['ZA1']);
    expect(linkedDirections(index.affinity, new Set(['K1', 'K2']))).toEqual(
      new Map([
        ['D2', ['K2']],
        ['D3', ['K1']],
      ]),
    );
  });
});

describe('三档相关度', () => {
  it('没有选择时全部无关', () => {
    const r = computeRelevance(graph(), index.affinity, sel([]));
    expect(r.counts).toEqual({ direct: 0, linked: 0, adjacent: 0 });
    expect([...r.tier].every((t) => t === 0)).toBe(true);
  });

  it('直接相关：主方向、副方向或技能命中', () => {
    const r = computeRelevance(graph(), index.affinity, sel(['D4']));
    // N4、N6、N11、N12 主方向是 D4；N5 的副方向是 D4。
    expect(idsWithTier(r.tier, 1)).toEqual(['N4', 'N5', 'N6', 'N11', 'N12']);
    const bySkill = computeRelevance(graph(), index.affinity, sel([], ['K3']));
    expect(idsWithTier(bySkill.tier, 1)).toEqual(['N6']);
  });

  it('关联相关：主方向经够格的关联连到所选技能，已直接相关的不重复算', () => {
    const r = computeRelevance(graph(), index.affinity, sel(['D4'], ['K1']));
    // D3 经 K1 带出：N9、N10 主方向是 D3；N5 主方向也是 D3，但已因副方向直接相关。
    expect(idsWithTier(r.tier, 1)).toContain('N5');
    expect(idsWithTier(r.tier, 2)).toEqual(['N9', 'N10']);
    expect(r.brought).toEqual([{ direction: 'D3', skills: ['K1'], nodes: 2 }]);
  });

  it('共现只有一次或占比不够的关联不带出方向', () => {
    const r = computeRelevance(graph(), index.affinity, sel([], ['K2']));
    // K2 在 D3 只共现 1 次、在 D4 占比 19%，都不够格；只有 D2 带出。
    expect(r.brought.map((b) => b.direction)).toEqual(['D2']);
    expect(idsWithTier(r.tier, 2)).toEqual(['N3']);
  });

  it('上下游相关：前两档的一跳来路和去路，不分关系，档位互不重叠', () => {
    const r = computeRelevance(graph(), index.affinity, sel(['D3']));
    expect(idsWithTier(r.tier, 1)).toEqual(['N5', 'N9', 'N10']);
    // N5 的来路 N6、去路 N11；N9、N10 之间的线两端都已归档。
    expect(idsWithTier(r.tier, 3)).toEqual(['N6', 'N11']);
    expect(r.counts).toEqual({ direct: 3, linked: 0, adjacent: 2 });
    const total = r.counts.direct + r.counts.linked + r.counts.adjacent;
    expect([...r.tier].filter((t) => t !== 0).length).toBe(total);
  });

  it('旧编号和分类表里没有的编号不崩，也不会被当成别的方向', () => {
    const r = computeRelevance(graph(), index.affinity, sel(['ZA1', 'Q99']));
    // 只有主方向恰好等于所选编号才算：N8 的主方向是 Q99。
    expect(idsWithTier(r.tier, 1)).toEqual(['N8']);
    expect(idsWithTier(r.tier, 3)).toEqual(['N6']);
  });

  it('三档开关：默认只开直接相关；开着的档位才算「与我相关」，无关的永远不算', () => {
    expect([...DEFAULT_TIERS]).toEqual([1]);
    expect([0, 1, 2, 3].map((t) => inTiers(t, DEFAULT_TIERS))).toEqual([false, true, false, false]);
    expect([0, 1, 2, 3].map((t) => inTiers(t, new Set([1, 2])))).toEqual([false, true, true, false]);
    expect([0, 1, 2, 3].map((t) => inTiers(t, new Set([1, 2, 3])))).toEqual([false, true, true, true]);
  });

  it('档位存成「1,3」这样的字串；坏值和空值回到默认', () => {
    expect(formatTiers(new Set([3, 1]))).toBe('1,3');
    expect([...parseTiers('1,3')]).toEqual([1, 3]);
    expect([...parseTiers('2,9,x')]).toEqual([2]);
    expect([...parseTiers('')]).toEqual([1]);
    expect([...parseTiers(null)]).toEqual([1]);
  });
});
