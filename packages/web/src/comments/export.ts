/**
 * 把评论导出成 xlsx（在浏览器里生成，用 graph-core 的 xlsx 写入）。一行一条评论。
 */
import type { GraphModel } from '../lib/model.ts';
import { directionInfo, skillTitle } from '../lib/model.ts';
import { KIND_LABEL, rowTarget, targetLabel } from './target.ts';
import { displayName, type CommentRow } from './types.ts';

export const EXPORT_HEADER = ['评论编号', '对象类型', '对象编号', '对象名称', '对象主方向', '类型', '内容', '回复给', '称呼', '评论者方向', '状态', '隐藏', '已删除', '时间', '数据版本'] as const;

/** 时间写成本地的「2026-12-13 14:05」。 */
export function localTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function exportRows(m: GraphModel, rows: readonly CommentRow[]): string[][] {
  const dirTitle = (id: string) => {
    if (m.skillById.has(id)) return skillTitle(m, id);
    const d = directionInfo(m, id);
    return d.known ? d.title : id;
  };
  return [
    [...EXPORT_HEADER],
    ...rows.map((r) => [
      r.id,
      KIND_LABEL[r.targetKind],
      r.targetIds.join('、'),
      targetLabel(m, rowTarget(r)),
      r.targetDirections.map(dirTitle).join('、'),
      r.type ?? '回复',
      r.deleted ? '（已删除）' : r.body,
      r.parentId ?? '',
      displayName(r),
      r.authorDirections.map(dirTitle).join('、'),
      r.status,
      r.hidden ? '是' : '',
      r.deleted ? '是' : '',
      localTime(r.createdAt),
      r.dataVersion,
    ]),
  ];
}

/** 生成 xlsx 文件的内容。graph-core 的写入代码按需载入，不进首屏的包。 */
export async function buildXlsx(m: GraphModel, rows: readonly CommentRow[]): Promise<Uint8Array> {
  const { writeXlsx } = await import('@cyberpunk2048data/graph-core');
  const table = exportRows(m, rows);
  return writeXlsx({ sheets: [{ name: '评论', rows: table, freeze: { rows: 1, columns: 0 }, widths: [12, 10, 14, 36, 20, 10, 60, 12, 14, 24, 8, 6, 6, 18, 12] }] });
}

/** 生成 xlsx 并让浏览器下载。 */
export async function downloadXlsx(m: GraphModel, rows: readonly CommentRow[], fileName: string): Promise<void> {
  const bytes = await buildXlsx(m, rows);
  const blob = new Blob([bytes as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
