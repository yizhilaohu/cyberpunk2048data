/** 打开过的 PR 在这台电脑上留的一份摘要：几张卡、卡片的指纹、动过哪些记录。审核列表和评论列表用，不用再下载一遍。 */
import type { CardChange } from './comments.ts';

const PR_SUMMARY_KEY = 'qidian.review.pr.v1';

export interface SourceSummary {
  head: string;
  mode: 'single' | 'stack';
  cards: number;
  fps: string[];
  /** 动过的记录和它在哪张卡（只看这个 PR 时才记）：评论列表里写「PR #10 改到了」用。 */
  changed?: CardChange[];
}

export function readSummaries(): Record<string, SourceSummary> {
  try {
    return JSON.parse(localStorage.getItem(PR_SUMMARY_KEY) ?? '{}') as Record<string, SourceSummary>;
  } catch {
    return {};
  }
}

export function saveSummary(n: number, s: SourceSummary): void {
  try {
    const all = readSummaries();
    all[`${n}:${s.mode}`] = s;
    localStorage.setItem(PR_SUMMARY_KEY, JSON.stringify(all));
  } catch {
    // 存不下就算了：列表上写「打开后才算」
  }
}
