/**
 * 评论列表上写「草稿 #12 正在改」「PR #10 改到了」：哪些还待处理的意见已经有人在改，点进去到那张卡。
 * - 草稿：读一次进行中的草稿（接入点），它记下要回应的、和改动碰到的；
 * - PR：说明里写着「评论：<编号>」的；另外在这台电脑上打开过、之后没有新提交的 PR，按留下的摘要对（没打开过的要下载整份数据才算得出，这里不算）。
 * 用到才载入，读不到就不写，不打扰。
 */
import { parseChangeList, type ChangeList } from '@cyberpunk2048data/graph-core';
import type { AdminClient } from '../admin/client.ts';
import type { CommentRow, CommentsApi } from '../comments/types.ts';
import { targetIdsOf, touching } from '../lib/comment-loop.ts';
import { href } from '../router.ts';
import { linkComments } from './comments.ts';
import { directReader, endpointReader, fallbackReader, type PrReader } from './github.ts';
import { readSummaries } from './summary.ts';

export interface Progress {
  text: string;
  href: string;
}

export const progressReader = (endpoint: string, api: CommentsApi): PrReader => fallbackReader(endpoint ? endpointReader(endpoint, () => api.accessToken()) : null, directReader());

export async function commentProgress(rows: readonly CommentRow[], client: AdminClient | null, reader: PrReader | null): Promise<Map<string, Progress[]>> {
  const open = rows.filter((c) => !c.parentId && !c.deleted && c.status === '待处理');
  const out = new Map<string, Progress[]>();
  const add = (id: string, p: Progress) => out.set(id, [...(out.get(id) ?? []), p]);
  if (!open.length) return out;
  const [draft, pulls] = await Promise.all([client ? client.review().catch(() => null) : null, reader ? reader.pulls().catch(() => []) : []]);
  if (draft?.draft) {
    const d = draft.draft;
    let list: ChangeList | null = null;
    try {
      list = draft.changes ? parseChangeList(draft.changes) : null;
    } catch {
      list = null;
    }
    const linked = new Set(d.responds_to);
    const cards = list ? linkComments(list, open).cardsOf : new Map<string, string[]>();
    for (const c of open) {
      const card = cards.get(c.id)?.[0];
      if (!linked.has(c.id) && !card) continue;
      add(c.id, { text: linked.has(c.id) ? `草稿 #${d.id} 正在改` : `草稿 #${d.id} 改到了它说的对象`, href: href('admin', { tab: 'draft', ...(card ? { card } : {}) }) });
    }
  }
  const summaries = readSummaries();
  for (const p of pulls) {
    const s = summaries[`${p.number}:single`];
    const changed = s && s.head === p.head.sha ? (s.changed ?? []) : [];
    const named = new Set(p.comments ?? []);
    for (const c of open) {
      const ids = new Set(targetIdsOf(c));
      const hits = touching(ids, changed);
      const card = (hits.find((r) => ids.has(r.id)) ?? hits[0])?.card;
      if (!named.has(c.id) && !card) continue;
      add(c.id, { text: `PR #${p.number} 改到了`, href: href(`review/pr/${p.number}`, card ? { b: 'all', card } : undefined) });
    }
  }
  return out;
}
