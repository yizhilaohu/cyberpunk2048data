/**
 * 用团队的真实工作簿验证：导入计数、校验器复现检查总览、两种往返、确定性、速度。
 * 这些就是 M0 任务书里的验收数字。
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  checkCanonical,
  findAliases,
  getList,
  getStr,
  importWorkbook,
  readDataset,
  readXlsx,
  validate,
  writeDataset,
  type ImportResult,
  type ValidationReport,
} from '@cyberpunk2048data/graph-core';
import { loadEnv, readDataDir, type Env } from '../src/io.ts';
import { runRoundtrip, type RoundtripResult } from '../src/roundtrip.ts';

const XLSX = 'sources/excel/奇点纪元_第1至10组_加密.xlsx';

let env: Env;
let bytes: Uint8Array;
let imported: ImportResult;
let importSeconds: number;
let report: ValidationReport;

beforeAll(() => {
  env = loadEnv();
  bytes = new Uint8Array(readFileSync(join(env.root, XLSX)));
  const t0 = performance.now();
  imported = importWorkbook(readXlsx(bytes), env.schema);
  writeDataset(imported.dataset, env.schema);
  importSeconds = (performance.now() - t0) / 1000;
  report = validate(imported.dataset, env.schema, { taxonomy: env.taxonomy, timeline: env.timeline });
});

function count(values: (string | undefined)[]): Record<string, number> {
  const m: Record<string, number> = {};
  for (const v of values) m[v ?? ''] = (m[v ?? ''] ?? 0) + 1;
  return m;
}

function metric(item: string): string {
  const m = report.metrics.find((x) => x.item.trim() === item);
  if (!m) throw new Error(`没有这一项：${item}`);
  return m.value;
}

describe('导入计数', () => {
  it('节点 4,649；连线 9,371；组 10；终局 55；终点节点 166；墓碑记录 1,409', () => {
    const ds = imported.dataset;
    expect(ds.nodes).toHaveLength(4649);
    expect(ds.edges).toHaveLength(9371);
    expect(new Set(ds.nodes.map((n) => getStr(n, 'group'))).size).toBe(10);
    expect(ds.endings).toHaveLength(55);
    expect(new Set(ds.endings.flatMap((d) => getList(d, 'nodes'))).size).toBe(166);
    expect(ds.tombstones).toHaveLength(1409);
  });
  it('节点类型：里程碑 1,967、事件 1,913、门槛 769', () => {
    expect(count(imported.dataset.nodes.map((n) => getStr(n, 'node_type')))).toEqual({ 里程碑: 1967, 事件: 1913, 门槛: 769 });
  });
  it('关系：促进 6,963、抑制 1,424、前提 984', () => {
    expect(count(imported.dataset.edges.map((e) => getStr(e, 'relation')))).toEqual({ 促进: 6963, 抑制: 1424, 前提: 984 });
  });
  it('终局分 9 个家族', () => {
    expect(new Set(imported.dataset.endings.map((d) => getStr(d, 'family'))).size).toBe(9);
  });
  it('七张非图表原样存档', () => {
    expect(imported.dataset.archive.map((a) => a.name)).toEqual(['待接清单', '合并记录', '运行记录', '检查总览', '每年节点数', '格式问题', '说明']);
  });
  it('导入提示：3 条“通向的终局”分隔符不统一，加 1 条别名汇总（“删”统一为“删除”，270 格）', () => {
    expect(imported.warnings.filter((w) => w.id !== undefined).map((w) => w.id)).toEqual(['N010', 'N012', 'N349']);
    const summary = imported.warnings.filter((w) => w.id === undefined);
    expect(summary).toEqual([{ sheet: '已删或已合并', message: '“处理”栏有 270 格写作“删”，已统一为“删除”' }]);
  });
  it('墓碑记录的处理方式：删除 1,277（含原表写作“删”的 270 条）、合并 132', () => {
    expect(count(imported.dataset.tombstones.map((t) => getStr(t, 'action')))).toEqual({ 删除: 1277, 合并: 132 });
  });
  it(`完整导入在十秒量级内完成（本次实测见控制台）`, () => {
    console.log(`完整导入（读 xlsx + 解析 + 序列化）用时 ${importSeconds.toFixed(2)} 秒`);
    expect(importSeconds).toBeLessThan(10);
  });
});

describe('校验器复现检查总览', () => {
  it('没有错误', () => {
    expect(report.counts.error).toBe(0);
    expect(report.ok).toBe(true);
  });
  it.each([
    ['前提线成环', '0'],
    ['自环（起点终点相同）', '0'],
    ['孤立节点（一条线都没有）', '0'],
    ['没有去路的非终点节点（死路）', '0'],
    ['沿任何线都走不到终点节点的节点', '0'],
    ['年份颠倒的线', '235'],
    ['尚无迹象却没有来路的节点', '15'],
    ['有终点节点的终局数', '55 / 55'],
    ['已起步或已达成、但年份晚于 2028 的节点', '240'],
    ['长线（跨度 ≥ 5 年）', '2923（31%）'],
  ])('%s = %s', (item, value) => {
    expect(metric(item)).toBe(value);
  });
  it('除“输入文件”和“疑似重复的节点对”外，与原表“检查总览”逐项一致', () => {
    const differ = report.metrics.filter((m) => m.reference !== undefined && m.reference.trim() !== m.value.trim()).map((m) => m.item.trim());
    expect(differ).toEqual(['输入文件', '疑似重复的节点对']);
    const compared = report.metrics.filter((m) => m.reference !== undefined).length;
    expect(compared).toBe(44);
  });
  it('警告只有已知的两类：所属终局 GRP2（5 个）、2040 年以后却判为已起步（27 个）', () => {
    expect(count(report.issues.filter((i) => i.level === 'warning').map((i) => i.rule))).toEqual({ 'node.home_ending': 5, 'node.started_after_strict': 27 });
  });
  it('Z01–Z12 标为待重新归类，共 1,347 个节点', () => {
    expect(report.issues.filter((i) => i.rule === 'direction.legacy')).toHaveLength(1347);
  });
});

describe('往返', () => {
  let rt: RoundtripResult;
  beforeAll(() => {
    rt = runRoundtrip(env, bytes);
  });
  it('往返一：导入 → 导出 → 再导入，数据文件逐字节相同', () => {
    expect(rt.rt1Differs).toEqual([]);
    expect(rt.files).toBe(33);
  });
  it('导出是确定的：同样的数据导出两次，xlsx 逐字节相同', () => {
    expect(rt.exportDeterministic).toBe(true);
  });
  it('往返二：表和栏的先后一致，所有非派生格子相等', () => {
    const c = rt.comparison;
    expect(c.sheetOrderEqual).toBe(true);
    for (const s of c.sheets) {
      expect(s.mismatches, s.name).toEqual([]);
      expect(s.missingColumns, s.name).toEqual([]);
      expect(s.columnOrderEqual, s.name).toBe(true);
      expect(s.rowsExported, s.name).toBe(s.rowsOriginal);
    }
    expect(c.sheets.find((s) => s.name === '节点')!.addedColumns).toEqual(['副方向', '技能', '原技术方向']);
    expect(c.sheets.filter((s) => s.name !== '节点').every((s) => s.addedColumns.length === 0)).toBe(true);
    expect(c.ok).toBe(true);
  });
  it('往返二：派生栏的不一致行数', () => {
    const derived = Object.fromEntries(rt.comparison.sheets.flatMap((s) => s.derived.map((d) => [`${s.name}.${d.column}`, d.mismatchRows])));
    expect(derived).toEqual({ '节点.通向': 939, '节点.通向的终局': 3, '连线.起点名字': 93, '连线.终点名字': 69 });
  });
  it('往返二：只因别名统一造成的不同单独计数，“处理”栏原表写“删”、导出写“删除”的 270 格', () => {
    const aliased = Object.fromEntries(rt.comparison.sheets.flatMap((s) => s.aliased.map((a) => [`${s.name}.${a.column}.${a.alias}→${a.canonical}`, a.cells])));
    expect(aliased).toEqual({ '已删或已合并.处理.删→删除': 270 });
  });
});

describe('仓库里的数据文件', () => {
  // 仓库里有图数据时，它必须是规范写法、体检没有错误（CI 每次提交都查）。
  it.skipIf(!existsSync(join(loadEnv().root, 'data/graph/meta.json')))('是规范写法，且体检没有错误', () => {
    const files = readDataDir(join(env.root, 'data'));
    expect(checkCanonical(files, env.schema)).toEqual([]);
    const ds = readDataset(files, env.schema);
    // 按项目设置（schema/validate.json）的级别体检，和 CI 的 pnpm cli validate 一致。
    const r = validate(ds, env.schema, { taxonomy: env.taxonomy, duplicates: false, ruleLevels: env.ruleLevels });
    expect(r.counts.error).toBe(0);
    // 词表的别名（如“删”）都已整理成规范写法。
    expect(findAliases(ds, env.schema)).toEqual([]);
    expect(r.issues.filter((i) => i.rule === 'field.alias')).toEqual([]);
  });
});
