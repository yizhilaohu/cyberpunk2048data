/**
 * 两个工作簿逐格比较（往返测试二用）。
 *
 * - 栏按栏名对齐。
 * - 节点表、连线表的行按编号对齐：导出按编号排序（这是规范顺序），原表只要中间有空行或不是按编号排的，
 *   按行号对齐就会报出成千上万处“不同”，真正原因却只是行序。行序问题单独写成说明，不算格子不同。
 * - 墓碑表（日志）和存档表仍按行号对齐；墓碑表先去掉空行（导入时本来就跳过空行）。
 * - 派生栏（以及投影栏）的不一致单独统计，不算作错误：原表的说明页已承认旧节点的“通向”没有随新连线更新。
 * - 只因词表别名造成的不同（原表写旧写法、导出写规范写法，如“删”→“删除”）也单独统计，不算不相等。
 */
import { compareIds } from '../ids.ts';
import type { Cell } from '../model.ts';
import { aliasFields } from '../aliases.ts';
import type { Schema, Storage } from '../schema.ts';
import type { SheetData, WorkbookData } from '../xlsx/types.ts';

export interface CellMismatch {
  /** 原表里的 Excel 行号（表头是第 1 行）；原表没有这一行时是导出里的行号。 */
  row: number;
  /** 这一行的编号（按编号对齐时）或第一栏的值，方便定位。 */
  key: string | null;
  column: string;
  original: Cell;
  exported: Cell;
}

export interface DerivedColumnReport {
  column: string;
  storage: Exclude<Storage, 'stored'>;
  mismatchRows: number;
  examples: CellMismatch[];
}

/** 只因词表别名造成的不同：原表是别名，导出是它的规范写法。 */
export interface AliasColumnReport {
  column: string;
  alias: string;
  canonical: string;
  /** 这样的格子数。 */
  cells: number;
  examples: CellMismatch[];
}

export interface RowRef {
  row: number;
  key: string | null;
}

export interface SheetComparison {
  name: string;
  inOriginal: boolean;
  inExported: boolean;
  /** 按哪一栏对齐行；null 表示按行号。 */
  alignedBy: string | null;
  columnsOriginal: string[];
  columnsExported: string[];
  /** 原表有、导出没有的栏。 */
  missingColumns: string[];
  /** 导出有、原表没有的栏。 */
  addedColumns: string[];
  /** 两边共有的栏，先后是否一致。 */
  columnOrderEqual: boolean;
  /** 两边的行数（含表头和空行）。 */
  rowsOriginal: number;
  rowsExported: number;
  /** 原表有、导出里对不上的行（行号是原表的）。 */
  missingRows: RowRef[];
  /** 导出有、原表里对不上的行（行号是导出的）。 */
  addedRows: RowRef[];
  /** 行序、空行、编号重复之类的说明；不算格子不同。 */
  notes: string[];
  /** 比较过的非派生格子数。 */
  comparedCells: number;
  mismatches: CellMismatch[];
  derived: DerivedColumnReport[];
  /** 只因别名造成的不同，不算在 mismatches 里。 */
  aliased: AliasColumnReport[];
}

export interface WorkbookComparison {
  sheetsOriginal: string[];
  sheetsExported: string[];
  sheetOrderEqual: boolean;
  sheets: SheetComparison[];
  /** 表、栏、行都对得上（导出多出的平台新增栏除外），非派生格子全部相等。行序说明不影响结论。 */
  ok: boolean;
}

export interface CompareOptions {
  /** 表名 → 栏名 → 派生方式。 */
  derived?: Map<string, Map<string, Exclude<Storage, 'stored'>>>;
  /** 表名 → 按哪一栏（编号栏）对齐行。没有登记的表按行号对齐。 */
  keyColumns?: Map<string, string>;
  /** 这些表先去掉空行再比（导入时会跳过空行的表）。 */
  dropBlankRows?: Set<string>;
  /** 每个派生栏最多保留几个例子。 */
  maxExamples?: number;
  /** 导出允许多出来的栏（平台新增字段）。 */
  allowedAddedColumns?: Map<string, Set<string>>;
  /** 表名 → 栏名 → 别名 → 规范写法。 */
  aliases?: Map<string, Map<string, ReadonlyMap<string, string>>>;
}

/** 从字段表得到每张图表的派生栏、对齐栏、平台新增栏和别名。 */
export function compareOptionsFromSchema(schema: Schema, original: WorkbookData): CompareOptions {
  const derived = new Map<string, Map<string, Exclude<Storage, 'stored'>>>();
  const allowed = new Map<string, Set<string>>();
  const keyColumns = new Map<string, string>();
  const dropBlankRows = new Set<string>();
  const aliases = new Map<string, Map<string, ReadonlyMap<string, string>>>();
  for (const k of ['node', 'edge', 'tombstone'] as const) {
    const e = schema.entities[k];
    if (e.sheet === undefined) continue;
    const am = new Map<string, ReadonlyMap<string, string>>();
    for (const { field, aliases: a } of aliasFields(e, schema)) if (field.excel !== undefined) am.set(field.excel, a);
    if (am.size > 0) aliases.set(e.sheet, am);
    const m = new Map<string, Exclude<Storage, 'stored'>>();
    for (const f of e.fields) if (f.excel !== undefined && f.storage !== 'stored') m.set(f.excel, f.storage);
    derived.set(e.sheet, m);
    dropBlankRows.add(e.sheet);
    const idExcel = e.byKey.get('id')?.excel;
    if (!e.log && idExcel !== undefined) keyColumns.set(e.sheet, idExcel);
    const orig = original.sheets.find((s) => s.name === e.sheet);
    const origHeaders = new Set((orig?.rows[0] ?? []).filter((h): h is string => h !== null));
    allowed.set(e.sheet, new Set(e.fields.filter((f) => f.excel !== undefined && !origHeaders.has(f.excel)).map((f) => f.excel!)));
  }
  return { derived, allowedAddedColumns: allowed, keyColumns, dropBlankRows, aliases };
}

function headers(s: SheetData | undefined): string[] {
  return (s?.rows[0] ?? []).map((h, i) => h ?? `（第 ${i + 1} 栏）`);
}

function norm(c: Cell | undefined): Cell {
  return c === undefined || c === '' ? null : c;
}

function isBlank(row: readonly Cell[] | undefined): boolean {
  return row === undefined || row.every((c) => norm(c) === null);
}

interface Row {
  /** Excel 行号。 */
  no: number;
  cells: Cell[];
}

function listRows(s: SheetData | undefined, dropBlank: boolean): { rows: Row[]; blank: number[] } {
  const rows: Row[] = [];
  const blank: number[] = [];
  const src = s?.rows ?? [];
  for (let i = 1; i < src.length; i++) {
    const cells = src[i] ?? [];
    if (dropBlank && isBlank(cells)) blank.push(i + 1);
    else rows.push({ no: i + 1, cells });
  }
  return { rows, blank };
}

function rowList(nos: number[]): string {
  const shown = nos.slice(0, 10).map((n) => `第 ${n} 行`).join('、');
  return nos.length > 10 ? `${shown}等 ${nos.length} 行` : shown;
}

function compareSheet(name: string, a: SheetData | undefined, b: SheetData | undefined, opts: CompareOptions): SheetComparison {
  const ha = headers(a);
  const hb = headers(b);
  const ia = new Map<string, number>();
  ha.forEach((h, i) => ia.has(h) || ia.set(h, i));
  const ib = new Map<string, number>();
  hb.forEach((h, i) => ib.has(h) || ib.set(h, i));
  const common = ha.filter((h) => ib.has(h));
  const commonB = hb.filter((h) => ia.has(h));
  const derivedCols = opts.derived?.get(name) ?? new Map<string, Exclude<Storage, 'stored'>>();
  const aliasCols = opts.aliases?.get(name);
  const max = opts.maxExamples ?? 10;
  const dropBlank = opts.dropBlankRows?.has(name) ?? false;
  const ra = listRows(a, dropBlank);
  const rb = listRows(b, dropBlank);
  const notes: string[] = [];
  if (ra.blank.length > 0) notes.push(`原表有空行：${rowList(ra.blank)}（导入时跳过，不算格子不同）`);
  if (rb.blank.length > 0) notes.push(`导出有空行：${rowList(rb.blank)}`);

  const mismatches: CellMismatch[] = [];
  const derived = new Map<string, DerivedColumnReport>();
  const aliased = new Map<string, AliasColumnReport>();
  const missingRows: RowRef[] = [];
  const addedRows: RowRef[] = [];
  let compared = 0;

  const compareRows = (x: Row | undefined, y: Row | undefined, key: string | null) => {
    const row = x?.no ?? y?.no ?? 0;
    for (const h of common) {
      const va = norm(x?.cells[ia.get(h)!]);
      const vb = norm(y?.cells[ib.get(h)!]);
      const storage = derivedCols.get(h);
      if (storage !== undefined) {
        let rep = derived.get(h);
        if (!rep) derived.set(h, (rep = { column: h, storage, mismatchRows: 0, examples: [] }));
        if (va !== vb) {
          rep.mismatchRows++;
          if (rep.examples.length < max) rep.examples.push({ row, key, column: h, original: va, exported: vb });
        }
        continue;
      }
      compared++;
      if (va === vb) continue;
      const canonical = va === null ? undefined : aliasCols?.get(h)?.get(va);
      if (canonical !== undefined && canonical === vb) {
        const k = `${h}\u0000${va}`;
        let rep = aliased.get(k);
        if (!rep) aliased.set(k, (rep = { column: h, alias: va!, canonical, cells: 0, examples: [] }));
        rep.cells++;
        if (rep.examples.length < max) rep.examples.push({ row, key, column: h, original: va, exported: vb });
        continue;
      }
      mismatches.push({ row, key, column: h, original: va, exported: vb });
    }
  };

  const keyHeader = opts.keyColumns?.get(name);
  const ka = keyHeader === undefined ? undefined : ia.get(keyHeader);
  const kb = keyHeader === undefined ? undefined : ib.get(keyHeader);
  const keyed = keyHeader !== undefined && ka !== undefined && kb !== undefined;
  if (keyed) {
    // 编号 → 导出里这个编号的各行（编号重复时按出现的先后一一配对）。
    const byKey = new Map<string, Row[]>();
    for (const r of rb.rows) {
      const k = norm(r.cells[kb]);
      if (k === null) continue;
      const l = byKey.get(k);
      if (l) l.push(r);
      else byKey.set(k, [r]);
    }
    const used = new Set<Row>();
    const seen = new Map<string, number>();
    let prev: { key: string; no: number } | undefined;
    let orderNoted = false;
    const noKey: number[] = [];
    for (const x of ra.rows) {
      const k = norm(x.cells[ka]);
      if (k === null) {
        noKey.push(x.no);
        missingRows.push({ row: x.no, key: null });
        continue;
      }
      const first = seen.get(k);
      if (first !== undefined) notes.push(`原表第 ${x.no} 行的编号 ${k} 与第 ${first} 行重复`);
      else seen.set(k, x.no);
      if (!orderNoted && prev && compareIds(k, prev.key) < 0) {
        notes.push(`原表第 ${x.no} 行起不是按编号排序（${k} 排在第 ${prev.no} 行的 ${prev.key} 后面）；导出按编号排序，比较按编号对齐`);
        orderNoted = true;
      }
      prev = { key: k, no: x.no };
      const y = byKey.get(k)?.shift();
      if (y === undefined) {
        missingRows.push({ row: x.no, key: k });
        continue;
      }
      used.add(y);
      compareRows(x, y, k);
    }
    if (noKey.length > 0) notes.push(`原表这些行没有编号，无法对齐：${rowList(noKey)}`);
    for (const y of rb.rows) if (!used.has(y)) addedRows.push({ row: y.no, key: norm(y.cells[kb]) });
  } else {
    const n = Math.max(ra.rows.length, rb.rows.length);
    for (let i = 0; i < n; i++) {
      const x = ra.rows[i];
      const y = rb.rows[i];
      const key = norm(x?.cells[0]) ?? norm(y?.cells[0]);
      if (x === undefined) addedRows.push({ row: y!.no, key });
      else if (y === undefined) missingRows.push({ row: x.no, key });
      else compareRows(x, y, key);
    }
  }

  return {
    name,
    inOriginal: a !== undefined,
    inExported: b !== undefined,
    alignedBy: keyed ? keyHeader : null,
    columnsOriginal: ha,
    columnsExported: hb,
    missingColumns: ha.filter((h) => !ib.has(h)),
    addedColumns: hb.filter((h) => !ia.has(h)),
    columnOrderEqual: common.length === commonB.length && common.every((h, i) => commonB[i] === h),
    rowsOriginal: a?.rows.length ?? 0,
    rowsExported: b?.rows.length ?? 0,
    missingRows,
    addedRows,
    notes,
    comparedCells: compared,
    mismatches,
    derived: [...derived.values()],
    aliased: [...aliased.values()],
  };
}

export function compareWorkbooks(original: WorkbookData, exported: WorkbookData, opts: CompareOptions = {}): WorkbookComparison {
  const na = original.sheets.map((s) => s.name);
  const nb = exported.sheets.map((s) => s.name);
  const names = [...na, ...nb.filter((x) => !na.includes(x))];
  const sheets = names.map((name) =>
    compareSheet(
      name,
      original.sheets.find((s) => s.name === name),
      exported.sheets.find((s) => s.name === name),
      opts,
    ),
  );
  const sheetOrderEqual = na.length === nb.length && na.every((x, i) => nb[i] === x);
  const ok =
    sheetOrderEqual &&
    sheets.every((s) => {
      const allowed = opts.allowedAddedColumns?.get(s.name) ?? new Set<string>();
      return (
        s.inOriginal &&
        s.inExported &&
        s.missingColumns.length === 0 &&
        s.addedColumns.every((c) => allowed.has(c)) &&
        s.columnOrderEqual &&
        s.missingRows.length === 0 &&
        s.addedRows.length === 0 &&
        s.mismatches.length === 0
      );
    });
  return { sheetsOriginal: na, sheetsExported: nb, sheetOrderEqual, sheets, ok };
}
