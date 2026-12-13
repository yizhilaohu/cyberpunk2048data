import { describe, expect, it } from 'vitest';
import {
  compareOptionsFromSchema,
  compareWorkbooks,
  entityColumns,
  exportWorkbook,
  importWorkbook,
  ImportError,
  readDataset,
  validate,
  writeDataset,
  type Cell,
  type SheetData,
  type WorkbookData,
} from '../src/index.ts';
import { cleanDataset, realSchema } from './helpers.ts';

const schema = realSchema();
const NODE_HEADERS = schema.entities.node.fields.filter((f) => f.excel).map((f) => f.excel!);
const EDGE_HEADERS = schema.entities.edge.fields.filter((f) => f.excel).map((f) => f.excel!);

/** 按栏名给值，拼出一行（不给的栏为空）。 */
function row(headers: string[], values: Record<string, string>): Cell[] {
  return headers.map((h) => values[h] ?? null);
}

/** 一个和团队原表同样结构（33 栏节点、17 栏连线）的小工作簿。 */
function tinyWorkbook(): WorkbookData {
  const nodeHeaders = NODE_HEADERS.slice(0, 33);
  const n = (v: Record<string, string>) => row(nodeHeaders, { 类别: '能力', 范围: '全球', 现状: '尚无迹象', 粗略年份: '2035', 年表技术方向: 'Z01', 所属组: '1 经济与分配', 节点类型: '门槛', ...v });
  const nodes: SheetData = {
    name: '节点',
    rows: [
      nodeHeaders,
      n({ 编号: 'N1', 名字: '甲', 达成标准: '甲标准', 通向: '旧的通向文字，不会被存下来', 粗略年份: '2030' }),
      n({ 编号: 'N2', 名字: '乙', 达成标准: '乙标准', 通向的终局: 'D3 大失业；D1 共同繁荣', 年表技术方向: 'A01' }),
      n({ 编号: 'N3', 名字: '丙', 达成标准: '丙标准', 通向的终局: 'D1 共同繁荣、D3 大失业', 粗略年份: '约2040' }),
      n({ 编号: 'N4', 名字: '丁', 达成标准: '丁标准', 通向的终局: 'D1 共同繁華' }),
    ],
  };
  const e = (v: Record<string, string>) => row(EDGE_HEADERS, { 一句理由: '理由', 所属组: '1 经济与分配', ...v });
  const edges: SheetData = {
    name: '连线',
    rows: [
      EDGE_HEADERS,
      e({ 编号: 'E2', 起点编号: 'N1', 关系: '抑制', 终点编号: 'N3', 起点名字: '旧名字' }),
      e({ 编号: 'E1', 起点编号: 'N1', 关系: '促进', 终点编号: 'N2' }),
      e({ 编号: 'E3', 起点编号: 'N1', 关系: '前提', 终点编号: 'N4' }),
    ],
  };
  const tomb: SheetData = {
    name: '已删或已合并',
    rows: [
      ['对象', '编号', '名字或内容', '处理', '并入哪个编号', '改动记录', '来源'],
      ['节点', 'N9', '被并掉的', '合并', 'N1', null, '主表'],
      ['连线', 'E5', 'N1 促进 N9', '删除', null, null, '主表'],
    ],
  };
  const notes: SheetData = { name: '说明', freeze: { columns: 0, rows: 1 }, widths: [140], rows: [['说明'], ['第一段'], ['第二段']] };
  return { sheets: [nodes, edges, tomb, notes] };
}

describe('导入', () => {
  const { dataset, warnings } = importWorkbook(tinyWorkbook(), schema);

  it('节点、连线按编号排序，墓碑记录保持原先后，其它表存档', () => {
    expect(dataset.nodes.map((n) => n.id)).toEqual(['N1', 'N2', 'N3', 'N4']);
    expect(dataset.edges.map((e) => e.id)).toEqual(['E1', 'E2', 'E3']);
    expect(dataset.tombstones.map((t) => t.id)).toEqual(['N9', 'E5']);
    expect(dataset.archive.map((a) => a.name)).toEqual(['说明']);
    expect(dataset.layout.sheets.map((s) => `${s.name}:${s.kind}`)).toEqual(['节点:node', '连线:edge', '已删或已合并:tombstone', '说明:archive']);
  });

  it('派生栏不存', () => {
    expect(dataset.nodes[0]!.leads_to).toBeUndefined();
    expect(dataset.edges[1]!.from_name).toBeUndefined();
  });

  it('整数栏：规范写法存数字，写错的存原文', () => {
    expect(dataset.nodes[0]!.year).toBe(2030);
    expect(dataset.nodes[2]!.year).toBe('约2040');
  });

  it('原表没有“原技术方向”栏时取“年表技术方向”', () => {
    expect(dataset.nodes.map((n) => n.direction_original)).toEqual(['Z01', 'A01', 'Z01', 'Z01']);
  });

  it('有“原技术方向”栏而格子为空时留空，校验器报必填缺失', () => {
    const wb = tinyWorkbook();
    const nodes = wb.sheets[0]!;
    nodes.rows = nodes.rows.map((r, i) => [...r, i === 0 ? '原技术方向' : i === 1 ? 'Z05' : null]);
    const ds = importWorkbook(wb, schema).dataset;
    expect(ds.nodes.map((n) => n.direction_original ?? null)).toEqual(['Z05', null, null, null]);
    const missing = validate(ds, schema, { duplicates: false }).issues.filter((i) => i.rule === 'field.required' && i.message.includes('原技术方向'));
    expect(missing.map((i) => i.id)).toEqual(['N2', 'N3', 'N4']);
  });

  it('由“通向的终局”建终局：编号、名称、家族字母、终点节点；分隔符“、”“；”都认', () => {
    expect(dataset.endings).toEqual([
      { id: 'D1', name: '共同繁荣', family: 'D', nodes: ['N2', 'N3', 'N4'] },
      { id: 'D3', name: '大失业', family: 'D', nodes: ['N2', 'N3'] },
    ]);
  });

  it('分隔符不统一、名称写法不一，都给出导入提示', () => {
    expect(warnings.some((w) => w.id === 'N2' && /没有统一用“、”分隔/.test(w.message))).toBe(true);
    expect(warnings.some((w) => w.id === 'D1' && /名称写法不一/.test(w.message) && /共同繁華/.test(w.message))).toBe(true);
  });

  it('缺“节点”表时报错', () => {
    expect(() => importWorkbook({ sheets: [tinyWorkbook().sheets[1]!] }, schema)).toThrow(ImportError);
  });
});

describe('导出', () => {
  const { dataset } = importWorkbook(tinyWorkbook(), schema);
  const wb = exportWorkbook(dataset, schema);
  const sheet = (name: string) => wb.sheets.find((s) => s.name === name)!;
  const col = (s: SheetData, header: string) => s.rows.slice(1).map((r) => r[s.rows[0]!.indexOf(header)] ?? null);

  it('表的先后与导入时一致；存档表原样写回', () => {
    expect(wb.sheets.map((s) => s.name)).toEqual(['节点', '连线', '已删或已合并', '说明']);
    expect(sheet('说明')).toEqual({ name: '说明', freeze: { columns: 0, rows: 1 }, widths: [140], rows: [['说明'], ['第一段'], ['第二段']] });
  });

  it('栏的先后与原表一致，平台新增的三栏接在最后', () => {
    expect(sheet('节点').rows[0]).toEqual(NODE_HEADERS);
    expect(NODE_HEADERS.slice(33)).toEqual(['副方向', '技能', '原技术方向']);
    expect(sheet('连线').rows[0]).toEqual(EDGE_HEADERS);
  });

  it('通向：先终局，再按连线编号列去路，抑制和前提前面写关系', () => {
    expect(col(sheet('节点'), '通向')).toEqual([
      'N2 乙；抑制 N3 丙；前提 N4 丁',
      'D1 共同繁荣；D3 大失业',
      'D1 共同繁荣；D3 大失业',
      'D1 共同繁荣',
    ]);
  });

  it('通向的终局由终局记录写回，按编号排序、用“、”分隔', () => {
    expect(col(sheet('节点'), '通向的终局')).toEqual([null, 'D1 共同繁荣、D3 大失业', 'D1 共同繁荣、D3 大失业', 'D1 共同繁荣']);
  });

  it('起点名字、终点名字按现在的节点名字算', () => {
    expect(col(sheet('连线'), '起点名字')).toEqual(['甲', '甲', '甲']);
    expect(col(sheet('连线'), '终点名字')).toEqual(['乙', '丙', '丁']);
  });

  it('写错的整数原样导出', () => {
    expect(col(sheet('节点'), '粗略年份')).toEqual(['2030', '2035', '约2040', '2035']);
  });
});

describe('Excel 里平台不认识的栏', () => {
  function withExtras(): WorkbookData {
    const wb = tinyWorkbook();
    const nodes = wb.sheets[0]!;
    // 在“名字”后面插一栏“备注”，在最前面插一栏“序”。
    nodes.rows = nodes.rows.map((r, i) => {
      const copy = [...r];
      copy.splice(2, 0, i === 0 ? '备注' : i === 1 ? '甲的备注' : null);
      copy.unshift(i === 0 ? '序' : String(i));
      return copy;
    });
    return wb;
  }

  it('原样保留在 extra 里，并记下它跟在哪一栏后面', () => {
    const { dataset } = importWorkbook(withExtras(), schema);
    expect(dataset.layout.extraColumns.node).toEqual([
      { name: '序', after: null },
      { name: '备注', after: '名字' },
    ]);
    expect(dataset.nodes[0]!.extra).toEqual({ 序: '1', 备注: '甲的备注' });
    expect(dataset.nodes[1]!.extra).toEqual({ 序: '2' });
  });

  it('导出时插回原处；经过数据文件再导出也一样', () => {
    const { dataset } = importWorkbook(withExtras(), schema);
    const viaFiles = readDataset(writeDataset(dataset, schema), schema);
    for (const ds of [dataset, viaFiles]) {
      const header = exportWorkbook(ds, schema).sheets[0]!.rows[0]!;
      expect(header.slice(0, 4)).toEqual(['序', '编号', '名字', '备注']);
    }
    expect(entityColumns(schema.entities.node, viaFiles.layout.extraColumns.node).length).toBe(NODE_HEADERS.length + 2);
  });
});

describe('逐格比较', () => {
  const original = tinyWorkbook();
  const { dataset } = importWorkbook(original, schema);

  it('非派生格子全部相等，派生栏的不一致单独统计，平台新增栏允许多出来', () => {
    const cmp = compareWorkbooks(original, exportWorkbook(dataset, schema), compareOptionsFromSchema(schema, original));
    const nodes = cmp.sheets.find((s) => s.name === '节点')!;
    expect(nodes.mismatches).toEqual([]);
    expect(nodes.addedColumns).toEqual(['副方向', '技能', '原技术方向']);
    const leads = nodes.derived.find((d) => d.column === '通向')!;
    expect(leads.storage).toBe('derived');
    expect(leads.mismatchRows).toBe(4);
    // N2 原表的先后和分隔符不同，N4 原表的名称是异写；N3 原表已是规范写法：共 2 行。
    expect(nodes.derived.find((d) => d.column === '通向的终局')!.mismatchRows).toBe(2);
    // 连线表原表先 E2 后 E1，导出按编号排序：按编号对齐后格子全部相等，行序单独写成说明。
    const edges = cmp.sheets.find((s) => s.name === '连线')!;
    expect(edges.alignedBy).toBe('编号');
    expect(edges.mismatches).toEqual([]);
    expect(edges.notes).toEqual(['原表第 3 行起不是按编号排序（E1 排在第 2 行的 E2 后面）；导出按编号排序，比较按编号对齐']);
    expect(cmp.sheets.find((s) => s.name === '已删或已合并')!.alignedBy).toBeNull();
    expect(cmp.ok).toBe(true);
  });

  it('原表中间有空行：只写说明，不算格子不同', () => {
    const withBlank = tinyWorkbook();
    const nodes = withBlank.sheets[0]!;
    nodes.rows.splice(3, 0, []);
    const tomb = withBlank.sheets[2]!;
    tomb.rows.splice(2, 0, [null, null]);
    const { dataset: ds } = importWorkbook(withBlank, schema);
    const cmp = compareWorkbooks(withBlank, exportWorkbook(ds, schema), compareOptionsFromSchema(schema, withBlank));
    const n = cmp.sheets.find((s) => s.name === '节点')!;
    expect(n.mismatches).toEqual([]);
    expect(n.notes).toEqual(['原表有空行：第 4 行（导入时跳过，不算格子不同）']);
    const t = cmp.sheets.find((s) => s.name === '已删或已合并')!;
    expect(t.mismatches).toEqual([]);
    expect(t.notes).toEqual(['原表有空行：第 3 行（导入时跳过，不算格子不同）']);
    expect(cmp.ok).toBe(true);
  });

  it('导出少了一行、多了一行：按编号报出来', () => {
    const original = tinyWorkbook();
    const { dataset: ds } = importWorkbook(original, schema);
    ds.nodes = ds.nodes.filter((x) => x.id !== 'N3');
    ds.nodes.push({ ...ds.nodes[0]!, id: 'N9' });
    const cmp = compareWorkbooks(original, exportWorkbook(ds, schema), compareOptionsFromSchema(schema, original));
    const n = cmp.sheets.find((s) => s.name === '节点')!;
    expect(n.missingRows).toEqual([{ row: 4, key: 'N3' }]);
    expect(n.addedRows).toEqual([{ row: 5, key: 'N9' }]);
    expect(n.mismatches).toEqual([]);
    expect(cmp.ok).toBe(false);
  });

  it('原表编号重复：写说明，同编号的行按先后一一配对', () => {
    const original = tinyWorkbook();
    original.sheets[0]!.rows.push([...original.sheets[0]!.rows[1]!]);
    const { dataset: ds } = importWorkbook(original, schema);
    const cmp = compareWorkbooks(original, exportWorkbook(ds, schema), compareOptionsFromSchema(schema, original));
    const n = cmp.sheets.find((s) => s.name === '节点')!;
    expect(n.notes).toContain('原表第 6 行的编号 N1 与第 2 行重复');
    expect(n.missingRows).toEqual([]);
    expect(n.addedRows).toEqual([]);
  });

  it('有格子被改了就报出来', () => {
    const exported = exportWorkbook(dataset, schema);
    const sorted = tinyWorkbook();
    const edges = sorted.sheets[1]!;
    edges.rows = [edges.rows[0]!, edges.rows[2]!, edges.rows[1]!, edges.rows[3]!];
    const nodes = exported.sheets[0]!;
    nodes.rows[1]![1] = '被改过';
    const cmp = compareWorkbooks(sorted, exported, compareOptionsFromSchema(schema, sorted));
    const m = cmp.sheets.find((s) => s.name === '节点')!.mismatches;
    expect(m).toEqual([{ row: 2, key: 'N1', column: '名字', original: '甲', exported: '被改过' }]);
    expect(cmp.sheets.find((s) => s.name === '连线')!.mismatches).toEqual([]);
  });

  it('数据集直接导出（没有布局）时也有三张图表', () => {
    const wb = exportWorkbook(cleanDataset(), schema);
    expect(wb.sheets.map((s) => s.name)).toEqual(['节点', '连线', '已删或已合并']);
  });
});
