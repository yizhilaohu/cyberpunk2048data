/**
 * 对象现状（不依赖 React）：每个节点、连线、终局现在的内容指纹，已经不在数据里的对象去了哪里。
 * 数据来自 history.json（格式见 bundle.ts），有评论的地方才取；取不到时一切当作「不知道」，不标任何东西。
 */
import { FP_LEN, type HistoryBundle, type TombstoneRec } from './bundle.ts';
import type { GraphModel } from './model.ts';

export type ObjectKind = 'node' | 'edge' | 'ending';

/** 对象现在怎样：还在、已删除、已并入别的节点；不知道（没有墓碑记录，或现状还没取到）。 */
export type ObjectState = { state: 'alive' } | { state: 'deleted'; tomb: TombstoneRec } | { state: 'merged'; tomb: TombstoneRec; into: string } | { state: 'unknown' };

export interface History {
  /** 对象现在的内容指纹；不在数据里时为空串。 */
  fp(kind: string, id: string): string;
  tomb(kind: string, id: string): TombstoneRec | undefined;
  stateOf(kind: string, id: string): ObjectState;
  /** 并入了这个节点的节点（连环并入的也算），按编号排。 */
  mergedInto(nodeId: string): string[];
  /** 顺着并入一直找到现在还在的节点（找不到就是 undefined）。 */
  finalTarget(nodeId: string): string | undefined;
}

const cache = new WeakMap<GraphModel, Map<HistoryBundle, History>>();

export function makeHistory(m: GraphModel, h: HistoryBundle | null): History {
  if (h) {
    const hit = cache.get(m)?.get(h);
    if (hit) return hit;
  }
  const edgeIdx = new Map(m.bundle.edges.id.map((id, k) => [id, k]));
  const tombs = new Map<string, TombstoneRec>();
  const mergedTo = new Map<string, string[]>();
  for (const t of h?.tombstones ?? []) {
    tombs.set(`${t.kind}:${t.id}`, t);
    if (t.kind === 'node' && t.action === '合并' && t.to) {
      let list = mergedTo.get(t.to);
      if (!list) mergedTo.set(t.to, (list = []));
      list.push(t.id);
    }
  }
  // 指纹和 index.json 对不上（数据刚更新、浏览器拿着旧文件）时不用指纹，免得标错。
  const fpOk = !!h && h.hash === m.bundle.hash;
  const slice = (s: string, i: number | undefined) => (fpOk && i !== undefined && s.length >= (i + 1) * FP_LEN ? s.slice(i * FP_LEN, (i + 1) * FP_LEN) : '');
  const alive = (kind: string, id: string) =>
    kind === 'node' ? m.indexOf.has(id) : kind === 'edge' ? edgeIdx.has(id) : kind === 'ending' ? m.endingIndex.has(id) : true;
  const out: History = {
    fp(kind, id) {
      if (!h) return '';
      if (kind === 'node') return slice(h.fp.node, m.indexOf.get(id));
      if (kind === 'edge') return slice(h.fp.edge, edgeIdx.get(id));
      if (kind === 'ending') return slice(h.fp.ending, m.endingIndex.get(id));
      return '';
    },
    tomb: (kind, id) => tombs.get(`${kind}:${id}`),
    stateOf(kind, id) {
      if (alive(kind, id)) return { state: 'alive' };
      const t = tombs.get(`${kind}:${id}`);
      if (!t) return { state: 'unknown' };
      return t.action === '合并' && t.to ? { state: 'merged', tomb: t, into: t.to } : { state: 'deleted', tomb: t };
    },
    mergedInto(nodeId) {
      const seen = new Set<string>();
      const walk = (id: string) => {
        for (const x of mergedTo.get(id) ?? []) {
          if (seen.has(x) || x === nodeId) continue;
          seen.add(x);
          walk(x);
        }
      };
      walk(nodeId);
      return [...seen].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    },
    finalTarget(nodeId) {
      let id = nodeId;
      for (let k = 0; k < 20; k++) {
        if (m.indexOf.has(id)) return id;
        const t = tombs.get(`node:${id}`);
        if (!t || t.action !== '合并' || !t.to) return undefined;
        id = t.to;
      }
      return undefined;
    },
  };
  if (h) {
    let per = cache.get(m);
    if (!per) cache.set(m, (per = new Map()));
    per.set(h, out);
  }
  return out;
}
