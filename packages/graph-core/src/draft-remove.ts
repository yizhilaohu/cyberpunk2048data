/**
 * 从草稿里拿掉一处改动（审核台卡片上的按钮、给管理员助手的 draft_remove_change 共用）：
 * 去掉草稿里直接改这条记录的全部步骤，剩下的重放一遍。撤最后一步只能从后往前撤，先加后删还会白留一条墓碑，这里都不会。
 *
 * - 拿掉新加的节点：连着它的新线一起拿掉。
 * - 别的步骤依赖它（把线改接到它上面、把别的节点并进它、它们之间改过同一个字段……）：说明是哪几步，不硬删。
 * - 这一处不是哪一步直接改的，是删节点、合并节点连带的：说明是哪一步，要拿掉就拿掉那一步。
 *
 * 剩下的步骤里写着暂定编号（N51）的一律换回临时编号（+N1）：拿掉一条新记录以后，后面新记录的暂定编号会往前挪。
 */
import { applyDraft, type DraftKind, type DraftOp } from './draft.ts';
import { getId, getStr, type Dataset, type Rec } from './model.ts';
import type { Schema } from './schema.ts';

export interface RemoveTarget {
  kind: DraftKind;
  /** 编号：现有记录的编号，新加记录的临时编号（+N1）或这次重放的暂定编号。 */
  id: string;
}

export interface RemoveStep {
  /** 第几步（从 0 数，按拿掉以前的草稿）。 */
  index: number;
  message: string;
}

export type RemoveResult =
  | { ok: true; ops: DraftOp[]; removed: number[] }
  /** none 草稿里没有改它；cascade 是别的步骤连带的；depends 有别的步骤依赖它。 */
  | { ok: false; why: 'none' | 'cascade' | 'depends'; message: string; steps: RemoveStep[] };

const LABEL: Record<DraftKind, string> = { node: '节点', edge: '连线', ending: '终局' };

/**
 * targets 的第一条是主记录，草稿里必须有直接改它的步骤；其余的（同一张卡里的，例如替旧线的新线）有就一起拿掉，没有就算了。
 */
export function removeFromDraft(base: Dataset, ops: readonly DraftOp[], targets: readonly RemoveTarget[], schema: Schema): RemoveResult {
  const applied = applyDraft(base, ops, schema);
  const tempOf = new Map(Object.entries(applied.ids).map(([t, id]) => [id, t]));
  const norm = (id: string) => tempOf.get(id) ?? id;
  const normValue = (v: unknown): unknown => (typeof v === 'string' ? norm(v) : Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? norm(x) : x)) : v);
  const normRecord = (r: Rec): Rec => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, normValue(v)]));
  const canon = (op: DraftOp): DraftOp => {
    switch (op.op) {
      case 'set':
        return { ...op, id: norm(op.id), fields: Object.fromEntries(Object.entries(op.fields).map(([k, e]) => [k, { before: normValue(e.before), after: normValue(e.after) }])) };
      case 'add':
        return { ...op, record: { ...normRecord(op.record), id: op.id } };
      case 'restore':
        return { ...op, id: norm(op.id), record: normRecord(op.record) };
      case 'merge':
        return { ...op, id: norm(op.id), into: norm(op.into) };
      case 'delete':
        return { ...op, id: norm(op.id) };
    }
  };
  const all = ops.map(canon);
  const key = (kind: DraftKind, id: string) => `${kind}:${id}`;
  const want = new Set(targets.map((t) => key(t.kind, norm(t.id))));
  const first = targets[0];
  if (!first) return { ok: false, why: 'none', message: '没说要拿掉哪一处。', steps: [] };
  const firstId = norm(first.id);

  if (!all.some((op) => op.kind === first.kind && op.id === firstId)) {
    const steps = cascadeOf(base, all, first.kind, firstId);
    return steps.length
      ? { ok: false, why: 'cascade', message: `${LABEL[first.kind]} ${first.id} 的改动是别的步骤连带的，单独拿不掉：要拿掉，就拿掉下面这一步。`, steps }
      : { ok: false, why: 'none', message: `草稿里没有直接改${LABEL[first.kind]} ${first.id} 的步骤（可能已经拿掉了）。`, steps: [] };
  }

  // 新加的节点：连着它的新线一起。看线最后连着谁；已经在草稿里删掉的线，看它加的时候连着谁。
  const lastEnds = new Map(applied.ds.edges.map((e) => [norm(getId(e)), [norm(getStr(e, 'from') ?? ''), norm(getStr(e, 'to') ?? '')]]));
  const newNodes = new Set(all.filter((op) => op.op === 'add' && op.kind === 'node' && want.has(key('node', op.id))).map((op) => op.id));
  for (const op of all) {
    if (op.op !== 'add' || op.kind !== 'edge') continue;
    const ends = lastEnds.get(op.id) ?? [String(op.record.from ?? ''), String(op.record.to ?? '')];
    if (ends.some((x) => newNodes.has(x))) want.add(key('edge', op.id));
  }

  const removed: number[] = [];
  const rest: { op: DraftOp; index: number }[] = [];
  all.forEach((op, index) => (want.has(key(op.kind, op.id)) ? removed.push(index) : rest.push({ op, index })));

  // 剩下的步骤有没有指着拿掉以后就不在了的记录（新加的、放回来的）。
  const gone = new Set(removed.map((i) => all[i]!).filter((op) => op.op === 'add' || op.op === 'restore').map((op) => op.id));
  const steps = new Map<number, string>();
  for (const { op, index } of rest) {
    const hit = refsOf(op).find((x) => gone.has(x));
    if (hit) steps.set(index, `指着 ${hit}`);
  }
  // 重放：原来没有冲突、拿掉以后才冲突的步骤，也是依赖它的。
  const old = new Set(applied.conflicts.map((c) => c.index));
  if (!steps.size) {
    for (const c of applyDraft(base, rest.map((x) => x.op), schema).conflicts) {
      const index = rest[c.index]!.index;
      if (!old.has(index) && !steps.has(index)) steps.set(index, c.message);
    }
  }
  if (steps.size) {
    return { ok: false, why: 'depends', message: `拿不掉：还有 ${steps.size} 步依赖它。先拿掉或改掉下面这些步骤。`, steps: [...steps].sort((a, b) => a[0] - b[0]).map(([index, message]) => ({ index, message })) };
  }
  return { ok: true, ops: rest.map((x) => x.op), removed };
}

/** 一步里指着的别的记录（自己的编号不算）。 */
function refsOf(op: DraftOp): string[] {
  const out: string[] = [];
  const take = (v: unknown) => {
    if (typeof v === 'string') out.push(v);
    else if (Array.isArray(v)) for (const x of v) if (typeof x === 'string') out.push(x);
  };
  if (op.op === 'set') for (const e of Object.values(op.fields)) take(e.after);
  else if (op.op === 'add' || op.op === 'restore') for (const [k, v] of Object.entries(op.record)) k !== 'id' && take(v);
  else if (op.op === 'merge') out.push(op.into);
  return out;
}

/** 这条记录是被哪几步删节点、合并节点连带改到的。 */
function cascadeOf(base: Dataset, ops: readonly DraftOp[], kind: DraftKind, id: string): RemoveStep[] {
  const list = kind === 'node' ? base.nodes : kind === 'edge' ? base.edges : base.endings;
  const rec = list.find((r) => getId(r) === id);
  if (!rec) return [];
  const refs = new Set<string>();
  for (const [k, v] of Object.entries(rec)) {
    if (k === 'id' || (kind === 'edge' && k !== 'from' && k !== 'to') || (kind === 'ending' && k !== 'nodes')) continue;
    if (typeof v === 'string') refs.add(v);
    else if (Array.isArray(v)) for (const x of v) if (typeof x === 'string') refs.add(x);
  }
  const out: RemoveStep[] = [];
  ops.forEach((op, index) => {
    // 删节点只动连着它的线和终局；合并还会换掉别的节点里写着它的编号（所属门槛）。
    if (op.kind === 'node' && ((op.op === 'delete' && kind !== 'node') || op.op === 'merge') && refs.has(op.id)) out.push({ index, message: op.op === 'delete' ? `删节点 ${op.id} 时连带的` : `把节点 ${op.id} 并进 ${op.into} 时连带的` });
  });
  return out;
}
