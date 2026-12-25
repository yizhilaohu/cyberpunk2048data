/**
 * 体检的项目设置（schema/validate.json）：按规则编号调整级别。
 *
 *   { "version": 1, "description": "…", "rule_levels": { "edge.reversed": "error", … } }
 *
 * 复现团队原表“检查总览”的检查不用它（那时的规矩是“年份颠倒只标不拦”）；仓库里的数据文件按它体检。
 */
import { RULE_BY_ID } from './rules.ts';
import type { Level } from './types.ts';

const LEVELS: ReadonlySet<string> = new Set(['error', 'warning', 'info']);

export function loadRuleLevels(json: unknown): Record<string, Level> {
  if (json === null || typeof json !== 'object' || Array.isArray(json)) throw new Error('体检设置应是一个 JSON 对象');
  const o = json as Record<string, unknown>;
  if (o.version !== 1) throw new Error(`体检设置的版本应为 1，现在是 ${String(o.version)}`);
  const raw = o.rule_levels ?? {};
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('体检设置的 rule_levels 应是一个对象：规则编号 → 级别');
  const out: Record<string, Level> = {};
  for (const [id, level] of Object.entries(raw as Record<string, unknown>)) {
    if (!RULE_BY_ID.has(id)) throw new Error(`体检设置里有不认识的规则：${id}`);
    if (typeof level !== 'string' || !LEVELS.has(level)) throw new Error(`体检设置里规则 ${id} 的级别不对：${String(level)}（只能是 error、warning、info）`);
    out[id] = level as Level;
  }
  return out;
}
