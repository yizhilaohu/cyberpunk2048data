/** 出错兜底：某一页画到一半出错（或者那一页的代码没载入成功）时，只有这一页显示提示，导航照常能用，不会整个网站变白。 */
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Empty } from './ui.tsx';

export class Oops extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: unknown): { error: Error } {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error('这一页出错了：', error, info.componentStack);
  }

  override render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="page" role="alert">
        <Empty icon="alert" title="这一页没能打开">
          <p>多半是网络断了一下，或者网站刚更新过，刷新一次就好。标记和填过的方向都还在。</p>
          <button type="button" className="btn btn-sm" onClick={() => location.reload()}>
            刷新
          </button>
          <p className="muted small mono">{error.message.slice(0, 200)}</p>
        </Empty>
      </div>
    );
  }
}
