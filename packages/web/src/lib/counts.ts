/**
 * 选择器和分类浏览里每一项旁边的节点数（不依赖 React）。
 * - 方向：以它为主方向或副方向的节点数（勾它会得到的直接相关数）。
 * - 技能：节点上直接标了它的节点数；另给「经关联」数：主方向经够格关联连到它的节点数。
 * - 父项：下面任一叶子命中的节点数（去重）。
 */
import type { IndexBundle } from './bundle.ts';
import { affinityPasses } from './relevance.ts';
import type { Tree } from './selection.ts';

export interface ItemCount {
  direct: number;
  /** 只有技能和学科有：经关联表带出的节点数（不含已直接命中的）。 */
  linked?: number;
}

export function itemCounts(bundle: IndexBundle, trees: readonly Tree[]): Map<string, ItemCount> {
  const out = new Map<string, ItemCount>();
  const nodes = bundle.nodes;
  const n = nodes.id.length;

  // 叶子：方向。
  for (const [id, c] of Object.entries(bundle.stats.directionCounts)) out.set(id, { direct: c.primary + c.secondary });

  // 技能 → 够格关联的方向；方向 → 以它为主方向的节点。
  const dirsOfSkill = new Map<string, Set<string>>();
  for (const [dir, entry] of Object.entries(bundle.affinity)) {
    for (const s of entry.skills) {
      if (!affinityPasses(s)) continue;
      let set = dirsOfSkill.get(s.skill);
      if (!set) dirsOfSkill.set(s.skill, (set = new Set()));
      set.add(dir);
    }
  }

  for (const tree of trees) {
    for (const g of tree.groups) {
      const leafIds = new Set(g.leaves.map((l) => l.id));
      if (tree.kind === 'direction') {
        let c = 0;
        for (let i = 0; i < n; i++) {
          if (leafIds.has(nodes.direction[i]!) || (nodes.secondary[i] ?? []).some((d) => leafIds.has(d))) c++;
        }
        out.set(g.id, { direct: c });
        for (const l of g.leaves) if (!out.has(l.id)) out.set(l.id, { direct: 0 });
      } else {
        // 学科：叶子是技能。
        const linkedDirs = new Set<string>();
        for (const k of leafIds) for (const d of dirsOfSkill.get(k) ?? []) linkedDirs.add(d);
        let direct = 0;
        let linked = 0;
        const perSkill = new Map<string, { direct: number; linked: number }>();
        for (const k of leafIds) perSkill.set(k, { direct: 0, linked: 0 });
        for (let i = 0; i < n; i++) {
          const sk = nodes.skills[i] ?? [];
          const hit = sk.some((k) => leafIds.has(k));
          if (hit) direct++;
          else if (linkedDirs.has(nodes.direction[i]!)) linked++;
          for (const k of leafIds) {
            const c = perSkill.get(k)!;
            if (sk.includes(k)) c.direct++;
            else if (dirsOfSkill.get(k)?.has(nodes.direction[i]!)) c.linked++;
          }
        }
        out.set(g.id, { direct, linked });
        for (const [k, c] of perSkill) out.set(k, c);
      }
    }
  }
  return out;
}

/** 「12 个节点」「经关联 180」这样的短文字。 */
export function countText(c: ItemCount | undefined): string {
  if (!c) return '0';
  if (c.linked === undefined) return String(c.direct);
  if (c.direct === 0) return c.linked ? `关联 ${c.linked}` : '0';
  return c.linked ? `${c.direct} · 关联 ${c.linked}` : String(c.direct);
}
