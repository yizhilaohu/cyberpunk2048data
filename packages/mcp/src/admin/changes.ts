/**
 * 草稿的修改清单：和版本、PR、命令行同一个生成器（graph-core 的 buildChangeList），审核台照它逐条审。
 * 底图是草稿重放用的那份（网站的原始数据快照），改后是重放的结果；新加记录的编号是这次暂定的，卡片上带着临时编号（+N1）。
 * 指纹不含新记录的编号，所以发布时编号变了，标记照样认得。
 */
import { buildChangeList, type ApplyResult, type ChangeList, type Issue } from '@cyberpunk2048data/graph-core';
import type { BaseGraph } from './base.ts';
import type { DraftRecord } from './db.ts';

/**
 * fresh 是草稿新带来的体检问题（buildReview 已经算好）：直接用，不再体检一遍——线上的函数每次只有 2 秒运算时间。
 * 不给就不列（助手读审核意见、加抽查意见只要卡片和指纹）。
 */
export function draftChanges(base: BaseGraph, draft: DraftRecord, applied: ApplyResult, fresh?: readonly Issue[]): ChangeList {
  const temp = Object.fromEntries(Object.entries(applied.ids).map(([t, id]) => [id, t]));
  return buildChangeList({
    before: base.ds,
    after: applied.ds,
    schema: base.schema,
    source: {
      kind: 'draft',
      ref: String(draft.id),
      title: draft.note ? draft.note.split('\n')[0]!.slice(0, 200) : `改图草稿 #${draft.id}`,
      ...(draft.note ? { note: draft.note } : {}),
      before: { label: base.commit ? `底图 ${base.commit.slice(0, 7)}` : '底图', ...(base.commit ? { commit: base.commit } : {}) },
      after: { label: `草稿 #${draft.id} 第 ${draft.rev} 版` },
    },
    generatedAt: draft.updated_at,
    ...(fresh ? { issues: { before: [], after: fresh } } : {}),
    temp,
  });
}
