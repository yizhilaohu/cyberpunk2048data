/**
 * 疑似重复的节点对：两字片段（字符二元组）集合的 Jaccard 相似度超过阈值。
 *
 * 4,649 个节点两两比较要算一千多万对，所以用“前缀过滤”（AllPairs 算法）：
 * 把每个集合里的片段按全局出现次数从少到多排好，Jaccard ≥ t 的两个集合，
 * 各自前 |s| − ⌈t·|s|⌉ + 1 个片段里必有一个相同。只对共享前缀片段的对子算精确值。
 */
import { compareIds } from '../ids.ts';

function bigrams(s: string): string[] {
  const set = new Set<string>();
  const chars = Array.from(s);
  for (let i = 0; i + 1 < chars.length; i++) set.add(chars[i]! + chars[i + 1]!);
  return [...set];
}

export interface SimilarPair {
  a: number;
  b: number;
  similarity: number;
}

/** 返回 Jaccard ≥ threshold 的下标对（a < b）。 */
export function similarPairs(texts: readonly string[], threshold: number): SimilarPair[] {
  const sets = texts.map(bigrams);
  const freq = new Map<string, number>();
  for (const s of sets) for (const g of s) freq.set(g, (freq.get(g) ?? 0) + 1);
  // 片段编号：出现越少编号越小，编号相同时按字符串定序，保证结果确定。
  const order = [...freq.keys()].sort((x, y) => freq.get(x)! - freq.get(y)! || (x < y ? -1 : x > y ? 1 : 0));
  const rank = new Map(order.map((g, i) => [g, i]));
  const ranked = sets.map((s) => Int32Array.from(s.map((g) => rank.get(g)!)).sort());
  // 按集合大小从小到大处理，索引里只放已处理的（更小或等大的）集合。
  const ids = ranked.map((_, i) => i).sort((x, y) => ranked[x]!.length - ranked[y]!.length || x - y);
  const index = new Map<number, number[]>();
  const out: SimilarPair[] = [];
  const overlapSeen = new Map<number, boolean>();
  for (const x of ids) {
    const sx = ranked[x]!;
    const n = sx.length;
    if (n === 0) continue;
    const prefix = n - Math.ceil(threshold * n) + 1;
    overlapSeen.clear();
    for (let p = 0; p < prefix && p < n; p++) {
      const g = sx[p]!;
      const posting = index.get(g);
      if (posting) {
        for (const y of posting) {
          if (overlapSeen.has(y)) continue;
          overlapSeen.set(y, true);
          const sy = ranked[y]!;
          if (sy.length < threshold * n) continue;
          // 两个有序数组求交集大小。
          let i = 0;
          let j = 0;
          let inter = 0;
          while (i < n && j < sy.length) {
            if (sx[i]! === sy[j]!) {
              inter++;
              i++;
              j++;
            } else if (sx[i]! < sy[j]!) i++;
            else j++;
          }
          const sim = inter / (n + sy.length - inter);
          if (sim >= threshold) out.push(x < y ? { a: x, b: y, similarity: sim } : { a: y, b: x, similarity: sim });
        }
      }
    }
    for (let p = 0; p < prefix && p < n; p++) {
      const g = sx[p]!;
      const posting = index.get(g);
      if (posting) posting.push(x);
      else index.set(g, [x]);
    }
  }
  return out;
}

export interface DuplicateCandidate {
  a: string;
  b: string;
  name: number;
  criteria: number;
}

export interface DuplicateInput {
  ids: readonly string[];
  names: readonly string[];
  criteria: readonly string[];
  /** 这一对要不要排除（同一阶梯、已经相连）。 */
  exclude: (a: string, b: string) => boolean;
  nameThreshold: number;
  criteriaThreshold: number;
}

export function duplicateCandidates(input: DuplicateInput): DuplicateCandidate[] {
  const byPair = new Map<string, DuplicateCandidate>();
  const key = (a: number, b: number) => `${a}\u0000${b}`;
  for (const p of similarPairs(input.names, input.nameThreshold)) {
    byPair.set(key(p.a, p.b), { a: input.ids[p.a]!, b: input.ids[p.b]!, name: p.similarity, criteria: 0 });
  }
  for (const p of similarPairs(input.criteria, input.criteriaThreshold)) {
    const k = key(p.a, p.b);
    const c = byPair.get(k);
    if (c) c.criteria = p.similarity;
    else byPair.set(k, { a: input.ids[p.a]!, b: input.ids[p.b]!, name: 0, criteria: p.similarity });
  }
  return [...byPair.values()]
    .map((c) => (compareIds(c.a, c.b) <= 0 ? c : { ...c, a: c.b, b: c.a }))
    .filter((c) => !input.exclude(c.a, c.b))
    .sort((x, y) => compareIds(x.a, y.a) || compareIds(x.b, y.b));
}
