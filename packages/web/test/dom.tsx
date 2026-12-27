/**
 * 组件测试的小工具：不引入测试库，直接用 React 的 act 渲染到 happy-dom 里。
 */
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { StaticDataProvider, makeDataValue, type DataSource } from '../src/data/DataContext.tsx';
import { SelectionProvider } from '../src/data/SelectionContext.tsx';
import { CommentsProvider } from '../src/comments/CommentsContext.tsx';
import type { CommentsApi } from '../src/comments/types.ts';
import { fixtureBundle } from './fixtures.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

export async function render(node: ReactNode) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(node);
  });
  return {
    container,
    async unmount() {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

export async function click(el: Element | null | undefined): Promise<void> {
  if (!el) throw new Error('要点的元素不存在');
  await act(async () => {
    (el as HTMLElement).click();
  });
}

/** 给受控输入框填字：用原生 setter 改值再发 input 事件，React 才收得到。 */
export async function typeInto(input: Element | null | undefined, value: string): Promise<void> {
  if (!(input instanceof HTMLInputElement)) throw new Error('不是输入框');
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

export async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

/** 等某个元素出来（用到才载入的代码块，例如审核台；第一次载入要先转译，机器忙时会慢）。最多等 ms 毫秒。 */
export async function waitFor(root: ParentNode, selector: string, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!root.querySelector(selector) && Date.now() < end) await flush();
}

/** 文字内容包含 text 的、最里层的元素。 */
export function getByText(root: ParentNode, text: string, selector = '*'): HTMLElement {
  const all = [...root.querySelectorAll<HTMLElement>(selector)].filter((el) => el.textContent?.includes(text));
  const inner = all.filter((el) => !all.some((other) => other !== el && el.contains(other)));
  if (inner.length === 0) throw new Error(`找不到含「${text}」的元素`);
  return inner[0]!;
}

export function queryByText(root: ParentNode, text: string, selector = '*'): HTMLElement | null {
  try {
    return getByText(root, text, selector);
  } catch {
    return null;
  }
}

/**
 * 用小图包好数据和选择两层上下文；over 换成别的小图。
 * comments 给了就再包一层评论（null 等于没配置后端）；不给就是没有评论层，等同评论没开。
 */
export function Providers({
  children,
  over,
  comments,
}: {
  children: ReactNode;
  over?: Parameters<typeof fixtureBundle>[0];
  comments?: CommentsApi | null;
}) {
  const out = fixtureBundle(over);
  const source: DataSource = {
    index: async () => out.index,
    search: async () => out.search,
    shard: async (n) => out.details[n]!,
    history: async () => out.history,
  };
  const value = makeDataValue(out.index, out.search.criteria, source);
  return (
    <StaticDataProvider value={value}>
      <SelectionProvider>
        {comments === undefined ? children : <CommentsProvider api={comments}>{children}</CommentsProvider>}
      </SelectionProvider>
    </StaticDataProvider>
  );
}
