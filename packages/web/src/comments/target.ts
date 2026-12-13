/**
 * 评论对象和图的对应（不依赖 React）：对象叫什么、链接到哪里、主方向是什么、属于哪些终局。
 */
import type { GraphModel } from '../lib/model.ts';
import { directionInfo } from '../lib/model.ts';
import { directionHref, endingHref, href, nodeHref } from '../router.ts';
import type { CommentRow, Target, TargetKind } from './types.ts';

const edgeIndexCache = new WeakMap<GraphModel, Map<string, number>>();
function edgeIndex(m: GraphModel): Map<string, number> {
  let map = edgeIndexCache.get(m);
  if (!map) edgeIndexCache.set(m, (map = new Map(m.bundle.edges.id.map((id, k) => [id, k]))));
  return map;
}

export const KIND_LABEL: Record<TargetKind, string> = { node: '节点', edge: '连线', ending: '终局', direction: '方向', group: '一组节点' };

const nodeName = (m: GraphModel, id: string) => {
  const i = m.indexOf.get(id);
  return i === undefined ? `${id}（数据里已没有）` : m.bundle.nodes.name[i] || id;
};

/** 对象的名字。 */
export function targetLabel(m: GraphModel, t: Target): string {
  const id = t.ids[0] ?? '';
  switch (t.kind) {
    case 'node':
      return nodeName(m, id);
    case 'edge': {
      const k = edgeIndex(m).get(id);
      if (k === undefined) return `${id}（数据里已没有）`;
      const e = m.bundle.edges;
      return `${m.bundle.nodes.name[e.from[k]!]} → ${m.bundle.nodes.name[e.to[k]!]}（${e.relation[k]}）`;
    }
    case 'ending': {
      const di = m.endingIndex.get(id);
      return di === undefined ? `${id}（数据里已没有）` : `${id} ${m.bundle.endings[di]!.name}`;
    }
    case 'direction':
      return directionInfo(m, id).title;
    case 'group':
      return `${t.ids.length} 个节点：${t.ids.slice(0, 3).map((x) => nodeName(m, x)).join('、')}${t.ids.length > 3 ? '等' : ''}`;
  }
}

export function targetHref(t: Target): string {
  const id = t.ids[0] ?? '';
  switch (t.kind) {
    case 'node':
      return nodeHref(id);
    case 'edge':
      return href('comments', { edge: id });
    case 'ending':
      return endingHref(id);
    case 'direction':
      return directionHref(id);
    case 'group':
      return href('basket', { ids: t.ids.join(',') });
  }
}

/** 对象的主方向（节点的主方向；连线取两端；方向就是它自己；终局没有）。 */
export function targetDirections(m: GraphModel, t: Target): string[] {
  const dirOf = (id: string) => {
    const i = m.indexOf.get(id);
    return i === undefined ? [] : [m.bundle.nodes.direction[i]!];
  };
  let out: string[] = [];
  if (t.kind === 'node' || t.kind === 'group') out = t.ids.flatMap(dirOf);
  else if (t.kind === 'edge') {
    const k = edgeIndex(m).get(t.ids[0] ?? '');
    if (k !== undefined) out = [m.bundle.nodes.id[m.bundle.edges.from[k]!]!, m.bundle.nodes.id[m.bundle.edges.to[k]!]!].flatMap(dirOf);
  } else if (t.kind === 'direction') out = [...t.ids];
  return [...new Set(out.filter(Boolean))].slice(0, 50);
}

/** 对象涉及的节点（筛选「组」「终局」时用）。 */
export function targetNodes(m: GraphModel, t: Target): number[] {
  if (t.kind === 'node' || t.kind === 'group') return t.ids.map((id) => m.indexOf.get(id)).filter((i): i is number => i !== undefined);
  if (t.kind === 'edge') {
    const k = edgeIndex(m).get(t.ids[0] ?? '');
    return k === undefined ? [] : [m.bundle.edges.from[k]!, m.bundle.edges.to[k]!];
  }
  return [];
}

/** 评论是否和某个终局有关：评论的就是这个终局，或者对象里有这个终局的终点节点。 */
export function rowTouchesEnding(m: GraphModel, r: CommentRow, endingId: string): boolean {
  if (r.targetKind === 'ending') return r.targetIds[0] === endingId;
  const di = m.endingIndex.get(endingId);
  if (di === undefined) return false;
  return targetNodes(m, { kind: r.targetKind, ids: r.targetIds }).some((i) => (m.endingsOf[i] ?? []).includes(di));
}

/** 评论是否和某个组（节点的「所属组」）有关。 */
export function rowTouchesGroup(m: GraphModel, r: CommentRow, group: string): boolean {
  return targetNodes(m, { kind: r.targetKind, ids: r.targetIds }).some((i) => m.bundle.nodes.group[i] === group);
}

export const rowTarget = (r: CommentRow): Target => ({ kind: r.targetKind, ids: r.targetIds });
