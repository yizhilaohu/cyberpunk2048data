import { describe, expect, it } from 'vitest';
import { diffEntity, diffGraphs, diffLog, diffRecord, GraphIndex, isEmptyDiff, readDataset, renderDiff, summarizeDiff, validate, writeDataset, type GraphState } from '../src/index.ts';
import { cleanDataset, edge, node, realSchema } from './helpers.ts';

const schema = realSchema();
const E = schema.entities;

function state(): GraphState {
  const ds = cleanDataset();
  ds.tombstones = [
    { kind: '节点', id: 'N9', action: '合并', merged_into: 'N1' },
    { kind: '连线', id: 'E5', action: '删除' },
  ];
  return ds;
}

describe('diff', () => {
  it('同样的状态没有差异', () => {
    const d = diffGraphs(state(), state(), schema);
    expect(isEmptyDiff(d)).toBe(true);
    expect(renderDiff(d)).toBe('没有差异。');
  });

  it('按编号给出新增、删除、修改，修改按字段列出改前改后', () => {
    const a = state();
    const b = state();
    b.nodes[0]!.name = '新名字';
    b.nodes[0]!.year = 2027;
    delete b.nodes[0]!.status;
    b.nodes[1]!.skills = ['K01'];
    b.nodes.push(node('N4'));
    b.nodes = b.nodes.filter((n) => n.id !== 'N3');
    b.edges.push(edge('E3', 'N1', 'N4'));
    b.endings[0]!.name = '共同繁荣（改）';
    const d = diffGraphs(a, b, schema);
    expect(d.nodes.added.map((n) => n.id)).toEqual(['N4']);
    expect(d.nodes.removed.map((n) => n.id)).toEqual(['N3']);
    expect(d.nodes.modified).toEqual([
      {
        id: 'N1',
        changes: [
          { field: 'name', label: '名字', before: '富国建成分享渠道', after: '新名字' },
          { field: 'status', label: '现状', before: '已达成' },
          { field: 'year', label: '粗略年份', before: 2026, after: 2027 },
        ],
      },
      { id: 'N2', changes: [{ field: 'skills', label: '技能', after: ['K01'] }] },
    ]);
    expect(d.edges.added.map((e) => e.id)).toEqual(['E3']);
    expect(d.endings.modified).toEqual([{ id: 'D1', changes: [{ field: 'name', label: '名称', before: '共同繁荣', after: '共同繁荣（改）' }] }]);
    expect(summarizeDiff(d)).toEqual({
      nodes: { added: 1, removed: 1, modified: 2, duplicates: 0 },
      edges: { added: 1, removed: 0, modified: 0, duplicates: 0 },
      endings: { added: 0, removed: 0, modified: 1, duplicates: 0 },
      tombstones: { added: 0, removed: 0 },
    });
    const text = renderDiff(d);
    expect(text).toContain('节点：新增 1，删除 1，修改 2');
    expect(text).toContain('名字：富国建成分享渠道 → 新名字');
    expect(text).toContain('现状：已达成 → （空）');
  });

  it('记录在内存里的先后不影响结果', () => {
    const b = state();
    b.nodes.reverse();
    b.edges.reverse();
    expect(isEmptyDiff(diffGraphs(state(), b, schema))).toBe(true);
  });

  it('派生栏不比；空字符串、空数组和没有这个键算一样', () => {
    const before = node('N1');
    expect(diffRecord(E.node, before, { ...before, leads_to: '别的', note: '', skills: [] })).toEqual([]);
  });

  it('列表按先后比较', () => {
    const a = node('N1', { directions_secondary: ['A01', 'C10'] });
    const b = node('N1', { directions_secondary: ['C10', 'A01'] });
    expect(diffRecord(E.node, a, b).map((c) => c.field)).toEqual(['directions_secondary']);
  });

  it('Excel 里不认识的栏、字段表不认识的键也比', () => {
    const a = node('N1', { extra: { 备注: '甲' } });
    const b = node('N1', { extra: { 备注: '乙', 新栏: '丙' }, weight: 2 });
    expect(diffRecord(E.node, a, b)).toEqual([
      { field: 'weight', label: 'weight', after: 2 },
      { field: 'extra.备注', label: '备注', before: '甲', after: '乙' },
      { field: 'extra.新栏', label: '新栏', after: '丙' },
    ]);
  });

  it('墓碑记录按整条比较，重复的记录也按次数算', () => {
    const t1 = { kind: '连线', id: 'E5', action: '删除' };
    const t2 = { kind: '连线', id: 'E5', action: '删除', change_log: '第二次' };
    expect(diffLog(E.tombstone, [t1], [t1, t1, t2])).toEqual({ added: [t1, t2], removed: [] });
    expect(diffLog(E.tombstone, [t1, t2, t1], [t1])).toEqual({ added: [], removed: [t2, t1] });
  });

});

describe('编号重复：全库同一条规矩', () => {
  it('diff 不静默取其一：重复的编号不比较，单独列出', () => {
    const d = diffEntity(E.edge, [edge('E1', 'N1', 'N2'), edge('E2', 'N1', 'N3')], [edge('E1', 'N1', 'N2', { reason: '旧' }), edge('E1', 'N1', 'N2'), edge('E2', 'N1', 'N3', { reason: '改' })]);
    expect(d.duplicates).toEqual({ before: [], after: ['E1'] });
    expect(d.modified.map((m) => m.id)).toEqual(['E2']);
    expect(d.added).toEqual([]);
    expect(d.removed).toEqual([]);
  });
  it('有重复编号就不算“没有差异”，文本里写明', () => {
    const a = state();
    const b = state();
    b.nodes.push({ ...b.nodes[0]! });
    const d = diffGraphs(a, b, schema);
    expect(d.nodes.duplicates.after).toEqual(['N1']);
    expect(isEmptyDiff(d)).toBe(false);
    expect(summarizeDiff(d).nodes.duplicates).toBe(1);
    expect(renderDiff(d)).toContain('乙侧重复：N1');
  });
  it('索引取第一条，并列出重复的编号；连线的来路去路也只算第一条', () => {
    const g = state();
    g.nodes.push({ ...g.nodes[0]!, name: '第二条' });
    g.edges.push(edge('E1', 'N1', 'N3'));
    const index = new GraphIndex(g);
    expect(index.nodeName('N1')).toBe('富国建成分享渠道');
    expect(index.duplicateIds).toEqual({ node: ['N1'], edge: ['E1'], ending: [] });
    expect(index.outEdges('N1').map((e) => `${e.id}->${e.to}`)).toEqual(['E1->N2']);
  });
  it('校验报编号重复是错误；结构类规则不因重复而重复报', () => {
    const g = cleanDataset();
    g.nodes.push(node('N4'), node('N4'));
    const r = validate(g, schema);
    expect(r.issues.filter((i) => i.rule === 'id.duplicate').map((i) => i.id)).toEqual(['N4']);
    expect(r.issues.filter((i) => i.rule === 'graph.isolated').map((i) => i.id)).toEqual(['N4']);
    expect(r.ok).toBe(false);
  });
  it('存盘全留，不丢记录', () => {
    const g = cleanDataset();
    g.nodes.push({ ...g.nodes[0]!, name: '第二条' });
    const back = readDataset(writeDataset(g, schema), schema);
    expect(back.nodes.filter((n) => n.id === 'N1').map((n) => n.name)).toEqual(['富国建成分享渠道', '第二条']);
  });
});
