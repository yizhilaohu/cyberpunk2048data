/**
 * 发布包测试用的小样例。integrations/upstream/fixtures/sample/ 就是用它组出来的包，
 * 给导入脚本的 Python 测试用；release.test.ts 核对提交的样例包与现组的逐字节相同，
 * 不同时用 UPDATE_FIXTURES=1 pnpm test 重新生成。
 */
import type { Dataset } from '../src/index.ts';
import type { ReleaseInput } from '../src/index.ts';
import { cleanDataset, edge, node, realSchema, repoPath } from './helpers.ts';

export const FIXTURE_DIR = repoPath('integrations/upstream/fixtures/sample');

export const FIXTURE_INFO = {
  version: 'v0.0.1-sample',
  commit: '0123456789abcdef0123456789abcdef01234567',
  commitDate: '2026-01-02T03:04:05+08:00',
  repository: 'https://example.org/cyberpunk2048data',
  license: {
    spdx: 'CC-BY-NC-4.0',
    url: 'https://creativecommons.org/licenses/by-nc/4.0/',
    copyright: 'Copyright (c) 2026 样例团队',
  },
} as const;

/** 样例包所依据的上游提交；导入脚本的测试拿它比对“本地提交”。 */
export const FIXTURE_UPSTREAM_COMMIT = '1111111111111111111111111111111111111111';

/** 一个很小的分类表，结构与 data/taxonomy/taxonomy.json 相同：上游的条目 source 为 upstream，其余是平台扩展。 */
export function fixtureTaxonomy(): unknown {
  return {
    version: 'sample',
    lines: [
      { id: 'industry', title: '产业线' },
      { id: 'society', title: '社会议题线' },
    ],
    sectors: [
      { id: 'SECTORA', title: 'AI应用与行业交付', line: 'industry', source: 'upstream' },
      { id: 'ZA', title: '经济与分配', line: 'society', source: 'platform' },
    ],
    directions: [
      { id: 'A01', title: 'AI搜索与研究助手', sector: 'SECTORA', line: 'industry', source: 'upstream' },
      { id: 'C10', title: '供配电与储能设施', sector: 'SECTORA', line: 'industry', source: 'upstream' },
      { id: 'ZA1', title: '就业与收入分配', sector: 'ZA', line: 'society', source: 'platform', legacy: ['Z01'] },
    ],
    disciplines: [
      { id: 'DISC01', title: '数学', source: 'upstream' },
      { id: 'DISCX1', title: '地球科学', source: 'platform' },
    ],
    skills: [
      { id: 'K01', title: '应用数学', discipline: 'DISC01', source: 'upstream' },
      { id: 'KX01', title: '气候科学与地球系统', discipline: 'DISCX1', source: 'platform' },
    ],
    legacy_map: [{ legacy: 'Z01', rule: 'all', to: ['ZA1'] }],
    legacy_map_note: '旧的 Z 类方向编号并入社会议题线',
    provenance: {
      upstream: { repository: 'https://example.org/upstream', file: 'data/timeline/history.json', read_on: '2026-01-01' },
      timeline: { commit: FIXTURE_UPSTREAM_COMMIT },
    },
  };
}

export function fixtureTimelineSource(): unknown {
  return {
    repository: 'https://example.org/upstream',
    commit: FIXTURE_UPSTREAM_COMMIT,
    file: 'data/timeline/history.json',
    as_of: '2026-01-01',
    events: 3,
    licence: 'CC BY-NC 4.0',
    copyright: 'Copyright (c) 2026 样例上游作者',
    changes: '字段名译成英文，事件原文不变',
  };
}

/** cleanDataset 的三个节点，加上方向、技能、要加引号的 CSV 格子、一条互斥线、一条墓碑记录和一栏平台不认识的 extra。 */
export function fixtureDataset(): Dataset {
  const ds = cleanDataset();
  const [n1, n2, n3] = ds.nodes;
  Object.assign(n1!, { skills: ['K01', 'KX01'], directions_secondary: ['ZA1'], note: '含逗号, "引号"\n和换行' });
  Object.assign(n2!, { direction: 'C10', direction_original: 'C10' });
  Object.assign(n3!, { direction: 'ZA1', direction_original: 'Z01', extra: { 团队备注: '平台不认识的栏' } });
  ds.layout.extraColumns.node = [{ name: '团队备注', after: '注意' }];
  ds.nodes.push(node('N4', { name: '不在任何终局里的节点', year: 2045 }));
  // 互斥线：没有方向，起点取编号小的一端；不算路，所以 N2 的“通向”里没有 N4。
  ds.edges.push(edge('E3', 'N2', 'N4', { relation: '互斥', purpose: '分岔', reason: '两者争同一批资源，不能都在 2055 年前达成' }));
  ds.tombstones = [{ kind: '节点', id: 'N9', content: '被并掉的节点', action: '合并', merged_into: 'N3', change_log: '查重合并', source: '主表' }];
  return ds;
}

export function fixtureInput(): ReleaseInput {
  return {
    dataset: fixtureDataset(),
    schema: realSchema(),
    taxonomy: fixtureTaxonomy(),
    timelineSource: fixtureTimelineSource(),
    info: { ...FIXTURE_INFO, license: { ...FIXTURE_INFO.license } },
  };
}
