/**
 * 「浏览全图」的四种看法和顶栏三个标签。
 *
 * 四种看法沿用原来的地址（#/endings、#/browse、#/years、#/map），所以旧链接照常能用，切换也记在地址里；
 * #/explore 跳到上次看的那一种（记在本机）。标签和它管哪些页面写成数据，以后调整分组只改这里。
 */
import type { IconName } from '../components/Icon.tsx';

export type ExploreView = 'endings' | 'browse' | 'years' | 'map';

export const EXPLORE_VIEWS: readonly { view: ExploreView; label: string; icon: IconName; owns: readonly string[] }[] = [
  { view: 'endings', label: '终局', icon: 'flag', owns: ['endings', 'ending'] },
  { view: 'browse', label: '分类', icon: 'layers', owns: ['browse', 'sector', 'discipline', 'direction', 'skill'] },
  { view: 'years', label: '年份', icon: 'calendar', owns: ['years', 'year'] },
  { view: 'map', label: '全景', icon: 'map', owns: ['map'] },
];

export const DEFAULT_VIEW: ExploreView = 'endings';
export const KEY_EXPLORE = 'qidian.explore.v1';

/** 地址的第一段属于哪种看法（子页面也算）。 */
export function viewOfPath(first: string): ExploreView | null {
  return EXPLORE_VIEWS.find((v) => v.owns.includes(first))?.view ?? null;
}

export function viewLabel(view: ExploreView): string {
  return EXPLORE_VIEWS.find((v) => v.view === view)!.label;
}

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function lastView(): ExploreView {
  const v = storage()?.getItem(KEY_EXPLORE);
  return EXPLORE_VIEWS.some((x) => x.view === v) ? (v as ExploreView) : DEFAULT_VIEW;
}

export function rememberView(view: ExploreView): void {
  try {
    storage()?.setItem(KEY_EXPLORE, view);
  } catch {
    /* 存不了就算了 */
  }
}

/** 顶栏的三个标签：按来的人想干什么分。owns 里是它高亮的页面。 */
export const NAV: readonly { path: string; label: string; icon: IconName; owns: readonly string[] }[] = [
  { path: 'mine', label: '我的方向', icon: 'target', owns: ['mine', 'select', 'cards'] },
  { path: 'explore', label: '浏览全图', icon: 'compass', owns: ['explore', ...EXPLORE_VIEWS.flatMap((v) => v.owns)] },
  { path: '', label: '概览', icon: 'home', owns: ['', 'start', 'hubs', 'missing', 'perspectives', 'perspective'] },
  // 接入页原来只在页脚，不好找：放进顶部导航（页脚的链接也留着）。
  { path: 'agent', label: '接入 AI 助手', icon: 'link', owns: ['agent'] },
];
