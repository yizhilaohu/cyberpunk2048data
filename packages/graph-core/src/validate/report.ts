/**
 * 体检报告的中文文本：Markdown 版（存档）和控制台版（简要）。
 */
import type { Issue, Level, ValidationReport } from './types.ts';

const LEVEL_NAME: Record<Level, string> = { error: '错误', warning: '警告', info: '提示' };
const LEVEL_HINT: Record<Level, string> = {
  error: '必须改，体检不通过',
  warning: '应当看一看',
  info: '只标出，不拦',
};

function cell(s: string | undefined): string {
  return (s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

function sameValue(a: string, b: string | undefined): boolean {
  return b !== undefined && a.trim() === b.trim();
}

export interface RenderOptions {
  title?: string;
  /** 报告开头额外的几行（数据来源、时间等），由调用方给。 */
  preface?: string[];
  maxListed?: number;
}

export function summaryLine(r: ValidationReport): string {
  return `${r.ok ? '通过' : '不通过'}：错误 ${r.counts.error} 项，警告 ${r.counts.warning} 项，提示 ${r.counts.info} 项`;
}

function grouped(r: ValidationReport): Map<string, Issue[]> {
  const m = new Map<string, Issue[]>();
  for (const rule of r.rules) m.set(rule.id, []);
  for (const i of r.issues) {
    let l = m.get(i.rule);
    if (!l) m.set(i.rule, (l = []));
    l.push(i);
  }
  return m;
}

export function renderMarkdown(r: ValidationReport, opts: RenderOptions = {}): string {
  const max = opts.maxListed ?? 50;
  const out: string[] = [];
  out.push(`# ${opts.title ?? '体检报告'}`, '');
  for (const p of opts.preface ?? []) out.push(p);
  if (opts.preface && opts.preface.length > 0) out.push('');
  out.push(`**结论：${summaryLine(r)}。**`, '');
  out.push('级别：错误 = 必须改，体检不通过；警告 = 应当看一看；提示 = 只标出，不拦。', '');

  out.push('## 一、检查总览', '');
  out.push('“原表”是团队工作簿里“检查总览”表的数值（导入时原样存档）；“一致”一栏比较两者的写法。', '');
  out.push('| 项目 | 本次 | 原表 | 一致 | 本次的说明 |', '|---|---|---|---|---|');
  for (const m of r.metrics) {
    const same = m.reference === undefined ? '' : sameValue(m.value, m.reference) ? '✓' : '✗';
    out.push(`| ${cell(m.item)} | ${cell(m.value)} | ${cell(m.reference)} | ${same} | ${cell(m.note)} |`);
  }
  out.push('');

  out.push('## 二、规则一览', '');
  out.push('| 级别 | 规则 | 条数 | 怎么判 |', '|---|---|---|---|');
  const groups = grouped(r);
  for (const rule of r.rules) {
    const level = rule.defaultLevel === undefined ? LEVEL_NAME[rule.level] : `${LEVEL_NAME[rule.level]}（项目设置；默认${LEVEL_NAME[rule.defaultLevel]}）`;
    out.push(`| ${level} | ${cell(rule.title)}（\`${rule.id}\`） | ${groups.get(rule.id)?.length ?? 0} | ${cell(rule.description)} |`);
  }
  out.push('');

  out.push('## 三、问题清单', '');
  for (const level of ['error', 'warning', 'info'] as const) {
    const rules = r.rules.filter((x) => x.level === level && (groups.get(x.id)?.length ?? 0) > 0);
    out.push(`### ${LEVEL_NAME[level]}（${LEVEL_HINT[level]}）`, '');
    if (rules.length === 0) {
      out.push('无。', '');
      continue;
    }
    for (const rule of rules) {
      const list = groups.get(rule.id)!;
      out.push(`#### ${rule.title}：${list.length} 条`, '');
      for (const i of list.slice(0, max)) out.push(`- ${i.message}`);
      if (list.length > max) out.push(`- ……另有 ${list.length - max} 条，见 JSON 版报告`);
      out.push('');
    }
  }
  return out.join('\n');
}

export function renderConsole(r: ValidationReport, opts: { maxPerRule?: number } = {}): string {
  const max = opts.maxPerRule ?? 3;
  const out: string[] = [];
  out.push(`体检${summaryLine(r)}`, '');
  out.push('检查总览（本次 ｜ 原表）：');
  for (const m of r.metrics) {
    const ref = m.reference === undefined ? '' : ` ｜ ${m.reference}${sameValue(m.value, m.reference) ? '' : '  ✗'}`;
    out.push(`  ${m.item.trim()}：${m.value}${ref}`);
  }
  out.push('');
  const groups = grouped(r);
  for (const level of ['error', 'warning', 'info'] as const) {
    const rules = r.rules.filter((x) => x.level === level && (groups.get(x.id)?.length ?? 0) > 0);
    if (rules.length === 0) continue;
    out.push(`${LEVEL_NAME[level]}：`);
    for (const rule of rules) {
      const list = groups.get(rule.id)!;
      out.push(`  ${rule.title}：${list.length} 条`);
      for (const i of list.slice(0, max)) out.push(`    - ${i.message}`);
    }
  }
  return out.join('\n');
}
