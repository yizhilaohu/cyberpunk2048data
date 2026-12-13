/**
 * 往返测试。
 *   往返一：导入 → 导出 → 再导入，两次得到的数据文件逐字节相同。
 *   往返二：导出的 xlsx 与原表逐格比较，所有非派生的格子相等；派生栏的不一致、只因词表别名统一造成的不同单独列出。
 * 另外检查导出是确定的：同样的数据导出两次，xlsx 逐字节相同。
 */
import {
  compareOptionsFromSchema,
  compareWorkbooks,
  exportWorkbook,
  importWorkbook,
  readDataset,
  readXlsx,
  writeDataset,
  writeXlsx,
  type FileMap,
  type ImportWarning,
  type WorkbookComparison,
} from '@cyberpunk2048data/graph-core';
import type { Env } from './io.ts';

export interface RoundtripResult {
  ok: boolean;
  files: number;
  /** 往返一里内容不同的文件。 */
  rt1Differs: string[];
  exportDeterministic: boolean;
  comparison: WorkbookComparison;
  importWarnings: ImportWarning[];
  seconds: { read: number; import: number; export: number; total: number };
}

function differing(a: FileMap, b: FileMap): string[] {
  const out: string[] = [];
  for (const k of new Set([...a.keys(), ...b.keys()])) if (a.get(k) !== b.get(k)) out.push(k);
  return out.sort();
}

export function runRoundtrip(env: Env, bytes: Uint8Array): RoundtripResult {
  const t0 = performance.now();
  const original = readXlsx(bytes);
  const t1 = performance.now();
  const first = importWorkbook(original, env.schema);
  const files1 = writeDataset(first.dataset, env.schema);
  const t2 = performance.now();
  const reloaded = readDataset(files1, env.schema);
  const exported = writeXlsx(exportWorkbook(reloaded, env.schema));
  const t3 = performance.now();
  const exported2 = writeXlsx(exportWorkbook(readDataset(files1, env.schema), env.schema));
  const exportedWb = readXlsx(exported);
  const second = importWorkbook(exportedWb, env.schema);
  const files2 = writeDataset(second.dataset, env.schema);
  const rt1Differs = differing(files1, files2);
  const exportDeterministic = exported.length === exported2.length && exported.every((b, i) => b === exported2[i]);
  const comparison = compareWorkbooks(original, exportedWb, { ...compareOptionsFromSchema(env.schema, original), maxExamples: 10 });
  const t4 = performance.now();
  return {
    ok: rt1Differs.length === 0 && exportDeterministic && comparison.ok,
    files: files1.size,
    rt1Differs,
    exportDeterministic,
    comparison,
    importWarnings: first.warnings,
    seconds: { read: (t1 - t0) / 1000, import: (t2 - t1) / 1000, export: (t3 - t2) / 1000, total: (t4 - t0) / 1000 },
  };
}

function cell(s: string | null): string {
  return s === null ? '（空）' : s.replace(/\|/g, '\\|').replace(/\n/g, '⏎');
}

export function renderRoundtrip(r: RoundtripResult, label: string): string {
  const c = r.comparison;
  const out: string[] = [];
  out.push('# 往返报告', '');
  out.push(`- 工作簿：${label}`);
  out.push(`- 用时：读 xlsx ${r.seconds.read.toFixed(2)} 秒，导入 ${r.seconds.import.toFixed(2)} 秒，导出 ${r.seconds.export.toFixed(2)} 秒，全程 ${r.seconds.total.toFixed(2)} 秒`);
  out.push(`- 结论：${r.ok ? '通过' : '不通过'}`, '');

  out.push('## 往返一：导入 → 导出 → 再导入', '');
  out.push(r.rt1Differs.length === 0 ? `两次导入得到的 ${r.files} 个数据文件逐字节相同。` : `有 ${r.rt1Differs.length} 个文件不同：${r.rt1Differs.join('、')}`);
  out.push(`同样的数据导出两次，xlsx ${r.exportDeterministic ? '逐字节相同' : '不同'}。`, '');

  out.push('## 往返二：导出的 xlsx 与原表逐格比较', '');
  out.push(`表的先后${c.sheetOrderEqual ? '一致' : '不一致'}：原表 ${c.sheetsOriginal.join('、')}；导出 ${c.sheetsExported.join('、')}。`, '');
  out.push('节点表、连线表按编号对齐行，其余表按行号对齐。', '');
  out.push('| 表 | 对齐 | 行数（原/导出） | 对不上的行（原表有/导出有） | 比较的非派生格子 | 不相等 | 别名统一 | 栏的先后 | 原表有、导出没有的栏 | 导出多出的栏 |', '|---|---|---|---|---|---|---|---|---|---|');
  for (const s of c.sheets) {
    const aliasCells = s.aliased.reduce((n, a) => n + a.cells, 0);
    out.push(
      `| ${s.name} | ${s.alignedBy === null ? '行号' : `按“${s.alignedBy}”`} | ${s.rowsOriginal} / ${s.rowsExported} | ${s.missingRows.length} / ${s.addedRows.length} | ${s.comparedCells} | ${s.mismatches.length} | ${aliasCells} | ${s.columnOrderEqual ? '一致' : '不一致'} | ${s.missingColumns.join('、') || '无'} | ${s.addedColumns.join('、') || '无'} |`,
    );
  }
  out.push('');
  const noted = c.sheets.filter((s) => s.notes.length > 0);
  if (noted.length > 0) {
    out.push('### 行序说明（不算格子不同）', '');
    for (const s of noted) for (const n of s.notes) out.push(`- ${s.name}：${n}`);
    out.push('');
  }
  const unmatched = c.sheets.filter((s) => s.missingRows.length + s.addedRows.length > 0);
  if (unmatched.length > 0) {
    out.push('### 对不上的行', '');
    for (const s of unmatched) {
      for (const r of s.missingRows.slice(0, 50)) out.push(`- ${s.name}：原表第 ${r.row} 行（${r.key ?? '无编号'}）在导出里没有`);
      for (const r of s.addedRows.slice(0, 50)) out.push(`- ${s.name}：导出第 ${r.row} 行（${r.key ?? '无编号'}）在原表里没有`);
    }
    out.push('');
  }
  const bad = c.sheets.filter((s) => s.mismatches.length > 0);
  if (bad.length > 0) {
    out.push('### 不相等的非派生格子', '');
    for (const s of bad) {
      for (const m of s.mismatches.slice(0, 50)) out.push(`- ${s.name} 第 ${m.row} 行（${m.key ?? ''}）“${m.column}”：原表 ${cell(m.original)}；导出 ${cell(m.exported)}`);
      if (s.mismatches.length > 50) out.push(`- ……${s.name} 另有 ${s.mismatches.length - 50} 处`);
    }
    out.push('');
  }
  const aliasSheets = c.sheets.filter((s) => s.aliased.length > 0);
  if (aliasSheets.length > 0) {
    out.push('### 别名统一（不算不相等）', '');
    out.push('原表里写的是词表登记的旧写法（别名），导入时已统一为规范写法，所以导出与原表不同。', '');
    out.push('| 表 | 栏 | 原表写法 | 规范写法 | 格数 |', '|---|---|---|---|---|');
    for (const s of aliasSheets) for (const a of s.aliased) out.push(`| ${s.name} | ${a.column} | ${a.alias} | ${a.canonical} | ${a.cells} |`);
    out.push('');
    for (const s of aliasSheets) {
      for (const a of s.aliased) {
        out.push(`#### ${s.name}“${a.column}”写作“${a.alias}”的例子`, '');
        for (const m of a.examples) out.push(`- 第 ${m.row} 行 ${m.key ?? ''}：原表 ${cell(m.original)}；导出 ${cell(m.exported)}`);
        if (a.cells > a.examples.length) out.push(`- ……另有 ${a.cells - a.examples.length} 格`);
        out.push('');
      }
    }
  }
  out.push('### 派生栏', '');
  out.push('派生栏在导出时由连线表、终局表重新计算，与原表不一致的行如下（原表的说明页已承认旧节点的“通向”没有随新连线更新）。', '');
  out.push('| 表 | 栏 | 方式 | 不一致的行数 |', '|---|---|---|---|');
  for (const s of c.sheets) for (const d of s.derived) out.push(`| ${s.name} | ${d.column} | ${d.storage === 'derived' ? '派生' : '投影（由终局记录写回）'} | ${d.mismatchRows} |`);
  out.push('');
  for (const s of c.sheets) {
    for (const d of s.derived) {
      if (d.examples.length === 0) continue;
      out.push(`#### ${s.name}“${d.column}”的例子`, '');
      for (const m of d.examples) {
        out.push(`- 第 ${m.row} 行 ${m.key ?? ''}`, `  - 原表：${cell(m.original)}`, `  - 导出：${cell(m.exported)}`);
      }
      out.push('');
    }
  }
  if (r.importWarnings.length > 0) {
    out.push('## 导入提示', '');
    for (const w of r.importWarnings) out.push(`- [${w.sheet}${w.row ? ` 第 ${w.row} 行` : ''}${w.id ? ` ${w.id}` : ''}] ${w.message}`);
  }
  return out.join('\n');
}
