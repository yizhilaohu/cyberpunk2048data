import { useState } from 'react';
import { PageHead } from '../components/Common.tsx';
import { Icon } from '../components/Icon.tsx';
import { KindExplainer, SelectionSummary, Selector } from '../components/Selector.tsx';
import { useToast } from '../components/Toast.tsx';
import { AnimatedNumber } from '../components/ui.tsx';
import { useSelection } from '../data/SelectionContext.tsx';
import { TIER_LABEL } from '../lib/relevance.ts';
import { tiersText } from '../components/Common.tsx';
import { EMPTY_SELECTION } from '../lib/selection.ts';
import { href, navigate, useRoute } from '../router.ts';

export function shareUrl(encoded: string): string {
  const base = typeof location === 'undefined' ? '' : `${location.origin}${location.pathname}`;
  return `${base}#/${encoded ? `?${encoded}` : ''}`;
}

/** 计数条上每档的一句人话（短，手机上也放得下；「我的方向」里有长一点的说法）。 */
export const TIER_HINT: Record<1 | 2 | 3, string> = {
  1: '方向或技能就是你选的',
  2: '经你选的技能推出来，可能不准',
  3: '前两类的来路和去路',
};

/** 底部固定的操作栏：实时显示三档节点数（数字变化有过渡），每档带一句解释；主按钮写明要去看多少个节点（按「我的方向」里开着的档位算）。 */
function SelectionBar({ first, onFinish, onCopy }: { first: boolean; onFinish(): void; onCopy(): void }) {
  const { relevance, has, tiers } = useSelection();
  const c = relevance.counts;
  const byTier: Record<1 | 2 | 3, number> = { 1: c.direct, 2: c.linked, 3: c.adjacent };
  const core = ([1, 2, 3] as const).reduce((a, k) => a + (tiers.has(k) ? byTier[k] : 0), 0);
  return (
    <div className="action-bar" role="region" aria-label="选择结果">
      <div className="action-bar-inner">
        <div className="tier-counts" aria-live="polite">
          {has ? (
            <>
              {([1, 2, 3] as const).map((k) => (
                <span key={k} className={`tier-count${tiers.has(k) ? ' is-on' : ''}`} title={TIER_LABEL[k]}>
                  <span className="tier-count-top">
                    <span className={`stat-swatch stat-swatch-${k === 1 ? 'solid' : k === 2 ? 'accent' : 'outline'}`} aria-hidden="true" />
                    {k === 1 ? '直接' : k === 2 ? '关联' : '上下游'} <AnimatedNumber value={byTier[k]} />
                  </span>
                  <span className="tier-count-hint">{TIER_HINT[k]}</span>
                </span>
              ))}
            </>
          ) : (
            <span className="muted">勾选后，这里实时显示与您相关的节点数。</span>
          )}
        </div>
        <div className="action-bar-buttons">
          {has ? (
            <button type="button" className="btn btn-ghost" onClick={onCopy} title="复制带这套选择的链接" aria-label="复制分享链接">
              <Icon name="link" size={16} />
              <span className="hide-narrow">复制分享链接</span>
            </button>
          ) : null}
          <button type="button" className="btn btn-primary" onClick={onFinish}>
            {has ? (
              <span>
                <span className="hide-narrow">去「我的方向」看</span>
                <span className="show-narrow">去看</span> <AnimatedNumber value={core} /> 个<span className="hide-narrow">{tiersText(tiers)}的</span>节点
              </span>
            ) : first ? (
              '先不选，看概览'
            ) : (
              '回到概览'
            )}
            <Icon name="arrow-right" size={16} />
          </button>
        </div>
      </div>
    </div>
  );
}

export function SelectPage() {
  const { params } = useRoute();
  const first = params.get('first') === '1';
  const { has, encoded, setSel, markOnboarded } = useSelection();
  const toast = useToast();
  const [manualShare, setManualShare] = useState(false);
  const url = shareUrl(encoded);

  const finish = () => {
    markOnboarded();
    navigate(href(has ? 'mine' : ''));
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast('已复制分享链接。同行打开它，就会带上同样的专业方向。');
      setManualShare(false);
    } catch {
      toast('浏览器不让复制，请在上方手动选中链接复制。', 'warn');
      setManualShare(true);
    }
  };

  return (
    <div className="page page-select">
      <PageHead
        crumbs={first ? undefined : [['我的方向', href('mine')], ['选方向', undefined]]}
        kicker={first ? '第一次来？先告诉我们您的专业' : undefined}
        title="选择您的专业方向"
        lead="可以多选。选好后到「我的方向」按方向看与您相关的节点，清单和搜索也能只看与您相关的。选择只存在这台设备的浏览器里，不需要登录。"
      >
        <KindExplainer />
      </PageHead>
      <Selector
        header={
          <div className="card summary-card">
            <SelectionSummary
              actions={
                has ? (
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => setSel(EMPTY_SELECTION)}>
                    全部清空
                  </button>
                ) : null
              }
            />
            {has && manualShare ? (
              <div className="share-box">
                <input className="input" readOnly value={url} aria-label="带选择的分享链接" onFocus={(e) => e.currentTarget.select()} autoFocus />
              </div>
            ) : null}
          </div>
        }
      />
      <SelectionBar first={first} onFinish={finish} onCopy={copy} />
    </div>
  );
}
