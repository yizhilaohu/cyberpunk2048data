/**
 * 页面上用审核台就从这里拿：审核台的代码和样式单独成一块，打开用到它的页面时才载入，首页的代码不变大。
 */
import { lazy, Suspense } from 'react';
import { loadPiece } from '../lib/piece.ts';
import type { HostProps } from './Host.tsx';

const Host = lazy(() => loadPiece(() => import('./Host.tsx')));
const Route = lazy(() => loadPiece(() => import('./pages.tsx')));
const List = lazy(() => loadPiece(() => import('./pages.tsx').then((m) => ({ default: m.ReviewList }))));

export function ReviewDeskLazy(props: HostProps) {
  return (
    <Suspense fallback={<p className="muted">正在载入审核台……</p>}>
      <Host {...props} />
    </Suspense>
  );
}

/** #/review/… 的页面（PR、清单文件）。 */
export function ReviewRouteLazy({ path }: { path: readonly string[] }) {
  return (
    <Suspense fallback={<div className="page"><p className="muted">正在载入审核台……</p></div>}>
      <Route path={path} />
    </Suspense>
  );
}

/** 管理页「审核」标签里的列表。 */
export function ReviewListLazy() {
  return (
    <Suspense fallback={<p className="muted">正在载入……</p>}>
      <List />
    </Suspense>
  );
}
