/**
 * 数据集 ↔ 文件。核心库不碰磁盘：这里只在“相对路径 → 文本”的映射上工作，读写磁盘由命令行完成。
 *
 * 路径都相对于仓库的 data/ 目录：
 *   graph/meta.json            格式版本
 *   graph/nodes/01.jsonl …     节点，按所属组分文件（组名开头的数字，补足两位）
 *   graph/edges/01.jsonl …     连线，按连线自己的所属组分文件
 *   graph/endings.jsonl        终局
 *   graph/tombstones.jsonl     墓碑记录（日志，按追加先后）
 *   refs/sources.jsonl         文献库
 *   refs/citations.jsonl       引用
 *   archive/workbook.json      工作簿布局：表的先后、平台不认识的栏
 *   archive/<表名>.jsonl       不属于图内容的表，原样存档
 */
import { compareIds, sortById } from './ids.ts';
import { parseRecords, serializeRecords, stringifyJsonFile } from './jsonl.ts';
import {
  emptyDataset,
  getStr,
  type ArchivedSheet,
  type Cell,
  type Dataset,
  type ExtraColumn,
  type Rec,
  type SheetKind,
  type WorkbookLayout,
} from './model.ts';
import type { EntityDef, Schema } from './schema.ts';

export const FORMAT_NAME = 'cyberpunk2048data/graph';
export const FORMAT_VERSION = 1;

export type FileMap = Map<string, string>;

export const PATHS = {
  meta: 'graph/meta.json',
  nodesDir: 'graph/nodes/',
  edgesDir: 'graph/edges/',
  endings: 'graph/endings.jsonl',
  tombstones: 'graph/tombstones.jsonl',
  sources: 'refs/sources.jsonl',
  citations: 'refs/citations.jsonl',
  workbook: 'archive/workbook.json',
  archiveDir: 'archive/',
} as const;

/** 组名 → 文件名里的编号："1 经济与分配" → "01"。认不出开头数字时归到 "00"。 */
export function partitionKey(group: string | undefined): string {
  const m = group === undefined ? null : /^(\d+)/.exec(group);
  if (!m) return '00';
  return m[1]!.padStart(2, '0');
}

function sortNodeLists(entity: EntityDef, records: readonly Rec[]): Rec[] {
  const listFields = entity.storedFields.filter((f) => f.type === 'node_list').map((f) => f.key);
  if (listFields.length === 0) return [...records];
  return records.map((r) => {
    let copy: Rec | undefined;
    for (const k of listFields) {
      const v = r[k];
      if (Array.isArray(v)) {
        const sorted = [...new Set(v.map(String))].sort(compareIds);
        copy ??= { ...r };
        copy[k] = sorted;
      }
    }
    return copy ?? r;
  });
}

function partitioned(prefix: string, entity: EntityDef, records: readonly Rec[], extraOrder: string[], out: FileMap): void {
  const groups = new Map<string, Rec[]>();
  for (const r of sortById(records)) {
    const k = partitionKey(getStr(r, 'group'));
    let list = groups.get(k);
    if (!list) groups.set(k, (list = []));
    list.push(r);
  }
  for (const k of [...groups.keys()].sort()) {
    out.set(`${prefix}${k}.jsonl`, serializeRecords(entity, groups.get(k)!, extraOrder));
  }
}

function safeFileName(name: string): string {
  const s = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim();
  return s === '' || s === '.' || s === '..' ? '_' : s;
}

/** 给存档表分配文件名（同名时加序号），顺序与工作簿里的先后一致。 */
export function archiveFileNames(names: readonly string[]): Map<string, string> {
  const used = new Set<string>(['workbook']);
  const out = new Map<string, string>();
  for (const n of names) {
    const base = safeFileName(n);
    let candidate = base;
    for (let i = 2; used.has(candidate.toLowerCase()); i++) candidate = `${base}-${i}`;
    used.add(candidate.toLowerCase());
    out.set(n, `${candidate}.jsonl`);
  }
  return out;
}

function trimRow(row: readonly Cell[]): Cell[] {
  let end = row.length;
  while (end > 0 && (row[end - 1] === null || row[end - 1] === undefined || row[end - 1] === '')) end--;
  return row.slice(0, end).map((c) => (c === undefined || c === '' ? null : c));
}

function serializeArchive(sheet: ArchivedSheet): string {
  const head: Record<string, unknown> = { sheet: sheet.name };
  if (sheet.freeze && (sheet.freeze.columns > 0 || sheet.freeze.rows > 0)) head.freeze = { columns: sheet.freeze.columns, rows: sheet.freeze.rows };
  if (sheet.widths && sheet.widths.length > 0) head.widths = sheet.widths;
  let out = JSON.stringify(head) + '\n';
  for (const row of sheet.rows) out += JSON.stringify(trimRow(row)) + '\n';
  return out;
}

function parseArchive(text: string, file: string): ArchivedSheet {
  const lines = text.split('\n').filter((l, i, a) => !(i === a.length - 1 && l === ''));
  if (lines.length === 0) throw new Error(`${file} 是空文件`);
  const head = JSON.parse(lines[0]!) as { sheet?: unknown; freeze?: { columns?: unknown; rows?: unknown }; widths?: unknown };
  if (typeof head.sheet !== 'string') throw new Error(`${file} 第 1 行缺少 sheet`);
  const rows: Cell[][] = lines.slice(1).map((l, i) => {
    const v = JSON.parse(l) as unknown;
    if (!Array.isArray(v)) throw new Error(`${file} 第 ${i + 2} 行不是数组`);
    return v.map((c) => (c === null ? null : String(c)));
  });
  const sheet: ArchivedSheet = { name: head.sheet, rows };
  if (head.freeze) sheet.freeze = { columns: Number(head.freeze.columns ?? 0), rows: Number(head.freeze.rows ?? 0) };
  if (Array.isArray(head.widths)) sheet.widths = head.widths.map((w) => (typeof w === 'number' ? w : null));
  return sheet;
}

export interface WriteOptions {
  /** 只写这几部分；默认全写。导入 Excel 时不写 refs（文献不来自 Excel）。 */
  parts?: ReadonlyArray<'graph' | 'refs' | 'archive'>;
}

/** 把数据集写成“路径 → 文本”。同样的数据集，结果逐字节相同。 */
export function writeDataset(ds: Dataset, schema: Schema, opts: WriteOptions = {}): FileMap {
  const parts = new Set(opts.parts ?? ['graph', 'refs', 'archive']);
  const out: FileMap = new Map();
  const E = schema.entities;
  const extraOrder = (k: 'node' | 'edge' | 'tombstone') => ds.layout.extraColumns[k].map((c) => c.name);
  if (parts.has('graph')) {
    out.set(PATHS.meta, stringifyJsonFile({ format: FORMAT_NAME, version: FORMAT_VERSION }));
    partitioned(PATHS.nodesDir, E.node, ds.nodes, extraOrder('node'), out);
    partitioned(PATHS.edgesDir, E.edge, ds.edges, extraOrder('edge'), out);
    out.set(PATHS.endings, serializeRecords(E.ending, sortNodeLists(E.ending, sortById(ds.endings))));
    out.set(PATHS.tombstones, serializeRecords(E.tombstone, ds.tombstones, extraOrder('tombstone')));
  }
  if (parts.has('refs')) {
    out.set(PATHS.sources, serializeRecords(E.source, sortById(ds.sources)));
    out.set(PATHS.citations, serializeRecords(E.citation, sortById(ds.citations)));
  }
  if (parts.has('archive')) {
    const archiveNames = ds.layout.sheets.filter((s) => s.kind === 'archive').map((s) => s.name);
    for (const a of ds.archive) if (!archiveNames.includes(a.name)) archiveNames.push(a.name);
    const files = archiveFileNames(archiveNames);
    const sheets = [...ds.layout.sheets];
    for (const n of archiveNames) if (!sheets.some((s) => s.kind === 'archive' && s.name === n)) sheets.push({ name: n, kind: 'archive' });
    const manifest = {
      description: '工作簿布局：导出 Excel 时表的先后，以及平台不认识的栏放在哪里。kind 为 archive 的表原样存档在同目录的文件里。',
      sheets: sheets.map((s) => (s.kind === 'archive' ? { name: s.name, kind: s.kind, file: files.get(s.name)! } : { name: s.name, kind: s.kind })),
      extra_columns: {
        node: ds.layout.extraColumns.node.map((c) => ({ name: c.name, after: c.after })),
        edge: ds.layout.extraColumns.edge.map((c) => ({ name: c.name, after: c.after })),
        tombstone: ds.layout.extraColumns.tombstone.map((c) => ({ name: c.name, after: c.after })),
      },
    };
    out.set(PATHS.workbook, stringifyJsonFile(manifest));
    for (const a of ds.archive) out.set(PATHS.archiveDir + files.get(a.name)!, serializeArchive(a));
  }
  return out;
}

export class StoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StoreError';
  }
}

function readExtraColumns(v: unknown): ExtraColumn[] {
  if (!Array.isArray(v)) return [];
  return v.map((c) => {
    const o = c as { name?: unknown; after?: unknown };
    return { name: String(o.name ?? ''), after: typeof o.after === 'string' ? o.after : null };
  });
}

/** 从“路径 → 文本”读回数据集。缺的文件当作空。字段表参数留给以后的格式迁移用，现在读文件不需要它。 */
export function readDataset(files: FileMap, _schema: Schema): Dataset {
  const ds = emptyDataset();
  const meta = files.get(PATHS.meta);
  if (meta !== undefined) {
    const m = JSON.parse(meta) as { format?: unknown; version?: unknown };
    if (m.format !== FORMAT_NAME) throw new StoreError(`${PATHS.meta} 的 format 不是 ${FORMAT_NAME}`);
    if (typeof m.version !== 'number' || m.version > FORMAT_VERSION) {
      throw new StoreError(`${PATHS.meta} 的版本 ${String(m.version)} 比本程序支持的 ${FORMAT_VERSION} 新，请升级程序`);
    }
  }
  const paths = [...files.keys()].sort();
  for (const p of paths) {
    if (p.startsWith(PATHS.nodesDir) && p.endsWith('.jsonl')) ds.nodes.push(...parseRecords(files.get(p)!, p));
    else if (p.startsWith(PATHS.edgesDir) && p.endsWith('.jsonl')) ds.edges.push(...parseRecords(files.get(p)!, p));
  }
  ds.nodes = sortById(ds.nodes);
  ds.edges = sortById(ds.edges);
  const get = (p: string) => files.get(p);
  if (get(PATHS.endings) !== undefined) ds.endings = sortById(parseRecords(get(PATHS.endings)!, PATHS.endings));
  if (get(PATHS.tombstones) !== undefined) ds.tombstones = parseRecords(get(PATHS.tombstones)!, PATHS.tombstones);
  if (get(PATHS.sources) !== undefined) ds.sources = sortById(parseRecords(get(PATHS.sources)!, PATHS.sources));
  if (get(PATHS.citations) !== undefined) ds.citations = sortById(parseRecords(get(PATHS.citations)!, PATHS.citations));

  const wb = get(PATHS.workbook);
  if (wb !== undefined) {
    const m = JSON.parse(wb) as { sheets?: unknown; extra_columns?: Record<string, unknown> };
    const layout: WorkbookLayout = { sheets: [], extraColumns: { node: [], edge: [], tombstone: [] } };
    const sheets = Array.isArray(m.sheets) ? m.sheets : [];
    for (const s of sheets) {
      const o = s as { name?: unknown; kind?: unknown; file?: unknown };
      const kind = String(o.kind) as SheetKind;
      if (!['node', 'edge', 'tombstone', 'archive'].includes(kind)) throw new StoreError(`${PATHS.workbook} 里有不认识的表类型：${String(o.kind)}`);
      const name = String(o.name ?? '');
      layout.sheets.push({ name, kind });
      if (kind === 'archive') {
        const file = PATHS.archiveDir + String(o.file ?? '');
        const text = get(file);
        if (text === undefined) throw new StoreError(`${PATHS.workbook} 登记的存档文件不存在：${file}`);
        const sheet = parseArchive(text, file);
        if (sheet.name !== name) throw new StoreError(`${file} 里的表名“${sheet.name}”与清单里的“${name}”不一致`);
        ds.archive.push(sheet);
      }
    }
    const ec = m.extra_columns ?? {};
    layout.extraColumns = {
      node: readExtraColumns(ec.node),
      edge: readExtraColumns(ec.edge),
      tombstone: readExtraColumns(ec.tombstone),
    };
    ds.layout = layout;
  }
  return ds;
}

export interface CanonicalProblem {
  path: string;
  problem: 'differs' | 'missing' | 'unexpected';
}

/**
 * 检查磁盘上的数据文件是不是规范写法：读进来再写出去，应当逐字节相同。
 * 手改数据文件后键序不对、没排序、末尾少换行，都会在这里查出来。
 */
export function checkCanonical(files: FileMap, schema: Schema, parts: WriteOptions['parts'] = ['graph', 'refs', 'archive']): CanonicalProblem[] {
  const ds = readDataset(files, schema);
  const rewritten = writeDataset(ds, schema, { parts });
  const problems: CanonicalProblem[] = [];
  const prefixes = (parts ?? []).map((p) => `${p}/`);
  for (const [p, text] of rewritten) {
    const orig = files.get(p);
    if (orig === undefined) {
      // 空文件允许不存在（例如还没有引用时的 citations.jsonl）。
      if (text !== '') problems.push({ path: p, problem: 'missing' });
    } else if (orig !== text) problems.push({ path: p, problem: 'differs' });
  }
  for (const p of files.keys()) {
    if (!prefixes.some((x) => p.startsWith(x))) continue;
    if (!rewritten.has(p) && (p.endsWith('.jsonl') || p.endsWith('.json'))) problems.push({ path: p, problem: 'unexpected' });
  }
  return problems.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}
