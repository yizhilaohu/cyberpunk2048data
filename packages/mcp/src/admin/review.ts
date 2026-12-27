/**
 * 审阅一份草稿：放到底图上重放，和底图比出按记录分组的改前改后、这次追加的墓碑、冲突、顺带发生的事，
 * 校验改后的图（只列草稿新带来的问题），再取改动的节点和它们的近邻画一张局部图。
 * 管理页的「草稿」和 get_draft 工具都用这一份；发布前也用它判断能不能发。
 */
import {
  applyDraft,
  compareIds,
  diffGraphs,
  getId,
  getInt,
  getStr,
  showValue,
  validate,
  type ApplyResult,
  type DraftOp,
  type EntityDef,
  type GraphDiff,
  type Issue,
  type Rec,
} from '@cyberpunk2048data/graph-core';
import { buildGraphContext } from '@cyberpunk2048data/web/lib/change-graph.ts';
import type { ChangeState, DraftReview, ReviewGraphEdge, ReviewGraphNode, ReviewIssue, ReviewRecord } from '@cyberpunk2048data/web/lib/graph-edit.ts';
import { validateOptions, type BaseGraph } from './base.ts';
import type { DraftRecord } from './db.ts';

const KIND_LABEL = { node: '节点', edge: '连线', ending: '终局' } as const;

/** 一步操作的一句话说明。 */
export function describeOp(op: DraftOp, base: BaseGraph, ids: Record<string, string>): string {
  const label = KIND_LABEL[op.kind];
  const E = base.schema.entities;
  const fieldName = (key: string) => E[op.kind].byKey.get(key)?.label ?? key.replace(/^extra\./, '');
  switch (op.op) {
    case 'set':
      return `改${label} ${op.id}：${Object.entries(op.fields)
        .map(([k, v]) => `${fieldName(k)} ${showValue(v.before)} → ${showValue(v.after)}`)
        .join('；')}`;
    case 'add': {
      const r = op.record;
      const what = op.kind === 'node' ? `「${getStr(r, 'name') ?? ''}」` : `${getStr(r, 'from') ?? ''} ${getStr(r, 'relation') ?? ''} ${getStr(r, 'to') ?? ''}`;
      return `新加${label} ${op.id}（暂定编号 ${ids[op.id] ?? '?'}）：${what}`;
    }
    case 'delete':
      return `删${label} ${op.id}${op.reason ? `：${op.reason}` : ''}`;
    case 'merge':
      return `把节点 ${op.id} 并进 ${op.into}${op.reason ? `：${op.reason}` : ''}`;
    case 'restore':
      return `按原编号放回${label} ${op.id}`;
  }
}

const ends = (kind: 'node' | 'edge' | 'ending', r: Rec | undefined) => (kind === 'edge' && r ? { from: getStr(r, 'from') ?? '', to: getStr(r, 'to') ?? '' } : {});

const recordName = (kind: 'node' | 'edge' | 'ending', r: Rec | undefined, id: string) =>
  !r ? id : kind === 'edge' ? `${getStr(r, 'from') ?? ''} ${getStr(r, 'relation') ?? ''} ${getStr(r, 'to') ?? ''}` : (getStr(r, 'name') ?? id);

function allFields(entity: EntityDef, r: Rec, side: 'before' | 'after') {
  return entity.storedFields
    .filter((f) => f.key !== 'id' && r[f.key] !== undefined && r[f.key] !== '')
    .map((f) => ({ key: f.key, label: f.label, before: side === 'before' ? r[f.key] : null, after: side === 'after' ? r[f.key] : null }));
}

/** 一类记录的改动，按编号排，新加的带上临时编号，合并的带上并进了哪个。 */
function records(kind: 'node' | 'edge' | 'ending', d: GraphDiff, base: BaseGraph, applied: ApplyResult): ReviewRecord[] {
  const entity = base.schema.entities[kind];
  const x = kind === 'node' ? d.nodes : kind === 'edge' ? d.edges : d.endings;
  const temp = new Map(Object.entries(applied.ids).map(([t, f]) => [f, t]));
  const tombs = new Map<string, Rec>();
  for (const t of d.tombstones.added) if (getStr(t, 'kind') === KIND_LABEL[kind]) tombs.set(getId(t), t);
  const afterById = new Map((kind === 'node' ? applied.ds.nodes : kind === 'edge' ? applied.ds.edges : applied.ds.endings).map((r) => [getId(r), r]));
  const out: ReviewRecord[] = [];
  for (const r of x.added) {
    const id = getId(r);
    out.push({ id, ...(temp.has(id) ? { temp: temp.get(id)! } : {}), name: recordName(kind, r, id), state: 'added', ...ends(kind, r), fields: allFields(entity, r, 'after') });
  }
  for (const r of x.removed) {
    const id = getId(r);
    const t = tombs.get(id);
    const merged = t && getStr(t, 'action') === '合并' ? getStr(t, 'merged_into') : undefined;
    out.push({
      id,
      name: recordName(kind, r, id),
      state: merged ? 'merged' : 'removed',
      ...(merged ? { mergedInto: merged } : {}),
      ...(t && getStr(t, 'change_log') ? { reason: getStr(t, 'change_log')! } : {}),
      ...ends(kind, r),
      fields: allFields(entity, r, 'before'),
    });
  }
  for (const m of x.modified) {
    out.push({ id: m.id, name: recordName(kind, afterById.get(m.id), m.id), state: 'modified', ...ends(kind, afterById.get(m.id)), fields: m.changes.map((c) => ({ key: c.field, label: c.label, before: c.before ?? null, after: c.after ?? null })) });
  }
  return out.sort((a, b) => compareIds(a.id, b.id));
}

const issueKey = (i: Issue) => `${i.rule}|${i.id ?? ''}|${i.message}`;
const asIssue = (i: Issue): ReviewIssue => ({ level: i.level, rule: i.rule, ...(i.id ? { id: i.id } : {}), message: i.message });

/** 局部图：改动的节点（含改动的线的两端）和它们的近邻，最多 max 个节点。 */
function localGraph(base: BaseGraph, applied: ApplyResult, nodes: ReviewRecord[], edges: ReviewRecord[], max = 60): DraftReview['graph'] {
  const state = new Map<string, ChangeState | 'context'>();
  for (const n of nodes) state.set(n.id, n.state);
  const beforeEdges = new Map(base.ds.edges.map((e) => [getId(e), e]));
  const afterEdges = new Map(applied.ds.edges.map((e) => [getId(e), e]));
  const edgeState = new Map<string, ReviewGraphEdge['state']>();
  for (const e of edges) edgeState.set(e.id, e.state === 'merged' ? 'removed' : e.state);
  const endpoints = (r: Rec | undefined): [string, string] | [] => (r ? [getStr(r, 'from') ?? '', getStr(r, 'to') ?? ''] : []);
  for (const e of edges) for (const id of [...endpoints(beforeEdges.get(e.id)), ...endpoints(afterEdges.get(e.id))]) if (id && !state.has(id)) state.set(id, 'context');
  const focus = new Set(state.keys());
  // 近邻：改后的图里和改动的节点直接相连的（删掉的节点按改前的图）。
  let truncated = false;
  const addNeighbours = (list: Iterable<Rec>) => {
    for (const e of list) {
      const [a = '', b = ''] = endpoints(e);
      for (const [x, y] of [
        [a, b],
        [b, a],
      ] as const) {
        if (!x || !y || !focus.has(x) || state.has(y)) continue;
        if (state.size >= max) {
          truncated = true;
          continue;
        }
        state.set(y, 'context');
      }
    }
  };
  addNeighbours(afterEdges.values());
  addNeighbours(beforeEdges.values());
  const beforeNodes = new Map(base.ds.nodes.map((n) => [getId(n), n]));
  const afterNodes = new Map(applied.ds.nodes.map((n) => [getId(n), n]));
  const graphNodes: ReviewGraphNode[] = [...state].map(([id, s]) => {
    const r = afterNodes.get(id) ?? beforeNodes.get(id);
    return { id, name: r ? (getStr(r, 'name') ?? id) : id, year: r ? (getInt(r, 'year') ?? null) : null, state: s };
  });
  const graphEdges: ReviewGraphEdge[] = [];
  const seen = new Set<string>();
  for (const [map, removedSide] of [
    [afterEdges, false],
    [beforeEdges, true],
  ] as const) {
    for (const [id, e] of map) {
      if (seen.has(id)) continue;
      const [a = '', b = ''] = endpoints(e);
      if (!state.has(a) || !state.has(b)) continue;
      const s = edgeState.get(id) ?? 'context';
      if (removedSide && s !== 'removed') continue;
      seen.add(id);
      graphEdges.push({ id, from: a, to: b, relation: getStr(e, 'relation') ?? '', state: s });
    }
  }
  const context = buildGraphContext(base.ds, applied.ds, nodes.map((n) => n.id), edges.map((e) => e.id));
  return { nodes: graphNodes, edges: graphEdges, truncated, context };
}

const EMPTY_COUNTS = { added: 0, removed: 0, modified: 0 };

/** 审阅一份草稿（没有草稿时给一份空的）。applied、fresh（草稿新带来的全部体检问题，含提示级的）给出修改清单用，不往外回。 */
export function buildReview(base: BaseGraph, draft: DraftRecord | null): DraftReview & { applied: ApplyResult | null; fresh: Issue[] } {
  if (!draft) {
    return {
      draft: null,
      snapshot: base.commit,
      ops: [],
      summary: { nodes: EMPTY_COUNTS, edges: EMPTY_COUNTS, endings: EMPTY_COUNTS, tombstones: 0 },
      nodes: [],
      edges: [],
      endings: [],
      tombstones: [],
      ids: {},
      conflicts: [],
      effects: [],
      validation: { errors: [], warnings: [], infos: 0 },
      graph: { nodes: [], edges: [], truncated: false },
      publishable: false,
      blockers: ['没有进行中的草稿。'],
      applied: null,
      fresh: [],
    };
  }
  const applied = applyDraft(base.ds, draft.ops, base.schema);
  const d = diffGraphs(base.ds, applied.ds, base.schema);
  const nodes = records('node', d, base, applied);
  const edges = records('edge', d, base, applied);
  const endings = records('ending', d, base, applied);
  const known = new Set(base.issues().map(issueKey));
  const fresh = validate(applied.ds, base.schema, validateOptions(base.taxonomy, base.ruleLevels)).issues.filter((i) => !known.has(issueKey(i)));
  const errors = fresh.filter((i) => i.level === 'error').map(asIssue);
  const warnings = fresh.filter((i) => i.level === 'warning').map(asIssue);
  const changed = nodes.length + edges.length + endings.length + d.tombstones.added.length > 0;
  const blockers: string[] = [];
  if (!changed) blockers.push('草稿还没有任何改动。');
  if (applied.conflicts.length) blockers.push(`有 ${applied.conflicts.length} 处冲突（草稿开始以后 main 上同一个字段也改了），先撤掉或改掉那几步。`);
  if (errors.length) blockers.push(`校验有 ${errors.length} 个错误，改掉才能发布（警告不拦）。`);
  const count = (x: { added: unknown[]; removed: unknown[]; modified: unknown[] }) => ({ added: x.added.length, removed: x.removed.length, modified: x.modified.length });
  return {
    draft: { id: draft.id, rev: draft.rev, status: draft.status, base_commit: draft.base_commit, note: draft.note, responds_to: draft.responds_to, responses: draft.responses ?? {}, created_at: draft.created_at, updated_at: draft.updated_at },
    snapshot: base.commit,
    ops: draft.ops.map((op, index) => ({ index, text: describeOp(op, base, applied.ids) })),
    summary: { nodes: count(d.nodes), edges: count(d.edges), endings: count(d.endings), tombstones: d.tombstones.added.length },
    nodes,
    edges,
    endings,
    tombstones: d.tombstones.added,
    ids: applied.ids,
    conflicts: applied.conflicts,
    effects: applied.effects,
    validation: { errors, warnings, infos: fresh.filter((i) => i.level === 'info').length },
    graph: localGraph(base, applied, nodes, edges),
    publishable: blockers.length === 0,
    blockers,
    applied,
    fresh,
  };
}
