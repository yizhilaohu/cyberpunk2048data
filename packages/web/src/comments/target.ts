/**
 * 评论对象和图的对应（不依赖 React）：对象叫什么、链接到哪里、主方向是什么、属于哪些终局。
 */
import type { History } from '../lib/history.ts';
import type { GraphModel } from '../lib/model.ts';
import { directionInfo } from '../lib/model.ts';
import { directionHref, endingHref, href, nodeHref } from '../router.ts';
import { segmentById, segmentDirections } from '../lib/segments.ts';
import type { CommentRow, Target, TargetKind } from './types.ts';

const edgeIndexCache = new WeakMap<GraphModel, Map<string, number>>();
function edgeIndex(m: GraphModel): Map<string, number> {
  let map = edgeIndexCache.get(m);
  if (!map) edgeIndexCache.set(m, (map = new Map(m.bundle.edges.id.map((id, k) => [id, k]))));
  return map;
}

export const KIND_LABEL: Record<TargetKind, string> = { node: '节点', edge: '连线', ending: '终局', direction: '方向', group: '一组节点', segment: '一段' };

/** 一段的网址：#/segment/T:N013（段编号里只有字母、数字和冒号，不用转义）。 */
export const segmentHref = (id: string) => `#/segment/${id}`;

const nodeName = (m: GraphModel, id: string, h?: History | null) => {
  const i = m.indexOf.get(id);
  if (i !== undefined) return m.bundle.nodes.name[i] || id;
  const t = h?.tomb('node', id);
  return t ? `${t.name || id}（${goneText(m, h!, 'node', id)}）` : `${id}（数据里已没有）`;
};

/** 不在数据里的对象去了哪里：「N123 已并入 N456《名称》」「N123 已删除（原因）」；没有记录时为空串。 */
export function goneText(m: GraphModel, h: History | null | undefined, kind: string, id: string): string {
  const st = h?.stateOf(kind, id);
  if (!st || st.state === 'alive' || st.state === 'unknown') return '';
  if (st.state === 'merged') {
    const fin = h!.finalTarget(st.into) ?? st.into;
    const i = m.indexOf.get(fin);
    return `${id} 已并入 ${fin}${i === undefined ? '' : `《${m.bundle.nodes.name[i]}》`}`;
  }
  return `${id} 已删除（${st.tomb.why || '没有记下原因'}）`;
}

/** 导出用的「对象现状」：在 / 已删除 / 已并入 Nxxx / 不在数据里。 */
export function targetStateText(m: GraphModel, h: History | null | undefined, t: Target): string {
  const id = t.ids[0] ?? '';
  if (t.kind === 'node' || t.kind === 'edge' || t.kind === 'ending') {
    const st = h?.stateOf(t.kind, id) ?? { state: (t.kind === 'node' ? m.indexOf.has(id) : t.kind === 'edge' ? edgeIndex(m).has(id) : m.endingIndex.has(id)) ? 'alive' : 'unknown' };
    if (st.state === 'alive') return '在';
    if (st.state === 'merged') return `已并入 ${h!.finalTarget(st.into) ?? st.into}`;
    if (st.state === 'deleted') return '已删除';
    return '不在数据里';
  }
  if (t.kind === 'group') {
    const gone = t.ids.filter((x) => !m.indexOf.has(x)).length;
    return gone ? `有 ${gone} 个节点不在了` : '在';
  }
  if (t.kind === 'segment') return segmentById(m, id) ? '在' : '不在数据里';
  return directionInfo(m, id).known ? '在' : '不在数据里';
}

/** 对象的名字。给了对象现状时，不在数据里的对象写明去了哪里。 */
export function targetLabel(m: GraphModel, t: Target, h?: History | null): string {
  const id = t.ids[0] ?? '';
  switch (t.kind) {
    case 'node':
      return nodeName(m, id, h);
    case 'edge': {
      const k = edgeIndex(m).get(id);
      if (k === undefined) {
        const tb = h?.tomb('edge', id);
        return tb ? `${tb.name}（${goneText(m, h, 'edge', id)}）` : `${id}（数据里已没有）`;
      }
      const e = m.bundle.edges;
      return `${m.bundle.nodes.name[e.from[k]!]} → ${m.bundle.nodes.name[e.to[k]!]}（${e.relation[k]}）`;
    }
    case 'ending': {
      const di = m.endingIndex.get(id);
      if (di !== undefined) return `${id} ${m.bundle.endings[di]!.name}`;
      return h?.tomb('ending', id) ? `${id}（${goneText(m, h, 'ending', id)}）` : `${id}（数据里已没有）`;
    }
    case 'direction':
      return directionInfo(m, id).title;
    case 'group':
      return `${t.ids.length} 个节点：${t.ids.slice(0, 3).map((x) => nodeName(m, x, h)).join('、')}${t.ids.length > 3 ? '等' : ''}`;
    case 'segment': {
      const seg = segmentById(m, id);
      return seg ? `${seg.title}（${seg.kindLabel}）` : `${id}（数据里已没有这一段）`;
    }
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
    case 'segment':
      return segmentHref(id);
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
  else if (t.kind === 'segment') {
    const seg = segmentById(m, t.ids[0] ?? '');
    out = seg ? segmentDirections(m, seg) : [];
  }
  return [...new Set(out.filter(Boolean))].slice(0, 50);
}

/** 对象涉及的节点（筛选「组」「终局」时用）。 */
export function targetNodes(m: GraphModel, t: Target): number[] {
  if (t.kind === 'node' || t.kind === 'group') return t.ids.map((id) => m.indexOf.get(id)).filter((i): i is number => i !== undefined);
  if (t.kind === 'edge') {
    const k = edgeIndex(m).get(t.ids[0] ?? '');
    return k === undefined ? [] : [m.bundle.edges.from[k]!, m.bundle.edges.to[k]!];
  }
  if (t.kind === 'segment') return segmentById(m, t.ids[0] ?? '')?.nodes ?? [];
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

/** 「node:N001」这样的对象写法 → 对象（认不出返回 null）。 */
export { parseTargetKey as parseKey } from './types.ts';
