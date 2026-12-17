import { describe, expect, it } from 'vitest';
import {
  applyDraft,
  coerceFieldValue,
  commitTitle,
  diffGraphs,
  findField,
  isEmptyDiff,
  nextIdNumber,
  parseOps,
  reverseOps,
  validate,
  writeDataset,
  type DraftOp,
  type FieldDef,
} from '../src/index.ts';
import { cleanDataset, edge, node, realSchema, tinyTaxonomy } from './helpers.ts';

const schema = realSchema();
const E = schema.entities;

/** cleanDataset 加一个可以并掉的 N4（和 N3 连着），再加一条墓碑占掉 N7、E9 两个号。 */
function base() {
  const ds = cleanDataset();
  ds.nodes.push(node('N4', { name: '全民基本收入试点', criteria: '十个以上国家开展试点', node_type: '里程碑', threshold: 'N3', step: 2, year: 2038 }));
  ds.edges.push(edge('E3', 'N1', 'N4', { basis_type: '无依据' }), edge('E4', 'N4', 'N3', { relation: '前提', basis_type: '按定义' }));
  ds.endings[0]!.nodes = ['N3', 'N4'];
  ds.tombstones = [
    { kind: '节点', id: 'N7', content: '旧的', action: '删除', change_log: '早就删了' },
    { kind: '连线', id: 'E9', content: 'N1 促进 N7', action: '删除', change_log: '端点删除' },
  ];
  return ds;
}

describe('草稿：重放', () => {
  it('新编号接着现有和墓碑里最大的号往下发', () => {
    expect(nextIdNumber(base(), 'node')).toBe(8);
    expect(nextIdNumber(base(), 'edge')).toBe(10);
  });

  it('改字段、新加节点和连线（临时编号换成正式编号）；底图不动', () => {
    const b = base();
    const before = JSON.stringify(b);
    const ops: DraftOp[] = [
      { op: 'set', kind: 'node', id: 'N1', fields: { name: { before: '富国建成分享渠道', after: '富国普遍建成分享渠道' }, note: { before: null, after: '新加的注意' } } },
      { op: 'add', kind: 'node', id: '+N1', record: node('+N1', { name: '新节点', threshold: 'N3', node_type: '里程碑', step: 3 }) },
      { op: 'add', kind: 'edge', id: '+E1', record: edge('+E1', '+N1', 'N3', { relation: '前提' }) },
    ];
    const r = applyDraft(b, ops, schema);
    expect(JSON.stringify(b)).toBe(before);
    expect(r.conflicts).toEqual([]);
    expect(r.ids).toEqual({ '+N1': 'N8', '+E1': 'E10' });
    const n1 = r.ds.nodes.find((n) => n.id === 'N1')!;
    expect(n1.name).toBe('富国普遍建成分享渠道');
    expect(n1.note).toBe('新加的注意');
    expect(r.ds.nodes.find((n) => n.id === 'N8')!.name).toBe('新节点');
    expect(r.ds.edges.find((e) => e.id === 'E10')).toMatchObject({ from: 'N8', to: 'N3', relation: '前提' });
    // 按编号排好（N8 排在 N4 后面）
    expect(r.ds.nodes.map((n) => n.id)).toEqual(['N1', 'N2', 'N3', 'N4', 'N8']);
  });

  it('同一个字段两边都改了：记冲突、那一步不做；对面已经改成一样的值不算冲突', () => {
    const b = base();
    b.nodes[0]!.name = 'main 上别人改的名字';
    b.nodes[0]!.year = 2030;
    const ops: DraftOp[] = [
      { op: 'set', kind: 'node', id: 'N1', fields: { name: { before: '富国建成分享渠道', after: '草稿的名字' }, year: { before: 2026, after: 2030 }, scope: { before: '全球', after: '欧洲' } } },
    ];
    const r = applyDraft(b, ops, schema);
    expect(r.conflicts).toHaveLength(1);
    expect(r.conflicts[0]!.message).toContain('「名字」两边都改了');
    expect(r.conflicts[0]!.message).toContain('main 上别人改的名字');
    const n1 = r.ds.nodes.find((n) => n.id === 'N1')!;
    expect(n1.name).toBe('main 上别人改的名字');
    expect(n1.scope).toBe('欧洲');
  });

  it('删节点：连着的线一并删，各记一条墓碑；终局的终点列表去掉它', () => {
    const r = applyDraft(base(), [{ op: 'delete', kind: 'node', id: 'N4', reason: '和 N3 重复' }], schema, { source: '测试' });
    expect(r.conflicts).toEqual([]);
    expect(r.ds.nodes.map((n) => n.id)).toEqual(['N1', 'N2', 'N3']);
    expect(r.ds.edges.map((e) => e.id)).toEqual(['E1', 'E2']);
    expect(r.ds.endings[0]!.nodes).toEqual(['N3']);
    expect(r.ds.tombstones.slice(2)).toEqual([
      { kind: '节点', id: 'N4', content: '全民基本收入试点', action: '删除', change_log: '和 N3 重复', source: '测试' },
      { kind: '连线', id: 'E3', content: 'N1 促进 N4', action: '删除', change_log: '端点删除（N4）', source: '测试' },
      { kind: '连线', id: 'E4', content: 'N4 前提 N3', action: '删除', change_log: '端点删除（N4）', source: '测试' },
    ]);
    expect(r.effects.map((e) => e.message)).toEqual(['连着 N4 的 2 条线一并删了', '终局 D1 的终点节点里去掉了 N4']);
  });

  it('合并：线改连到目标，成了自环的删掉、重复的并掉；终局和所属门槛换成目标；记「合并」墓碑；校验通过', () => {
    const b = base();
    // N2 → N4 和已有的 N2 → N3（E2，前提）重复；N4 → N3 合并后成了自环
    b.edges.push(edge('E5', 'N2', 'N4', { relation: '前提', basis_type: '按定义' }));
    b.nodes.push(node('N5', { name: '一个挂在 N4 下面的', node_type: '里程碑', threshold: 'N4', step: 5, year: 2039 }));
    const r = applyDraft(b, [{ op: 'merge', kind: 'node', id: 'N4', into: 'N3', reason: '同一道门槛' }], schema);
    expect(r.conflicts).toEqual([]);
    expect(r.ds.nodes.map((n) => n.id)).toEqual(['N1', 'N2', 'N3', 'N5']);
    expect(r.ds.edges.find((e) => e.id === 'E3')).toMatchObject({ from: 'N1', to: 'N3' });
    expect(r.ds.edges.some((e) => e.id === 'E4' || e.id === 'E5')).toBe(false);
    expect(r.ds.nodes.find((n) => n.id === 'N5')!.threshold).toBe('N3');
    expect(r.ds.endings[0]!.nodes).toEqual(['N3']);
    const added = r.ds.tombstones.slice(2);
    expect(added[0]).toEqual({ kind: '节点', id: 'N4', content: '全民基本收入试点', action: '合并', merged_into: 'N3', change_log: '同一道门槛', source: '网站草稿' });
    expect(added.find((t) => t.id === 'E4')).toMatchObject({ action: '删除' });
    expect(added.find((t) => t.id === 'E5')).toMatchObject({ action: '合并', merged_into: 'E2' });
    const v = validate(r.ds, schema, { taxonomy: tinyTaxonomy(), duplicates: false });
    expect(v.issues.filter((i) => i.level === 'error')).toEqual([]);
  });

  it('互斥线合并后保持小编号在前', () => {
    const b = base();
    b.nodes.push(node('N6', { year: 2041 }));
    b.edges.push(edge('E6', 'N4', 'N6', { relation: '互斥' }));
    const r = applyDraft(b, [{ op: 'merge', kind: 'node', id: 'N6', into: 'N1', reason: '' }], schema);
    expect(r.ds.edges.find((e) => e.id === 'E6')).toMatchObject({ from: 'N1', to: 'N4', relation: '互斥' });
  });

  it('改、删一个已经不在的记录，并进不在的节点：都记冲突', () => {
    const r = applyDraft(
      base(),
      [
        { op: 'set', kind: 'node', id: 'N99', fields: { name: { before: 'a', after: 'b' } } },
        { op: 'delete', kind: 'edge', id: 'E99', reason: '' },
        { op: 'merge', kind: 'node', id: 'N4', into: 'N99', reason: '' },
        { op: 'merge', kind: 'node', id: 'N4', into: 'N4', reason: '' },
      ],
      schema,
    );
    expect(r.conflicts.map((c) => c.index)).toEqual([0, 1, 2, 3]);
  });

  it('写出来的文件是确定的：同样的草稿重放两次逐字节相同', () => {
    const ops: DraftOp[] = [
      { op: 'add', kind: 'node', id: '+N1', record: node('+N1', { group: '3 能源' }) },
      { op: 'merge', kind: 'node', id: 'N4', into: 'N3', reason: 'x' },
    ];
    const a = writeDataset(applyDraft(base(), ops, schema).ds, schema, { parts: ['graph'] });
    const b = writeDataset(applyDraft(base(), ops, schema).ds, schema, { parts: ['graph'] });
    expect([...a]).toEqual([...b]);
    expect(a.get('graph/nodes/03.jsonl')).toContain('"id":"N8"');
  });
});

describe('草稿：撤销一个版本', () => {
  it('反向操作把图恢复成那个版本之前的样子（墓碑只追加）', () => {
    const before = base();
    const v = applyDraft(
      before,
      [
        { op: 'set', kind: 'node', id: 'N1', fields: { name: { before: '富国建成分享渠道', after: '改过的' }, note: { before: null, after: '加的' } } },
        { op: 'add', kind: 'node', id: '+N1', record: node('+N1') },
        { op: 'add', kind: 'edge', id: '+E1', record: edge('+E1', '+N1', 'N3') },
        { op: 'merge', kind: 'node', id: 'N4', into: 'N3', reason: '同一道门槛' },
      ],
      schema,
    ).ds;
    const diff = diffGraphs(before, v, schema);
    const ops = reverseOps(diff, '撤销版本 abc1234');
    const back = applyDraft(v, ops, schema);
    expect(back.conflicts).toEqual([]);
    const d2 = diffGraphs(before, back.ds, schema);
    expect(d2.nodes).toMatchObject({ added: [], removed: [], modified: [] });
    expect(d2.edges).toMatchObject({ added: [], removed: [], modified: [] });
    expect(d2.endings).toMatchObject({ added: [], removed: [], modified: [] });
    // 版本里记的墓碑都还在，撤销时删掉的 N8、E10 另记了墓碑
    expect(d2.tombstones.removed).toEqual([]);
    expect(d2.tombstones.added.map((t) => t.id)).toEqual(expect.arrayContaining(['N4', 'N8', 'E10']));
    expect(isEmptyDiff(d2)).toBe(false);
  });
});

describe('草稿：字段', () => {
  it('按显示名或字段键找；编号、派生的、存在别处的不能改；找不到列出能改的', () => {
    expect((findField(E.node, '达成标准') as FieldDef).key).toBe('criteria');
    expect((findField(E.node, 'criteria') as FieldDef).key).toBe('criteria');
    expect(findField(E.node, '编号')).toMatchObject({ error: expect.stringContaining('编号不能改') });
    expect(findField(E.node, '通向')).toMatchObject({ error: expect.stringContaining('算出来的') });
    expect(findField(E.node, '通向的终局')).toMatchObject({ error: expect.stringContaining('终局') });
    const miss = findField(E.node, '颜色') as { error: string };
    expect(miss.error).toContain('没有「颜色」');
    expect(miss.error).toContain('达成标准');
  });

  it('按类型转值：整数、词表、列表；必填不能清空', () => {
    const f = (k: string) => E.node.byKey.get(k)!;
    expect(coerceFieldValue(f('year'), '2031', schema)).toEqual({ value: 2031 });
    expect(coerceFieldValue(f('year'), '二〇三一', schema)).toMatchObject({ error: expect.stringContaining('整数') });
    expect(coerceFieldValue(f('status'), '已起步', schema)).toEqual({ value: '已起步' });
    expect(coerceFieldValue(f('status'), '快了', schema)).toMatchObject({ error: expect.stringContaining('已达成') });
    expect(coerceFieldValue(f('skills'), 'K01、K02', schema)).toEqual({ value: ['K01', 'K02'] });
    expect(coerceFieldValue(f('name'), '', schema)).toMatchObject({ error: expect.stringContaining('必填') });
    expect(coerceFieldValue(f('note'), null, schema)).toEqual({ value: null });
    expect(coerceFieldValue(E.edge.byKey.get('relation')!, '促进', schema)).toEqual({ value: '促进' });
  });

  it('提交说明是英文的', () => {
    const r = applyDraft(
      base(),
      [
        { op: 'set', kind: 'node', id: 'N1', fields: { note: { before: null, after: 'x' } } },
        { op: 'set', kind: 'node', id: 'N2', fields: { note: { before: null, after: 'x' } } },
        { op: 'add', kind: 'node', id: '+N1', record: node('+N1') },
        { op: 'delete', kind: 'edge', id: 'E3', reason: '' },
      ],
      schema,
    );
    expect(commitTitle(diffGraphs(base(), r.ds, schema))).toBe('Update graph: 2 nodes changed, 1 added, 1 edge removed');
  });

  it('从数据库读回的操作检查格式', () => {
    const ops = parseOps([{ op: 'set', kind: 'node', id: 'N1', fields: { name: { before: 'a', after: '' } } }]);
    expect(ops[0]).toEqual({ op: 'set', kind: 'node', id: 'N1', fields: { name: { before: 'a', after: null } } });
    expect(() => parseOps([{ op: 'add', kind: 'node', id: 'N1', record: {} }])).toThrow('第 1 步');
    expect(() => parseOps({})).toThrow();
  });
});
