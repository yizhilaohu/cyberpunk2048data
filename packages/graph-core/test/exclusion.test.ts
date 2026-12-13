/**
 * 第四种关系“互斥”：两个节点不能在 2055 年前都达成。没有方向，存一条，起点取编号小的一端；不算路。
 * 覆盖：图索引、校验器的新规则（正反例）、沿线走的检查和指标、派生栏、导入导出往返、diff、发布。
 */
import { describe, expect, it } from 'vitest';
import {
  buildRelease,
  compareOptionsFromSchema,
  compareWorkbooks,
  diffGraphs,
  exportWorkbook,
  GraphIndex,
  importWorkbook,
  readDataset,
  readXlsx,
  RELEASE_FILES,
  summarizeDiff,
  validate,
  writeDataset,
  writeXlsx,
  type Dataset,
  type Rec,
} from '../src/index.ts';
import { cleanDataset, edge, node, realSchema, tinyTaxonomy } from './helpers.ts';
import { fixtureInput } from './release-fixture.ts';

const schema = realSchema();

/** 互斥线：用途写“分岔”，理由写为什么不能同时成立。 */
function excl(id: string, from: string, to: string, extra: Rec = {}): Rec {
  return edge(id, from, to, { relation: '互斥', purpose: '分岔', reason: `${from} 与 ${to} 不能都在 2055 年前达成`, basis_type: '无依据', ...extra });
}

function run(mutate: (ds: Dataset) => void) {
  const ds = cleanDataset();
  mutate(ds);
  return validate(ds, schema, { taxonomy: tinyTaxonomy() });
}

function hits(mutate: (ds: Dataset) => void, rule: string) {
  return run(mutate).issues.filter((i) => i.rule === rule);
}

describe('词表', () => {
  it('关系有四种，用途有“分岔”，来源做法有“主题补充”“后期回推”', () => {
    expect(schema.vocab.relation!.values).toEqual(['前提', '促进', '抑制', '互斥']);
    expect(schema.vocab.relation!.notes['互斥']).toContain('2055');
    expect(schema.vocab.edge_purpose!.values).toContain('分岔');
    expect(schema.vocab.origin!.values).toEqual(expect.arrayContaining(['主题补充', '后期回推']));
  });
});

describe('图索引', () => {
  it('互斥线不进来路、去路，两端都能在 exclusionEdges 里查到', () => {
    const ds = cleanDataset();
    ds.edges.push(excl('E9', 'N1', 'N3'));
    const index = new GraphIndex(ds);
    expect(index.edgeById.has('E9')).toBe(true);
    expect(index.outEdges('N1').map((e) => e.id)).toEqual(['E1']);
    expect(index.inEdges('N3').map((e) => e.id)).toEqual(['E2']);
    expect(index.exclusionEdges('N1').map((e) => e.id)).toEqual(['E9']);
    expect(index.exclusionEdges('N3').map((e) => e.id)).toEqual(['E9']);
    expect(index.exclusionEdges('N2')).toEqual([]);
  });
});

describe('校验器：互斥线本身', () => {
  it('写对的互斥线不带来任何错误、警告、提示', () => {
    expect(run((ds) => ds.edges.push(excl('E9', 'N1', 'N3'))).issues).toEqual([]);
  });

  it('edge.exclusion_order（错误）：起点编号必须小于终点，按编号里的数字比', () => {
    expect(hits((ds) => ds.edges.push(excl('E9', 'N3', 'N1')), 'edge.exclusion_order')).toHaveLength(1);
    const withN10 = (from: string, to: string) => (ds: Dataset) => {
      ds.nodes.push(node('N10', { name: '第十个节点', criteria: '第十个节点的标准' }));
      ds.edges.push(edge('E3', 'N10', 'N3'), excl('E9', from, to));
    };
    // 按字符串比 "N10" < "N2"；按数字比 N2 < N10。
    expect(hits(withN10('N2', 'N10'), 'edge.exclusion_order')).toEqual([]);
    const bad = hits(withN10('N10', 'N2'), 'edge.exclusion_order');
    expect(bad).toHaveLength(1);
    expect(bad[0]!.level).toBe('error');
    expect(bad[0]!.message).toContain('应写成 N2 互斥 N10');
  });

  it('edge.exclusion_self_loop（错误）：两端不能是同一个节点；不再重复报 edge.self_loop', () => {
    const r = run((ds) => ds.edges.push(excl('E9', 'N2', 'N2')));
    expect(r.issues.filter((i) => i.rule === 'edge.exclusion_self_loop').map((i) => i.level)).toEqual(['error']);
    expect(r.issues.filter((i) => i.rule === 'edge.self_loop')).toEqual([]);
    expect(r.metrics.find((m) => m.item.trim() === '自环（起点终点相同）')?.value).toBe('1');
    expect(hits((ds) => ds.edges.push(excl('E9', 'N1', 'N2')), 'edge.exclusion_self_loop')).toEqual([]);
  });

  it('edge.exclusion_duplicate（错误）：同一对节点只能有一条，不分两端先后', () => {
    const dup = hits((ds) => ds.edges.push(excl('E8', 'N1', 'N3'), excl('E9', 'N3', 'N1')), 'edge.exclusion_duplicate');
    expect(dup).toHaveLength(1);
    expect(dup[0]!.level).toBe('error');
    expect(dup[0]!.message).toBe('N1 与 N3 之间有 2 条互斥线：E8、E9');
    expect(hits((ds) => ds.edges.push(excl('E8', 'N1', 'N3'), excl('E9', 'N2', 'N3')), 'edge.exclusion_duplicate')).toEqual([]);
    // 互斥线不进 edge.duplicate（那条规则看的是同起点同终点的有向线）。
    expect(hits((ds) => ds.edges.push(excl('E8', 'N1', 'N3'), excl('E9', 'N1', 'N3')), 'edge.duplicate')).toEqual([]);
  });

  it('edge.exclusion_conflict（警告）：同一对节点既互斥又有前提或促进线，不分方向；抑制线不算矛盾', () => {
    // cleanDataset 里有 E1：N1 促进 N2。
    const c = hits((ds) => ds.edges.push(excl('E9', 'N1', 'N2')), 'edge.exclusion_conflict');
    expect(c).toHaveLength(1);
    expect(c[0]!.level).toBe('warning');
    expect(c[0]!.message).toContain('促进线 E1（N1 → N2）');
    // 反方向的前提线也算。
    expect(hits((ds) => ds.edges.push(edge('E3', 'N3', 'N1', { relation: '前提' }), excl('E9', 'N1', 'N3')), 'edge.exclusion_conflict')).toHaveLength(1);
    expect(hits((ds) => ds.edges.push(edge('E3', 'N1', 'N3', { relation: '抑制' }), excl('E9', 'N1', 'N3')), 'edge.exclusion_conflict')).toEqual([]);
    expect(hits((ds) => ds.edges.push(excl('E9', 'N1', 'N3')), 'edge.exclusion_conflict')).toEqual([]);
  });

  it('互斥线可以写“按定义”（同一件事的“成”与“不成”）：不报 edge.by_definition；促进线、抑制线照报', () => {
    const r = run((ds) => ds.edges.push(excl('E9', 'N1', 'N3', { basis_type: '按定义' })));
    expect(r.issues).toEqual([]);
    expect(hits((ds) => ds.edges.push(edge('E9', 'N1', 'N3', { relation: '促进', basis_type: '按定义' })), 'edge.by_definition')).toHaveLength(1);
    expect(hits((ds) => ds.edges.push(edge('E9', 'N1', 'N3', { relation: '抑制', basis_type: '按定义' })), 'edge.by_definition')).toHaveLength(1);
  });

  it('不查年份颠倒：edge.reversed、edge.reversed_unmarked、edge.reversed_marker_stale 都不对互斥线报', () => {
    const later = (ds: Dataset) => {
      ds.nodes[0]!.year = 2050; // N1 晚于 N3（2040）
      ds.nodes[0]!.status = '尚无迹象';
    };
    // N1 改到 2050 后，E1（N1 促进 N2）本身也颠倒了，所以只看 E9。
    const onE9 = (mutate: (ds: Dataset) => void, rule: string) => hits(mutate, rule).filter((i) => i.id === 'E9');
    for (const rule of ['edge.reversed', 'edge.reversed_unmarked']) {
      expect(onE9((ds) => (later(ds), ds.edges.push(excl('E9', 'N1', 'N3'))), rule)).toEqual([]);
      expect(onE9((ds) => (later(ds), ds.edges.push(edge('E9', 'N1', 'N3'))), rule)).toHaveLength(1); // 对照：促进线照报
    }
    expect(hits((ds) => ds.edges.push(excl('E9', 'N1', 'N3', { note: '年份颠倒' })), 'edge.reversed_marker_stale')).toEqual([]);
    expect(hits((ds) => ds.edges.push(edge('E9', 'N1', 'N3', { note: '年份颠倒' })), 'edge.reversed_marker_stale')).toHaveLength(1);
  });

  it('不查阶梯内的颠倒（ladder.reversed_edge）', () => {
    const ladder = (rel: Rec) => (ds: Dataset) => {
      ds.nodes[1]!.year = 2039; // N2：阶梯 N3 第 1 级
      ds.nodes.push(node('N5', { name: '第二级', criteria: '第二级标准', node_type: '里程碑', threshold: 'N3', step: 2, year: 2038 }));
      ds.edges.push(edge('E3', 'N5', 'N3', { relation: '前提' }), edge('E9', 'N2', 'N5', rel));
    };
    expect(hits(ladder({ relation: '促进' }), 'ladder.reversed_edge')).toHaveLength(1);
    expect(hits(ladder({ relation: '互斥', purpose: '分岔' }), 'ladder.reversed_edge')).toEqual([]);
  });
});

describe('校验器：沿线走的检查不把互斥线当路', () => {
  /** N4 只靠一条互斥线挂在终点节点 N3 上。 */
  const onlyExclusion = (ds: Dataset) => {
    ds.nodes.push(node('N4', { name: '只有互斥线的节点', criteria: '标准' }));
    ds.edges.push(excl('E9', 'N3', 'N4'));
  };
  const asPush = (ds: Dataset) => {
    ds.nodes.push(node('N4', { name: '有促进线的节点', criteria: '标准' }));
    ds.edges.push(edge('E9', 'N4', 'N3'));
  };

  it('只有互斥线的节点算孤立、死路、走不到终点节点', () => {
    const r = run(onlyExclusion);
    const rules = r.issues.filter((i) => i.id === 'N4').map((i) => i.rule);
    expect(rules).toEqual(expect.arrayContaining(['graph.isolated', 'graph.dead_end', 'graph.unreachable_terminal']));
    expect(r.issues.find((i) => i.rule === 'graph.isolated')!.message).toContain('除了 1 条互斥线，一条线都没有');
    expect(r.metrics.find((m) => m.item.trim() === '孤立节点（一条线都没有）')?.value).toBe('1');
  });

  it('对照：同样位置换成促进线就不报', () => {
    const rules = run(asPush).issues.filter((i) => i.id === 'N4').map((i) => i.rule);
    expect(rules).not.toContain('graph.isolated');
    expect(rules).not.toContain('graph.dead_end');
    expect(rules).not.toContain('graph.unreachable_terminal');
  });

  it('互斥线不算来路：尚无迹象、只有互斥线的节点仍是“没有来路”', () => {
    expect(hits(onlyExclusion, 'node.unstarted_no_incoming').map((i) => i.id)).toContain('N4');
  });

  it('前提线成环只看前提线：互斥线不会和前提线凑成环', () => {
    expect(hits((ds) => ds.edges.push(excl('E9', 'N2', 'N3'), excl('E8', 'N1', 'N3')), 'graph.prerequisite_cycle')).toEqual([]);
  });

  it('检查总览：互斥线单独计数，跨度、长线、颠倒只算有方向的线', () => {
    const r = run((ds) => {
      ds.nodes[0]!.year = 2050;
      ds.nodes[0]!.status = '尚无迹象';
      ds.edges.push(excl('E9', 'N1', 'N3'));
    });
    const m = (item: string) => r.metrics.find((x) => x.item.trim() === item)?.value;
    expect(m('互斥线数')).toBe('1');
    // 有方向的线只有 E1（2050 → 2035，颠倒）和 E2（2035 → 2040）；E9（2050、2040）不算。
    expect(m('年份颠倒的线')).toBe('1');
    expect(m('长线（跨度 ≥ 5 年）')).toBe('1（50%）');
    expect(m('互斥线数')).toBeDefined();
    const clean = validate(cleanDataset(), schema, { taxonomy: tinyTaxonomy() });
    expect(clean.metrics.find((x) => x.item.trim() === '互斥线数')?.value).toBe('0');
  });
});

describe('派生栏', () => {
  it('“通向”不计互斥线；连线表里互斥线照常写出，两端名字照常派生', () => {
    const ds = cleanDataset();
    ds.edges.push(excl('E9', 'N1', 'N3'));
    const wb = exportWorkbook(ds, schema);
    const nodes = wb.sheets.find((s) => s.name === '节点')!.rows;
    const nh = nodes[0]!;
    const n1 = nodes.find((r) => r[0] === 'N1')!;
    expect(n1[nh.indexOf('通向')]).toBe('N2 机器人进入千家万户');
    const edges = wb.sheets.find((s) => s.name === '连线')!.rows;
    const eh = edges[0]!;
    const e9 = edges.find((r) => r[0] === 'E9')!;
    expect(e9[eh.indexOf('关系')]).toBe('互斥');
    expect(e9[eh.indexOf('起点名字')]).toBe('富国建成分享渠道');
    expect(e9[eh.indexOf('终点名字')]).toBe('全民基本收入立法通过');
    expect(e9[eh.indexOf('线的用途')]).toBe('分岔');
  });
});

describe('一个含互斥线的小数据集走完全程', () => {
  function dataset(): Dataset {
    const ds = cleanDataset();
    ds.nodes.push(node('N4', { name: '另一条路的终点', criteria: '另一条路的标准', year: 2045 }), node('N10', { name: '第十个节点', criteria: '第十个节点的标准', year: 2030 }));
    ds.edges.push(edge('E3', 'N10', 'N4'), edge('E4', 'N4', 'N3', { relation: '抑制' }), excl('E9', 'N2', 'N10'), excl('E10', 'N3', 'N4', { note: '年份颠倒' }));
    ds.endings[0]!.nodes = ['N3', 'N4'];
    return ds;
  }

  it('写盘读回、校验、导出 xlsx、再导入、逐格比较、diff、发布', () => {
    const ds = dataset();
    const files = writeDataset(ds, schema);
    const reloaded = readDataset(files, schema);
    expect(writeDataset(reloaded, schema)).toEqual(files);

    const r = validate(reloaded, schema, { taxonomy: tinyTaxonomy() });
    expect(r.counts.error).toBe(0);
    expect(r.issues.filter((i) => i.rule.startsWith('edge.exclusion'))).toEqual([]);

    const xlsx = writeXlsx(exportWorkbook(reloaded, schema));
    const wb = readXlsx(xlsx);
    const again = importWorkbook(wb, schema);
    expect(again.warnings).toEqual([]);
    // 图数据与写出前逐字节相同（archive/workbook.json 多了导入时记下的表的先后，不比）。
    const files1 = writeDataset(again.dataset, schema);
    for (const [k, v] of files) if (k.startsWith('graph/')) expect(files1.get(k), k).toBe(v);
    // 往返一：导入 → 导出 → 再导入，数据文件逐字节相同。
    const third = importWorkbook(readXlsx(writeXlsx(exportWorkbook(readDataset(files1, schema), schema))), schema);
    expect(writeDataset(third.dataset, schema)).toEqual(files1);
    const relations = again.dataset.edges.map((e) => `${e.id}:${e.relation}`);
    expect(relations).toEqual(['E1:促进', 'E2:前提', 'E3:促进', 'E4:抑制', 'E9:互斥', 'E10:互斥']);

    const wb2 = readXlsx(writeXlsx(exportWorkbook(again.dataset, schema)));
    const cmp = compareWorkbooks(wb, wb2, compareOptionsFromSchema(schema, wb));
    expect(cmp.ok).toBe(true);

    expect(summarizeDiff(diffGraphs(ds, again.dataset, schema)).edges).toMatchObject({ added: 0, removed: 0, modified: 0 });
    const changed = dataset();
    changed.edges.find((e) => e.id === 'E3')!.relation = '互斥';
    const d = diffGraphs(ds, changed, schema);
    expect(summarizeDiff(d).edges).toMatchObject({ modified: 1 });
    expect(JSON.stringify(d.edges)).toContain('互斥');

    const pkg = buildRelease({ ...fixtureInput(), dataset: reloaded });
    const graph = JSON.parse(new TextDecoder().decode(pkg.files.find((f) => f.path === RELEASE_FILES.graph)!.bytes));
    expect(graph.content.edges.filter((e: Rec) => e.relation === '互斥').map((e: Rec) => e.id)).toEqual(['E9', 'E10']);
    // 每个节点的 endings 只看终局记录，与互斥线无关。
    expect(graph.content.nodes.find((n: Rec) => n.id === 'N4').endings).toEqual(['D1']);
  });

  it('Excel 里互斥线两端写反了：导入不静默交换，校验器报错', () => {
    const wb = exportWorkbook(dataset(), schema);
    const edges = wb.sheets.find((s) => s.name === '连线')!;
    const h = edges.rows[0]!;
    const row = edges.rows.find((r) => r[0] === 'E9')!;
    const [fi, ti] = [h.indexOf('起点编号'), h.indexOf('终点编号')];
    [row[fi], row[ti]] = [row[ti]!, row[fi]!];
    const imported = importWorkbook(readXlsx(writeXlsx(wb)), schema);
    const e9 = imported.dataset.edges.find((e) => e.id === 'E9')!;
    expect([e9.from, e9.to]).toEqual(['N10', 'N2']);
    const r = validate(imported.dataset, schema, { taxonomy: tinyTaxonomy() });
    expect(r.issues.filter((i) => i.rule === 'edge.exclusion_order').map((i) => i.id)).toEqual(['E9']);
    expect(r.ok).toBe(false);
  });
});
