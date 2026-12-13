/**
 * 词表别名：schema/vocab.json 里各词表的 aliases（原表里的旧写法 → 规范写法）。
 *
 * - 导入时把别名存成规范写法，按（栏、别名）汇总成一条导入提示；
 * - pnpm cli fmt 用 normalizeAliases 把已有数据文件里的别名改成规范写法；
 * - 校验器用 findAliases 找出数据文件里还留着的别名，给一条提示；
 * - 往返比较里只因别名造成的不同单独计数（见 excel/compare.ts）。
 * 只看枚举栏；机制是通用的，哪个词表登记了 aliases 就对哪个词表生效。
 */
import type { Dataset, Rec } from './model.ts';
import type { EntityDef, EntityName, FieldDef, Schema } from './schema.ts';

export interface AliasUse {
  entity: EntityName;
  /** 字段的键。 */
  field: string;
  /** 字段的中文名。 */
  label: string;
  /** Excel 栏名（数据文件独有的字段没有）。 */
  excel?: string;
  alias: string;
  canonical: string;
  /** 用了这个别名的格子数。 */
  count: number;
}

/** 数据集里各类记录的列表，先后与校验器一致。 */
export const DATASET_LISTS: readonly (readonly [EntityName, (ds: Dataset) => Rec[]])[] = [
  ['node', (ds) => ds.nodes],
  ['edge', (ds) => ds.edges],
  ['ending', (ds) => ds.endings],
  ['tombstone', (ds) => ds.tombstones],
  ['source', (ds) => ds.sources],
  ['citation', (ds) => ds.citations],
];

/** 一类记录里登记了别名的枚举字段，以及各自的别名表。 */
export function aliasFields(entity: EntityDef, schema: Schema): { field: FieldDef; aliases: ReadonlyMap<string, string> }[] {
  const out: { field: FieldDef; aliases: ReadonlyMap<string, string> }[] = [];
  for (const f of entity.storedFields) {
    if (f.type !== 'enum' || f.vocab === undefined) continue;
    const aliases = schema.vocab[f.vocab]?.aliases;
    if (aliases && aliases.size > 0) out.push({ field: f, aliases });
  }
  return out;
}

/**
 * 找出一组记录里写成别名的格子，按（字段、别名）汇总；fix 为 true 时就地改成规范写法。
 * 汇总的先后：字段按字段表，别名按词表里登记的先后，所以结果是确定的。
 */
export function scanRecordAliases(entity: EntityDef, records: readonly Rec[], schema: Schema, fix: boolean): AliasUse[] {
  const out: AliasUse[] = [];
  for (const { field, aliases } of aliasFields(entity, schema)) {
    const counts = new Map<string, number>();
    for (const rec of records) {
      const v = rec[field.key];
      if (typeof v !== 'string') continue;
      const canonical = aliases.get(v);
      if (canonical === undefined) continue;
      counts.set(v, (counts.get(v) ?? 0) + 1);
      if (fix) rec[field.key] = canonical;
    }
    for (const [alias, canonical] of aliases) {
      const count = counts.get(alias) ?? 0;
      if (count === 0) continue;
      const use: AliasUse = { entity: entity.name, field: field.key, label: field.label, alias, canonical, count };
      if (field.excel !== undefined) use.excel = field.excel;
      out.push(use);
    }
  }
  return out;
}

function scan(ds: Dataset, schema: Schema, fix: boolean): AliasUse[] {
  return DATASET_LISTS.flatMap(([name, list]) => scanRecordAliases(schema.entities[name], list(ds), schema, fix));
}

/** 数据集里还写成别名的格子（不改数据）。 */
export function findAliases(ds: Dataset, schema: Schema): AliasUse[] {
  return scan(ds, schema, false);
}

/** 把数据集里的别名就地改成规范写法，返回改了什么。 */
export function normalizeAliases(ds: Dataset, schema: Schema): AliasUse[] {
  return scan(ds, schema, true);
}

/** 一句话说明，例如：墓碑记录“处理方式”有 270 处写作“删”，规范写法是“删除”。 */
export function describeAliasUse(u: AliasUse, schema: Schema): string {
  return `${schema.entities[u.entity].label}“${u.label}”有 ${u.count} 处写作“${u.alias}”，规范写法是“${u.canonical}”`;
}
