/**
 * 阶梯推导（不依赖 React）。口径与数据格式第 11 节一致：
 * 「所属门槛」相同、有「阶梯序号」的节点是同一条阶梯的台阶；所属门槛是节点编号时，那个门槛节点是阶梯的终点；
 * 所属门槛是方向编号时是方向阶梯，没有终点节点。
 * 有所属门槛、没有阶梯序号的节点（多是事件）是挂在门槛下的，不算台阶。
 */
import type { Ladder } from './bundle.ts';

export interface LadderInput {
  id: readonly string[];
  threshold: readonly (string | null)[];
  step: readonly (number | null)[];
}

/**
 * 推出全部阶梯。台阶按阶梯序号排，序号相同再按节点序号排（不丢、不去重）。
 * 阶梯的先后：门槛节点的阶梯按门槛节点的序号排在前，方向阶梯按方向编号排在后。
 */
export function deriveLadders(input: LadderInput): Ladder[] {
  const indexOf = new Map<string, number>();
  input.id.forEach((id, i) => {
    if (!indexOf.has(id)) indexOf.set(id, i);
  });
  const byKey = new Map<string, number[]>();
  for (let i = 0; i < input.id.length; i++) {
    const t = input.threshold[i];
    const s = input.step[i];
    if (t === null || t === undefined || t === '' || s === null || s === undefined) continue;
    let list = byKey.get(t);
    if (!list) byKey.set(t, (list = []));
    list.push(i);
  }
  const ladders: Ladder[] = [];
  for (const [key, list] of byKey) {
    list.sort((a, b) => (input.step[a] as number) - (input.step[b] as number) || a - b);
    const th = indexOf.get(key);
    // 门槛节点自己也有阶梯序号时（数据不规范），不把它同时当台阶和终点。
    const steps = th === undefined ? list : list.filter((i) => i !== th);
    ladders.push({ key, threshold: th ?? -1, steps });
  }
  ladders.sort((a, b) => {
    const ah = a.threshold >= 0;
    const bh = b.threshold >= 0;
    if (ah !== bh) return ah ? -1 : 1;
    if (ah) return a.threshold - b.threshold;
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });
  return ladders;
}

export interface LadderPosition {
  /** 阶梯在列表里的位置。 */
  ladder: number;
  /** 在阶梯里的位置：台阶是 0 起的序号，门槛节点是 steps.length。 */
  pos: number;
}

/** 节点序号 → 它在哪条阶梯的哪一级。一个节点只会是一条阶梯的台阶，但可能同时是另一条阶梯的门槛；这里优先记门槛。 */
export function ladderPositions(ladders: readonly Ladder[], nodeCount: number): (LadderPosition | null)[] {
  const out: (LadderPosition | null)[] = new Array<LadderPosition | null>(nodeCount).fill(null);
  ladders.forEach((l, li) => {
    l.steps.forEach((n, pos) => {
      if (out[n] === null) out[n] = { ladder: li, pos };
    });
  });
  ladders.forEach((l, li) => {
    if (l.threshold >= 0) out[l.threshold] = { ladder: li, pos: l.steps.length };
  });
  return out;
}

/** 阶梯从头到尾的节点序号：台阶，再加门槛节点（有的话）。 */
export function ladderSequence(l: Ladder): number[] {
  return l.threshold >= 0 ? [...l.steps, l.threshold] : [...l.steps];
}

/** 所属门槛 → 挂在它下面、不是台阶的节点（有所属门槛、没有阶梯序号）。 */
export function attachedNodes(input: LadderInput): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (let i = 0; i < input.id.length; i++) {
    const t = input.threshold[i];
    if (t === null || t === undefined || t === '' || input.step[i] !== null) continue;
    let list = out.get(t);
    if (!list) out.set(t, (list = []));
    list.push(i);
  }
  return out;
}
