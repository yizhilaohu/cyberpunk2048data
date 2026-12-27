/**
 * 评论闭环的共用部分，不依赖 React（网站、接入点都用）：
 * - focusFor：发布一份草稿以后，一条评论的差异页链接标出哪些编号；
 * - 默认的回复文字、差异页链接；
 * - respondTo：以管理员在网站上的身份回应一条评论（发回复、改状态、记下回应），可以重复做（补做）而不重复发回复。
 */
import type { CommentRow, CommentsApi, CommentStatus, Resolution } from '../comments/types.ts';

/** 这次发布动过的一条记录（编号是发布后的正式编号）。 */
export interface ChangedRecord {
  kind: 'node' | 'edge' | 'ending';
  id: string;
  /** 连线的两端（改后的；删掉的取改前的）。 */
  from?: string;
  to?: string;
  /** 并进了哪个节点（合并的）。 */
  mergedInto?: string;
}

/** 评论对象里和图有关的编号：节点、连线、终局本身；一组节点的成员；一段的成员和点出的节点。方向不算。 */
export function targetIdsOf(c: Pick<CommentRow, 'targetKind' | 'targetIds'> & { members?: string[]; flaggedIds?: string[] }): string[] {
  switch (c.targetKind) {
    case 'node':
    case 'edge':
    case 'ending':
    case 'group':
      return [...c.targetIds];
    case 'segment':
      return [...new Set([...(c.members ?? []), ...(c.flaggedIds ?? [])])];
    default:
      return [];
  }
}

/** 动过的记录里碰到这些对象的：编号就是对象里的；连线的一端是对象里的；合并的节点并进了对象里的。 */
export function touching<T extends ChangedRecord>(target: ReadonlySet<string>, changed: readonly T[]): T[] {
  return changed.filter((r) => target.has(r.id) || (r.from !== undefined && target.has(r.from)) || (r.to !== undefined && target.has(r.to)) || (r.mergedInto !== undefined && target.has(r.mergedInto)));
}

/** 说明里写着「评论：<编号>」的那些编号（可以连着写几个，用顿号、逗号或空格分开）。PR 说明和提交说明都可能是外人写的，只认格式对的编号。 */
export function commentIdsIn(text: string | undefined): string[] {
  const out = new Set<string>();
  const id = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  for (const m of (text ?? '').matchAll(new RegExp(`评论\\s*[:：]\\s*(${id}(?:[\\s、,，]+${id})*)`, 'gi'))) {
    for (const x of m[1]!.matchAll(new RegExp(id, 'gi'))) out.add(x[0].toLowerCase());
  }
  return [...out].slice(0, 200);
}

/** 差异页最多标出几个编号（和数据库的上限一致）。 */
export const FOCUS_MAX = 300;

/**
 * 一条评论的差异页标出哪些编号（宁可多带不要漏）：
 *   1. 评论对象本身（节点、连线、终局；一组节点、一段的成员）——就算这次没改到，也标出来，方便对照；
 *   2. 这次动过的、碰到对象的记录：编号就是对象里的；连线的一端是对象里的；合并的节点是对象里的或并进了对象里的；
 *   3. 第 2 步里连线的另一端、合并的去向（它们也是这次改动的一部分）；
 *   4. 一条也没碰到（例如评论对象是方向，或评论建议新加一个不相连的节点）：标出这次动过的全部记录。
 */
export function focusFor(c: Parameters<typeof targetIdsOf>[0], changed: readonly ChangedRecord[]): string[] {
  const target = targetIdsOf(c);
  const t = new Set(target);
  const hits = touching(t, changed);
  const picked = hits.length ? hits : changed;
  const out: string[] = [...target];
  const changedIds = new Set(changed.map((r) => r.id));
  for (const r of picked) {
    out.push(r.id);
    if (r.mergedInto) out.push(r.mergedInto);
    for (const end of [r.from, r.to]) if (end && changedIds.has(end)) out.push(end);
  }
  return [...new Set(out.filter(Boolean))].slice(0, FOCUS_MAX);
}

type Rec = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v));

/**
 * 从一次发布的差异里取出动过的记录（focusFor 用）。afterEdges 是发布后的全部连线（改了字段的连线要从这里取两端）。
 * 并掉的节点从这次新加的墓碑里认（动作是「合并」的带 merged_into）。
 */
export function changedFromDiff(diff: { nodes: { added: Rec[]; removed: Rec[]; modified: { id: string }[] }; edges: { added: Rec[]; removed: Rec[]; modified: { id: string }[] }; endings: { added: Rec[]; removed: Rec[]; modified: { id: string }[] }; tombstones: { added: Rec[] } }, afterEdges: readonly Rec[]): ChangedRecord[] {
  const merged = new Map(diff.tombstones.added.filter((t) => str(t.action) === '合并' && str(t.merged_into)).map((t) => [str(t.id), str(t.merged_into)]));
  const edgeById = new Map(afterEdges.map((e) => [str(e.id), e]));
  const out: ChangedRecord[] = [];
  for (const r of [...diff.nodes.added, ...diff.nodes.removed]) out.push({ kind: 'node', id: str(r.id), ...(merged.has(str(r.id)) ? { mergedInto: merged.get(str(r.id))! } : {}) });
  for (const m of diff.nodes.modified) out.push({ kind: 'node', id: m.id });
  const edge = (id: string, r: Rec | undefined): ChangedRecord => ({ kind: 'edge', id, ...(r ? { from: str(r.from), to: str(r.to) } : {}) });
  for (const r of [...diff.edges.added, ...diff.edges.removed]) out.push(edge(str(r.id), r));
  for (const m of diff.edges.modified) out.push(edge(m.id, edgeById.get(m.id)));
  for (const r of [...diff.endings.added, ...diff.endings.removed]) out.push({ kind: 'ending', id: str(r.id) });
  for (const m of diff.endings.modified) out.push({ kind: 'ending', id: m.id });
  const seen = new Set<string>();
  return out.filter((r) => r.id && !seen.has(`${r.kind}:${r.id}`) && !!seen.add(`${r.kind}:${r.id}`));
}

export const LINK_TOKEN = '{链接}';
export const DEFAULT_REPLY = `已按这条意见修改，改动见：${LINK_TOKEN}。请看一下是否符合你的意思，可以点下面的「确认，没问题」或「还有问题」。`;
export const RESPONSE_STATUSES = ['已采纳', '已解决'] as const;

/** 差异页的链接（网站上能直接打开的完整网址）。 */
export function diffLink(site: string, commit: string, focus: readonly string[]): string {
  const base = site.endsWith('/') ? site : `${site}/`;
  return `${base}#/version/${commit}${focus.length ? `?focus=${focus.map(encodeURIComponent).join(',')}` : ''}`;
}

/** 回复文字：把 {链接} 换成差异页链接；文字里没有 {链接} 就把链接接在最后（链接不能丢）。 */
export function replyText(template: string, link: string): string {
  const t = (template.trim() || DEFAULT_REPLY).slice(0, 1500);
  return t.includes(LINK_TOKEN) ? t.split(LINK_TOKEN).join(link) : `${t}\n改动见：${link}`;
}

/** 草稿里管理员给一条评论的回应设置（发布时接入点会补上 focus）。 */
export interface ResponseSetting {
  status?: (typeof RESPONSE_STATUSES)[number];
  text?: string;
  focus?: string[];
}

export interface RespondResult {
  id: string;
  ok: boolean;
  /** 这次真的发了回复（补做时已经发过的不再发）。 */
  replied: boolean;
  error?: string;
}

/**
 * 以管理员在网站上的身份回应一条评论：先发一条带差异页链接的回复（已经有一条带这个提交号的管理员回复就不再发），
 * 再改状态并记下回应（记下回应放在最后：中途断了，下次补做时还认得出没做完）。
 */
export async function respondTo(api: CommentsApi, c: CommentRow, o: { site: string; commit: string; setting: ResponseSetting; existing: readonly CommentRow[]; dataVersion: string }): Promise<RespondResult> {
  try {
    const focus = o.setting.focus?.length ? o.setting.focus : targetIdsOf(c);
    const link = diffLink(o.site, o.commit, focus);
    const already = o.existing.some((r) => r.parentId === c.id && r.byAdmin && !r.deleted && r.body.includes(`version/${o.commit}`));
    if (!already) await api.create({ parentId: c.id, body: replyText(o.setting.text ?? DEFAULT_REPLY, link), nickname: '', authorDirections: [], targetDirections: [], dataVersion: o.dataVersion });
    const status: Resolution['status'] = o.setting.status ?? '已采纳';
    await api.resolve(c.id, { status, commit: o.commit, focus });
    return { id: c.id, ok: true, replied: !already };
  } catch (e) {
    return { id: c.id, ok: false, replied: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * 一份已发布草稿里还没回应上的评论：记下的回应既不是这次的提交，也不是之后发布的草稿的提交
 * （之后又按这条评论改过、回应过的，旧的这份就算做完了，不能再把它改回旧的提交）。删掉的、找不到的不算。
 */
export function unresponded(rows: readonly CommentRow[], ids: readonly string[], commit: string, newer: readonly string[] = []): CommentRow[] {
  const want = new Set(ids);
  const done = new Set([commit, ...newer]);
  return rows.filter((r) => want.has(r.id) && !r.parentId && !r.deleted && !done.has(r.resolvedCommit ?? ''));
}

/** 一份已发布草稿要回应的评论。 */
export interface ResponseJob {
  draftId: number;
  commit: string;
  respondsTo: string[];
  responses: Record<string, ResponseSetting>;
  /** 之后发布的草稿的提交（见 unresponded）。刚发布的那份没有。 */
  newer?: string[];
}

export interface JobOutcome {
  results: RespondResult[];
  /** 读不到、已删除、是回复（不回应）的。 */
  skipped: string[];
}

/** 以管理员在网站上的登录身份回应一份草稿的评论；已经回应过这次提交的不再做（补做时只做没成功的）。 */
export async function runJob(api: CommentsApi, job: ResponseJob, site: string): Promise<JobOutcome> {
  const rows = await api.getMany(job.respondsTo);
  // 按草稿里的先后做（数据库回的顺序不定）。
  const order = new Map(job.respondsTo.map((id, i) => [id, i]));
  const todo = unresponded(rows, job.respondsTo, job.commit, job.newer).sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  const done = new Set([job.commit, ...(job.newer ?? [])]);
  const okIds = new Set(rows.filter((r) => done.has(r.resolvedCommit ?? '')).map((r) => r.id));
  const todoIds = new Set(todo.map((r) => r.id));
  const skipped = job.respondsTo.filter((id) => !todoIds.has(id) && !okIds.has(id));
  const results: RespondResult[] = [];
  for (const c of todo) {
    const existing = await api.list({ targetKey: c.targetKey, limit: 500 }).catch(() => [] as CommentRow[]);
    results.push(await respondTo(api, c, { site, commit: job.commit, setting: job.responses[c.id] ?? {}, existing, dataVersion: job.commit }));
  }
  return { results, skipped };
}

/** 最近发布的草稿（列表是从新到旧），每份带上之后发布的那些的提交。 */
export function jobsFromHistory(list: readonly { id: number; status: string; published_commit: string | null; responds_to?: string[]; responses?: Record<string, ResponseSetting> }[]): ResponseJob[] {
  return list
    .filter((h) => h.status === 'published' && /^[0-9a-f]{40}$/.test(h.published_commit ?? '') && h.responds_to?.length)
    .map((h, i, all) => ({ draftId: h.id, commit: h.published_commit!, respondsTo: h.responds_to!, responses: h.responses ?? {}, newer: all.slice(0, i).map((x) => x.published_commit!) }));
}

/** 评论状态的说法（列表里用）。 */
export const isResolved = (s: CommentStatus) => s === '已采纳' || s === '已解决';
