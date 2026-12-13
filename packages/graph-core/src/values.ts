/**
 * 单元格文字 ↔ 字段值。
 *
 * 原则是无损：
 * - 整数字段只有在文字恰好是规范整数（"2040"，不是 "02040"、"2040 "）时才存成数字，否则原样存字符串，交给校验器报错。
 * - 列表字段存成数组，导出时一律用“、”连接。读的时候分两种：
 *   · 编号列表（方向、技能、节点编号的列表）：编号里不会有标点和空白，所以宽松拆分，
 *     “、”“，”“,”“；”“;”和空白都当分隔符，方便手填的人；
 *   · 其它列表（例如终局列表“D1 共同繁荣、D3 大失业”，以及以后可能有的文字列表）：项里可能有空格和标点，只按“、”拆。
 * - 其它字段原样存字符串，不去空格、不改写法。
 */
import type { FieldDef, FieldType } from './schema.ts';
import { LIST_TYPES } from './schema.ts';
import type { Cell, FieldValue } from './model.ts';

export const LIST_SEPARATOR = '、';

/** 编号列表：宽松拆分。 */
export const CODE_LIST_TYPES: ReadonlySet<FieldType> = new Set<FieldType>(['direction_list', 'skill_list', 'node_list']);
const CODE_LIST_SPLIT = /[、，,；;\s]+/;

const CANONICAL_INT = /^(0|-?[1-9][0-9]*)$/;

export function parseCell(field: FieldDef, text: Cell): FieldValue | undefined {
  if (text === null || text === '') return undefined;
  if (field.type === 'integer') {
    if (CANONICAL_INT.test(text)) {
      const n = Number(text);
      if (Number.isSafeInteger(n)) return n;
    }
    return text;
  }
  if (LIST_TYPES.has(field.type)) {
    const items = CODE_LIST_TYPES.has(field.type) ? text.split(CODE_LIST_SPLIT) : text.split(LIST_SEPARATOR);
    const kept = items.filter((s) => s !== '');
    return kept.length === 0 ? undefined : kept;
  }
  return text;
}

export function formatCell(value: unknown): Cell {
  if (value === undefined || value === null) return null;
  if (Array.isArray(value)) return value.length === 0 ? null : value.map(String).join(LIST_SEPARATOR);
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return value === '' ? null : value;
  return String(value);
}
