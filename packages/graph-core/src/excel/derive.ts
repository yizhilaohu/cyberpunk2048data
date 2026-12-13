/**
 * 派生栏的计算规则。字段表里 derive 写的名字对应这里的函数。
 *
 * 写法按团队原表反推，并已用数据验证（新节点的“通向”与连线表逐字一致）：
 * - 终局写成“编号 名称”，如“D1 共同繁荣”。
 * - 通向的终局：本节点所在的终局按编号排序，用“、”连接。
 * - 通向：先写本节点所在的终局，再按连线编号写去路“N002 名字”；
 *   关系是抑制或前提时前面加关系，如“抑制 N338 名字”；促进不加。各项用“；”连接。
 * - 起点名字、终点名字：连线两端节点的名字。
 */
import type { GraphIndex } from '../graph.ts';
import { getId, getStr, type Rec } from '../model.ts';

export type Derivation = (rec: Rec, index: GraphIndex) => string | null;

export function endingLabel(ending: Rec): string {
  const id = getId(ending);
  const name = getStr(ending, 'name');
  return name === undefined ? id : `${id} ${name}`;
}

function nodeLabel(nodeId: string, index: GraphIndex): string {
  const name = index.nodeName(nodeId);
  return name === undefined ? nodeId : `${nodeId} ${name}`;
}

export const DEFAULT_RELATION = '促进';

const nodeEndings: Derivation = (node, index) => {
  const labels = index.endingsOf(getId(node)).map(endingLabel);
  return labels.length === 0 ? null : labels.join('、');
};

const nodeLeadsTo: Derivation = (node, index) => {
  const id = getId(node);
  const parts = index.endingsOf(id).map(endingLabel);
  for (const e of index.outEdges(id)) {
    const rel = getStr(e, 'relation');
    const to = getStr(e, 'to') ?? '';
    const prefix = rel === undefined || rel === DEFAULT_RELATION ? '' : `${rel} `;
    parts.push(prefix + nodeLabel(to, index));
  }
  return parts.length === 0 ? null : parts.join('；');
};

const edgeFromName: Derivation = (edge, index) => index.nodeName(getStr(edge, 'from') ?? '') ?? null;
const edgeToName: Derivation = (edge, index) => index.nodeName(getStr(edge, 'to') ?? '') ?? null;

export const DERIVATIONS: Record<string, Derivation> = {
  node_leads_to: nodeLeadsTo,
  node_endings: nodeEndings,
  edge_from_name: edgeFromName,
  edge_to_name: edgeToName,
};
