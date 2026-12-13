/** 词表别名：字段表加载、导入统一、fmt 用的 normalizeAliases、校验提示、往返比较单独计数。 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compareOptionsFromSchema,
  compareWorkbooks,
  findAliases,
  importWorkbook,
  loadSchema,
  normalizeAliases,
  SchemaError,
  validate,
  writeDataset,
  type Dataset,
  type Schema,
  type SheetData,
  type WorkbookData,
} from '../src/index.ts';
import { cleanDataset, realSchema, repoPath, tinyTaxonomy } from './helpers.ts';

const schema = realSchema();
const fieldsDoc = () => JSON.parse(readFileSync(repoPath('schema/fields.json'), 'utf8'));
const vocabDoc = () => JSON.parse(readFileSync(repoPath('schema/vocab.json'), 'utf8'));

/** 另给“关系”词表登记一个别名，证明机制是通用的，不是专为墓碑记录写的。 */
function schemaWithRelationAlias(): Schema {
  const v = vocabDoc();
  v.vocabularies.relation.aliases = { 推动: '促进', 必要条件: '前提' };
  return loadSchema(fieldsDoc(), v);
}

function withTombstones(...actions: string[]): Dataset {
  const ds = cleanDataset();
  ds.tombstones = actions.map((action, i) => ({ kind: '连线', id: `E${90 + i}`, action, ...(action === '合并' ? { merged_into: 'E1' } : {}) }));
  return ds;
}

describe('字段表加载', () => {
  it('处理方式只有“删除”“合并”两个规范写法，“删”是别名', () => {
    const v = schema.vocab.tombstone_action!;
    expect(v.values).toEqual(['删除', '合并']);
    expect([...v.aliases]).toEqual([['删', '删除']]);
    expect(v.set.has('删')).toBe(false);
  });

  it('没有登记别名的词表，别名表是空的', () => {
    expect(schema.vocab.relation!.aliases.size).toBe(0);
  });

  it('别名写错了就拒绝加载：同时是规范写法、指向不存在的值、不是对象、空字符串', () => {
    const bad = (aliases: unknown) => {
      const v = vocabDoc();
      v.vocabularies.tombstone_action.aliases = aliases;
      return () => loadSchema(fieldsDoc(), v);
    };
    expect(bad({ 合并: '删除' })).toThrow(SchemaError);
    expect(bad({ 删: '删掉' })).toThrow(/不是规范写法/);
    expect(bad(['删'])).toThrow(/应为对象/);
    expect(bad({ '': '删除' })).toThrow(/空字符串/);
  });
});

describe('findAliases / normalizeAliases', () => {
  it('按（类别、字段、别名）汇总计数；find 不改数据，normalize 就地改成规范写法', () => {
    const ds = withTombstones('删', '删除', '删', '合并');
    const want = [{ entity: 'tombstone', field: 'action', label: '处理方式', excel: '处理', alias: '删', canonical: '删除', count: 2 }];
    expect(findAliases(ds, schema)).toEqual(want);
    expect(ds.tombstones.map((t) => t.action)).toEqual(['删', '删除', '删', '合并']);
    expect(normalizeAliases(ds, schema)).toEqual(want);
    expect(ds.tombstones.map((t) => t.action)).toEqual(['删除', '删除', '删除', '合并']);
    expect(findAliases(ds, schema)).toEqual([]);
    expect(normalizeAliases(ds, schema)).toEqual([]);
  });

  it('通用：别的词表登记了别名，节点、连线里的同样统一，按字段表和词表的先后汇总', () => {
    const s = schemaWithRelationAlias();
    const ds = cleanDataset();
    ds.edges[0]!.relation = '必要条件';
    ds.edges[1]!.relation = '推动';
    ds.tombstones = [{ kind: '连线', id: 'E9', action: '删' }];
    expect(normalizeAliases(ds, s).map((u) => `${u.entity}.${u.field}:${u.alias}→${u.canonical}×${u.count}`)).toEqual([
      'edge.relation:推动→促进×1',
      'edge.relation:必要条件→前提×1',
      'tombstone.action:删→删除×1',
    ]);
    expect(ds.edges.map((e) => e.relation)).toEqual(['前提', '促进']);
  });

  it('统一之后的数据写成文件，与一开始就写规范写法的逐字节相同', () => {
    const a = withTombstones('删', '合并');
    normalizeAliases(a, schema);
    const b = withTombstones('删除', '合并');
    expect(writeDataset(a, schema)).toEqual(writeDataset(b, schema));
  });
});

const TOMB_HEADER = ['对象', '编号', '名字或内容', '处理', '并入哪个编号', '改动记录', '来源'];

function workbook(tombRows: (string | null)[][]): WorkbookData {
  const nodeHeaders = ['编号', '名字', '达成标准'];
  const nodes: SheetData = { name: '节点', rows: [nodeHeaders, ['N1', '甲', '甲标准']] };
  const edges: SheetData = { name: '连线', rows: [['编号', '起点编号', '关系', '终点编号'], ['E1', 'N1', '促进', 'N1']] };
  const tomb: SheetData = { name: '已删或已合并', rows: [TOMB_HEADER, ...tombRows] };
  return { sheets: [nodes, edges, tomb] };
}

describe('导入', () => {
  const wb = workbook([
    ['连线', 'E5', 'N1 促进 N9', '删', null, null, '主表'],
    ['连线', 'E6', 'N1 促进 N8', '删除', null, null, '主表'],
    ['连线', 'E7', 'N1 促进 N7', '删', null, null, '主表'],
    ['节点', 'N9', '被并掉的', '合并', 'N1', null, '主表'],
  ]);
  const { dataset, warnings } = importWorkbook(wb, schema);

  it('别名存成规范写法', () => {
    expect(dataset.tombstones.map((t) => t.action)).toEqual(['删除', '删除', '删除', '合并']);
  });

  it('只给一条汇总提示，不是一格一条', () => {
    expect(warnings).toEqual([{ sheet: '已删或已合并', message: '“处理”栏有 2 格写作“删”，已统一为“删除”' }]);
  });

  it('没有别名时不给提示', () => {
    expect(importWorkbook(workbook([['连线', 'E6', 'x', '删除', null, null, null]]), schema).warnings).toEqual([]);
  });

  it('不在词表里、也不是别名的值照收不改，交给校验器', () => {
    const r = importWorkbook(workbook([['连线', 'E6', 'x', '删掉', null, null, null]]), schema);
    expect(r.dataset.tombstones[0]!.action).toBe('删掉');
    expect(r.warnings).toEqual([]);
  });
});

describe('往返比较', () => {
  const original = workbook([
    ['连线', 'E5', 'a', '删', null, null, null],
    ['连线', 'E6', 'b', '删除', null, null, null],
    ['连线', 'E7', 'c', '删', null, null, null],
  ]);
  const opts = { ...compareOptionsFromSchema(schema, original), maxExamples: 1 };

  it('原表写别名、导出写规范写法：单独计数，不算不相等，结论仍是通过', () => {
    const exported = workbook([
      ['连线', 'E5', 'a', '删除', null, null, null],
      ['连线', 'E6', 'b', '删除', null, null, null],
      ['连线', 'E7', 'c', '删除', null, null, null],
    ]);
    const c = compareWorkbooks(original, exported, opts);
    const tomb = c.sheets.find((s) => s.name === '已删或已合并')!;
    expect(tomb.mismatches).toEqual([]);
    expect(tomb.aliased).toEqual([{ column: '处理', alias: '删', canonical: '删除', cells: 2, examples: [{ row: 2, key: '连线', column: '处理', original: '删', exported: '删除' }] }]);
    expect(c.ok).toBe(true);
  });

  it('别的不同照样算不相等：方向反了、改成了别的值', () => {
    const exported = workbook([
      ['连线', 'E5', 'a', '合并', null, null, null],
      ['连线', 'E6', 'b', '删', null, null, null],
      ['连线', 'E7', 'c', '删除', null, null, null],
    ]);
    const c = compareWorkbooks(original, exported, opts);
    const tomb = c.sheets.find((s) => s.name === '已删或已合并')!;
    expect(tomb.mismatches.map((m) => `${m.original}→${m.exported}`)).toEqual(['删→合并', '删除→删']);
    expect(tomb.aliased.map((a) => a.cells)).toEqual([1]);
    expect(c.ok).toBe(false);
  });

  it('没有别名的表，aliased 是空的', () => {
    const c = compareWorkbooks(original, original, opts);
    for (const s of c.sheets) expect(s.aliased).toEqual([]);
  });
});

describe('校验器', () => {
  const run = (ds: Dataset, s: Schema = schema) => validate(ds, s, { taxonomy: tinyTaxonomy() });

  it('数据文件里还有别名：不报“不在词表里”，汇总成一条提示，建议跑 fmt', () => {
    const r = run(withTombstones('删', '删', '删除'));
    expect(r.issues.filter((i) => i.rule === 'field.enum')).toEqual([]);
    const hints = r.issues.filter((i) => i.rule === 'field.alias');
    expect(hints).toHaveLength(1);
    expect(hints[0]!.level).toBe('info');
    expect(hints[0]!.message).toBe('墓碑记录“处理方式”有 2 处写作“删”，规范写法是“删除”；运行 pnpm cli fmt 统一');
    expect(r.ok).toBe(true);
  });

  it('统一之后没有提示', () => {
    const ds = withTombstones('删', '删除');
    normalizeAliases(ds, schema);
    expect(run(ds).issues.filter((i) => i.rule === 'field.alias')).toEqual([]);
  });

  it('既不在词表里也不是别名的，仍是错误', () => {
    const r = run(withTombstones('删掉'));
    expect(r.issues.filter((i) => i.rule === 'field.enum')).toHaveLength(1);
    expect(r.ok).toBe(false);
  });

  it('通用：别的词表的别名也给提示，每个别名一条', () => {
    const s = schemaWithRelationAlias();
    const ds = cleanDataset();
    ds.edges[0]!.relation = '必要条件';
    ds.edges[1]!.relation = '推动';
    const hints = run(ds, s).issues.filter((i) => i.rule === 'field.alias');
    expect(hints.map((h) => `${h.entity}:${h.message}`)).toEqual([
      'edge:连线“关系”有 1 处写作“推动”，规范写法是“促进”；运行 pnpm cli fmt 统一',
      'edge:连线“关系”有 1 处写作“必要条件”，规范写法是“前提”；运行 pnpm cli fmt 统一',
    ]);
  });
});
