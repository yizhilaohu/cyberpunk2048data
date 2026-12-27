/**
 * 校验器入口：validate(数据集, 字段表, 选项) → 体检报告。
 */
import { getId, getStr, type Dataset } from '../model.ts';
import type { Schema } from '../schema.ts';
import { checkEdges, checkEndings, checkFields, checkLadders, checkNodes, checkStructure, checkTombstones } from './checks.ts';
import { Ctx, resolveOptions } from './context.ts';
import { duplicateCandidates } from './duplicates.ts';
import { attachReference, computeMetrics } from './metrics.ts';
import { RULES } from './rules.ts';
import { checkPushStructure } from './structure.ts';
import type { Level, ValidateOptions, ValidationReport } from './types.ts';

export function validate(ds: Dataset, schema: Schema, options: ValidateOptions = {}): ValidationReport {
  const opts = resolveOptions(options);
  const ctx = new Ctx(ds, schema, opts, options.taxonomy);
  const PROBLEM: Record<string, string> = { differs: '写法与规范写法不同', missing: '缺少这个文件', unexpected: '多出这个文件（不在规范的分文件里）' };
  for (const p of options.fileProblems ?? []) ctx.add('format.canonical', undefined, undefined, `${p.path}：${PROBLEM[p.problem] ?? p.problem}`);
  checkFields(ctx);
  checkNodes(ctx);
  checkEdges(ctx);
  checkEndings(ctx);
  checkTombstones(ctx);
  checkLadders(ctx);
  checkStructure(ctx);
  checkPushStructure(ctx);

  let duplicatePairs = -1;
  if (opts.duplicates) {
    const { index } = ctx;
    const ladderOf = (id: string) => getStr(index.nodeById.get(id)!, 'threshold');
    const connected = new Set<string>();
    for (const e of ds.edges) {
      const a = getStr(e, 'from') ?? '';
      const b = getStr(e, 'to') ?? '';
      connected.add(`${a}\u0000${b}`);
      connected.add(`${b}\u0000${a}`);
    }
    const nodes = [...index.nodeById.values()];
    const cands = duplicateCandidates({
      ids: nodes.map(getId),
      names: nodes.map((n) => getStr(n, 'name') ?? ''),
      criteria: nodes.map((n) => getStr(n, 'criteria') ?? ''),
      nameThreshold: opts.duplicateNameThreshold,
      criteriaThreshold: opts.duplicateCriteriaThreshold,
      exclude: (a, b) => {
        if (connected.has(`${a}\u0000${b}`)) return true;
        const la = ladderOf(a);
        const lb = ladderOf(b);
        return (la !== undefined && la === lb) || la === b || lb === a;
      },
    });
    duplicatePairs = cands.length;
    for (const c of cands) {
      const sim = [c.name > 0 ? `名字 ${c.name.toFixed(2)}` : '', c.criteria > 0 ? `达成标准 ${c.criteria.toFixed(2)}` : ''].filter(Boolean).join('，');
      ctx.add('node.duplicate_candidate', 'node', c.a, `${c.a} ${index.nodeName(c.a) ?? ''} ↔ ${c.b} ${index.nodeName(c.b) ?? ''}（${sim}）`);
    }
  }

  const metrics = attachReference(computeMetrics(ctx, { inputLabel: options.inputLabel, timeline: options.timeline, duplicatePairs }), ds.archive);
  const counts: Record<Level, number> = { error: 0, warning: 0, info: 0 };
  for (const i of ctx.issues) counts[i.level]++;
  const rules = RULES.map((r) => {
    const level = opts.ruleLevels.get(r.id);
    return level === undefined || level === r.level ? r : { ...r, level, defaultLevel: r.level };
  });
  return { rules, issues: ctx.issues, metrics, counts, ok: counts.error === 0 };
}

export { RULES } from './rules.ts';
export { loadRuleLevels } from './settings.ts';
export type * from './types.ts';
