/** 测试用的公共函数。测试本身可以用 Node 的 fs；被测的核心库不行。 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { emptyDataset, loadSchema, type Dataset, type Rec, type Schema } from '../src/index.ts';
import type { TaxonomyIndex } from '../src/taxonomy.ts';

export const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

export function repoPath(p: string): string {
  return ROOT + p;
}

let cached: Schema | undefined;
export function realSchema(): Schema {
  cached ??= loadSchema(JSON.parse(readFileSync(repoPath('schema/fields.json'), 'utf8')), JSON.parse(readFileSync(repoPath('schema/vocab.json'), 'utf8')));
  return cached;
}

/** 一个很小的分类表：两个方向、一个旧编号、一个技能。 */
export function tinyTaxonomy(): TaxonomyIndex {
  return {
    directions: new Map([
      ['A01', { title: 'AI搜索与研究助手', line: 'industry' }],
      ['C10', { title: '供配电与储能设施', line: 'industry' }],
      ['ZA1', { title: '就业与收入分配', line: 'social' }],
    ]),
    legacy: new Map([['Z01', { to: ['ZA1'], rule: 'all' }]]),
    skills: new Map([['K01', { title: '应用数学' }]]),
  };
}

export function node(id: string, extra: Rec = {}): Rec {
  return {
    id,
    name: `节点${id}的名字`,
    criteria: `节点${id}的达成标准`,
    category: '能力',
    scope: '全球',
    status: '尚无迹象',
    year: 2035,
    direction: 'A01',
    group: '1 经济与分配',
    node_type: '门槛',
    direction_original: 'A01',
    ...extra,
  };
}

export function edge(id: string, from: string, to: string, extra: Rec = {}): Rec {
  return { id, from, relation: '促进', to, reason: `${from} 推动 ${to}`, group: '1 经济与分配', ...extra };
}

/**
 * 一个能通过全部规则、没有任何警告和提示的小图：
 *   N1（门槛，2026，已达成）→促进→ N2（里程碑，阶梯 N3 第 1 级，2035）→前提→ N3（门槛，2040，终点节点，属于终局 D1）
 */
export function cleanDataset(): Dataset {
  const ds = emptyDataset();
  ds.nodes = [
    node('N1', { name: '富国建成分享渠道', criteria: '多数高收入国家立法设立常设机制', year: 2026, status: '已达成' }),
    node('N2', { name: '机器人进入千家万户', criteria: '过半家庭拥有通用机器人', node_type: '里程碑', threshold: 'N3', step: 1 }),
    node('N3', { name: '全民基本收入立法通过', criteria: '首个主要经济体立法设立全民基本收入', year: 2040 }),
  ];
  ds.edges = [edge('E1', 'N1', 'N2', { basis_type: '无依据' }), edge('E2', 'N2', 'N3', { relation: '前提', basis_type: '按定义' })];
  ds.endings = [{ id: 'D1', name: '共同繁荣', family: 'D', nodes: ['N3'] }];
  return ds;
}
