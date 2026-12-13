// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SelectionSummary, Selector } from '../src/components/Selector.tsx';
import { SelectPage } from '../src/pages/SelectPage.tsx';
import { Providers, click, getByText, queryByText, render, typeInto } from './dom.tsx';

function groupCheckbox(root: HTMLElement, title: string): HTMLInputElement {
  const label = getByText(root, title, 'label span').closest('label')!;
  return label.querySelector('input')!;
}

function leafCheckbox(root: HTMLElement, title: string): HTMLInputElement {
  const label = getByText(root, title, 'label').closest('label')!;
  return label.querySelector('input')!;
}

function expand(root: HTMLElement, title: string) {
  return click(root.querySelector(`button[aria-label="展开${title}"]`));
}

/** 底部操作栏里三档的终值（数字有过渡，读 data-value）。 */
function tierCounts(root: HTMLElement): string[] {
  return [...root.querySelectorAll('.action-bar .tier-count .anum')].map((n) => n.getAttribute('data-value')!);
}

describe('专业方向选择器', () => {
  beforeEach(() => {
    localStorage.clear();
    history.replaceState(null, '', '#/select');
  });
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('三棵树各一张卡片，都来自分类表，每项旁边有节点数', async () => {
    const { container } = await render(
      <Providers>
        <Selector />
      </Providers>,
    );
    const headings = [...container.querySelectorAll('section.tree h2')].map((h) => h.textContent);
    expect(headings[0]).toContain('产业线');
    expect(headings[1]).toContain('学科线');
    expect(headings[2]).toContain('社会议题线');
    // 「机器人」组：主方向或副方向是 D1、D2 的节点有 N1、N2、N3。
    const row = groupCheckbox(container, '机器人').closest('.tree-row')!;
    expect(row.querySelector('.count')!.textContent).toBe('3');
    // 旧编号的节点有提示（Z01 的去向在社会议题线）。
    expect(getByText(container, '主方向还是旧编号').textContent).toContain('1 个节点');
  });

  it('勾父项等于勾下面全部；去掉一个，父项变成部分选中；再勾父项又全选', async () => {
    const { container } = await render(
      <Providers>
        <SelectionSummary />
        <Selector />
      </Providers>,
    );
    await expand(container, '机器人');
    const parent = groupCheckbox(container, '机器人');
    await click(parent);
    expect(leafCheckbox(container, '本体').checked).toBe(true);
    expect(leafCheckbox(container, '控制').checked).toBe(true);
    expect(parent.checked).toBe(true);
    expect(container.querySelector('.selector-summary')!.textContent).toContain('已选 2 个方向、0 个技能');
    expect(localStorage.getItem('qidian.selection.v1')).toBe('d=S1');

    await click(leafCheckbox(container, '控制'));
    expect(parent.checked).toBe(false);
    expect(parent.indeterminate).toBe(true);
    expect(parent.getAttribute('aria-checked')).toBe('mixed');
    expect(localStorage.getItem('qidian.selection.v1')).toBe('d=D1');

    await click(parent);
    expect(parent.indeterminate).toBe(false);
    expect(parent.checked).toBe(true);
    expect(leafCheckbox(container, '控制').checked).toBe(true);
  });

  it('已选项在上方汇成标签：整组选了只出一个组标签，部分选了逐个列出，点叉去掉', async () => {
    const { container } = await render(
      <Providers>
        <SelectionSummary />
        <Selector />
      </Providers>,
    );
    await expand(container, '机器人');
    await click(groupCheckbox(container, '机器人'));
    const chips = () => [...container.querySelectorAll('.selected-chips li')].map((li) => li.textContent);
    expect(chips()).toEqual(['机器人整组 2 项']);

    await click(leafCheckbox(container, '控制'));
    expect(chips()).toEqual(['本体D1']);

    await click(container.querySelector('button[aria-label="去掉本体"]'));
    expect(chips()).toEqual([]);
    expect(localStorage.getItem('qidian.selection.v1')).toBeNull();
    expect(leafCheckbox(container, '本体').checked).toBe(false);
  });

  it('底部操作栏实时显示三档数量，主按钮写明要看多少个节点；带出的方向写在上方', async () => {
    const { container } = await render(
      <Providers>
        <SelectPage />
      </Providers>,
    );
    expect(getByText(container, '回到概览', 'button')).toBeTruthy();
    await expand(container, '人工智能');
    await click(leafCheckbox(container, '强化学习'));
    expect(container.querySelector('.selector-summary')!.textContent).toContain('已选 0 个方向、1 个技能');
    // 强化学习经关联表带出世界模型（D3）：N5、N9、N10 是关联相关；它们的来路去路 N6、N11 是上下游。
    expect(tierCounts(container)).toEqual(['0', '3', '2']);
    // 主按钮按「我的方向」里开着的档位算：默认只开直接相关，这里是 0 个；每档旁边有一句解释。
    expect(getByText(container, '个', '.action-bar .btn-primary').textContent).toMatch(/0\s*个/);
    expect(container.querySelector('.action-bar')!.textContent).toContain('经你选的技能推出来，可能不准');
    expect(container.querySelector('.selector-summary')!.textContent).toContain('经所选技能带出的方向：世界模型（3）');
  });

  it('一个搜索框同时过滤三棵树：中文名、英文名、编号都能搜，命中的字标出来', async () => {
    const { container } = await render(
      <Providers>
        <Selector />
      </Providers>,
    );
    const search = container.querySelector('input[type="search"]');
    await typeInto(search, 'world');
    expect(queryByText(container, '世界模型', 'label')).not.toBeNull();
    expect(queryByText(container, '本体', 'label')).toBeNull();
    expect([...container.querySelectorAll('.tree mark')].map((m) => m.textContent)).toContain('World');
    await typeInto(search, 'K3');
    expect(queryByText(container, '劳动经济', 'label')).not.toBeNull();
    await typeInto(search, '就业');
    expect(queryByText(container, '就业', 'label')).not.toBeNull();
    expect(getByText(container, '没有匹配「就业」').textContent).toContain('这一栏');
  });
});
