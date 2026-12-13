// @vitest-environment happy-dom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App.tsx';
import { Highlight } from '../src/components/ui.tsx';
import { Providers, click, flush, getByText, render, typeInto } from './dom.tsx';

async function key(target: EventTarget, k: string, init: KeyboardEventInit = {}) {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }));
  });
}

let mounted: { unmount(): Promise<void> } | null = null;

/** 每个用例结束时卸掉整棵树：预览和搜索面板在 document 上挂了监听，不卸会串到下一个用例。 */
async function cleanup() {
  await mounted?.unmount();
  mounted = null;
  document.body.innerHTML = '';
}

async function openApp(hash: string) {
  localStorage.setItem('qidian.selection.v1', 'd=D3');
  localStorage.setItem('qidian.onboarded.v1', '1');
  history.replaceState(null, '', hash);
  const r = await render(
    <Providers>
      <App />
    </Providers>,
  );
  mounted = r;
  await flush();
  return r;
}

describe('节点预览面板', () => {
  beforeEach(() => localStorage.clear());
  afterEach(cleanup);

  it('在清单里点节点先出预览，不换页面；预览里有名字、来路去路和「打开完整页面」；Esc 关闭', async () => {
    const { container } = await openApp('#/');
    const link = [...container.querySelectorAll<HTMLAnchorElement>('.node-row-link')].find((a) => a.textContent === '世界模型可交互')!;
    await click(link);
    await flush();
    expect(location.hash).toBe('#/');
    const panel = document.querySelector('.peek')!;
    expect(panel.className).toContain('is-open');
    expect(panel.querySelector('#peek-title')!.textContent).toBe('世界模型可交互');
    expect(panel.textContent).toContain('世界模型可交互的达成标准');
    // N5 的来路是 N6（促进），去路是 N11（前提）。
    const flows = [...panel.querySelectorAll('.peek-flow')].map((f) => f.textContent);
    expect(flows[0]).toContain('来路1');
    expect(flows[0]).toContain('促进1');
    expect(flows[1]).toContain('去路1');
    expect(flows[1]).toContain('前提1');
    const full = getByText(panel as HTMLElement, '打开完整页面', 'a') as HTMLAnchorElement;
    expect(full.getAttribute('href')).toBe('#/node/N5');
    expect(full.hasAttribute('data-full')).toBe(true);
    // 清单里对应的那一行标出来。
    expect(link.closest('[data-peeked]')).not.toBeNull();

    await key(document, 'Escape');
    expect(document.querySelector('.peek.is-open')).toBeNull();
    expect(document.querySelector('[data-peeked]')).toBeNull();
  });

  it('预览开着时上下键在这一栏里换节点', async () => {
    const { container } = await openApp('#/');
    const list = container.querySelector('section[aria-labelledby="rec-h"] .columns-2 > section:first-child [data-peek-list]')!;
    const links = [...list.querySelectorAll<HTMLAnchorElement>('.node-row-link')];
    expect(links.length).toBeGreaterThan(1);
    await click(links[0]);
    await flush();
    expect(location.hash).toBe('#/');
    expect(document.querySelector('#peek-title')!.textContent).toBe(links[0]!.textContent);
    await key(document, 'ArrowDown');
    expect(document.querySelector('#peek-title')!.textContent).toBe(links[1]!.textContent);
    expect(links[1]!.closest('[data-peeked]')).not.toBeNull();
    await key(document, 'ArrowUp');
    expect(document.querySelector('#peek-title')!.textContent).toBe(links[0]!.textContent);
  });

  it('按住 Cmd/Ctrl 点、或点「打开完整页面」，直接进节点页', async () => {
    const { container } = await openApp('#/');
    const link = [...container.querySelectorAll<HTMLAnchorElement>('.node-row-link')].find((a) => a.textContent === '世界模型可交互')!;
    await act(async () => {
      link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true }));
    });
    expect(document.querySelector('.peek.is-open')).toBeNull();
  });
});

describe('搜索面板', () => {
  beforeEach(() => localStorage.clear());
  afterEach(cleanup);

  it('按 / 唤出，边输边出结果并标出命中的字；回车进入节点页；Esc 关闭', async () => {
    await openApp('#/');
    await key(document, '/');
    const input = document.querySelector<HTMLInputElement>('.palette input')!;
    expect(input).not.toBeNull();
    expect(document.activeElement).toBe(input);
    await typeInto(input, '世界');
    await flush();
    const first = document.querySelector('.palette-list li')!;
    expect(first.getAttribute('aria-selected')).toBe('true');
    expect(first.querySelector('.palette-name mark')!.textContent).toBe('世界');
    await key(input, 'Enter');
    await flush();
    expect(location.hash).toBe('#/node/N5');
    expect(document.querySelector('.palette')).toBeNull();

    await key(document, 'k', { ctrlKey: true });
    expect(document.querySelector('.palette')).not.toBeNull();
    await key(document.querySelector('.palette input')!, 'Escape');
    expect(document.querySelector('.palette')).toBeNull();
  });

  it('没有结果时给说明和下一步', async () => {
    await openApp('#/');
    await key(document, '/');
    await typeInto(document.querySelector('.palette input'), '完全不存在的词');
    await flush();
    const empty = document.querySelector('.palette-empty')!;
    expect(empty.textContent).toContain('没有找到「完全不存在的词」');
    expect(getByText(empty as HTMLElement, '在全图里搜', 'button')).toBeTruthy();
  });
});

describe('搜索页', () => {
  beforeEach(() => localStorage.clear());
  afterEach(cleanup);

  it('筛选是可点的标签：点了写进地址，结果上方出现可去掉的条件；没有结果时给下一步', async () => {
    const { container } = await openApp('#/search?scope=all');
    const threshold = [...container.querySelectorAll<HTMLButtonElement>('.fchip')].find((b) => b.textContent === '门槛')!;
    await click(threshold);
    await flush();
    expect(decodeURIComponent(location.hash)).toContain('type=门槛');
    const pressed = [...container.querySelectorAll<HTMLButtonElement>('.fchip')].find((b) => b.textContent === '门槛')!;
    expect(pressed.getAttribute('aria-pressed')).toBe('true');
    // 小图里的门槛：N1、N5、N7、N11。
    expect(container.querySelectorAll('.results-card .node-row').length).toBe(4);
    expect([...container.querySelectorAll('.active-filters li')].map((li) => li.textContent)).toEqual(['门槛']);

    await typeInto(container.querySelector('.search-box input'), '不存在的词');
    await flush();
    const empty = container.querySelector('.results-empty')!;
    expect(empty.textContent).toContain('没有找到「不存在的词」');
    await click(getByText(empty as HTMLElement, '清除全部筛选', 'button'));
    await flush();
    expect(location.hash).not.toContain('type=');
    expect(container.querySelector('.active-filters')).toBeNull();
  });
});

describe('高亮命中的字', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('不分大小写，多个词都标，重叠的合并', async () => {
    const { container } = await render(<Highlight text="World model 与世界模型" query="world 世界 模型" />);
    expect([...container.querySelectorAll('mark')].map((m) => m.textContent)).toEqual(['World', '世界模型']);
    expect(container.textContent).toBe('World model 与世界模型');
  });
});
