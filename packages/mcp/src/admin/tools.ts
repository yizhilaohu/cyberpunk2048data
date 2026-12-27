/**
 * 管理员的改图工具：只有带着有效的管理员钥匙来的请求才有（MCP 的 tools/list、普通 HTTP 的 /tools 里才列出来）。
 * 每个工具改的都是数据库里那份进行中的草稿（一串按编号定位的操作），不碰仓库；没有发布的工具——
 * 改完由用户到网站的管理页审阅、发布。
 *
 * 字段名用网站上显示的名字（「达成标准」「现状」），按字段表和词表检查，不对就明说并列出能用的。
 * 每一步都先在当前的草稿上试一遍：这一步本身对不上（改的记录不在了、并进的节点不在了）就不存；
 * 存了以后回这一步的说明、新的临时编号，和草稿现在的校验（只列草稿新带来的问题）。
 */
import * as z from 'zod/v4';
import {
  applyDraft,
  coerceFieldValue,
  findField,
  getId,
  getStr,
  normEmpty,
  readField,
  TEMP_EDGE_ID,
  TEMP_NODE_ID,
  type ApplyResult,
  type DraftKind,
  type DraftOp,
  type EntityDef,
  type Rec,
} from '@cyberpunk2048data/graph-core';
import type { ToolAnnotations, ToolDef } from '../catalog.ts';
import { ToolError, type ToolContext } from '../tools.ts';
import type { BaseGraph } from './base.ts';
import type { DraftAccess, DraftRecord, ReviewAccess } from './db.ts';
import { ORDER_ISSUES, ORDER_RULE } from './order-rule.ts';
import { buildReview, describeOp } from './review.ts';
import { reviewTools } from './review-tools.ts';
import type { SourceLoader } from './review-source.ts';

/** 带管理员钥匙的请求里多出来的东西。 */
export interface AdminSession {
  drafts: DraftAccess;
  base(): Promise<BaseGraph>;
  /** 审核标记（只读）和抽查意见。 */
  review: ReviewAccess;
  /** 草稿、版本的卡片；PR 按来源编号读。 */
  sources: Pick<SourceLoader, 'load' | 'prRefs'>;
  /** 网站管理页的网址（审阅、发布在那里做）。 */
  adminPage: string;
}

export const PUBLISH_HINT = (page: string) => `改完请用户到网站管理页审阅发布：${page}（这里没有发布的工具）。`;

const READ: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const EDIT: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const DROP: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };

const def = (d: Omit<ToolDef, 'writes' | 'admin'>): ToolDef => ({ ...d, writes: !d.annotations.readOnlyHint, admin: true });

const MAX_NOTE = 2000;
const MAX_RESPONDS = 200;
const MAX_OPS = 2000;

const nodeId = z
  .string()
  .trim()
  .regex(/^(N[0-9]+|\+N[1-9][0-9]{0,4})$/, '节点编号是 N 加数字（例如 N5104）；这份草稿里新加的节点用临时编号（+N1）')
  .describe('节点编号（例如 N5104）；这份草稿里新加的节点用它的临时编号（+N1）。');
const edgeId = z
  .string()
  .trim()
  .regex(/^(E[0-9]+|\+E[1-9][0-9]{0,4})$/, '连线编号是 E 加数字（例如 E2031）；这份草稿里新加的连线用临时编号（+E1）')
  .describe('连线编号（例如 E2031）；这份草稿里新加的连线用它的临时编号（+E1）。');
const fieldValue = z.union([z.string().max(4000), z.number(), z.array(z.string().max(200)).max(50), z.null()]);
const fields = (what: string) =>
  z
    .record(z.string().trim().min(1).max(40), fieldValue)
    .refine((o) => Object.keys(o).length > 0 && Object.keys(o).length <= 40, '至少改一个字段，最多 40 个')
    .describe(`${what}键是网站上显示的字段名（例如「名字」「达成标准」「现状」「粗略年份」），值是新的内容；null 或空字符串表示清空（必填的不能清空）；列表型的字段（副方向、技能）给数组或用「、」分开。不认识的字段名会报错并列出能用的。`);
const reason = (what: string) => z.string().trim().min(2).max(500).describe(what);

function need(ctx: ToolContext): AdminSession {
  if (!ctx.admin) throw new ToolError('这个工具要管理员钥匙。', 403);
  return ctx.admin;
}

interface State {
  admin: AdminSession;
  base: BaseGraph;
  draft: DraftRecord | null;
  ops: DraftOp[];
  applied: ApplyResult;
}

async function state(ctx: ToolContext): Promise<State> {
  const admin = need(ctx);
  const [base, draft] = await Promise.all([admin.base(), admin.drafts.current()]);
  const ops = draft?.ops ?? [];
  return { admin, base, draft, ops, applied: applyDraft(base.ds, ops, base.schema) };
}

/** 草稿当前的样子里按编号（正式的或临时的）找记录。 */
function find(s: State, kind: DraftKind, id: string): Rec | undefined {
  const real = s.applied.ids[id] ?? id;
  const list = kind === 'node' ? s.applied.ds.nodes : kind === 'edge' ? s.applied.ds.edges : s.applied.ds.endings;
  return list.find((r) => getId(r) === real);
}

const KIND_LABEL: Record<DraftKind, string> = { node: '节点', edge: '连线', ending: '终局' };

function mustFind(s: State, kind: DraftKind, id: string): Rec {
  const r = find(s, kind, id);
  if (!r) throw new ToolError(`草稿里（底图加上已有的改动）没有${KIND_LABEL[kind]} ${id}。${kind === 'node' ? '编号先用 search_nodes 查；' : ''}新加的用临时编号。`, 404);
  return r;
}

/** 字段名 → 字段键、值 → 按类型转好的值；有一个不对就整个不做。 */
function parseFields(entity: EntityDef, s: State, input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const problems: string[] = [];
  for (const [name, raw] of Object.entries(input)) {
    const f = findField(entity, name);
    if ('error' in f) {
      problems.push(f.error);
      continue;
    }
    const v = coerceFieldValue(f, raw, s.base.schema);
    if ('error' in v) problems.push(v.error);
    else if (f.key in out) problems.push(`「${f.label}」给了两次`);
    else out[f.key] = v.value;
  }
  if (problems.length) throw new ToolError([...new Set(problems)].join('\n'), 400);
  return out;
}

/** 连线的起点、终点要是草稿里有的节点。 */
function checkEndpoint(s: State, id: unknown, what: string) {
  if (typeof id !== 'string' || !find(s, 'node', id)) throw new ToolError(`${what} ${String(id)} 不是草稿里有的节点（现有的编号，或这份草稿里新加的临时编号）。`, 400);
}

/** 下一个临时编号。 */
function nextTemp(ops: readonly DraftOp[], kind: 'node' | 'edge'): string {
  const re = kind === 'node' ? TEMP_NODE_ID : TEMP_EDGE_ID;
  let max = 0;
  for (const op of ops) if (op.op === 'add' && re.test(op.id)) max = Math.max(max, Number(op.id.slice(2)));
  return `+${kind === 'node' ? 'N' : 'E'}${max + 1}`;
}

/** 加一步：先试，这一步本身对不上就不存；存了回说明和校验。 */
async function addStep(ctx: ToolContext, build: (s: State) => DraftOp, extra: (s: State, op: DraftOp, ids: Record<string, string>) => Record<string, unknown> = () => ({})) {
  const s = await state(ctx);
  if (s.ops.length >= MAX_OPS) throw new ToolError(`一份草稿最多 ${MAX_OPS} 步。请先让用户到管理页审阅发布这一份。`, 400);
  const op = build(s);
  const ops = [...s.ops, op];
  const tried = applyDraft(s.base.ds, ops, s.base.schema);
  const own = tried.conflicts.filter((c) => c.index === ops.length - 1);
  if (own.length) throw new ToolError(`这一步做不了：${own.map((c) => c.message).join('；')}`, 409);
  const saved = await s.admin.drafts.save(
    { base_commit: s.draft?.base_commit ?? s.base.commit, ops, note: s.draft?.note ?? '', responds_to: s.draft?.responds_to ?? [] },
    s.draft ? s.draft.rev : null,
  );
  return { done: describeOp(op, s.base, tried.ids), step: ops.length, ...extra(s, op, tried.ids), ...status(s.base, saved, s.admin) };
}

/** 草稿现在的样子：几步、能不能发布、新带来的问题（最多列 10 个错误）。 */
function status(base: BaseGraph, draft: DraftRecord | null, admin: AdminSession) {
  const r = buildReview(base, draft);
  const reversed = orderProblems(r.validation);
  return {
    draft: draft ? { rev: draft.rev, steps: draft.ops.length, note: draft.note, responds_to: draft.responds_to.length } : null,
    check: {
      publishable: r.publishable,
      blockers: r.blockers,
      errors: r.validation.errors.slice(0, 10).map((i) => i.message),
      errors_total: r.validation.errors.length,
      warnings_total: r.validation.warnings.length,
      conflicts: r.conflicts.map((c) => `第 ${c.index + 1} 步：${c.message}`),
    },
    ...(reversed ? { reversed } : {}),
    next: PUBLISH_HINT(admin.adminPage),
  };
}

/** 体检报出年份颠倒时跟着的一句：先挪年份、再换台阶、都不行才删。 */
function orderProblems(v: { errors: readonly { rule: string; message: string }[]; warnings: readonly { rule: string; message: string }[] }) {
  const hits = [...v.errors, ...v.warnings].filter((i) => ORDER_ISSUES.has(i.rule));
  return hits.length ? { count: hits.length, issues: hits.slice(0, 10).map((i) => i.message), how: ORDER_RULE } : null;
}

async function saveMeta(ctx: ToolContext, change: (d: DraftRecord) => { note?: string; responds_to?: string[] }, emptyOk: boolean) {
  const s = await state(ctx);
  if (!s.draft && !emptyOk) throw new ToolError('还没有进行中的草稿。先用改图的工具改点什么。', 404);
  const cur: DraftRecord = s.draft ?? { id: 0, rev: 0, status: 'open', base_commit: s.base.commit, note: '', responds_to: [], created_at: '', updated_at: '', ops: [] };
  const next = change(cur);
  const saved = await s.admin.drafts.save(
    { base_commit: cur.base_commit || s.base.commit, ops: cur.ops, note: next.note ?? cur.note, responds_to: next.responds_to ?? cur.responds_to },
    s.draft ? s.draft.rev : null,
  );
  return status(s.base, saved, s.admin);
}

const commentIds = z
  .array(z.string().trim().regex(/^[0-9a-fA-F-]{36}$/, '评论编号是 36 位的 UUID（list_comments 返回的 id）'))
  .min(1)
  .max(50);

export const ADMIN_TOOLS: readonly ToolDef[] = [
  def({
    name: 'get_draft',
    title: '看草稿（管理员）',
    description: `看进行中的改图草稿（view the draft）：每一步做了什么、按记录分组的改前改后、这次会追加的墓碑、新加记录暂定的编号、和 main 的冲突、校验（只列草稿新带来的错误和警告；有错误不能发布，警告不拦）、能不能发布。detail=summary（默认）只给各类计数、每一步的说明和问题；full 再给每条记录的字段改前改后。${PUBLISH_HINT('网站的管理页')}`,
    input: z.object({ detail: z.enum(['summary', 'full']).optional().describe('summary（默认）或 full。') }),
    annotations: READ,
    async run(ctx, a: { detail?: 'summary' | 'full' }) {
      const s = await state(ctx);
      const r = buildReview(s.base, s.draft);
      const { applied: _applied, fresh: _fresh, graph: _graph, ...rest } = r;
      void _applied;
      void _fresh;
      void _graph;
      const out = a.detail === 'full' ? rest : { ...rest, nodes: undefined, edges: undefined, endings: undefined, tombstones: undefined, records: { nodes: r.nodes.map((n) => `${n.state} ${n.id}${n.temp ? `（${n.temp}）` : ''} ${n.name}`), edges: r.edges.map((n) => `${n.state} ${n.id}${n.temp ? `（${n.temp}）` : ''} ${n.name}`), endings: r.endings.map((n) => `${n.state} ${n.id} ${n.name}`) } };
      const reversed = orderProblems(r.validation);
      return { ...out, ...(reversed ? { reversed } : {}), next: PUBLISH_HINT(s.admin.adminPage) };
    },
  }),
  def({
    name: 'draft_set_node_fields',
    title: '改节点的字段（管理员）',
    description: `在草稿里改一个节点的几个字段（set node fields）。只改草稿，不动网站上的图。草稿会记下每个字段改前的值：发布时如果 main 上同一个字段也被改过，会停下来报冲突。${ORDER_RULE}${PUBLISH_HINT('网站的管理页')}`,
    input: z.object({ id: nodeId, fields: fields('要改的字段：') }),
    annotations: EDIT,
    run: (ctx, a: { id: string; fields: Record<string, unknown> }) =>
      addStep(ctx, (s) => {
        const rec = mustFind(s, 'node', a.id);
        const values = parseFields(s.base.schema.entities.node, s, a.fields);
        const edits = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, { before: normEmpty(readField(rec, k)), after: v }]));
        const changed = Object.fromEntries(Object.entries(edits).filter(([, e]) => JSON.stringify(e.before) !== JSON.stringify(normEmpty(e.after))));
        if (!Object.keys(changed).length) throw new ToolError('这些字段现在就是这样，没有要改的。', 400);
        return { op: 'set', kind: 'node', id: a.id, fields: changed };
      }),
  }),
  def({
    name: 'draft_add_node',
    title: '新加节点（管理员）',
    description: `在草稿里新加一个节点（add node）。先给临时编号（+N1、+N2……，在这份草稿里引用它，比如连线的起点终点），发布时按那时的 main 给正式编号。必填：名字、达成标准、类别、范围、现状、粗略年份、主方向、所属组、节点类型（原技术方向不填就等于主方向）。${PUBLISH_HINT('网站的管理页')}`,
    input: z.object({ fields: fields('新节点的字段：') }),
    annotations: EDIT,
    run: (ctx, a: { fields: Record<string, unknown> }) =>
      addStep(
        ctx,
        (s) => {
          const E = s.base.schema.entities.node;
          const values = parseFields(E, s, a.fields);
          if (values.direction_original == null && values.direction != null) values.direction_original = values.direction;
          const missing = E.storedFields.filter((f) => f.required && f.key !== 'id' && values[f.key] == null).map((f) => f.label);
          if (missing.length) throw new ToolError(`新节点还缺必填的字段：${missing.join('、')}`, 400);
          const id = nextTemp(s.ops, 'node');
          const record: Rec = { id };
          for (const f of E.storedFields) if (f.key !== 'id' && values[f.key] != null) record[f.key] = values[f.key];
          return { op: 'add', kind: 'node', id, record };
        },
        (_s, op, ids) => ({ temp_id: op.id, provisional_id: ids[op.id], note: '临时编号在这份草稿里一直有效；暂定编号发布时可能会变。' }),
      ),
  }),
  def({
    name: 'draft_delete_node',
    title: '删节点（管理员）',
    description: `在草稿里删一个节点（delete node），要写理由。发布时连着它的线一并删掉，节点和线各追加一条墓碑记录（编号不再发）；终局的终点节点里会去掉它。要是和另一个节点是同一件事，用 draft_merge_node。只因为年份不顺，先改「粗略年份」，不要删。${PUBLISH_HINT('网站的管理页')}`,
    input: z.object({ id: nodeId, reason: reason('为什么删（写进墓碑记录的改动记录）。') }),
    annotations: DROP,
    run: (ctx, a: { id: string; reason: string }) =>
      addStep(ctx, (s) => {
        mustFind(s, 'node', a.id);
        return { op: 'delete', kind: 'node', id: a.id, reason: a.reason };
      }),
  }),
  def({
    name: 'draft_merge_node',
    title: '合并节点（管理员）',
    description: `在草稿里把一个节点并进另一个（merge node），要写理由。连着它的线改连到目标（成了自环的删掉，和目标已有的线重复的并掉）；终局的终点节点、所属门槛里的编号换成目标；追加一条「合并」墓碑记录。${PUBLISH_HINT('网站的管理页')}`,
    input: z.object({ id: nodeId.describe('要并掉的节点。'), into: nodeId.describe('并进哪个节点（留下的那个）。'), reason: reason('为什么合并（写进墓碑记录）。') }),
    annotations: DROP,
    run: (ctx, a: { id: string; into: string; reason: string }) =>
      addStep(ctx, (s) => {
        mustFind(s, 'node', a.id);
        mustFind(s, 'node', a.into);
        if ((s.applied.ids[a.id] ?? a.id) === (s.applied.ids[a.into] ?? a.into)) throw new ToolError('不能把节点并进它自己。', 400);
        return { op: 'merge', kind: 'node', id: a.id, into: a.into, reason: a.reason };
      }),
  }),
  def({
    name: 'draft_add_edge',
    title: '新加连线（管理员）',
    description: `在草稿里新加一条连线（add edge）：起点、关系（前提、促进、抑制、互斥）、终点、一句理由；所属组不填就用起点节点的组；别的字段（依据、依据种类、反例……）放 fields。互斥没有方向，起点要写编号小的那个。先给临时编号（+E1），发布时给正式编号。${ORDER_RULE}${PUBLISH_HINT('网站的管理页')}`,
    input: z.object({
      from: nodeId.describe('起点节点。'),
      relation: z.string().trim().min(1).max(10).describe('关系：前提、促进、抑制、互斥。'),
      to: nodeId.describe('终点节点。'),
      reason: z.string().trim().min(2).max(1000).describe('一句理由。'),
      fields: fields('别的字段（可不填）：').optional(),
    }),
    annotations: EDIT,
    run: (ctx, a: { from: string; relation: string; to: string; reason: string; fields?: Record<string, unknown> }) =>
      addStep(
        ctx,
        (s) => {
          const E = s.base.schema.entities.edge;
          checkEndpoint(s, a.from, '起点');
          checkEndpoint(s, a.to, '终点');
          const values = parseFields(E, s, { ...(a.fields ?? {}), 关系: a.relation, 一句理由: a.reason });
          if (values.group == null) values.group = getStr(find(s, 'node', a.from)!, 'group') ?? null;
          const id = nextTemp(s.ops, 'edge');
          const record: Rec = { id, from: a.from, to: a.to };
          for (const f of E.storedFields) if (!['id', 'from', 'to'].includes(f.key) && values[f.key] != null) record[f.key] = values[f.key];
          return { op: 'add', kind: 'edge', id, record };
        },
        (_s, op, ids) => ({ temp_id: op.id, provisional_id: ids[op.id] }),
      ),
  }),
  def({
    name: 'draft_set_edge_fields',
    title: '改连线的字段（管理员）',
    description: `在草稿里改一条连线的几个字段（modify edge），例如关系、一句理由、依据、起点编号、终点编号。${ORDER_RULE}${PUBLISH_HINT('网站的管理页')}`,
    input: z.object({ id: edgeId, fields: fields('要改的字段：') }),
    annotations: EDIT,
    run: (ctx, a: { id: string; fields: Record<string, unknown> }) =>
      addStep(ctx, (s) => {
        const rec = mustFind(s, 'edge', a.id);
        const values = parseFields(s.base.schema.entities.edge, s, a.fields);
        if ('from' in values) checkEndpoint(s, values.from, '起点');
        if ('to' in values) checkEndpoint(s, values.to, '终点');
        const edits = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, { before: normEmpty(readField(rec, k)), after: v }]));
        const changed = Object.fromEntries(Object.entries(edits).filter(([, e]) => JSON.stringify(e.before) !== JSON.stringify(normEmpty(e.after))));
        if (!Object.keys(changed).length) throw new ToolError('这些字段现在就是这样，没有要改的。', 400);
        return { op: 'set', kind: 'edge', id: a.id, fields: changed };
      }),
  }),
  def({
    name: 'draft_delete_edge',
    title: '删连线（管理员）',
    description: `在草稿里删一条连线（delete edge），要写理由；发布时追加一条墓碑记录。只因为年份倒着，不要直接删。${ORDER_RULE}${PUBLISH_HINT('网站的管理页')}`,
    input: z.object({ id: edgeId, reason: reason('为什么删（写进墓碑记录）。') }),
    annotations: DROP,
    run: (ctx, a: { id: string; reason: string }) =>
      addStep(ctx, (s) => {
        mustFind(s, 'edge', a.id);
        return { op: 'delete', kind: 'edge', id: a.id, reason: a.reason };
      }),
  }),
  def({
    name: 'draft_set_note',
    title: '写草稿说明（管理员）',
    description: `写这份草稿的说明（note）：为什么这样改。发布时放在英文提交说明的下面。会替换原来的说明。${PUBLISH_HINT('网站的管理页')}`,
    input: z.object({ note: z.string().trim().max(MAX_NOTE).describe(`说明，最多 ${MAX_NOTE} 字；空字符串表示清空。`) }),
    annotations: EDIT,
    run: (ctx, a: { note: string }) => saveMeta(ctx, () => ({ note: a.note }), true),
  }),
  def({
    name: 'draft_mark_responded',
    title: '标记回应了哪些评论（管理员）',
    description: `记下这份草稿回应了哪些评论（mark responded comments；评论编号用 list_comments 查）。发布成功后，网站会把这些评论改成「已采纳」（管理员可以在管理页改成「已解决」、改回复文字或去掉某条），并以管理员的名义回复一条带差异页链接的说明，请评论者确认。remove=true 是去掉。${PUBLISH_HINT('网站的管理页')}`,
    input: z.object({ comment_ids: commentIds.describe('评论编号（UUID），一次最多 50 个。'), remove: z.boolean().optional().describe('true 表示从列表里去掉。') }),
    annotations: EDIT,
    run: (ctx, a: { comment_ids: string[]; remove?: boolean }) =>
      saveMeta(
        ctx,
        (d) => {
          const ids = a.comment_ids.map((x) => x.toLowerCase());
          const next = a.remove ? d.responds_to.filter((x) => !ids.includes(x)) : [...new Set([...d.responds_to, ...ids])];
          if (next.length > MAX_RESPONDS) throw new ToolError(`一份草稿最多记 ${MAX_RESPONDS} 条评论。`, 400);
          return { responds_to: next };
        },
        !a.remove,
      ),
  }),
  def({
    name: 'draft_undo',
    title: '撤掉草稿的最后一步（管理员）',
    description: `撤掉草稿里最后一步改动（undo one step）。说明和回应的评论不受影响。${PUBLISH_HINT('网站的管理页')}`,
    annotations: EDIT,
    async run(ctx) {
      const s = await state(ctx);
      if (!s.draft || !s.ops.length) throw new ToolError('草稿里没有可以撤的步骤。', 404);
      const last = s.ops[s.ops.length - 1]!;
      const saved = await s.admin.drafts.save({ base_commit: s.draft.base_commit, ops: s.ops.slice(0, -1), note: s.draft.note, responds_to: s.draft.responds_to }, s.draft.rev);
      return { undone: describeOp(last, s.base, s.applied.ids), ...status(s.base, saved, s.admin) };
    },
  }),
  def({
    name: 'draft_discard',
    title: '丢弃草稿（管理员）',
    description: '丢弃整份进行中的草稿（discard the draft）：全部步骤、说明都不要了（留档，但不能再改）。要先问过用户；confirm 要填 true。',
    input: z.object({ confirm: z.literal(true).describe('确认丢弃：填 true。') }),
    annotations: DROP,
    async run(ctx) {
      const s = await state(ctx);
      if (!s.draft) throw new ToolError('没有进行中的草稿。', 404);
      await s.admin.drafts.discard(s.draft.rev);
      return { discarded: true, steps: s.ops.length, message: '草稿已丢弃。' };
    },
  }),
  ...reviewTools(status, PUBLISH_HINT('网站的管理页')),
];
