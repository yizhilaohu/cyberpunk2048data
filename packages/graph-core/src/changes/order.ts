/**
 * 一条线的年份先后：顺的、维持线、真的倒着，三种分开说。
 *
 * 持续型节点（注意栏以「持续型」开头）的年份是开始成立的年份，成立以后要一直保持。起点晚于它的促进线、抑制线，
 * 作用在它能不能保持上（促进是帮它保持，抑制是威胁或终结它），叫维持线，不算颠倒；前提线仍算，前提总要在终点成立以前。
 *
 * 口径照那摞 PR 的 graph-core/src/validate/context.ts（d412495 的 PERSISTENT_MARK、isPersistent、Ctx.isMaintenance）。
 * 那摞 PR 并入以后，这里的 PERSISTENT_MARK 和判断改用体检里的，不要留两份。
 */
import { EXCLUSION } from '../graph.ts';

export const PERSISTENT_MARK = '持续型';

/** 注意栏以「持续型」开头（「不标持续型」「现状本来就是这样；持续型」这类写法不算）。 */
export function isPersistentNote(note: string | undefined): boolean {
  return (note ?? '').trimStart().startsWith(PERSISTENT_MARK);
}

/** ok 顺的（同一年也算）；keeps 维持线；late 真的倒着；none 不比先后（互斥线，或有一头没有年份）。 */
export type EdgeOrder = 'ok' | 'keeps' | 'late' | 'none';

export function edgeOrder(relation: string, fromYear: number | undefined, toYear: number | undefined, toPersistent: boolean): EdgeOrder {
  if (relation === EXCLUSION || fromYear === undefined || toYear === undefined) return 'none';
  if (fromYear <= toYear) return 'ok';
  return toPersistent && (relation === '促进' || relation === '抑制') ? 'keeps' : 'late';
}
