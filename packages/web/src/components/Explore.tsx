/**
 * 「浏览全图」页头：标题下面一排分段链接切换四种看法（终局、分类、年份、全景）。
 * 用链接而不是按钮：切换就是换地址，能后退、能复制、能在新标签页打开。
 */
import type { ReactNode } from 'react';
import { EXPLORE_VIEWS, viewLabel, type ExploreView } from '../lib/explore.ts';
import { href } from '../router.ts';
import { Icon } from './Icon.tsx';

export function ExploreHead({ view, lead, actions, children }: { view: ExploreView; lead?: ReactNode; actions?: ReactNode; children?: ReactNode }) {
  return (
    <header className="page-head explore-head">
      <div className="page-title-row">
        <h1>
          <span className="page-icon" aria-hidden="true">
            <Icon name="compass" size={20} />
          </span>
          浏览全图
          <span className="visually-hidden">：按{viewLabel(view)}</span>
        </h1>
        {actions ? <div className="page-actions">{actions}</div> : null}
      </div>
      <nav className="seg seg-md explore-seg" aria-label="浏览全图的四种看法">
        {EXPLORE_VIEWS.map((v) => (
          <a key={v.view} href={href(v.view)} aria-current={v.view === view ? 'page' : undefined}>
            <Icon name={v.icon} size={15} />
            {v.label}
          </a>
        ))}
      </nav>
      {lead ? <p className="lead">{lead}</p> : null}
      {children}
    </header>
  );
}

/** 子页面面包屑的开头：浏览全图 › 那种看法。 */
export function exploreCrumbs(view: ExploreView): [string, string][] {
  return [
    ['浏览全图', href('explore')],
    [viewLabel(view), href(view)],
  ];
}
