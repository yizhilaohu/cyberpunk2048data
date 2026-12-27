/**
 * 修改清单里的「体检」：和接入点审阅草稿时同一套口径（graph-core 的 validate，不找疑似重复——那一项慢，又和改动无关）。
 * 四个来源都调这一个函数，两边各用各的字段表和分类表。
 */
import type { Dataset } from '../model.ts';
import type { Schema } from '../schema.ts';
import { validate } from '../validate/index.ts';
import type { Issue, ValidateOptions } from '../validate/types.ts';

export function checkForChanges(ds: Dataset, schema: Schema, options: ValidateOptions = {}): Issue[] {
  return validate(ds, schema, { ...options, duplicates: false }).issues;
}
