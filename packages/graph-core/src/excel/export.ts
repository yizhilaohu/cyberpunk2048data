/**
 * 数据集 → xlsx（WorkbookData）。
 *
 * - 表的先后按工作簿布局（archive/workbook.json）；布局里缺的图表补在最后。
 * - 栏的先后按字段表；平台不认识的栏插回它原来跟着的那一栏后面。
 * - 派生栏、投影栏在这里重新计算，不读任何存下来的旧值。
 * - 存档表原样写回。
 */
import { GraphIndex } from '../graph.ts';
import { sortById } from '../ids.ts';
import { getExtra, type Cell, type Dataset, type ExtraColumn, type Rec, type SheetRef } from '../model.ts';
import type { EntityDef, FieldDef, Schema, SheetEntityName } from '../schema.ts';
import { formatCell } from '../values.ts';
import type { SheetData, WorkbookData } from '../xlsx/types.ts';
import { DERIVATIONS } from './derive.ts';

export interface ExportColumn {
  header: string;
  field?: FieldDef;
  extra?: string;
}

const EXTRA_WIDTH = 12;

/** 一张图表的栏：字段表里有 Excel 栏名的字段按顺序排，不认识的栏插回原处。 */
export function entityColumns(entity: EntityDef, extras: readonly ExtraColumn[]): ExportColumn[] {
  const known = entity.fields.filter((f) => f.excel !== undefined);
  const knownHeaders = new Set(known.map((f) => f.excel!));
  const byAnchor = new Map<string | null, ExtraColumn[]>();
  for (const x of extras) {
    const anchor = x.after !== null && knownHeaders.has(x.after) ? x.after : x.after === null ? null : '\u0000末尾';
    let l = byAnchor.get(anchor);
    if (!l) byAnchor.set(anchor, (l = []));
    l.push(x);
  }
  const cols: ExportColumn[] = [];
  const pushExtras = (anchor: string | null) => {
    for (const x of byAnchor.get(anchor) ?? []) cols.push({ header: x.name, extra: x.name });
  };
  pushExtras(null);
  for (const f of known) {
    cols.push({ header: f.excel!, field: f });
    pushExtras(f.excel!);
  }
  pushExtras('\u0000末尾');
  return cols;
}

function entitySheet(name: string, entity: EntityDef, records: readonly Rec[], extras: readonly ExtraColumn[], index: GraphIndex): SheetData {
  const cols = entityColumns(entity, extras);
  const rows: Cell[][] = [cols.map((c) => c.header)];
  for (const rec of records) {
    const extra = getExtra(rec);
    rows.push(
      cols.map((c) => {
        if (c.extra !== undefined) return extra?.[c.extra] ?? null;
        const f = c.field!;
        if (f.storage === 'stored') return formatCell(rec[f.key]);
        return DERIVATIONS[f.derive!]!(rec, index);
      }),
    );
  }
  return {
    name,
    rows,
    freeze: entity.freeze,
    widths: cols.map((c) => (c.field ? (c.field.width ?? null) : EXTRA_WIDTH)),
  };
}

export function exportWorkbook(ds: Dataset, schema: Schema): WorkbookData {
  const index = new GraphIndex(ds);
  const order: SheetRef[] = [...ds.layout.sheets];
  for (const k of ['node', 'edge', 'tombstone'] as const) {
    if (!order.some((s) => s.kind === k)) order.push({ name: schema.entities[k].sheet!, kind: k });
  }
  for (const a of ds.archive) {
    if (!order.some((s) => s.kind === 'archive' && s.name === a.name)) order.push({ name: a.name, kind: 'archive' });
  }
  const records: Record<SheetEntityName, readonly Rec[]> = { node: sortById(ds.nodes), edge: sortById(ds.edges), tombstone: ds.tombstones };
  const sheets: SheetData[] = [];
  for (const s of order) {
    if (s.kind === 'archive') {
      const a = ds.archive.find((x) => x.name === s.name);
      if (a) sheets.push({ name: a.name, rows: a.rows, freeze: a.freeze, widths: a.widths });
      continue;
    }
    const entity = schema.entities[s.kind];
    sheets.push(entitySheet(entity.sheet ?? s.name, entity, records[s.kind], ds.layout.extraColumns[s.kind], index));
  }
  return { sheets };
}
