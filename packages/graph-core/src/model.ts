/**
 * 内存里的数据模型。
 *
 * 记录（Rec）就是数据文件里的一行：键是字段表里的 key，值是字符串、整数或字符串数组。
 * 字段由字段表定义而不是写死在类型里，所以记录用宽松的 Record 类型，读值用下面的取值函数。
 *
 * 编号重复的规矩（全库一致）：
 * - 节点、连线、终局、文献、引用的编号重复是校验错误（规则 id.duplicate）。墓碑记录是日志，编号可以重复。
 * - 导入和存盘原样保留全部记录，不丢数据，好让人看见并改掉。
 * - 需要按编号取一条记录的地方（GraphIndex：派生栏、校验时的查找、连线的来路去路）一律取第一条
 *   （按记录原来的先后；存盘时按编号稳定排序，不改变同编号记录的先后），并把重复的编号列在 GraphIndex.duplicateIds 里。
 * - diff 不比较重复的编号，把它们单独列在结果的 duplicates 里，不静默取其一。
 */

export type FieldValue = string | number | string[];
export type Rec = Record<string, unknown>;

/** 一个图状态：diff 和校验的对象。 */
export interface GraphState {
  nodes: Rec[];
  edges: Rec[];
  endings: Rec[];
  /** 墓碑记录是日志，按追加的先后排列。 */
  tombstones: Rec[];
}

export interface RefsState {
  sources: Rec[];
  citations: Rec[];
}

/** Excel 里平台不认识的一栏：记下它跟在哪一栏后面，导出时放回原处。 */
export interface ExtraColumn {
  name: string;
  /** 它前面最近的一个已知栏的栏名；null 表示在最前面。 */
  after: string | null;
}

export type SheetKind = 'node' | 'edge' | 'tombstone' | 'archive';

export interface SheetRef {
  name: string;
  kind: SheetKind;
}

/** 怎样把数据还原成一个工作簿：表的先后、不认识的栏放在哪里。 */
export interface WorkbookLayout {
  sheets: SheetRef[];
  extraColumns: { node: ExtraColumn[]; edge: ExtraColumn[]; tombstone: ExtraColumn[] };
}

export type Cell = string | null;

/** 不属于图内容的表，原样存档，只为往返不丢。 */
export interface ArchivedSheet {
  name: string;
  freeze?: { columns: number; rows: number } | undefined;
  widths?: (number | null)[] | undefined;
  rows: Cell[][];
}

/** 仓库 data/ 目录下的全部内容。 */
export interface Dataset extends GraphState, RefsState {
  layout: WorkbookLayout;
  archive: ArchivedSheet[];
}

export function emptyLayout(): WorkbookLayout {
  return { sheets: [], extraColumns: { node: [], edge: [], tombstone: [] } };
}

export function emptyDataset(): Dataset {
  return { nodes: [], edges: [], endings: [], tombstones: [], sources: [], citations: [], layout: emptyLayout(), archive: [] };
}

// ---- 取值函数 ----

export function getStr(rec: Rec, key: string): string | undefined {
  const v = rec[key];
  if (typeof v === 'string') return v === '' ? undefined : v;
  if (typeof v === 'number') return String(v);
  return undefined;
}

/** 只有真正的整数才返回；导入时没能解析成整数的原文（字符串）返回 undefined。 */
export function getInt(rec: Rec, key: string): number | undefined {
  const v = rec[key];
  return typeof v === 'number' && Number.isInteger(v) ? v : undefined;
}

export function getList(rec: Rec, key: string): string[] {
  const v = rec[key];
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string');
  if (typeof v === 'string' && v !== '') return [v];
  return [];
}

export function getId(rec: Rec): string {
  const v = rec.id;
  return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';
}

export function getExtra(rec: Rec): Record<string, string> | undefined {
  const v = rec.extra;
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return undefined;
  return v as Record<string, string>;
}

/** 空值：undefined、null、空字符串、空数组。空值不落盘。 */
export function isEmptyValue(v: unknown): boolean {
  return v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
}
