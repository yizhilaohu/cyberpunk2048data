/**
 * 把评论导出成 xlsx（在浏览器里生成，用 graph-core 的 xlsx 写入）。三张表：
 * - 评论：一行一条评论（按管理页当前的筛选）；
 * - 表态汇总：每个有评论或表态的对象一行（全部）；
 * - 表态明细：一票一行（全部；只有管理员取得到，投票人只有短代号）。
 */
import type { History } from '../lib/history.ts';
import type { GraphModel } from '../lib/model.ts';
import { directionInfo, skillTitle } from '../lib/model.ts';
import { segmentById } from '../lib/segments.ts';
import { KIND_LABEL, parseKey, rowTarget, targetDirections, targetLabel, targetStateText } from './target.ts';
import { referenceState } from './reference.ts';
import { displayName, isAgentSource, type CommentRow, type ReactionDetail, type Stats, type Target } from './types.ts';

export const EXPORT_HEADER = ['评论编号', '对象类型', '对象编号', '对象名称', '对象现状', '评论后对象是否改过', '对象主方向', '类型', '内容', '回复给', '称呼', '管理员写的', '评论者方向', '状态', '作者确认', '作者确认时间', '隐藏', '已删除', '时间', '数据版本', '段成员（当时）', '原因', '点出的节点', '来源', '文献种类', '文献标题', '文献作者', '文献年份', '文献出处', '文献网址', '文献 DOI', '文献支持的说法', '文献补充说明', '文献状态'] as const;
export const SUMMARY_HEADER = ['对象类型', '对象编号', '对象名称', '对象现状', '对象主方向', '合理', '存疑', '评论数'] as const;
export const DETAIL_HEADER = ['对象类型', '对象编号', '对象名称', '对象现状', '表态', '投票人', '第一次投', '最后改', '数据版本', '投票后对象是否改过', '段成员（当时）', '来源'] as const;

/** 导出时「来源」一栏的写法：经 MCP 接入工具来的写「AI 助手」，别的（网页、老数据）写「网页」。 */
export const sourceText = (s: string) => (isAgentSource(s) ? 'AI 助手' : '网页');

/** 作者对回应的确认：已确认、有异议；管理员回应过、作者还没点的写「没回应」；别的（回复、没回应过的）为空。 */
export function ackText(r: Pick<CommentRow, 'parentId' | 'authorAck' | 'resolvedCommit'>): string {
  if (r.parentId) return '';
  if (r.authorAck === 'confirmed') return '已确认';
  if (r.authorAck === 'disputed') return '有异议';
  return r.resolvedCommit ? '没回应' : '';
}

/** 时间写成本地的「2026-12-13 14:05」。 */
export function localTime(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 写的时候之后，对象自己的内容改过没有：是 / 否；没记指纹、对象已不在数据里、现状没取到时为空。 */
export function changedText(m: GraphModel, h: History | null | undefined, t: Target, fp: string, members: readonly string[]): string {
  const id = t.ids[0] ?? '';
  if (t.kind === 'segment') {
    if (!members.length) return '';
    const seg = segmentById(m, id);
    if (!seg) return '';
    const now = seg.nodes.map((i) => m.bundle.nodes.id[i]!);
    return now.length === members.length && now.every((x, k) => x === members[k]) ? '否' : '是';
  }
  if (!fp || !h) return '';
  const cur = h.fp(t.kind, id);
  if (!cur) return '';
  return cur === fp ? '否' : '是';
}

function dirTitleOf(m: GraphModel) {
  return (id: string) => {
    if (m.skillById.has(id)) return skillTitle(m, id);
    const d = directionInfo(m, id);
    return d.known ? d.title : id;
  };
}

export function exportRows(m: GraphModel, rows: readonly CommentRow[], h?: History | null): string[][] {
  const dirTitle = dirTitleOf(m);
  return [
    [...EXPORT_HEADER],
    ...rows.map((r) => {
      const t = rowTarget(r);
      return [
        r.id,
        KIND_LABEL[r.targetKind],
        r.targetIds.join('、'),
        targetLabel(m, t, h),
        targetStateText(m, h, t),
        changedText(m, h, t, r.targetFp, r.members),
        r.targetDirections.map(dirTitle).join('、'),
        r.type ?? '回复',
        r.deleted ? '（已删除）' : r.body,
        r.parentId ?? '',
        displayName(r),
        r.byAdmin ? '是' : '',
        r.authorDirections.map(dirTitle).join('、'),
        r.status,
        ackText(r),
        r.authorAckAt ? localTime(r.authorAckAt) : '',
        r.hidden ? '是' : '',
        r.deleted ? '是' : '',
        localTime(r.createdAt),
        r.dataVersion,
        r.members.join('、'),
        r.tags.join('、'),
        r.flaggedIds.map((id) => `${id} ${m.indexOf.has(id) ? m.bundle.nodes.name[m.indexOf.get(id)!] : '（数据里已没有）'}`).join('、'),
        sourceText(r.source),
        ...referenceCells(r),
      ];
    }),
  ];
}

/** 文献建议的各栏（没有文献建议的评论都是空的）。 */
function referenceCells(r: CommentRow): string[] {
  const x = r.reference;
  if (!x) return ['', '', '', '', '', '', '', '', '', ''];
  return [x.kind, x.title, x.authors ?? '', x.year === undefined ? '' : String(x.year), x.venue ?? '', x.url ?? '', x.doi ?? '', x.claim, x.note ?? '', referenceState(r.status)];
}

const natural = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });

/** 表态汇总：每个有评论或表态的对象一行，按对象类型、编号排。 */
export function summaryRows(m: GraphModel, stats: ReadonlyMap<string, Stats>, h?: History | null): string[][] {
  const dirTitle = dirTitleOf(m);
  const order = Object.keys(KIND_LABEL);
  const keys = [...stats.keys()].filter((k) => {
    const s = stats.get(k)!;
    return s.agree || s.doubt || s.comments;
  });
  const parsed = keys.map((k) => ({ k, t: parseKey(k) })).filter((x): x is { k: string; t: Target } => !!x.t);
  parsed.sort((a, b) => order.indexOf(a.t.kind) - order.indexOf(b.t.kind) || natural(a.t.ids.join(','), b.t.ids.join(',')));
  return [
    [...SUMMARY_HEADER],
    ...parsed.map(({ k, t }) => {
      const s = stats.get(k)!;
      return [KIND_LABEL[t.kind], t.ids.join('、'), targetLabel(m, t, h), targetStateText(m, h, t), targetDirections(m, t).map(dirTitle).join('、'), String(s.agree), String(s.doubt), String(s.comments)];
    }),
  ];
}

/** 表态明细：一票一行。取不到时（不是管理员、库里还没有这个函数、网络）写一行说明。 */
export function detailRows(m: GraphModel, details: readonly ReactionDetail[] | string, h?: History | null): string[][] {
  if (typeof details === 'string') return [[...DETAIL_HEADER], [`（表态明细没取到：${details}）`]];
  return [
    [...DETAIL_HEADER],
    ...details.map((d) => {
      const t = parseKey(d.targetKey) ?? { kind: d.targetKind, ids: [] };
      return [KIND_LABEL[t.kind], t.ids.join('、'), targetLabel(m, t, h), targetStateText(m, h, t), d.value, d.voter, localTime(d.createdAt), localTime(d.updatedAt), d.dataVersion, changedText(m, h, t, d.targetFp, d.members), d.members.join('、'), sourceText(d.source)];
    }),
  ];
}

export interface ExportExtras {
  stats?: ReadonlyMap<string, Stats>;
  /** 表态明细；取不到时给说明文字。 */
  details?: readonly ReactionDetail[] | string;
  history?: History | null;
}

/** 生成 xlsx 文件的内容。graph-core 的写入代码按需载入，不进首屏的包。 */
export async function buildXlsx(m: GraphModel, rows: readonly CommentRow[], extras: ExportExtras = {}): Promise<Uint8Array> {
  const { writeXlsx } = await import('@cyberpunk2048data/graph-core');
  const h = extras.history ?? null;
  const sheets = [{ name: '评论', rows: exportRows(m, rows, h), freeze: { rows: 1, columns: 0 }, widths: [12, 10, 14, 36, 14, 10, 20, 10, 60, 12, 14, 8, 24, 8, 6, 6, 18, 12, 30, 24, 30, 8, 10, 36, 20, 8, 20, 36, 20, 36, 30, 10] }];
  if (extras.stats) sheets.push({ name: '表态汇总', rows: summaryRows(m, extras.stats, h), freeze: { rows: 1, columns: 0 }, widths: [10, 14, 40, 14, 24, 8, 8, 8] });
  if (extras.details !== undefined) sheets.push({ name: '表态明细', rows: detailRows(m, extras.details, h), freeze: { rows: 1, columns: 0 }, widths: [10, 14, 40, 14, 8, 12, 18, 18, 12, 10, 30, 8] });
  return writeXlsx({ sheets });
}

/** 生成 xlsx 并让浏览器下载。 */
export async function downloadXlsx(m: GraphModel, rows: readonly CommentRow[], fileName: string, extras: ExportExtras = {}): Promise<void> {
  const bytes = await buildXlsx(m, rows, extras);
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
