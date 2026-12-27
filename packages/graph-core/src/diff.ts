/**
 * 基础 diff：给定两个图状态，按编号、按字段给出新增、删除、修改。
 *
 * - 节点、连线、终局按编号对齐；只比较存盘的字段（派生栏不比，它们由别的字段决定），
 *   外加字段表不认识的键和 Excel 里不认识的栏（记作 "extra.栏名"）。
 * - 墓碑记录是日志、编号可重复，按整条记录比较：多出来的算新增，少了的算删除。
 * - 任一侧编号重复时，这个编号不比较，列在 duplicates 里（不静默取其一；规矩见 model.ts）。
 *
 * 这是往返测试的工具，也是版本、合并功能的基础，所以只依赖记录和字段表，不依赖文件。
 */
import { compareIds } from './ids.ts';
import { serializeRecord } from './jsonl.ts';
import { getExtra, getId, isEmptyValue, type GraphState, type Rec } from './model.ts';
import { EXTRA_KEY, type EntityDef, type Schema } from './schema.ts';

export interface FieldChange {
  /** 字段键；Excel 里不认识的栏写作 "extra.栏名"。 */
  field: string;
  /** 中文显示名。 */
  label: string;
  before?: unknown;
  after?: unknown;
}

export interface ModifiedRecord {
  id: string;
  changes: FieldChange[];
}

export interface EntityDiff {
  added: Rec[];
  removed: Rec[];
  modified: ModifiedRecord[];
  /** 编号重复、因而没有比较的编号：before 是改前一侧重复的，after 是改后一侧重复的。 */
  duplicates: { before: string[]; after: string[] };
}

export interface LogDiff {
  added: Rec[];
  removed: Rec[];
}

export interface GraphDiff {
  nodes: EntityDiff;
  edges: EntityDiff;
  endings: EntityDiff;
  tombstones: LogDiff;
}

function equal(a: unknown, b: unknown): boolean {
  if (isEmptyValue(a) && isEmptyValue(b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => x === b[i]);
  return a === b;
}

/** 两条同编号记录之间逐字段的变化，按字段表的先后。 */
export function diffRecord(entity: EntityDef, before: Rec, after: Rec): FieldChange[] {
  const changes: FieldChange[] = [];
  const push = (field: string, label: string, b: unknown, a: unknown) => {
    const c: FieldChange = { field, label };
    if (!isEmptyValue(b)) c.before = b;
    if (!isEmptyValue(a)) c.after = a;
    changes.push(c);
  };
  const known = new Set<string>([EXTRA_KEY]);
  for (const f of entity.fields) {
    known.add(f.key);
    if (f.storage !== 'stored') continue;
    if (!equal(before[f.key], after[f.key])) push(f.key, f.label, before[f.key], after[f.key]);
  }
  const unknown = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => !known.has(k)).sort();
  for (const k of unknown) if (!equal(before[k], after[k])) push(k, k, before[k], after[k]);
  const eb = getExtra(before) ?? {};
  const ea = getExtra(after) ?? {};
  const extraKeys = [...new Set([...Object.keys(eb), ...Object.keys(ea)])].sort();
  for (const k of extraKeys) if (!equal(eb[k], ea[k])) push(`${EXTRA_KEY}.${k}`, k, eb[k], ea[k]);
  return changes;
}

function byId(records: readonly Rec[]): { map: Map<string, Rec>; dups: Set<string> } {
  const map = new Map<string, Rec>();
  const dups = new Set<string>();
  for (const r of records) {
    const id = getId(r);
    if (map.has(id)) dups.add(id);
    else map.set(id, r);
  }
  return { map, dups };
}

export function diffEntity(entity: EntityDef, before: readonly Rec[], after: readonly Rec[]): EntityDiff {
  const { map: b, dups: db } = byId(before);
  const { map: a, dups: da } = byId(after);
  const added: Rec[] = [];
  const removed: Rec[] = [];
  const modified: ModifiedRecord[] = [];
  const skip = new Set([...db, ...da]);
  for (const id of [...new Set([...b.keys(), ...a.keys()])].sort(compareIds)) {
    if (skip.has(id)) continue;
    const rb = b.get(id);
    const ra = a.get(id);
    if (rb === undefined) added.push(ra!);
    else if (ra === undefined) removed.push(rb);
    // 草稿重放后没改的记录就是原来那个对象：不用逐字段比（几万条里只有几条不同）。
    else if (ra !== rb) {
      const changes = diffRecord(entity, rb, ra);
      if (changes.length > 0) modified.push({ id, changes });
    }
  }
  return { added, removed, modified, duplicates: { before: [...db].sort(compareIds), after: [...da].sort(compareIds) } };
}

/**
 * 日志型记录的 diff：按整条记录（规范写法）做多重集合的差。
 * 同样的记录出现多次时，两边各自从前往后配对，配不上的（靠后的那几条）算新增或删除。
 */
export function diffLog(entity: EntityDef, before: readonly Rec[], after: readonly Rec[]): LogDiff {
  const unmatched = (from: readonly Rec[], against: readonly Rec[]): Rec[] => {
    const budget = new Map<string, number>();
    for (const r of against) {
      const k = serializeRecord(entity, r);
      budget.set(k, (budget.get(k) ?? 0) + 1);
    }
    const out: Rec[] = [];
    for (const r of from) {
      const k = serializeRecord(entity, r);
      const b = budget.get(k) ?? 0;
      if (b > 0) budget.set(k, b - 1);
      else out.push(r);
    }
    return out;
  };
  return { added: unmatched(after, before), removed: unmatched(before, after) };
}

export function diffGraphs(before: GraphState, after: GraphState, schema: Schema): GraphDiff {
  const E = schema.entities;
  return {
    nodes: diffEntity(E.node, before.nodes, after.nodes),
    edges: diffEntity(E.edge, before.edges, after.edges),
    endings: diffEntity(E.ending, before.endings, after.endings),
    tombstones: diffLog(E.tombstone, before.tombstones, after.tombstones),
  };
}

/** 没有任何差异，且两侧都没有重复编号（有重复编号时没法断言“没有差异”）。 */
export function isEmptyDiff(d: GraphDiff): boolean {
  const e = (x: EntityDiff) => x.added.length + x.removed.length + x.modified.length + x.duplicates.before.length + x.duplicates.after.length === 0;
  return e(d.nodes) && e(d.edges) && e(d.endings) && d.tombstones.added.length + d.tombstones.removed.length === 0;
}

export interface EntityDiffSummary {
  added: number;
  removed: number;
  modified: number;
  /** 两侧重复、因而没有比较的编号个数。 */
  duplicates: number;
}

export interface DiffSummary {
  nodes: EntityDiffSummary;
  edges: EntityDiffSummary;
  endings: EntityDiffSummary;
  tombstones: { added: number; removed: number };
}

export function summarizeDiff(d: GraphDiff): DiffSummary {
  const s = (x: EntityDiff) => ({
    added: x.added.length,
    removed: x.removed.length,
    modified: x.modified.length,
    duplicates: new Set([...x.duplicates.before, ...x.duplicates.after]).size,
  });
  return { nodes: s(d.nodes), edges: s(d.edges), endings: s(d.endings), tombstones: { added: d.tombstones.added.length, removed: d.tombstones.removed.length } };
}

function show(v: unknown): string {
  if (v === undefined) return '（空）';
  if (Array.isArray(v)) return v.join('、');
  return String(v);
}

/** 中文文本版的 diff，给命令行和提交说明用。 */
export function renderDiff(d: GraphDiff, opts: { maxPerSection?: number } = {}): string {
  const max = opts.maxPerSection ?? 200;
  if (isEmptyDiff(d)) return '没有差异。';
  const out: string[] = [];
  const s = summarizeDiff(d);
  const line = (t: string, x: EntityDiffSummary) => `${t}：新增 ${x.added}，删除 ${x.removed}，修改 ${x.modified}${x.duplicates > 0 ? `，编号重复没有比较 ${x.duplicates}` : ''}`;
  out.push(line('节点', s.nodes), line('连线', s.edges), line('终局', s.endings), `墓碑记录：新增 ${s.tombstones.added}，删除 ${s.tombstones.removed}`);
  const section = (title: string, x: EntityDiff) => {
    if (x.duplicates.before.length + x.duplicates.after.length > 0) {
      out.push('', `## ${title}：编号重复，没有比较`);
      if (x.duplicates.before.length > 0) out.push(`甲侧重复：${x.duplicates.before.join('、')}`);
      if (x.duplicates.after.length > 0) out.push(`乙侧重复：${x.duplicates.after.join('、')}`);
      out.push('编号重复是校验错误，先改掉重复再比较这些编号。');
    }
    if (x.added.length + x.removed.length + x.modified.length === 0) return;
    out.push('', `## ${title}`);
    let n = 0;
    for (const r of x.added) if (n++ < max) out.push(`+ ${getId(r)} ${show(r.name)}`);
    for (const r of x.removed) if (n++ < max) out.push(`- ${getId(r)} ${show(r.name)}`);
    for (const m of x.modified) {
      if (n++ >= max) break;
      out.push(`~ ${m.id}`);
      for (const c of m.changes) out.push(`    ${c.label}：${show(c.before)} → ${show(c.after)}`);
    }
    if (n > max) out.push(`……共 ${x.added.length + x.removed.length + x.modified.length} 条，只列前 ${max} 条`);
  };
  section('节点', d.nodes);
  section('连线', d.edges);
  section('终局', d.endings);
  if (d.tombstones.added.length + d.tombstones.removed.length > 0) {
    out.push('', '## 墓碑记录');
    for (const r of d.tombstones.added.slice(0, max)) out.push(`+ ${show(r.kind)} ${getId(r)} ${show(r.action)}${r.merged_into ? ` → ${show(r.merged_into)}` : ''}`);
    for (const r of d.tombstones.removed.slice(0, max)) out.push(`- ${show(r.kind)} ${getId(r)} ${show(r.action)}${r.merged_into ? ` → ${show(r.merged_into)}` : ''}`);
  }
  return out.join('\n');
}
