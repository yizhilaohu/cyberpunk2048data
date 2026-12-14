/**
 * 测试用的小图：用真实的字段表和词表，加一份手写的小分类表和小图，经打包函数编成 IndexBundle。
 * 故意放进旧编号（Z01）、分类表里没有的编号（Q99）、副方向和技能、方向阶梯和门槛阶梯。
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FileMap } from '@cyberpunk2048data/graph-core';
import { buildBundle, versionFrom, type BundleOutput } from '../scripts/bundle.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

export const repoRoot = root;

export function readRepoJson(rel: string): unknown {
  return JSON.parse(readFileSync(join(root, rel), 'utf8'));
}

export const TAXONOMY = {
  version: 1,
  lines: [
    { id: 'industry', title: '产业线', level1: '产业主线', level2: '技术方向' },
    { id: 'society', title: '社会议题线', level1: '议题大类', level2: '社会议题' },
    { id: 'discipline', title: '学科线', level1: '一级学科', level2: '二级技能' },
  ],
  sectors: [
    { id: 'S1', title: '机器人', title_en: 'Robots', line: 'industry' },
    { id: 'S2', title: '模型', title_en: 'Models', line: 'industry' },
    { id: 'ZA', title: '经济与分配', title_en: '', line: 'society' },
  ],
  directions: [
    { id: 'D1', title: '本体', title_en: 'Bodies', sector: 'S1', line: 'industry' },
    { id: 'D2', title: '控制', title_en: 'Control', sector: 'S1', line: 'industry' },
    { id: 'D3', title: '世界模型', title_en: 'World models', sector: 'S2', line: 'industry' },
    { id: 'D4', title: '语音', title_en: 'Speech', sector: 'S2', line: 'industry' },
    { id: 'ZA1', title: '就业', title_en: '', sector: 'ZA', line: 'society', skills: ['K3'] },
  ],
  disciplines: [
    { id: 'DISC1', title: '人工智能' },
    { id: 'DISC2', title: '经济学' },
  ],
  skills: [
    { id: 'K1', title: '强化学习', discipline: 'DISC1' },
    { id: 'K2', title: '视觉', discipline: 'DISC1' },
    { id: 'K3', title: '劳动经济', discipline: 'DISC2' },
  ],
  legacy_map: [{ legacy: 'Z01', to: ['ZA1'], rule: 'all' }],
  provenance: { upstream: { repository: 'https://example.org/up', licence: 'CC BY-NC 4.0' } },
};

export const AFFINITY = {
  version: 1,
  directions: [
    {
      direction: 'D3',
      basis: 'timeline',
      events: 8,
      skills: [
        { skill: 'K1', count: 5, weight: 0.5 },
        { skill: 'K2', count: 1, weight: 0.1 },
      ],
    },
    { direction: 'D4', basis: 'timeline', events: 9, skills: [{ skill: 'K2', count: 2, weight: 0.19 }] },
    { direction: 'D2', basis: 'timeline', events: 6, skills: [{ skill: 'K2', count: 3, weight: 0.3 }] },
    { direction: 'ZA1', basis: 'taxonomy', events: null, skills: [{ skill: 'K3', count: null, weight: 1 }] },
  ],
};

export type N = Record<string, unknown>;

export function node(id: string, name: string, year: number, extra: N = {}): N {
  return {
    id,
    name,
    criteria: `${name}的达成标准`,
    category: '能力',
    scope: '全球',
    status: '尚无迹象',
    year,
    direction: 'D1',
    group: '1 经济与分配',
    node_type: '里程碑',
    origin: '原有',
    credibility: 'A',
    perspective: '7 社会形态的分叉：说明',
    constraints: '约束',
    impact: '影响',
    direction_original: 'D1',
    ...extra,
  };
}

export const NODES: N[] = [
  node('N1', '门槛甲', 2035, { node_type: '门槛', direction: 'D1', status_basis: '某报告' }),
  node('N2', '台阶一', 2027, { threshold: 'N1', step: 1, direction: 'D1', status_basis: '待补' }),
  node('N3', '台阶二', 2030, { threshold: 'N1', step: 2, direction: 'D2' }),
  node('N4', '挂接事件', 2031, { threshold: 'N1', node_type: '事件', direction: 'D4', event_type: '事故' }),
  node('N5', '世界模型可交互', 2033, { direction: 'D3', directions_secondary: ['D4'], node_type: '门槛' }),
  node('N6', '语音普及', 2029, { direction: 'D4', skills: ['K3'], perspective: '8 推到极致：说明' }),
  node('N7', '旧编号节点', 2040, { direction: 'Z01', group: '2 科学与技术', node_type: '门槛' }),
  node('N8', '未知编号节点', 2041, { direction: 'Q99', group: '2 科学与技术' }),
  node('N9', '方向阶梯零级', 2026, { threshold: 'D3', step: 0, direction: 'D3' }),
  node('N10', '方向阶梯一级', 2028, { threshold: 'D3', step: 1, direction: 'D3', perspective: '8 推到极致会怎样：说明' }),
  node('N11', '终点门槛', 2050, { node_type: '门槛', direction: 'D4', perspective: '8 推到极致会怎样：说明' }),
  node('N12', '孤立节点', 2045, { direction: 'D4' }),
];

export const EDGES: N[] = [
  { id: 'E1', from: 'N2', relation: '促进', to: 'N3', reason: '台阶一推动台阶二', group: '1 经济与分配' },
  { id: 'E2', from: 'N3', relation: '前提', to: 'N1', reason: '台阶二是门槛的前提', group: '1 经济与分配' },
  { id: 'E3', from: 'N1', relation: '促进', to: 'N11', reason: '门槛甲推动终点', group: '1 经济与分配' },
  { id: 'E4', from: 'N5', relation: '前提', to: 'N11', reason: '世界模型是终点的前提', group: '1 经济与分配' },
  { id: 'E5', from: 'N7', relation: '抑制', to: 'N11', reason: '旧编号节点抑制终点', group: '2 科学与技术' },
  { id: 'E6', from: 'N6', relation: '促进', to: 'N5', reason: '语音促进世界模型', group: '1 经济与分配' },
  { id: 'E7', from: 'N8', relation: '促进', to: 'N6', reason: '未知编号节点促进语音', group: '2 科学与技术' },
  { id: 'E8', from: 'N9', relation: '促进', to: 'N10', reason: '方向阶梯', group: '1 经济与分配' },
  { id: 'E9', from: 'N4', relation: '促进', to: 'N1', reason: '事件促进门槛', group: '1 经济与分配' },
];

export const ENDINGS: N[] = [{ id: 'D9', name: '测试终局', family: 'D', nodes: ['N11'] }];

function jsonl(records: N[]): string {
  return records.map((r) => JSON.stringify(r)).join('\n') + '\n';
}

export function fixtureFiles(nodes = NODES, edges = EDGES, endings = ENDINGS, tombstones: N[] = []): FileMap {
  const files: FileMap = new Map();
  if (tombstones.length) files.set('graph/tombstones.jsonl', jsonl(tombstones));
  files.set('graph/meta.json', JSON.stringify({ format: 'cyberpunk2048data/graph', version: 1 }));
  files.set('graph/nodes/01.jsonl', jsonl(nodes));
  files.set('graph/edges/01.jsonl', jsonl(edges));
  files.set('graph/endings.jsonl', jsonl(endings));
  return files;
}

export function fixtureBundle(over: Partial<{ nodes: N[]; edges: N[]; endings: N[]; tombstones: N[]; taxonomy: unknown; affinity: unknown }> = {}): BundleOutput {
  return buildBundle({
    files: fixtureFiles(over.nodes, over.edges, over.endings, over.tombstones),
    fieldsDoc: readRepoJson('schema/fields.json'),
    vocabDoc: readRepoJson('schema/vocab.json'),
    taxonomyDoc: over.taxonomy ?? TAXONOMY,
    affinityDoc: over.affinity ?? AFFINITY,
    version: versionFrom(undefined, undefined),
    shards: 4,
  });
}

/*
 * 路径用的小图：
 *   S ─促进→ BG（背景条件：E1、E2、E3 共用，已达成）
 *   S ─促进/前提→ A ─促进→ T1          （两步，A 编号最小，同样短时取它；S→A 有两条线，取前提）
 *   S ─前提→ B ─促进→ T1               （两步，B 年份 2050 晚于 T1 2045：年份颠倒）
 *   S ─促进→ C ─促进→ D ─促进→ T1      （三步，中间没有门槛）
 *   H ─抑制→ A                          （阻力节点）
 *   U                                    （没有线，走不到）
 * 终局：E1 = {BG, T1}，E2 = {BG, T2}，E3 = {BG}。T2 从 S 走不到。
 */
const th = (id: string, name: string, year: number, extra: N = {}) => node(id, name, year, { node_type: '门槛', ...extra });
const PATH_NODES: N[] = [
  th('N1', '起点', 2026, { direction: 'D1' }),
  th('N2', '甲', 2030, { direction: 'D2' }),
  th('N3', '乙', 2050, { direction: 'D2' }),
  node('N4', '丙', 2032, { direction: 'D3' }),
  node('N5', '丁', 2033, { direction: 'D3' }),
  th('N6', '终点一', 2045, { direction: 'D4' }),
  th('N7', '终点二', 2046),
  th('N8', '背景', 2055, { status: '已达成' }),
  node('N9', '阻力', 2040, { node_type: '事件' }),
  node('N10', '孤立', 2041),
];
let e = 0;
const edge = (from: string, relation: string, to: string): N => ({ id: `E${++e}`, from, relation, to, reason: `${from} ${relation} ${to}`, group: '1 经济与分配' });
const PATH_EDGES: N[] = [
  edge('N1', '促进', 'N8'),
  edge('N1', '促进', 'N2'),
  edge('N1', '前提', 'N2'),
  edge('N2', '促进', 'N6'),
  edge('N1', '前提', 'N3'),
  edge('N3', '促进', 'N6'),
  edge('N1', '促进', 'N4'),
  edge('N4', '促进', 'N5'),
  edge('N5', '促进', 'N6'),
  edge('N9', '抑制', 'N2'),
];
const PATH_ENDINGS: N[] = [
  { id: 'E1', name: '一', family: 'E', nodes: ['N8', 'N6'] },
  { id: 'E2', name: '二', family: 'E', nodes: ['N8', 'N7'] },
  { id: 'E3', name: '三', family: 'E', nodes: ['N8'] },
];

export const PATH_GRAPH = { nodes: PATH_NODES, edges: PATH_EDGES, endings: PATH_ENDINGS };
