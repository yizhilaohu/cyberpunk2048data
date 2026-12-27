/**
 * 体检的项目设置（schema/validate.json）：按规则编号调整级别。
 *
 *   { "version": 1, "description": "…", "rule_levels": { "edge.reversed": "error", … } }
 *
 * 只能把规则提级或在提示、警告之间调整；默认就是“错误”的规则（编号重复、引用不存在……）不能降级，
 * 否则坏数据也能通过体检和发布。
 * 复现团队原表“检查总览”的检查不用它（那时的规矩是“年份颠倒只标不拦”）；仓库里的数据文件按它体检。
 */
import { RULE_BY_ID } from './rules.ts';
import type { Level } from './types.ts';

const RANK: Readonly<Record<Level, number>> = { info: 0, warning: 1, error: 2 };
const KEYS: ReadonlySet<string> = new Set(['version', 'description', 'rule_levels']);

/** 一条级别设置是否可用；不可用时返回原因（不含文件名）。 */
export function ruleLevelProblem(id: string, level: unknown): string | undefined {
  const rule = RULE_BY_ID.get(id);
  if (!rule) return `不认识的规则：${id}`;
  if (typeof level !== 'string' || !(level in RANK)) return `规则 ${id} 的级别不对：${String(level)}（只能是 error、warning、info）`;
  if (rule.level === 'error' && level !== 'error') return `规则 ${id} 默认是错误级，不能降级为 ${level}`;
  return undefined;
}

export interface LoadRuleLevelsOptions {
  /** 不认识的规则编号只跳过不报错（发布旧提交时用：规则后来改了名，旧设置里的编号就不认识了）。 */
  ignoreUnknown?: boolean;
}

/** 读体检设置。label 是报错时说明出处的文字，默认 schema/validate.json。 */
export function loadRuleLevels(json: unknown, label = 'schema/validate.json', opts: LoadRuleLevelsOptions = {}): Record<string, Level> {
  const fail = (msg: string): never => {
    throw new Error(`${label}：${msg}`);
  };
  if (json === null || typeof json !== 'object' || Array.isArray(json)) fail('应是一个 JSON 对象');
  const o = json as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!KEYS.has(k)) fail(`不认识的键 ${k}（只能有 version、description、rule_levels）`);
  if (o.version !== 1) fail(`版本应为 1，现在是 ${String(o.version)}`);
  const raw = o.rule_levels === undefined ? {} : o.rule_levels;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) fail('rule_levels 应是一个对象：规则编号 → 级别');
  const out: Record<string, Level> = {};
  for (const [id, level] of Object.entries(raw as Record<string, unknown>)) {
    if (opts.ignoreUnknown && !RULE_BY_ID.has(id)) continue;
    const problem = ruleLevelProblem(id, level);
    if (problem) fail(problem);
    out[id] = level as Level;
  }
  return out;
}
