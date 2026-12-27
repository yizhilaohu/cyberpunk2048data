/**
 * 清单和评论对上（不依赖 React）：每张卡碰到哪几条评论、哪些关联了的评论没有一处改动碰到。
 * 「碰到」用 focusFor 的口径（lib/comment-loop.ts 的 touching）：动过的记录就是评论的对象，或者连线的一头、并进去的节点是评论的对象。
 */
import type { Card, ChangeList, Hint } from '@cyberpunk2048data/graph-core';
import type { CommentRow } from '../comments/types.ts';
import { targetIdsOf, touching, type ChangedRecord } from '../lib/comment-loop.ts';

export interface CardChange extends ChangedRecord {
  /** 在哪张卡里。 */
  card: string;
}

/** 清单里动过的记录（换了一头的线，原来那头也算；引用算在它挂着的节点上）。 */
export function changesOf(list: ChangeList): CardChange[] {
  const out: CardChange[] = [];
  for (const c of list.cards) {
    for (const r of c.records) {
      if (r.kind === 'node') out.push({ card: c.key, kind: 'node', id: r.id, ...(c.mergedInto && r.id === c.anchor ? { mergedInto: c.mergedInto } : {}) });
      else if (r.kind === 'ending') out.push({ card: c.key, kind: 'ending', id: r.id });
      else if (r.kind === 'edge') {
        const e = list.edges[r.id];
        out.push({ card: c.key, kind: 'edge', id: r.id, ...(e ? { from: e.from, to: e.to } : {}) });
        if (e && (e.from0 !== undefined || e.to0 !== undefined)) out.push({ card: c.key, kind: 'edge', id: r.id, from: e.from0 ?? e.from, to: e.to0 ?? e.to });
      } else if (r.kind === 'citation') {
        const target = list.citations[r.id]?.target;
        if (target) out.push({ card: c.key, kind: 'node', id: target });
      }
    }
  }
  return out;
}

export interface CommentLinks {
  /** 卡片 → 碰到它的评论（直接说这张卡里的记录的在前，再按还没处理、时间排）。 */
  byCard: ReadonlyMap<string, CommentRow[]>;
  /** 评论 → 它碰到的卡片（直接的在前）。 */
  cardsOf: ReadonlyMap<string, string[]>;
  /** 来源关联的评论（草稿记下要回应的、PR 或提交说明里写着的）。 */
  linked: ReadonlySet<string>;
  /** 关联了、却没有一处改动碰到的评论。 */
  missed: CommentRow[];
  /** 关联了、但读不到的评论编号（删掉了，或编号不对）。 */
  unknown: string[];
}

const isOpen = (c: CommentRow) => c.status === '待处理';

export function linkComments(list: ChangeList, rows: readonly CommentRow[], linkedIds: readonly string[] = []): CommentLinks {
  const changes = changesOf(list);
  // 按编号先分好，评论多、清单大的时候不用每条评论都扫一遍。
  const near = new Map<string, Set<number>>();
  const add = (id: string | undefined, i: number) => {
    if (!id) return;
    const s = near.get(id);
    if (s) s.add(i);
    else near.set(id, new Set([i]));
  };
  changes.forEach((r, i) => [r.id, r.from, r.to, r.mergedInto].forEach((id) => add(id, i)));
  const linked = new Set(linkedIds);
  const top = rows.filter((c) => !c.parentId && !c.deleted);
  const byCard = new Map<string, CommentRow[]>();
  const cardsOf = new Map<string, string[]>();
  const direct = new Set<string>();
  for (const c of top) {
    const target = new Set(targetIdsOf(c));
    const idx = new Set([...target].flatMap((id) => [...(near.get(id) ?? [])]));
    const hits = touching(target, [...idx].sort((a, b) => a - b).map((i) => changes[i]!));
    const own = hits.filter((r) => target.has(r.id));
    for (const r of own) direct.add(`${r.card}|${c.id}`);
    const keys = [...new Set([...own, ...hits].map((r) => r.card))];
    if (!keys.length) continue;
    cardsOf.set(c.id, keys);
    for (const k of keys) byCard.set(k, [...(byCard.get(k) ?? []), c]);
  }
  const rank = (k: string, c: CommentRow) => (linked.has(c.id) ? 0 : 4) + (direct.has(`${k}|${c.id}`) ? 0 : 2) + (isOpen(c) ? 0 : 1);
  for (const [k, xs] of byCard) xs.sort((a, b) => rank(k, a) - rank(k, b) || (a.createdAt < b.createdAt ? 1 : -1));
  const byId = new Map(top.map((c) => [c.id, c]));
  return {
    byCard,
    cardsOf,
    linked,
    missed: [...linked].map((id) => byId.get(id)).filter((c): c is CommentRow => !!c && !cardsOf.has(c.id)),
    unknown: [...linked].filter((id) => !byId.has(id)),
  };
}

/** 「记录上有评论」的提醒：评论的对象就是这张卡里动过的记录时才提示；要删掉、并掉的说得重一点。原来的清单不动，换一份带提示的。 */
export function withCommentHints(list: ChangeList, links: CommentLinks): ChangeList {
  if (!links.byCard.size) return list;
  let changed = false;
  const cards = list.cards.map((c) => {
    const rows = links.byCard.get(c.key);
    if (!rows) return c;
    const hints: Hint[] = [];
    const seen = new Set<string>();
    for (const r of c.records) {
      if ((r.kind !== 'node' && r.kind !== 'edge' && r.kind !== 'ending') || seen.has(r.id)) continue;
      seen.add(r.id);
      const mine = rows.filter((x) => targetIdsOf(x).includes(r.id));
      if (!mine.length) continue;
      const open = mine.filter(isOpen).length;
      const n = `${mine.length} 条评论，${open ? `${open} 条还没处理` : '都处理过了'}`;
      const gone = r.state === 'removed';
      const ref = r.id === c.anchor ? {} : { ref: r.id };
      hints.push(
        gone
          ? { by: 'rule', code: 'commented-gone', ...ref, text: `${r.id} 上有 ${n}。${c.mergedInto && r.id === c.anchor ? '并掉' : '删掉'}以后这些评论就没了对象，先看看它们说的是什么。` }
          : { by: 'rule', code: 'commented', ...ref, text: `${r.id} 上有 ${n}。` },
      );
    }
    if (!hints.length) return c;
    changed = true;
    return { ...c, hints: [...c.hints, ...hints] } satisfies Card;
  });
  return changed ? { ...list, cards } : list;
}

/** 从草稿里拿掉一张卡时要拿掉的记录：主记录在前，后面是替旧线的新线（连着新节点的新线接入点自己会带上）。不能拿的（文献、引用）是空的。 */
export function removeTargetsOf(c: Card): { kind: 'node' | 'edge' | 'ending'; id: string }[] {
  const first = c.records[0];
  if (!first) return [];
  if (first.kind === 'tombstone') {
    const kind = c.tombs?.[0]?.kind === '节点' ? 'node' : c.tombs?.[0]?.kind === '连线' ? 'edge' : null;
    return kind ? [{ kind, id: first.temp ?? first.id }] : [];
  }
  if (first.kind !== 'node' && first.kind !== 'edge' && first.kind !== 'ending') return [];
  const swapped = c.records.filter((r) => r.kind === 'edge' && r.state === 'added' && (c.replaced ?? []).includes(r.id));
  return [{ kind: first.kind, id: first.temp ?? first.id }, ...swapped.map((r) => ({ kind: 'edge' as const, id: r.temp ?? r.id }))];
}
