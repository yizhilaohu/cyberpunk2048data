/**
 * 卡片队列（不依赖 React）：按「我的专业方向」或某个终局出一摞卡片，先门槛、按年份。
 */
import { traceBack } from './graph.ts';
import type { GraphModel } from './model.ts';
import { targetsOf } from './paths.ts';
import { THRESHOLD_TYPE } from './vocab.ts';

/** 先门槛，再其它节点；各自按年份、再按编号。同一个节点只出现一次。 */
export function queueOrder(m: GraphModel, nodes: Iterable<number>): number[] {
  const b = m.bundle.nodes;
  const y = (i: number) => b.year[i] ?? 9999;
  const rank = (i: number) => (b.type[i] === THRESHOLD_TYPE ? 0 : 1);
  return [...new Set(nodes)].sort((a, c) => rank(a) - rank(c) || y(a) - y(c) || a - c);
}

/** 按专业方向：「我的方向」里开着的档位算进来的节点（默认只有直接相关）。keep 就是那个判断。 */
export function deckForSelection(m: GraphModel, keep: (i: number) => boolean): number[] {
  const list: number[] = [];
  for (let i = 0; i < m.n; i++) if (keep(i)) list.push(i);
  return queueOrder(m, list);
}

/** 终局卡片的口径：终点节点（默认不含背景条件），加沿前提和促进线往回 1–2 步能到的节点（任何类型）。 */
export const ENDING_DECK_STEPS = 2;

export function deckForEnding(m: GraphModel, di: number): number[] {
  const targets = targetsOf(m, di);
  const dist = traceBack(m, targets, { through: () => true });
  const list = [...dist.entries()].filter(([, d]) => d <= ENDING_DECK_STEPS).map(([i]) => i);
  return queueOrder(m, list);
}

/** 卡片队列在本机记的进度：上次看到第几张。数据变了（卡片数变了）就从头开始。 */
export interface QueueProgress {
  size: number;
  at: number;
  /** 上次看到的节点编号；同一摞卡片里先按它找位置。 */
  id?: string;
}

export function resumeAt(deck: readonly number[], ids: readonly string[], saved: QueueProgress | null): number {
  if (!saved || deck.length === 0) return 0;
  if (saved.id) {
    const k = deck.findIndex((i) => ids[i] === saved.id);
    if (k >= 0) return k;
  }
  if (saved.size !== deck.length) return 0;
  return Math.max(0, Math.min(deck.length - 1, saved.at));
}
