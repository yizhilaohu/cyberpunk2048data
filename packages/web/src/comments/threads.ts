/** 评论排成串（不依赖 React）：网页和 MCP 服务共用。 */
import type { CommentRow } from './types.ts';

/** 把一串评论整理成「顶层评论 + 它的回复」。删掉的顶层评论没有回复时不显示。 */
export function threads(rows: readonly CommentRow[]): { top: CommentRow; replies: CommentRow[] }[] {
  const byParent = new Map<string, CommentRow[]>();
  for (const r of rows) {
    if (!r.parentId) continue;
    let list = byParent.get(r.parentId);
    if (!list) byParent.set(r.parentId, (list = []));
    list.push(r);
  }
  const asc = (a: CommentRow, b: CommentRow) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0);
  return rows
    .filter((r) => !r.parentId)
    .map((top) => ({ top, replies: (byParent.get(top.id) ?? []).filter((r) => !r.deleted).sort(asc) }))
    .filter((t) => !t.top.deleted || t.replies.length > 0)
    .sort((a, b) => -asc(a.top, b.top));
}
