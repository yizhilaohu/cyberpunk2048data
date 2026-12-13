/**
 * 从逐张看跳去节点页时，地址带 deck=mine 或 deck=ending:<终局编号>；节点页顶上据此给一条「回到逐张看」。
 * 队列的进度本来就记在本机，回去时接着原来那张。
 */
import { href, useRoute } from '../router.ts';
import { Icon } from './Icon.tsx';

/** 跳走时带的参数。 */
export function deckParam(endingId?: string): string {
  return endingId ? `ending:${endingId}` : 'mine';
}

/** deck 参数 → 回到那一摞卡片的地址；认不出返回 null。 */
export function deckBackHref(deck: string | null): string | null {
  if (deck === 'mine') return href('cards', { by: 'mine' });
  const m = /^ending:(.+)$/.exec(deck ?? '');
  return m ? href('cards', { ending: m[1] }) : null;
}

export function DeckBackBar() {
  const { params } = useRoute();
  const back = deckBackHref(params.get('deck'));
  if (!back) return null;
  return (
    <div className="notice deck-back" role="status">
      <Icon name="cards" size={16} />
      <span>从「逐张看」跳过来的，队列的进度还在。</span>
      <a className="btn btn-sm" href={back}>
        <Icon name="arrow-left" size={14} />
        回到逐张看
      </a>
    </div>
  );
}
