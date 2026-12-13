/**
 * 字段表（schema/fields.json）和词表（schema/vocab.json）的加载与自检。
 * 核心库不自己读文件：调用方把两个 JSON 文档传进来（命令行从磁盘读，网页可以直接 import）。
 */

export const ENTITY_NAMES = ['node', 'edge', 'tombstone', 'ending', 'source', 'citation'] as const;
export type EntityName = (typeof ENTITY_NAMES)[number];

/** 能在 Excel 里有一张表的实体。 */
export const SHEET_ENTITIES = ['node', 'edge', 'tombstone'] as const;
export type SheetEntityName = (typeof SHEET_ENTITIES)[number];

export const FIELD_TYPES = [
  'id',
  'text',
  'integer',
  'enum',
  'node_ref',
  'node_list',
  'direction',
  'direction_list',
  'skill_list',
  'threshold_ref',
  'ending_list',
  'source_ref',
  'graph_ref',
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

/** 列表型字段：存盘为 JSON 数组，Excel 里用“、”连接。 */
export const LIST_TYPES: ReadonlySet<FieldType> = new Set<FieldType>([
  'node_list',
  'direction_list',
  'skill_list',
  'ending_list',
]);

/**
 * stored：存在本实体的数据文件里。
 * derived：不落盘，导出时由别的数据算出（例如节点的“通向”）。导入时忽略。
 * projected：不存在本实体上，而是存在另一个实体里（节点的“通向的终局”存在终局记录的 nodes 里）。
 *            导入时解析进那个实体，导出时由它写回。
 */
export type Storage = 'stored' | 'derived' | 'projected';

export interface FieldDef {
  key: string;
  excel: string | undefined;
  label: string;
  type: FieldType;
  vocab: string | undefined;
  required: boolean;
  storage: Storage;
  derive: string | undefined;
  maxItems: number | undefined;
  allowLegacy: boolean;
  /** 表里没有这一栏时（不是格子为空时），导入取哪个字段的值。 */
  importDefault: string | undefined;
  width: number | undefined;
  description: string | undefined;
}

export interface EntityDef {
  name: EntityName;
  label: string;
  sheet: string | undefined;
  idPattern: RegExp | undefined;
  /** 日志型实体（墓碑记录）：编号可重复，按追加的先后保存，不按编号排序。 */
  log: boolean;
  freeze: { columns: number; rows: number } | undefined;
  fields: FieldDef[];
  /** 只含 storage 为 stored 的字段，顺序即数据文件里键的顺序。 */
  storedFields: FieldDef[];
  byKey: Map<string, FieldDef>;
  byExcel: Map<string, FieldDef>;
}

export interface Vocabulary {
  name: string;
  label: string;
  values: string[];
  set: ReadonlySet<string>;
  notes: Record<string, string>;
  /**
   * 别名：原表里的旧写法 → 规范写法。导入和 pnpm cli fmt 把别名改成规范写法；
   * 数据文件里还留着别名时，校验器给一条提示；往返比较把只因别名造成的不同单独计数。
   */
  aliases: ReadonlyMap<string, string>;
}

export interface Schema {
  version: number;
  entities: Record<EntityName, EntityDef>;
  vocab: Record<string, Vocabulary>;
}

export class SchemaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SchemaError';
  }
}

/** 字段表里 derive 允许引用的派生规则名。实现见 excel/derive.ts。 */
export const KNOWN_DERIVATIONS = new Set([
  'node_leads_to',
  'node_endings',
  'edge_from_name',
  'edge_to_name',
]);

/** 数据文件里保留给“Excel 里平台不认识的栏”的键。 */
export const EXTRA_KEY = 'extra';

function isObject(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

function str(x: unknown, where: string, optional = false): string | undefined {
  if (x === undefined && optional) return undefined;
  if (typeof x !== 'string' || x === '') throw new SchemaError(`${where} 应为非空字符串`);
  return x;
}

export function loadSchema(fieldsDoc: unknown, vocabDoc: unknown): Schema {
  if (!isObject(vocabDoc) || !isObject(vocabDoc.vocabularies)) {
    throw new SchemaError('词表缺少 vocabularies');
  }
  const vocab: Record<string, Vocabulary> = {};
  for (const [name, raw] of Object.entries(vocabDoc.vocabularies)) {
    if (!isObject(raw) || !Array.isArray(raw.values)) {
      throw new SchemaError(`词表 ${name} 缺少 values`);
    }
    const values = raw.values.map((v, i) => str(v, `词表 ${name} 第 ${i + 1} 个值`)!);
    const set = new Set(values);
    if (set.size !== values.length) throw new SchemaError(`词表 ${name} 有重复的值`);
    const notes: Record<string, string> = {};
    if (isObject(raw.notes)) {
      for (const [k, v] of Object.entries(raw.notes)) {
        if (!set.has(k)) throw new SchemaError(`词表 ${name} 的说明里有不存在的值：${k}`);
        notes[k] = String(v);
      }
    }
    const aliases = new Map<string, string>();
    if (raw.aliases !== undefined) {
      if (!isObject(raw.aliases)) throw new SchemaError(`词表 ${name} 的 aliases 应为对象（旧写法 → 规范写法）`);
      for (const [alias, target] of Object.entries(raw.aliases)) {
        if (alias === '') throw new SchemaError(`词表 ${name} 的别名不能是空字符串`);
        if (set.has(alias)) throw new SchemaError(`词表 ${name} 的别名“${alias}”同时是规范写法`);
        if (typeof target !== 'string' || !set.has(target)) throw new SchemaError(`词表 ${name} 的别名“${alias}”指向的“${String(target)}”不是规范写法`);
        aliases.set(alias, target);
      }
    }
    vocab[name] = { name, label: str(raw.label, `词表 ${name} 的 label`)!, values, set, notes, aliases };
  }

  if (!isObject(fieldsDoc) || !isObject(fieldsDoc.entities)) {
    throw new SchemaError('字段表缺少 entities');
  }
  const version = typeof fieldsDoc.version === 'number' ? fieldsDoc.version : 0;
  const entities = {} as Record<EntityName, EntityDef>;
  for (const name of ENTITY_NAMES) {
    const raw = fieldsDoc.entities[name];
    if (!isObject(raw)) throw new SchemaError(`字段表缺少实体 ${name}`);
    entities[name] = loadEntity(name, raw, vocab);
  }
  for (const extra of Object.keys(fieldsDoc.entities)) {
    if (!(ENTITY_NAMES as readonly string[]).includes(extra)) {
      throw new SchemaError(`字段表里有不认识的实体：${extra}`);
    }
  }
  const sheets = new Set<string>();
  for (const e of Object.values(entities)) {
    if (e.sheet !== undefined) {
      if (sheets.has(e.sheet)) throw new SchemaError(`两个实体用了同一张表：${e.sheet}`);
      sheets.add(e.sheet);
    }
  }
  return { version, entities, vocab };
}

function loadEntity(name: EntityName, raw: Record<string, unknown>, vocab: Record<string, Vocabulary>): EntityDef {
  const where = `实体 ${name}`;
  if (!Array.isArray(raw.fields) || raw.fields.length === 0) throw new SchemaError(`${where} 缺少 fields`);
  const fields: FieldDef[] = [];
  const byKey = new Map<string, FieldDef>();
  const byExcel = new Map<string, FieldDef>();
  for (const [i, f] of raw.fields.entries()) {
    const fw = `${where} 第 ${i + 1} 个字段`;
    if (!isObject(f)) throw new SchemaError(`${fw} 不是对象`);
    const key = str(f.key, `${fw} 的 key`)!;
    if (!/^[a-z][a-z0-9_]*$/.test(key)) throw new SchemaError(`${fw} 的 key 只能用小写字母、数字和下划线：${key}`);
    if (key === EXTRA_KEY) throw new SchemaError(`${fw} 的 key 不能用保留字 ${EXTRA_KEY}`);
    if (byKey.has(key)) throw new SchemaError(`${where} 的 key 重复：${key}`);
    const type = f.type as FieldType;
    if (!(FIELD_TYPES as readonly string[]).includes(type)) throw new SchemaError(`${fw}（${key}）的类型不认识：${String(f.type)}`);
    const storage = (f.storage ?? 'stored') as Storage;
    if (!['stored', 'derived', 'projected'].includes(storage)) throw new SchemaError(`${fw}（${key}）的 storage 不认识：${String(storage)}`);
    const def: FieldDef = {
      key,
      excel: str(f.excel, `${fw} 的 excel`, true),
      label: str(f.label, `${fw} 的 label`)!,
      type,
      vocab: str(f.vocab, `${fw} 的 vocab`, true),
      required: f.required === true,
      storage,
      derive: str(f.derive, `${fw} 的 derive`, true),
      maxItems: typeof f.max_items === 'number' ? f.max_items : undefined,
      allowLegacy: f.allow_legacy === true,
      importDefault: str(f.import_default, `${fw} 的 import_default`, true),
      width: typeof f.width === 'number' ? f.width : undefined,
      description: str(f.description, `${fw} 的 description`, true),
    };
    if (type === 'enum' && (def.vocab === undefined || !vocab[def.vocab])) {
      throw new SchemaError(`${fw}（${key}）是枚举，但词表不存在：${String(def.vocab)}`);
    }
    if (type !== 'enum' && def.vocab !== undefined) throw new SchemaError(`${fw}（${key}）不是枚举，不应有 vocab`);
    if (storage !== 'stored') {
      if (def.derive === undefined || !KNOWN_DERIVATIONS.has(def.derive)) {
        throw new SchemaError(`${fw}（${key}）是派生栏，但派生规则不认识：${String(def.derive)}`);
      }
      if (def.excel === undefined) throw new SchemaError(`${fw}（${key}）是派生栏，却没有对应的 Excel 栏`);
      if (def.required) throw new SchemaError(`${fw}（${key}）是派生栏，不能是必填`);
    }
    if (def.excel !== undefined) {
      if (byExcel.has(def.excel)) throw new SchemaError(`${where} 的 Excel 栏名重复：${def.excel}`);
      byExcel.set(def.excel, def);
    }
    byKey.set(key, def);
    fields.push(def);
  }
  for (const f of fields) {
    if (f.importDefault !== undefined) {
      const src = byKey.get(f.importDefault);
      if (!src || src.storage !== 'stored') throw new SchemaError(`${where} 字段 ${f.key} 的 import_default 指向不存在的字段：${f.importDefault}`);
    }
  }
  const idField = byKey.get('id');
  if (!idField || idField.type !== 'id') throw new SchemaError(`${where} 必须有 type 为 id 的字段 id`);
  const sheet = str(raw.sheet, `${where} 的 sheet`, true);
  if (sheet !== undefined && !(SHEET_ENTITIES as readonly string[]).includes(name)) {
    throw new SchemaError(`${where} 不能有 Excel 表`);
  }
  let idPattern: RegExp | undefined;
  if (raw.id_pattern !== undefined) {
    try {
      idPattern = new RegExp(String(raw.id_pattern));
    } catch {
      throw new SchemaError(`${where} 的 id_pattern 不是合法的正则：${String(raw.id_pattern)}`);
    }
  }
  let freeze: EntityDef['freeze'];
  if (isObject(raw.freeze)) {
    freeze = { columns: Number(raw.freeze.columns ?? 0), rows: Number(raw.freeze.rows ?? 0) };
  }
  return {
    name,
    label: str(raw.label, `${where} 的 label`)!,
    sheet,
    idPattern,
    log: raw.log === true,
    freeze,
    fields,
    storedFields: fields.filter((f) => f.storage === 'stored'),
    byKey,
    byExcel,
  };
}
