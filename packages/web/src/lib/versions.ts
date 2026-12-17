/**
 * 版本（更新记录、版本差异、节点的版本线）用到的纯函数，不依赖 React：
 * 一个版本的 diff 文件 → 按记录列的改前改后；几个相邻版本的 diff 合成一份（「比较两个版本」）。
 */
import type { ChangeState, EntityDiffJson, FieldChangeJson, ReviewField, VersionDiffFile, VersionEntry } from './graph-edit.ts';

type Rec = Record<string, unknown>;
export type VersionKind = 'nodes' | 'edges' | 'endings';

export interface VersionRecord {
  kind: VersionKind;
  id: string;
  name: string;
  state: Exclude<ChangeState, 'merged'>;
  fields: ReviewField[];
  /** 连线的起点、终点。 */
  from?: string;
  to?: string;
  /** 删掉的节点是并进了别的节点（这个版本追加的墓碑里写着「合并」）。 */
  mergedInto?: string;
}

const empty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
const same = (a: unknown, b: unknown) => (empty(a) && empty(b)) || JSON.stringify(a) === JSON.stringify(b);
const SKIP = new Set(['id', 'extra']);

/** 整条记录 → 字段列表（新加的放在「改后」，删掉的放在「改前」）。字段的中文名由调用方给（没有就用键）。 */
function recordFields(r: Rec, side: 'before' | 'after', labels: Record<string, string>): ReviewField[] {
  return Object.entries(r)
    .filter(([k, v]) => !SKIP.has(k) && !empty(v))
    .map(([k, v]) => ({ key: k, label: labels[k] ?? k, before: side === 'before' ? v : null, after: side === 'after' ? v : null }));
}

const changeField = (c: FieldChangeJson): ReviewField => ({ key: c.field, label: c.label, before: c.before ?? null, after: c.after ?? null });

function nameOf(kind: VersionKind, id: string, r: Rec | undefined, names: Record<string, string>): string {
  if (kind === 'edges' && r) return `${String(r.from ?? '')} ${String(r.relation ?? '')} ${String(r.to ?? '')}`;
  return (typeof r?.name === 'string' && r.name) || names[id] || id;
}

/** 一个版本的 diff → 按记录列（每类按编号排）。 */
export function versionRecords(f: VersionDiffFile, labels: Partial<Record<VersionKind, Record<string, string>>> = {}): VersionRecord[] {
  const out: VersionRecord[] = [];
  for (const kind of ['nodes', 'edges', 'endings'] as const) {
    const x: EntityDiffJson = f[kind];
    const l = labels[kind] ?? {};
    const ends = (id: string, r: Rec | undefined) => {
      if (kind !== 'edges') return {};
      const e = f.ends?.[id];
      if (e) return { from: e[0], to: e[2] };
      return r ? { from: String(r.from ?? ''), to: String(r.to ?? '') } : {};
    };
    const edgeName = (id: string, r: Rec | undefined) => {
      const e = f.ends?.[id];
      return kind === 'edges' && e ? `${e[0]} ${e[1]} ${e[2]}` : nameOf(kind, id, r, f.names);
    };
    const tombKind = kind === 'nodes' ? '节点' : kind === 'edges' ? '连线' : '';
    const merged = new Map(f.tombstones.added.filter((t) => t.kind === tombKind && t.action === '合并' && t.merged_into).map((t) => [String(t.id), String(t.merged_into)]));
    for (const r of x.added) out.push({ kind, id: String(r.id), name: edgeName(String(r.id), r), state: 'added', fields: recordFields(r, 'after', l), ...ends(String(r.id), r) });
    for (const r of x.removed) {
      const id = String(r.id);
      out.push({ kind, id, name: edgeName(id, r), state: 'removed', fields: recordFields(r, 'before', l), ...ends(id, r), ...(merged.has(id) ? { mergedInto: merged.get(id)! } : {}) });
    }
    for (const m of x.modified) out.push({ kind, id: m.id, name: edgeName(m.id, undefined), state: 'modified', fields: m.changes.map(changeField), ...ends(m.id, undefined) });
  }
  return out;
}

/**
 * 几个相邻版本（旧的在前）合成一份：同一条记录取最早的改前、最晚的改后。
 * 先加后删的算没有；先删后加的算修改（逐字段比）；改回原样的字段不列。
 */
export function composeRecords(files: readonly VersionDiffFile[], labels: Partial<Record<VersionKind, Record<string, string>>> = {}): VersionRecord[] {
  const acc = new Map<string, VersionRecord>();
  for (const f of files) {
    for (const r of versionRecords(f, labels)) {
      const k = `${r.kind}:${r.id}`;
      const prev = acc.get(k);
      if (!prev) {
        acc.set(k, { ...r, fields: r.fields.map((x) => ({ ...x })) });
        continue;
      }
      if (prev.state === 'added' && r.state === 'removed') {
        acc.delete(k);
        continue;
      }
      if (prev.state === 'removed' && r.state === 'added') {
        const keys = [...new Set([...prev.fields.map((x) => x.key), ...r.fields.map((x) => x.key)])];
        const b = new Map(prev.fields.map((x) => [x.key, x]));
        const a = new Map(r.fields.map((x) => [x.key, x]));
        const fields = keys.map((key) => ({ key, label: (a.get(key) ?? b.get(key))!.label, before: b.get(key)?.before ?? null, after: a.get(key)?.after ?? null })).filter((x) => !same(x.before, x.after));
        if (fields.length) acc.set(k, { ...r, state: 'modified', fields });
        else acc.delete(k);
        continue;
      }
      // 修改叠在新加、修改上；删除盖过修改（改前取最早的）。
      const byKey = new Map(prev.fields.map((x) => [x.key, x]));
      if (r.state === 'removed') {
        const fields = r.fields.map((x) => ({ ...x, before: byKey.has(x.key) ? byKey.get(x.key)!.before : x.before }));
        acc.set(k, { ...r, fields });
        continue;
      }
      for (const x of r.fields) {
        const old = byKey.get(x.key);
        if (old) old.after = x.after;
        else byKey.set(x.key, { ...x, before: prev.state === 'added' ? null : x.before });
      }
      const fields = [...byKey.values()].filter((x) => prev.state === 'added' || !same(x.before, x.after));
      if (prev.state !== 'added' && !fields.length) acc.delete(k);
      else acc.set(k, { ...prev, name: r.name || prev.name, fields });
    }
  }
  const order: Record<VersionKind, number> = { nodes: 0, edges: 1, endings: 2 };
  const num = (id: string) => Number(/(\d+)/.exec(id)?.[1] ?? 0);
  return [...acc.values()].sort((a, b) => order[a.kind] - order[b.kind] || num(a.id) - num(b.id) || (a.id < b.id ? -1 : 1));
}

/** 「比较两个版本」：from（不含）之后、到 to（含）为止的版本，旧的在前。from 为空就只有 to 自己。 */
export function versionsBetween(list: readonly VersionEntry[], from: string, to: string): VersionEntry[] {
  const i = list.findIndex((v) => v.commit === to);
  if (i < 0) return [];
  const j = from ? list.findIndex((v) => v.commit === from) : i + 1;
  if (j <= i) return [];
  return list
    .slice(i, j)
    .filter((v) => !v.initial)
    .reverse();
}

/** 一个节点的版本线：动过它的版本（新的在前）。 */
export function nodeVersions(list: readonly VersionEntry[], id: string): VersionEntry[] {
  return list.filter((v) => v.nodes.includes(id));
}

/** 版本的计数写成一句话。 */
export function countsText(c: VersionEntry['counts']): string {
  const part = (name: string, x: { added: number; removed: number; modified: number }) => {
    const bits = [x.added ? `新加 ${x.added}` : '', x.removed ? `删除 ${x.removed}` : '', x.modified ? `修改 ${x.modified}` : ''].filter(Boolean);
    return bits.length ? `${name}${bits.join('、')}` : '';
  };
  return [part('节点', c.nodes), part('连线', c.edges), part('终局', c.endings)].filter(Boolean).join('；') || '没有图的改动';
}
