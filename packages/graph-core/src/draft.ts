/**
 * 改图的草稿：一串按编号定位的修改操作，放到某个图状态上「重放」出改后的图。
 *
 * 草稿不存改后的整张图，只存操作；所以草稿开出来以后 main 又变了，也能把同样的操作按编号放到新的 main 上。
 * 两边都改了同一个字段（草稿记下的「改前」和现在的值对不上，又不等于草稿要改成的值）就记一条冲突，那一步不做。
 *
 * 操作：
 *   set      改一条记录的几个字段（每个字段记改前、改后；改后为空就是清空）
 *   add      新加节点或连线：先用临时编号（+N1、+E1），重放时按「现有和墓碑里最大的号 + 1」依次给正式编号
 *   delete   删节点（连着它的线一并删、各记一条墓碑；终局的终点列表里去掉它）、删连线（记墓碑）、删终局（不记墓碑）
 *   merge    把一个节点并进另一个：线改连到目标（成了自环的删掉，和已有的线重复的并掉）、终局和所属门槛里的编号换成目标，记一条「合并」墓碑
 *   restore  把删掉的记录按原编号放回（撤销某个版本时用）
 * 墓碑记录是日志，只追加，从不删改。
 *
 * 这里只依赖记录和字段表（网页、Node、Deno 里都能跑），不碰文件和网络。
 */
import { compareIds, sortById } from './ids.ts';
import { getExtra, getId, getStr, isEmptyValue, type Dataset, type Rec } from './model.ts';
import { diffGraphs, type FieldChange, type GraphDiff } from './diff.ts';
import { EXTRA_KEY, LIST_TYPES, type EntityDef, type FieldDef, type Schema } from './schema.ts';
import { EXCLUSION } from './graph.ts';

export type DraftKind = 'node' | 'edge' | 'ending';
export const DRAFT_KINDS: readonly DraftKind[] = ['node', 'edge', 'ending'];

/** 一个字段的改动：改前、改后（null 表示空）。 */
export interface FieldEdit {
  before: unknown;
  after: unknown;
}

export interface SetOp {
  op: 'set';
  kind: DraftKind;
  id: string;
  fields: Record<string, FieldEdit>;
}
export interface AddOp {
  op: 'add';
  kind: 'node' | 'edge';
  /** 临时编号：+N1、+E1…… */
  id: string;
  record: Rec;
}
export interface DeleteOp {
  op: 'delete';
  kind: DraftKind;
  id: string;
  reason: string;
}
export interface MergeOp {
  op: 'merge';
  kind: 'node';
  id: string;
  into: string;
  reason: string;
}
export interface RestoreOp {
  op: 'restore';
  kind: DraftKind;
  id: string;
  record: Rec;
}
export type DraftOp = SetOp | AddOp | DeleteOp | MergeOp | RestoreOp;

export const TEMP_NODE_ID = /^\+N[1-9][0-9]{0,4}$/;
export const TEMP_EDGE_ID = /^\+E[1-9][0-9]{0,4}$/;
export const isTempId = (s: string): boolean => TEMP_NODE_ID.test(s) || TEMP_EDGE_ID.test(s);

const KIND_LABEL: Record<DraftKind, string> = { node: '节点', edge: '连线', ending: '终局' };
const TOMB_KIND: Partial<Record<DraftKind, string>> = { node: '节点', edge: '连线' };

export interface DraftConflict {
  /** 第几步（从 0 数）。 */
  index: number;
  message: string;
}

export interface ApplyOptions {
  /** 墓碑记录的「来源」一栏。 */
  source?: string;
}

export interface ApplyResult {
  ds: Dataset;
  /** 临时编号 → 这次重放给的正式编号。 */
  ids: Record<string, string>;
  conflicts: DraftConflict[];
  /** 顺带发生的事（删节点连带删了几条线、合并时并掉了重复的线……），给审阅看。 */
  effects: { index: number; message: string }[];
}

export const DRAFT_SOURCE = '网站草稿';

// ---------------------------------------------------------------- 小工具

/** 空值统一成 null（JSON 里存得下、比较时不分 undefined / '' / []）。 */
export function normEmpty(v: unknown): unknown {
  return isEmptyValue(v) ? null : v;
}

export function sameValue(a: unknown, b: unknown): boolean {
  if (isEmptyValue(a) && isEmptyValue(b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => x === b[i]);
  return a === b;
}

/** 读一个字段；"extra.栏名" 读的是 Excel 里平台不认识的栏。 */
export function readField(rec: Rec, key: string): unknown {
  if (key.startsWith(`${EXTRA_KEY}.`)) return getExtra(rec)?.[key.slice(EXTRA_KEY.length + 1)];
  return rec[key];
}

/** 写一个字段（返回新记录，不改原来的）；空值就去掉这个键。 */
export function writeField(rec: Rec, key: string, value: unknown): Rec {
  const out: Rec = { ...rec };
  if (key.startsWith(`${EXTRA_KEY}.`)) {
    const k = key.slice(EXTRA_KEY.length + 1);
    const extra = { ...(getExtra(rec) ?? {}) };
    if (isEmptyValue(value)) delete extra[k];
    else extra[k] = String(value);
    if (Object.keys(extra).length) out[EXTRA_KEY] = extra;
    else delete out[EXTRA_KEY];
    return out;
  }
  if (isEmptyValue(value)) delete out[key];
  else out[key] = value;
  return out;
}

function idNumber(id: string, prefix: string): number {
  const m = new RegExp(`^${prefix}(\\d+)$`).exec(id);
  return m ? Number(m[1]) : 0;
}

/** 下一个能用的号：现有记录和墓碑里（同一类）最大的号 + 1。删掉、并掉的编号不再发。 */
export function nextIdNumber(ds: Dataset, kind: 'node' | 'edge'): number {
  const prefix = kind === 'node' ? 'N' : 'E';
  let max = 0;
  for (const r of kind === 'node' ? ds.nodes : ds.edges) max = Math.max(max, idNumber(getId(r), prefix));
  for (const t of ds.tombstones) if (getStr(t, 'kind') === TOMB_KIND[kind]) max = Math.max(max, idNumber(getId(t), prefix));
  return max + 1;
}

/** 把值里出现的临时编号换成正式编号（字符串本身，或列表里的一项）。 */
function resolveValue(v: unknown, ids: Record<string, string>): unknown {
  if (typeof v === 'string') return ids[v] ?? v;
  if (Array.isArray(v)) return v.map((x) => (typeof x === 'string' ? (ids[x] ?? x) : x));
  return v;
}

function resolveRecord(r: Rec, ids: Record<string, string>): Rec {
  const out: Rec = {};
  for (const [k, v] of Object.entries(r)) out[k] = k === EXTRA_KEY ? v : resolveValue(v, ids);
  return out;
}

/** 两条连线算不算同一条：起点、关系、终点都一样（互斥不分方向）。 */
function edgeKey(e: Rec): string {
  const from = getStr(e, 'from') ?? '';
  const to = getStr(e, 'to') ?? '';
  const rel = getStr(e, 'relation') ?? '';
  const [a, b] = rel === EXCLUSION && compareIds(from, to) > 0 ? [to, from] : [from, to];
  return `${a}|${rel}|${b}`;
}

// ---------------------------------------------------------------- 重放

/** 把草稿的操作依次放到 base 上，得到改后的数据集（base 本身不动）。 */
export function applyDraft(base: Dataset, ops: readonly DraftOp[], schema: Schema, opts: ApplyOptions = {}): ApplyResult {
  const source = opts.source ?? DRAFT_SOURCE;
  // 临时编号按出现的先后给正式编号。
  const ids: Record<string, string> = {};
  let nextNode = nextIdNumber(base, 'node');
  let nextEdge = nextIdNumber(base, 'edge');
  for (const op of ops) {
    if (op.op !== 'add' || ids[op.id]) continue;
    ids[op.id] = op.kind === 'node' ? `N${nextNode++}` : `E${nextEdge++}`;
  }

  // 按编号取记录；万一底图里有重复编号，重复的那几条原样留着，不参与修改（校验会报编号重复）。
  const maps: Record<DraftKind, Map<string, Rec>> = { node: new Map(), edge: new Map(), ending: new Map() };
  const dupes: Record<DraftKind, Rec[]> = { node: [], edge: [], ending: [] };
  const lists: Record<DraftKind, Rec[]> = { node: base.nodes, edge: base.edges, ending: base.endings };
  for (const k of DRAFT_KINDS) {
    for (const r of lists[k]) {
      const id = getId(r);
      if (maps[k].has(id)) dupes[k].push(r);
      else maps[k].set(id, r);
    }
  }
  const tombstones: Rec[] = [...base.tombstones];
  const conflicts: DraftConflict[] = [];
  const effects: ApplyResult['effects'] = [];
  const E = schema.entities;
  const nodeRefFields = E.node.storedFields.filter((f) => f.type === 'node_ref' || f.type === 'node_list' || f.type === 'threshold_ref').map((f) => f.key);

  const tomb = (kind: string, id: string, content: string, action: '删除' | '合并', changeLog: string, mergedInto?: string) => {
    const t: Rec = { kind, id, content, action };
    if (mergedInto) t.merged_into = mergedInto;
    if (changeLog) t.change_log = changeLog;
    t.source = source;
    tombstones.push(t);
  };
  const edgeContent = (e: Rec) => `${getStr(e, 'from') ?? ''} ${getStr(e, 'relation') ?? ''} ${getStr(e, 'to') ?? ''}`;

  ops.forEach((raw, index) => {
    const conflict = (message: string) => conflicts.push({ index, message });
    const op = raw.op === 'add' ? raw : ({ ...raw, id: ids[raw.id] ?? raw.id } as DraftOp);
    const label = KIND_LABEL[op.kind];
    switch (op.op) {
      case 'add': {
        const id = ids[op.id]!;
        const map = maps[op.kind];
        if (map.has(id)) return conflict(`新${label} ${op.id} 要用的编号 ${id} 已经有了`);
        map.set(id, { ...resolveRecord(op.record, ids), id });
        return;
      }
      case 'set': {
        const map = maps[op.kind];
        const cur = map.get(op.id);
        if (!cur) return conflict(`${label} ${op.id} 已经不在了（可能已被删除或合并），改不了`);
        let next = cur;
        for (const [key, edit] of Object.entries(op.fields)) {
          const now = readField(next, key);
          const after = resolveValue(normEmpty(edit.after), ids);
          const before = resolveValue(normEmpty(edit.before), ids);
          if (sameValue(now, after)) continue;
          if (!sameValue(now, before)) {
            conflict(`${label} ${op.id} 的「${fieldLabel(schema, op.kind, key)}」两边都改了：草稿开始时是 ${showValue(before)}，现在是 ${showValue(now)}，草稿要改成 ${showValue(after)}`);
            continue;
          }
          next = writeField(next, key, after);
        }
        map.set(op.id, next);
        return;
      }
      case 'restore': {
        const map = maps[op.kind];
        const cur = map.get(op.id);
        const rec = { ...resolveRecord(op.record, ids), id: op.id };
        if (cur) {
          if (!sameRecord(cur, rec)) conflict(`要放回的${label} ${op.id} 已经有了（内容不同），没有放回`);
          return;
        }
        map.set(op.id, rec);
        return;
      }
      case 'delete': {
        const map = maps[op.kind];
        const cur = map.get(op.id);
        if (!cur) return conflict(`${label} ${op.id} 已经不在了（可能已被删除或合并）`);
        map.delete(op.id);
        if (op.kind === 'node') {
          tomb('节点', op.id, getStr(cur, 'name') ?? '', '删除', op.reason);
          let n = 0;
          for (const [eid, e] of [...maps.edge]) {
            if (getStr(e, 'from') !== op.id && getStr(e, 'to') !== op.id) continue;
            maps.edge.delete(eid);
            tomb('连线', eid, edgeContent(e), '删除', `端点删除（${op.id}）`);
            n++;
          }
          if (n) effects.push({ index, message: `连着 ${op.id} 的 ${n} 条线一并删了` });
          for (const [nid, end] of maps.ending) {
            const list = Array.isArray(end.nodes) ? (end.nodes as string[]) : [];
            if (!list.includes(op.id)) continue;
            maps.ending.set(nid, writeField(end, 'nodes', list.filter((x) => x !== op.id)));
            effects.push({ index, message: `终局 ${nid} 的终点节点里去掉了 ${op.id}` });
          }
        } else if (op.kind === 'edge') {
          tomb('连线', op.id, edgeContent(cur), '删除', op.reason);
        }
        return;
      }
      case 'merge': {
        const into = ids[op.into] ?? op.into;
        const cur = maps.node.get(op.id);
        if (!cur) return conflict(`节点 ${op.id} 已经不在了（可能已被删除或合并）`);
        if (into === op.id) return conflict(`节点 ${op.id} 不能并进它自己`);
        if (!maps.node.has(into)) return conflict(`要并进的节点 ${op.into} 不在了`);
        maps.node.delete(op.id);
        tomb('节点', op.id, getStr(cur, 'name') ?? '', '合并', op.reason, into);
        // 线：先记下不涉及这个节点的线，再把涉及它的线改连到目标。
        const keep = new Map<string, string>();
        const moving: [string, Rec][] = [];
        for (const [eid, e] of maps.edge) {
          if (getStr(e, 'from') === op.id || getStr(e, 'to') === op.id) moving.push([eid, e]);
          else keep.set(edgeKey(e), eid);
        }
        let moved = 0;
        for (const [eid, e] of moving) {
          let from = getStr(e, 'from') === op.id ? into : (getStr(e, 'from') ?? '');
          let to = getStr(e, 'to') === op.id ? into : (getStr(e, 'to') ?? '');
          if (from === to) {
            maps.edge.delete(eid);
            tomb('连线', eid, edgeContent(e), '删除', `合并 ${op.id} → ${into} 后成了自环`);
            effects.push({ index, message: `连线 ${eid}（${edgeContent(e)}）合并后成了自环，删了` });
            continue;
          }
          if (getStr(e, 'relation') === EXCLUSION && compareIds(from, to) > 0) [from, to] = [to, from];
          const next = { ...e, from, to };
          const k = edgeKey(next);
          const twin = keep.get(k);
          if (twin) {
            maps.edge.delete(eid);
            tomb('连线', eid, edgeContent(e), '合并', `合并 ${op.id} → ${into} 后和 ${twin} 重复`, twin);
            effects.push({ index, message: `连线 ${eid} 合并后和 ${twin} 重复，并进了 ${twin}` });
            continue;
          }
          keep.set(k, eid);
          maps.edge.set(eid, next);
          moved++;
        }
        if (moved) effects.push({ index, message: `${moved} 条线改连到 ${into}` });
        // 别的节点里指向它的编号（所属门槛等）、终局的终点节点：换成目标。
        for (const [nid, n] of maps.node) {
          let next = n;
          for (const key of nodeRefFields) {
            const v = n[key];
            if (v === op.id) next = writeField(next, key, into);
            else if (Array.isArray(v) && v.includes(op.id)) next = writeField(next, key, [...new Set(v.map((x) => (x === op.id ? into : x)))]);
          }
          if (next !== n) {
            maps.node.set(nid, next);
            effects.push({ index, message: `节点 ${nid} 里指向 ${op.id} 的编号换成了 ${into}` });
          }
        }
        for (const [nid, end] of maps.ending) {
          const list = Array.isArray(end.nodes) ? (end.nodes as string[]) : [];
          if (!list.includes(op.id)) continue;
          maps.ending.set(nid, writeField(end, 'nodes', [...new Set(list.map((x) => (x === op.id ? into : x)))]));
          effects.push({ index, message: `终局 ${nid} 的终点节点里 ${op.id} 换成了 ${into}` });
        }
        return;
      }
    }
  });

  const ds: Dataset = {
    ...base,
    nodes: sortById([...maps.node.values(), ...dupes.node]),
    edges: sortById([...maps.edge.values(), ...dupes.edge]),
    endings: sortById([...maps.ending.values(), ...dupes.ending]),
    tombstones,
  };
  return { ds, ids, conflicts, effects };
}

function sameRecord(a: Rec, b: Rec): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    if (k === EXTRA_KEY) {
      if (JSON.stringify(a[k] ?? {}) !== JSON.stringify(b[k] ?? {})) return false;
    } else if (!sameValue(a[k], b[k])) return false;
  }
  return true;
}

export function showValue(v: unknown): string {
  if (isEmptyValue(v)) return '（空）';
  if (Array.isArray(v)) return `「${v.join('、')}」`;
  return `「${String(v)}」`;
}

export function fieldLabel(schema: Schema, kind: DraftKind, key: string): string {
  if (key.startsWith(`${EXTRA_KEY}.`)) return key.slice(EXTRA_KEY.length + 1);
  return schema.entities[kind].byKey.get(key)?.label ?? key;
}

// ---------------------------------------------------------------- 字段：按显示名找、按类型转值

export interface FieldProblem {
  error: string;
}

/** 草稿里能改的字段：存盘的字段（编号不能改）。 */
export function editableFields(entity: EntityDef): FieldDef[] {
  return entity.storedFields.filter((f) => f.type !== 'id');
}

/** 按显示名（「达成标准」）或字段键（criteria）找能改的字段；找不到给一句带全部可选名字的说明。 */
export function findField(entity: EntityDef, name: string): FieldDef | FieldProblem {
  const n = name.trim();
  const all = entity.fields;
  const f = all.find((x) => x.label === n) ?? all.find((x) => x.key === n) ?? all.find((x) => x.excel === n);
  const names = editableFields(entity).map((x) => x.label).join('、');
  if (!f) return { error: `${entity.label}没有「${n}」这个字段。能改的有：${names}` };
  if (f.type === 'id') return { error: `编号不能改。要换编号，请把它并进另一个${entity.label}（merge），或删掉再新加。` };
  if (f.storage === 'derived') return { error: `「${f.label}」是由别的字段算出来的，不能直接改。能改的有：${names}` };
  if (f.storage === 'projected') return { error: `「${f.label}」存在终局里：请改终局的「终点节点」。` };
  return f;
}

/**
 * 把调用方给的值转成这个字段要的样子：整数、词表里的值、列表（可以给数组，也可以给用「、」或逗号分开的字符串）。
 * null 或空字符串表示清空（必填的字段不能清空）。不对就给一句说明。
 */
export function coerceFieldValue(field: FieldDef, raw: unknown, schema: Schema): { value: unknown } | FieldProblem {
  const name = `「${field.label}」`;
  if (raw === null || raw === undefined || raw === '' || (Array.isArray(raw) && raw.length === 0)) {
    if (field.required) return { error: `${name}是必填的，不能清空` };
    return { value: null };
  }
  if (LIST_TYPES.has(field.type)) {
    const items = (Array.isArray(raw) ? raw : String(raw).split(/[、,，]/)).map((x) => String(x).trim()).filter(Boolean);
    if (field.maxItems !== undefined && items.length > field.maxItems) return { error: `${name}最多 ${field.maxItems} 项，给了 ${items.length} 项` };
    if (new Set(items).size !== items.length) return { error: `${name}里有重复的项` };
    return { value: items };
  }
  if (Array.isArray(raw)) return { error: `${name}只能填一个值，不是列表` };
  if (field.type === 'integer') {
    const n = typeof raw === 'number' ? raw : Number(String(raw).trim());
    if (!Number.isInteger(n)) return { error: `${name}要填整数，给的是 ${String(raw)}` };
    return { value: n };
  }
  const s = String(raw).trim();
  if (field.type === 'enum' && field.vocab) {
    const v = schema.vocab[field.vocab];
    if (v && !v.set.has(s)) {
      const alias = v.aliases.get(s);
      if (alias) return { value: alias };
      return { error: `${name}只能是这几个之一：${v.values.join('、')}（给的是「${s}」）` };
    }
  }
  return { value: s };
}

// ---------------------------------------------------------------- 撤销一个版本：反向的操作

/**
 * 由某个版本的 diff（改前 → 改后）生成把它撤回去的操作：那次新加的删掉，删掉的按原编号放回，改过的字段改回去。
 * 墓碑记录只追加：那次记下的墓碑留着；撤销时删掉的记录另记新的墓碑。
 */
export function reverseOps(diff: GraphDiff, reason: string): DraftOp[] {
  const out: DraftOp[] = [];
  const set = (kind: DraftKind, id: string, changes: FieldChange[]): SetOp => ({
    op: 'set',
    kind,
    id,
    fields: Object.fromEntries(changes.map((c) => [c.field, { before: normEmpty(c.after), after: normEmpty(c.before) }])),
  });
  for (const r of diff.nodes.removed) out.push({ op: 'restore', kind: 'node', id: getId(r), record: r });
  for (const r of diff.endings.removed) out.push({ op: 'restore', kind: 'ending', id: getId(r), record: r });
  for (const r of diff.edges.removed) out.push({ op: 'restore', kind: 'edge', id: getId(r), record: r });
  for (const m of diff.nodes.modified) out.push(set('node', m.id, m.changes));
  for (const m of diff.edges.modified) out.push(set('edge', m.id, m.changes));
  for (const m of diff.endings.modified) out.push(set('ending', m.id, m.changes));
  for (const r of diff.edges.added) out.push({ op: 'delete', kind: 'edge', id: getId(r), reason });
  for (const r of diff.endings.added) out.push({ op: 'delete', kind: 'ending', id: getId(r), reason });
  for (const r of diff.nodes.added) out.push({ op: 'delete', kind: 'node', id: getId(r), reason });
  return out;
}

// ---------------------------------------------------------------- 存进数据库的样子 ↔ 操作

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** 从数据库读回的 ops 检查一遍格式；不对就报出第几步哪里不对。 */
export function parseOps(raw: unknown): DraftOp[] {
  if (!Array.isArray(raw)) throw new Error('草稿的 ops 不是数组');
  return raw.map((o, i) => {
    const where = `草稿第 ${i + 1} 步`;
    if (!isObj(o)) throw new Error(`${where}不是对象`);
    const kind = o.kind as DraftKind;
    if (!DRAFT_KINDS.includes(kind)) throw new Error(`${where}的 kind 不认识`);
    const id = typeof o.id === 'string' ? o.id : '';
    if (!id) throw new Error(`${where}缺编号`);
    switch (o.op) {
      case 'set':
        if (!isObj(o.fields)) throw new Error(`${where}缺 fields`);
        return { op: 'set', kind, id, fields: Object.fromEntries(Object.entries(o.fields).map(([k, v]) => [k, { before: isObj(v) ? normEmpty(v.before) : null, after: isObj(v) ? normEmpty(v.after) : null }])) };
      case 'add':
        if (kind === 'ending' || !isObj(o.record) || !isTempId(id)) throw new Error(`${where}（新加）格式不对`);
        return { op: 'add', kind, id, record: o.record };
      case 'delete':
        return { op: 'delete', kind, id, reason: String(o.reason ?? '') };
      case 'merge':
        if (kind !== 'node' || typeof o.into !== 'string') throw new Error(`${where}（合并）格式不对`);
        return { op: 'merge', kind, id, into: o.into, reason: String(o.reason ?? '') };
      case 'restore':
        if (!isObj(o.record)) throw new Error(`${where}（放回）缺记录`);
        return { op: 'restore', kind, id, record: o.record };
      default:
        throw new Error(`${where}的 op 不认识`);
    }
  });
}

// ---------------------------------------------------------------- 提交说明

/** 英文的提交说明第一行，例如 Update graph: 3 nodes changed, 1 added, 2 edges removed。 */
export function commitTitle(diff: GraphDiff): string {
  const parts: string[] = [];
  const entity = (noun: string, x: { added: unknown[]; removed: unknown[]; modified: unknown[] }) => {
    const bits = (
      [
        [x.modified.length, 'changed'],
        [x.added.length, 'added'],
        [x.removed.length, 'removed'],
      ] as const
    ).filter(([n]) => n > 0);
    bits.forEach(([n, verb], i) => parts.push(i === 0 ? `${n} ${noun}${n === 1 ? '' : 's'} ${verb}` : `${n} ${verb}`));
  };
  entity('node', diff.nodes);
  entity('edge', diff.edges);
  entity('ending', diff.endings);
  return parts.length ? `Update graph: ${parts.join(', ')}` : 'Update graph';
}

/** 一份草稿放到 base 上以后，和 base 比的 diff（审阅、提交说明用）。 */
export function draftDiff(base: Dataset, applied: Dataset, schema: Schema): GraphDiff {
  return diffGraphs(base, applied, schema);
}
