/**
 * xlsx（已读成 WorkbookData）→ 数据集。
 *
 * - 节点、连线、墓碑三张表按字段表的 Excel 栏名逐栏读；派生栏忽略；投影栏（通向的终局）解析成终局记录。
 * - 字段表不认识的栏原样存进记录的 extra，并记下它跟在哪个已知栏后面，导出时放回原处。
 * - 其它表原样存档。
 * - 导入不做判断：值不合规也照收（整数栏写错了就存原文），由校验器报告。导入只在认不出结构时报错。
 * - 唯一的例外是词表登记的别名（schema/vocab.json 的 aliases）：存成规范写法，每个（栏、别名）给一条汇总提示。
 */
import { scanRecordAliases } from '../aliases.ts';
import { compareIds, idPrefix, sortById } from '../ids.ts';
import { emptyDataset, getId, isEmptyValue, type Dataset, type ExtraColumn, type Rec, type SheetRef } from '../model.ts';
import type { EntityDef, FieldDef, Schema, SheetEntityName } from '../schema.ts';
import { parseCell } from '../values.ts';
import type { SheetData, WorkbookData } from '../xlsx/types.ts';

export interface ImportWarning {
  sheet: string;
  /** Excel 里的行号（表头是第 1 行）。 */
  row?: number;
  id?: string;
  message: string;
}

export interface ImportResult {
  dataset: Dataset;
  warnings: ImportWarning[];
}

export class ImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImportError';
  }
}

interface Column {
  index: number;
  header: string;
  field?: FieldDef;
  extra?: string;
}

interface ParsedSheet {
  records: Rec[];
  rows: number[];
  projections: Map<string, { rec: Rec; text: string; row: number }[]>;
  extraColumns: ExtraColumn[];
}

function parseEntitySheet(sheet: SheetData, entity: EntityDef, warnings: ImportWarning[]): ParsedSheet {
  const header = sheet.rows[0] ?? [];
  let width = header.length;
  for (const r of sheet.rows) width = Math.max(width, r.length);
  const columns: Column[] = [];
  const usedFields = new Set<string>();
  const usedExtra = new Set<string>();
  const extraColumns: ExtraColumn[] = [];
  let lastKnown: string | null = null;
  for (let i = 0; i < width; i++) {
    let name = header[i] ?? null;
    if (name === null) {
      const hasData = sheet.rows.some((r, ri) => ri > 0 && r[i] !== null && r[i] !== undefined);
      if (!hasData) continue;
      name = `（第 ${i + 1} 栏）`;
      warnings.push({ sheet: sheet.name, row: 1, message: `第 ${i + 1} 栏没有表头但有数据，按不认识的栏保留为“${name}”` });
    }
    const field = entity.byExcel.get(name);
    if (field && !usedFields.has(field.key)) {
      usedFields.add(field.key);
      columns.push({ index: i, header: name, field });
      lastKnown = name;
      continue;
    }
    let extra = name;
    if (field) warnings.push({ sheet: sheet.name, row: 1, message: `表头“${name}”重复出现，第 ${i + 1} 栏按不认识的栏保留` });
    for (let k = 2; usedExtra.has(extra) || entity.byExcel.has(extra); k++) extra = `${name}#${k}`;
    usedExtra.add(extra);
    columns.push({ index: i, header: name, extra });
    extraColumns.push({ name: extra, after: lastKnown });
  }

  // import_default 只在表里根本没有这一栏时生效；有这一栏而格子为空，就留空，交给校验器报必填缺失。
  const present = new Set(columns.flatMap((c) => (c.field ? [c.field.key] : [])));
  const defaults = entity.storedFields.filter((f) => f.importDefault !== undefined && !present.has(f.key));
  const records: Rec[] = [];
  const rows: number[] = [];
  const projections = new Map<string, { rec: Rec; text: string; row: number }[]>();
  for (let ri = 1; ri < sheet.rows.length; ri++) {
    const row = sheet.rows[ri]!;
    if (row.every((c) => c === null || c === undefined)) continue;
    const rec: Rec = {};
    const extra: Record<string, string> = {};
    for (const col of columns) {
      const text = row[col.index] ?? null;
      if (text === null) continue;
      if (col.extra !== undefined) {
        extra[col.extra] = text;
        continue;
      }
      const f = col.field!;
      if (f.storage === 'derived') continue;
      if (f.storage === 'projected') {
        let l = projections.get(f.key);
        if (!l) projections.set(f.key, (l = []));
        l.push({ rec, text, row: ri + 1 });
        continue;
      }
      const v = parseCell(f, text);
      if (v !== undefined) rec[f.key] = v;
    }
    for (const f of defaults) {
      if (!isEmptyValue(rec[f.importDefault!])) rec[f.key] = rec[f.importDefault!];
    }
    if (Object.keys(extra).length > 0) rec.extra = extra;
    records.push(rec);
    rows.push(ri + 1);
  }
  return { records, rows, projections, extraColumns };
}

const ENDING_TOKEN = /^([A-Za-z]+[0-9]+)(?:\s+([\s\S]*))?$/;
const ENDING_SPLIT = /[、；;，,]/;

/** 由节点上的“通向的终局”文字建终局记录。 */
function buildEndings(items: { rec: Rec; text: string; row: number }[], sheet: string, warnings: ImportWarning[]): Rec[] {
  const endings = new Map<string, { names: Map<string, number>; nodes: Set<string> }>();
  for (const { rec, text, row } of items) {
    const nodeId = getId(rec);
    if (/[；;，,]/.test(text)) {
      warnings.push({ sheet, row, id: nodeId, message: `“通向的终局”没有统一用“、”分隔，导出时会改写为“、”：${text}` });
    }
    for (const raw of text.split(ENDING_SPLIT)) {
      const token = raw.trim();
      if (token === '') continue;
      const m = ENDING_TOKEN.exec(token);
      if (!m) {
        warnings.push({ sheet, row, id: nodeId, message: `“通向的终局”里认不出终局编号：${token}` });
        continue;
      }
      const id = m[1]!;
      const name = m[2]?.trim();
      let e = endings.get(id);
      if (!e) endings.set(id, (e = { names: new Map(), nodes: new Set() }));
      if (name) e.names.set(name, (e.names.get(name) ?? 0) + 1);
      if (nodeId !== '') e.nodes.add(nodeId);
    }
  }
  const out: Rec[] = [];
  for (const id of [...endings.keys()].sort(compareIds)) {
    const e = endings.get(id)!;
    let best: string | undefined;
    let bestCount = 0;
    for (const [n, c] of e.names) {
      if (c > bestCount) {
        best = n;
        bestCount = c;
      }
    }
    if (e.names.size > 1) {
      const all = [...e.names].map(([n, c]) => `“${n}”${c} 处`).join('、');
      warnings.push({ sheet, id, message: `终局 ${id} 的名称写法不一：${all}；取出现最多的“${best}”` });
    }
    const rec: Rec = { id };
    if (best !== undefined) rec.name = best;
    rec.family = idPrefix(id);
    rec.nodes = [...e.nodes].sort(compareIds);
    out.push(rec);
  }
  return out;
}

export function importWorkbook(wb: WorkbookData, schema: Schema): ImportResult {
  const warnings: ImportWarning[] = [];
  const ds = emptyDataset();
  const bySheet = new Map<string, SheetEntityName>();
  for (const k of ['node', 'edge', 'tombstone'] as const) {
    const s = schema.entities[k].sheet;
    if (s !== undefined) bySheet.set(s, k);
  }
  const sheets: SheetRef[] = [];
  const seen = new Set<SheetEntityName>();
  let nodeSheet: ParsedSheet | undefined;
  for (const sheet of wb.sheets) {
    const kind = bySheet.get(sheet.name);
    if (kind === undefined) {
      sheets.push({ name: sheet.name, kind: 'archive' });
      ds.archive.push({ name: sheet.name, freeze: sheet.freeze, widths: sheet.widths, rows: sheet.rows.map((r) => [...r]) });
      continue;
    }
    seen.add(kind);
    sheets.push({ name: sheet.name, kind });
    const parsed = parseEntitySheet(sheet, schema.entities[kind], warnings);
    for (const u of scanRecordAliases(schema.entities[kind], parsed.records, schema, true)) {
      warnings.push({ sheet: sheet.name, message: `“${u.excel ?? u.label}”栏有 ${u.count} 格写作“${u.alias}”，已统一为“${u.canonical}”` });
    }
    ds.layout.extraColumns[kind] = parsed.extraColumns;
    if (kind === 'node') {
      nodeSheet = parsed;
      ds.nodes = sortById(parsed.records);
    } else if (kind === 'edge') ds.edges = sortById(parsed.records);
    else ds.tombstones = parsed.records;
    parsed.records.forEach((r, i) => {
      if (kind !== 'tombstone' && getId(r) === '') warnings.push({ sheet: sheet.name, row: parsed.rows[i]!, message: '这一行没有编号' });
    });
  }
  for (const k of ['node', 'edge'] as const) {
    if (!seen.has(k)) throw new ImportError(`工作簿里找不到“${schema.entities[k].sheet}”表`);
  }
  const endingField = schema.entities.node.fields.find((f) => f.storage === 'projected' && f.derive === 'node_endings');
  const endingItems = (endingField && nodeSheet?.projections.get(endingField.key)) || [];
  ds.endings = buildEndings(endingItems, schema.entities.node.sheet ?? '节点', warnings);
  ds.layout.sheets = sheets;
  return { dataset: ds, warnings };
}
