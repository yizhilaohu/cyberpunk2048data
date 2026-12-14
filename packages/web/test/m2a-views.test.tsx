// @vitest-environment happy-dom
/**
 * M2a 追加：节点页「来路和去路」的两种视图（总览 / 详细）、整块和三块各自收起、每侧 12 条；
 * 逐段看：段的页面、门槛节点页和方向页上的一行入口、逐张看里的「逐个节点 / 逐段」和各自的进度、
 * 节点卡上的「看它所在的这一段」、对一段表态和写意见（内存实现，不连网）。
 */
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App.tsx';
import { createMemoryApi, type MemoryCommentsApi } from '../src/comments/memory.ts';
import type { CommentsApi } from '../src/comments/types.ts';
import { commentGuards } from '../src/components/Comments.tsx';
import { PER_SIDE } from '../src/components/LocalGraph.tsx';
import { Providers, click, flush } from './dom.tsx';
import { EDGES, NODES, node } from './fixtures.ts';

let mounted: { unmount(): Promise<void> } | null = null;

async function settle(n = 5) {
  for (let k = 0; k < n; k++) await flush();
}

type Over = Parameters<typeof Providers>[0]['over'];

async function openApp(hash: string, opts: { over?: Over; comments?: CommentsApi | null; selection?: string } = {}) {
  localStorage.setItem('qidian.onboarded.v1', '1');
  if (opts.selection) localStorage.setItem('qidian.selection.v1', opts.selection);
  history.replaceState(null, '', hash);
  const { render } = await import('./dom.tsx');
  const r = await render(
    <Providers over={opts.over} comments={opts.comments}>
      <App />
    </Providers>,
  );
  mounted = r;
  await settle();
  return r;
}

async function go(hash: string) {
  await act(async () => {
    location.hash = hash;
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
  await settle();
}

function button(root: ParentNode, text: string): HTMLButtonElement {
  const b = [...root.querySelectorAll<HTMLButtonElement>('button')].find((x) => x.textContent?.trim() === text);
  if (!b) throw new Error(`找不到按钮「${text}」`);
  return b;
}

async function key(el: Element, k: string) {
  await act(async () => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
  });
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  commentGuards.minFillMs = 0;
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  document.body.innerHTML = '';
});

/** 给终点门槛 N11 再加 16 条促进它的线（X01–X16，年份 2027 起），来路一共 19 条：前提 1、骨架促进 1、其余促进 16、抑制 1。 */
function crowded(): Over {
  const extra = Array.from({ length: 16 }, (_, k) => node(`X${String(k + 1).padStart(2, '0')}`, `促进者${k + 1}`, 2027 + k, { direction: 'D4' }));
  const edges = extra.map((n, k) => ({ id: `EX${k + 1}`, from: n.id as string, relation: '促进', to: 'N11', reason: `第 ${k + 1} 条理由`, group: '1 经济与分配' }));
  return { nodes: [...NODES, ...extra], edges: [...EDGES, ...edges] };
}

describe('来路和去路：两种视图、收起、每侧 12 条', () => {
  it('默认详细视图；每侧先出 12 条，「还有 N 条」展开全部；排序是前提、骨架促进、其余促进（按年份）、抑制', async () => {
    const { container } = await openApp('#/node/N11', { over: crowded() });
    const lg = container.querySelector('.local-graph')!;
    expect(lg.className).toContain('is-detail');
    const cards = () => [...lg.querySelectorAll('.lg-in > .lg-list > .lg-card')];
    expect(cards()).toHaveLength(PER_SIDE);
    const more = lg.querySelector('.lg-in .lg-more')!;
    expect(more.textContent).toContain('还有 7 条');
    await click(more);
    expect(cards()).toHaveLength(19);
    const names = cards().map((c) => c.querySelector('.lg-card-name')!.textContent);
    expect(names[0]).toBe('世界模型可交互'); // 前提
    expect(names[1]).toBe('门槛甲'); // 门槛到门槛的促进（骨架）
    expect(names.slice(2, 5)).toEqual(['促进者1', '促进者2', '促进者3']); // 其余促进按年份
    expect(names.at(-1)).toBe('旧编号节点'); // 抑制在最后
  });

  it('总览：一条线一行（关系、名称、年份、类型、现状），点一行就地展开理由和「再展开一跳」，Esc 收回；右端图标开预览', async () => {
    const { container } = await openApp('#/node/N11', { over: crowded() });
    const lg = container.querySelector('.local-graph')!;
    await click(button(lg, '总览'));
    expect(lg.className).toContain('is-overview');
    const rows = [...lg.querySelectorAll('.lg-in .lg-row-item')];
    expect(rows).toHaveLength(PER_SIDE);
    const first = rows[0]!;
    expect(first.querySelector('.rel')!.textContent).toBe('前提');
    expect(first.querySelector('.lg-row-name')!.textContent).toBe('世界模型可交互');
    expect(first.querySelector('.lg-row-year')!.textContent).toBe('2033');
    expect(first.querySelector('.lg-row-type')!.textContent).toBe('门槛');
    expect(first.querySelector('.status')).not.toBeNull();
    expect(first.querySelector('.lg-reason')).toBeNull(); // 总览不显示理由
    expect(first.querySelector('.mono')).toBeNull(); // 也不显示编号
    expect(rows[1]!.className).toContain('is-skeleton'); // 骨架上的线名称加粗
    expect(first.querySelector<HTMLAnchorElement>('.lg-row-peek')!.getAttribute('href')).toBe('#/node/N5');
    const main = first.querySelector<HTMLButtonElement>('.lg-row-main')!;
    await click(main);
    await settle(2);
    expect(main.getAttribute('aria-expanded')).toBe('true');
    expect(first.querySelector('.lg-row-detail .lg-reason')!.textContent).toContain('世界模型是终点的前提');
    expect(first.querySelector('.lg-row-detail .lg-hop')).not.toBeNull();
    // 同时可以展开多行
    await click(rows[2]!.querySelector('.lg-row-main'));
    expect(lg.querySelectorAll('.lg-row-item.is-open')).toHaveLength(2);
    await key(first.querySelector('.lg-row-detail')!, 'Escape');
    expect(main.getAttribute('aria-expanded')).toBe('false');
  });

  it('整块收起只剩一行；三块各自收起；视图和收起状态记在本机，换一个节点仍然有效', async () => {
    const { container } = await openApp('#/node/N11', { over: crowded() });
    let lg = container.querySelector('.local-graph')!;
    await click(button(lg, '总览'));
    await click(lg.querySelector('.lg-in .lg-sec-toggle'));
    expect(lg.querySelector<HTMLElement>('.lg-in .lg-rows')!.hidden).toBe(true);
    expect(lg.querySelector('.lg-in .lg-more')).toBeNull();
    await click(lg.querySelector('.lg-in .lg-sec-toggle'));
    expect(lg.querySelector<HTMLElement>('.lg-in .lg-rows')!.hidden).toBe(false);
    await click(button(lg, '收起'));
    await settle(2);
    expect(lg.className).toContain('is-collapsed');
    expect(lg.querySelector('.lg-body')).toBeNull();
    expect(lg.querySelector('.card-sub')!.textContent).toContain('来路 19 条');
    expect(JSON.parse(localStorage.getItem('qidian.localgraph.v1')!)).toMatchObject({ collapsed: true, view: 'overview' });
    await go('#/node/N1');
    lg = container.querySelector('.local-graph')!;
    expect(lg.className).toContain('is-collapsed');
    await click(button(lg, '展开'));
    await settle(2);
    expect(lg.className).toContain('is-overview');
    expect(lg.querySelector('.lg-rows')).not.toBeNull();
  });
});

describe('逐段看', () => {
  it('段的页面：门槛段的小图（台阶、门槛、事件）、表态和这一段的评论；不在了的段说明一句', async () => {
    const { container } = await openApp('#/segment/T:N1', { comments: createMemoryApi() });
    const card = container.querySelector('.sgcard')!;
    expect(card.getAttribute('data-segment')).toBe('T:N1');
    expect(card.querySelector('.sg-title')!.textContent).toBe('门槛甲');
    expect(card.textContent).toContain('这一段整体上说得通吗？');
    expect(container.querySelector('.cm-section .cm-title')!.textContent).toContain('对这一段的评论');
    await go('#/segment/T:N999');
    expect(container.textContent).toContain('现在不在了');
  });

  it('方向时间线只有 1 个节点的阶段不成段：方向页上没有它；按网址打开说明不再算一段，旧评论照常列出、只能回复', async () => {
    const api = createMemoryApi();
    api.seed([{ id: 'old1', targetKind: 'segment', targetIds: ['L:D3:far'], body: '以前对远期这一段的意见', members: ['TL1'] }]);
    const over = { nodes: [...NODES, node('TL1', '时间线远期唯一', 2045, { threshold: 'D3', step: 5, direction: 'D3' })], edges: EDGES };
    const { container } = await openApp('#/direction/D3', { comments: api, over });
    expect([...container.querySelectorAll('.sg-lines .sg-line a')].map((a) => a.getAttribute('href'))).toEqual(['#/segment/L:D3:near']);
    await go('#/segment/L:D3:far');
    expect(container.textContent).toContain('不再算作一段');
    expect(container.querySelector('.sgcard')).toBeNull();
    expect(container.querySelector('.cm-body')!.textContent).toBe('以前对远期这一段的意见');
    expect(container.querySelector('.cm-closed')!.textContent).toContain('只能回复已有的评论');
    expect([...container.querySelectorAll('button')].some((b) => b.textContent?.trim() === '写评论')).toBe(false);
  });

  it('门槛的节点页、方向页的时间线上各有一行这一段的汇总和入口', async () => {
    const { container } = await openApp('#/node/N1', { comments: createMemoryApi() });
    const line = container.querySelector('.sg-line')!;
    expect(line.textContent).toContain('这道门槛这一段');
    expect(line.querySelector('a')!.getAttribute('href')).toBe('#/segment/T:N1');
    await go('#/node/N6'); // 不是门槛
    expect(container.querySelector('.sg-line')).toBeNull();
    await go('#/direction/D3');
    const lines = [...container.querySelectorAll('.sg-lines .sg-line')];
    expect(lines.map((l) => l.querySelector('a')!.getAttribute('href'))).toEqual(['#/segment/L:D3:near']);
    expect(lines[0]!.textContent).toContain('近期（2026–2030）');
  });

  it('逐张看顶上切到「逐段」：一张一段；两种方式各记各的进度；节点卡上「看它所在的这一段」在原地打开抽屉，Esc 关掉', async () => {
    const { container } = await openApp('#/cards?by=mine', { comments: createMemoryApi(), selection: 'd=D1,D3' });
    expect(container.querySelector('.qcard')).not.toBeNull();
    await click(button(container.querySelector('.deck-mode')!, '逐段'));
    expect(location.hash).toContain('mode=seg');
    const ids = () => container.querySelector('.sgcard')!.getAttribute('data-segment');
    expect(ids()).toBe('L:D3:near'); // 按年份：时间线近期 2026 起，早于门槛甲 2035
    expect(container.querySelector('.deck-count')!.textContent).toContain('段');
    await click(button(container, '下一段'));
    expect(ids()).toBe('T:N1');
    await click(button(container.querySelector('.deck-mode')!, '逐个节点'));
    expect(container.querySelector('.deck-count')!.textContent).toMatch(/第 1 \/ \d+ 张/);
    await click(button(container.querySelector('.deck-mode')!, '逐段'));
    expect(ids()).toBe('T:N1'); // 接着上次看到的那一段
    expect(container.textContent).toContain('接着上次看到的第 2 段');
    // 节点卡上的入口
    await click(button(container.querySelector('.deck-mode')!, '逐个节点'));
    // 只有门槛自己、没有台阶和事件的门槛不成段，它的卡上没有入口；翻到有入口的那张
    for (let k = 0; k < 6 && !container.querySelector('.sg-entry'); k++) await click(button(container, '下一张'));
    const entry = container.querySelector<HTMLButtonElement>('.sg-entry');
    expect(entry).not.toBeNull();
    await click(entry);
    await settle(2);
    const drawer = document.body.querySelector('.sg-drawer')!;
    expect(drawer.getAttribute('role')).toBe('dialog');
    expect(drawer.querySelector('.sgcard')).not.toBeNull();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await settle(2);
    expect(document.body.querySelector('.sg-drawer')).toBeNull();
    expect(container.querySelector('.qcard')).not.toBeNull(); // 回到原来那张节点卡
  });

  it('对一段点存疑、选两个原因、在小图上点出一个节点、写一句话、发送：记下成员快照；回来能看到自己的表态并能改', async () => {
    const api: MemoryCommentsApi = createMemoryApi();
    const { container } = await openApp('#/segment/T:N1', { comments: api });
    const card = container.querySelector('.sgcard')!;
    await click(card.querySelector('.sg-vote-btn.is-doubt'));
    await settle(2);
    const form = card.querySelector('form.sg-detail')!;
    await click(button(form, '缺了关键一步'));
    await click(button(form, '年份整体偏早'));
    const boxes = [...card.querySelectorAll<HTMLButtonElement>('button[aria-label^="标出有问题"]')];
    expect(boxes.length).toBeGreaterThan(0);
    await click(boxes[0]!);
    const ta = form.querySelector('textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(ta, '台阶二和门槛之间缺一步。');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(button(form, '发送'));
    await settle();
    const rows = api.snapshot().comments;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ targetKey: 'segment:T:N1', type: '质疑', body: '台阶二和门槛之间缺一步。', tags: ['年份整体偏早', '缺了关键一步'].sort() });
    expect(rows[0]!.members).toEqual(['N2', 'N3', 'N1', 'N4']);
    expect(rows[0]!.flaggedIds).toHaveLength(1);
    const session = (await api.getSession())!;
    expect(api.reactionSnapshot(session.userId, 'segment:T:N1')!.members).toEqual(['N2', 'N3', 'N1', 'N4']);
    // 汇总：存疑 1，被选得最多的原因
    expect(card.querySelector('.sg-summary')!.textContent).toContain('存疑 1');
    expect(card.querySelector('.sg-summary')!.textContent).toContain('被选得最多的原因');
    // 意见立刻出现在这一段的评论里
    expect(container.querySelector('.cm-section .cm-body')!.textContent).toBe('台阶二和门槛之间缺一步。');
    // 回来能看到自己的表态并能改
    await go('#/node/N1');
    await go('#/segment/T:N1');
    const again = container.querySelector('.sgcard')!;
    expect(again.querySelector('.sg-vote-btn.is-doubt')!.getAttribute('aria-pressed')).toBe('true');
    await click(again.querySelector('.sg-vote-btn.is-agree'));
    await settle();
    expect(again.querySelector('.sg-vote-btn.is-agree')!.getAttribute('aria-pressed')).toBe('true');
    expect((await api.myReactions()).get('segment:T:N1')).toBe('合理');
  });
});
