// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NodePage } from '../src/pages/NodePage.tsx';
import { Providers, flush, getByText, queryByText, render } from './dom.tsx';

describe('节点页', () => {
  beforeEach(() => {
    localStorage.clear();
    history.replaceState(null, '', '#/node/N3');
  });
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('字段用字段表的中文名，空字段不显示；阶梯步进条标出当前位置；来路去路带关系和理由', async () => {
    const { container } = await render(
      <Providers>
        <NodePage id="N3" />
      </Providers>,
    );
    await flush();
    expect(getByText(container, '台阶二', 'h1')).toBeTruthy();
    expect(getByText(container, '达成标准', 'h3').nextElementSibling!.textContent).toBe('台阶二的达成标准');
    expect(queryByText(container, '可能的样子', 'h3')).toBeNull();
    const current = container.querySelector('.stepper [aria-current="step"]')!;
    expect(current.textContent).toContain('台阶 2');
    expect([...container.querySelectorAll('.stepper .step')].map((s) => s.textContent?.includes('门槛'))).toEqual([false, false, true]);
    const inCard = container.querySelector('.lg-in .lg-card')!;
    expect(inCard.textContent).toContain('促进本节点');
    expect(inCard.textContent).toContain('台阶一推动台阶二');
    const outCard = container.querySelector('.lg-out .lg-card')!;
    expect(outCard.className).toContain('rel-pre');
    expect(outCard.textContent).toContain('本节点前提它');
    expect(outCard.textContent).toContain('台阶二是门槛的前提');
    // 没配置评论后端：评论区只说「评论暂未开放」，页面其余照常。
    const slot = container.querySelector('[data-slot="comments"]') as HTMLElement;
    expect(slot.textContent).toContain('评论暂未开放');
  });

  it('旧编号和分类表里没有的主方向能显示，不崩', async () => {
    history.replaceState(null, '', '#/node/N7');
    const a = await render(
      <Providers>
        <NodePage id="N7" />
      </Providers>,
    );
    await flush();
    expect(getByText(a.container, '旧编号，待重新归类', '.tag').textContent).toContain('去向：就业');
    await a.unmount();
    const b = await render(
      <Providers>
        <NodePage id="N8" />
      </Providers>,
    );
    await flush();
    expect(getByText(b.container, '分类表里没有这个编号', '.tag').textContent).toContain('Q99');
  });
});
