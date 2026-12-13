// @vitest-environment happy-dom
/**
 * 第二部分的交互：路径追踪、背景条件、阻力节点、挂接角色、草稿取值、方向时间线和前后翻页、
 * 搜索面板的「全图有 N 条」、卡片队列、全景图的工具条和窄屏版、底部抽屉下滑关闭。
 */
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App.tsx';
import { Providers, click, flush, getByText, queryByText, render, typeInto } from './dom.tsx';
import { NODES, PATH_GRAPH, type N } from './fixtures.ts';

let mounted: { unmount(): Promise<void> } | null = null;

async function cleanup() {
  await mounted?.unmount();
  mounted = null;
  document.body.innerHTML = '';
}

async function openApp(hash: string, opts: { over?: Parameters<typeof Providers>[0]['over']; selection?: string } = {}) {
  if (opts.selection !== undefined) localStorage.setItem('qidian.selection.v1', opts.selection);
  localStorage.setItem('qidian.onboarded.v1', '1');
  history.replaceState(null, '', hash);
  const r = await render(
    <Providers over={opts.over}>
      <App />
    </Providers>,
  );
  mounted = r;
  await flush();
  await flush();
  return r;
}

async function key(target: EventTarget, k: string) {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  });
}

function setViewport(width: number) {
  const w = window as unknown as { happyDOM?: { setViewport(v: { width: number; height: number }): void } };
  w.happyDOM?.setViewport({ width, height: 800 });
}

describe('路径追踪', () => {
  beforeEach(() => localStorage.clear());
  afterEach(cleanup);

  it('节点页列出能到的终局（按步数），选一个出一条路；同样短时取编号小的；另一条路可切换', async () => {
    const { container } = await openApp('#/node/N1', { over: PATH_GRAPH });
    const box = getByText(container, '从这里怎么走到某个终局', 'h2').closest('section')!;
    const endings = [...box.querySelectorAll('.path-ending')].map((b) => b.textContent);
    // 默认不把背景条件当终点：E3 只有背景条件一个终点，仍算 1 步；E1 要 2 步；E2 走不到。
    expect(endings).toEqual(['EE3三1 步', 'EE1一2 步']);
    await click(box.querySelectorAll('.path-ending')[1]);
    expect(location.hash).toBe('#/node/N1?to=E1');
    const names = [...box.querySelectorAll('.path-name')].map((a) => a.textContent);
    expect(names).toEqual(['起点', '甲', '终点一']);
    expect(getByText(box, '2 步', '.path-stat')).toBeTruthy();
    // 连线写关系和理由（理由来自详情分片）。
    await flush();
    expect([...box.querySelectorAll('.path-reason')].map((p) => p.textContent)).toEqual(['N1 前提 N2', 'N2 促进 N6']);
    // 另一条路：经过乙（年份颠倒），再一条经过丙、丁。
    const alts = [...box.querySelectorAll('.path-alts .seg button')].map((b) => b.textContent);
    expect(alts).toEqual(['最短的路2', '另一条路 12', '另一条路 23']);
    await click(box.querySelectorAll('.path-alts .seg button')[1]);
    expect([...box.querySelectorAll('.path-name')].map((a) => a.textContent)).toEqual(['起点', '乙', '终点一']);
    expect(getByText(box, '年份倒退', '.path-stat').textContent).toContain('1');
    expect(getByText(box, '年份颠倒', '.chip')).toBeTruthy();
  });

  it('打开「把背景条件也当终点」：一步走到背景条件，卡片上标着「背景条件」', async () => {
    const { container } = await openApp('#/node/N1?to=E1', { over: PATH_GRAPH });
    const box = getByText(container, '从这里怎么走到某个终局', 'h2').closest('section')!;
    await click(box.querySelector('.path-toggle input'));
    expect(location.hash).toContain('bg=1');
    expect([...box.querySelectorAll('.path-name')].map((a) => a.textContent)).toEqual(['起点', '背景']);
    expect(getByText(box, '背景条件', '.path-card .chip')).toBeTruthy();
  });

  it('走不到任何终局：如实说明；阻力节点显示它阻碍了谁、那些节点通向哪些终局', async () => {
    let r = await openApp('#/node/N10', { over: PATH_GRAPH });
    expect(getByText(r.container, '从这里走不到任何终局')).toBeTruthy();
    await cleanup();
    r = await openApp('#/node/N9', { over: PATH_GRAPH });
    const resist = r.container.querySelector('.resist-card')!;
    expect(resist.textContent).toContain('它的去路全是抑制线');
    expect(resist.textContent).toContain('不推断它有利于哪个终局');
    expect(getByText(resist as HTMLElement, '甲', 'a')).toBeTruthy();
    expect(getByText(resist as HTMLElement, '一', '.ending-chip').textContent).toContain('1 步');
  });

  it('终局页：背景条件单列并写明被哪几个终局共用；上游按离终点几步分组；能从一个节点反过来追踪', async () => {
    const { container } = await openApp('#/ending/E1', { over: PATH_GRAPH });
    const term = getByText(container, '终点节点', 'h2').closest('section')!;
    expect([...term.querySelectorAll('.node-row-link')].map((a) => a.textContent)).toEqual(['终点一']);
    const bg = container.querySelector('.bg-card')!;
    expect([...bg.querySelectorAll('.node-row-link')].map((a) => a.textContent)).toEqual(['背景']);
    expect(bg.textContent).toContain('被 3 个终局共用');
    // 没有「一共多少个门槛」这样的总数标题，按步数分组。
    expect(container.textContent).not.toMatch(/一共 \d+ 个/);
    expect([...container.querySelectorAll('.dist-head')].map((h) => h.textContent)).toEqual(['1离终点 1 步2 个门槛', '2离终点 2 步1 个门槛']);
    // 反过来追踪：输入编号，选中，出一条路。
    const picker = container.querySelector<HTMLInputElement>('.picker-input')!;
    await typeInto(picker, 'N1');
    await flush();
    await click([...container.querySelectorAll('.picker-list li')].find((li) => li.textContent?.includes('起点')));
    expect(location.hash).toContain('from=N1');
    const pick = getByText(container, '从一个节点追踪到这里', 'h2').closest('section')!;
    expect([...pick.querySelectorAll('.path-name')].map((a) => a.textContent)).toEqual(['起点', '甲', '终点一']);
  });
});

describe('读图方式', () => {
  beforeEach(() => localStorage.clear());
  afterEach(cleanup);

  it('门槛下的挂接事件显示成按角色的徽标，展开后分组列出', async () => {
    const { container } = await openApp('#/ending/D9');
    // 小图：N4 挂在 N1 下、N4 → N1 促进，是「信号」。N1 在 D9 往回一步之内。
    const btn = [...container.querySelectorAll('.expander-btn')].find((b) => b.textContent?.includes('阶梯'))!;
    expect(btn.textContent).toContain('1 个信号');
    expect(btn.textContent).not.toContain('挂接事件');
    await click(btn);
    const group = container.querySelector('.role-group.role-2')!;
    expect(group.textContent).toContain('信号');
    expect(group.textContent).toContain('挂接事件');
  });

  it('门槛页：挂在它下面的事件显示成按角色的徽标；局部图能只看骨架（门槛之间的线）', async () => {
    let r = await openApp('#/node/N1');
    const box = r.container.querySelector('.attached-box')!;
    expect(box.textContent).toContain('挂在它下面的事件');
    expect(box.querySelector('.role-badge.role-2')!.textContent).toBe('1 个信号');
    await click(getByText(box as HTMLElement, '按角色分组列出', 'button'));
    expect(box.querySelector('.role-group.role-2 .node-row-link')!.textContent).toBe('挂接事件');
    await cleanup();
    // N11 是门槛，来路 N1、N5、N7 都是门槛：三条都是骨架线。
    r = await openApp('#/node/N11');
    const lg = r.container.querySelector('.local-graph')!;
    const opt = [...lg.querySelectorAll('.seg button')].find((b) => b.textContent?.startsWith('骨架'))!;
    expect(opt.textContent).toBe('骨架3');
    await click(opt);
    expect(lg.querySelectorAll('.lg-in > .lg-list > .lg-card').length).toBe(3);
    expect(lg.querySelectorAll('.lg-card .mark-chip').length).toBeGreaterThanOrEqual(3);
  });

  it('方向时间线的节点：节点页显示时间线卡片（不是步进条），前后翻页写「前一张 / 后一张」', async () => {
    const { container } = await openApp('#/node/N9');
    expect(container.querySelector('.stepper')).toBeNull();
    const box = container.querySelector('.tl-box')!;
    expect(box.textContent).toContain('方向时间线');
    expect(box.querySelector('[aria-current]')!.textContent).toContain('方向阶梯零级');
    const nav = container.querySelector('.seqnav')!;
    expect(nav.textContent).toContain('已是第一张');
    expect(getByText(nav as HTMLElement, '后一张', '.seqnav-kicker')).toBeTruthy();
    expect(nav.querySelector('a[rel="next"]')!.getAttribute('href')).toBe('#/node/N10');
  });

  it('门槛阶梯的台阶：有步进条，前后翻页写「上一级 / 下一级」；位置条标出年份和主线', async () => {
    const { container } = await openApp('#/node/N2');
    expect(container.querySelector('.stepper')).not.toBeNull();
    const nav = container.querySelector('.seqnav')!;
    expect(nav.querySelector('a[rel="next"]')!.textContent).toContain('下一级');
    expect(nav.querySelector('a[rel="next"]')!.textContent).toContain('台阶二');
    const pos = container.querySelector('.posbar')!;
    expect(pos.getAttribute('aria-label')).toContain('2027');
    expect(pos.textContent).toContain('机器人');
    // 节点页能跳到全景图并定位。
    expect(container.querySelector('a[href="#/map?focus=N2"]')).not.toBeNull();
  });

  it('达成标准里注明「草稿取值」的，旁边有一个不抢眼的标签，点开有说明；只有竖线的字段不显示', async () => {
    const nodes: N[] = NODES.map((n) => (n.id === 'N5' ? { ...n, criteria: '三成以上（三成为草稿取值）', note: '|' } : n));
    const { container } = await openApp('#/node/N5', { over: { nodes } });
    await flush();
    const tag = getByText(container, '草稿取值', 'button');
    expect(tag.getAttribute('title')).toContain('欢迎提出更合适的取值');
    await click(tag);
    expect(getByText(container, '这个数是草稿').textContent).toContain('欢迎提出更合适的取值');
    expect(queryByText(container, '注意', '.field h3')).toBeNull();
  });
});

describe('搜索面板', () => {
  beforeEach(() => localStorage.clear());
  afterEach(cleanup);

  it('「与我相关」里结果不到 5 条时，直接给出「全图有 N 条」的入口，点了就在全图里搜', async () => {
    // 「与我相关」跟着「我的方向」里的档位走：这里开直接和上下游两档（N11 终点门槛是上下游）。
    localStorage.setItem('qidian.tiers.v1', '1,3');
    await openApp('#/', { selection: 'd=D3' });
    await key(document, '/');
    const input = document.querySelector<HTMLInputElement>('.palette input')!;
    await typeInto(input, '门槛');
    await flush();
    const widen = document.querySelector('.palette-widen')!;
    expect(widen.textContent).toContain('与我相关的只有 1 条');
    expect(widen.textContent).toContain('全图有 2 条');
    // 键盘也能选到它：往下一格就是它，回车切到全图。
    await key(input, 'ArrowDown');
    expect(document.querySelector('.palette-widen-row')!.getAttribute('aria-selected')).toBe('true');
    await key(input, 'Enter');
    await flush();
    expect(document.querySelectorAll('.palette-list [role="option"]').length).toBe(2);
    expect(document.querySelector('.palette-widen')).toBeNull();
  });
});

describe('卡片队列', () => {
  beforeEach(() => localStorage.clear());
  afterEach(cleanup);

  it('按专业方向出卡片：先门槛、按年份；下一张、上一张；进度记在本机，下次接着看', async () => {
    let r = await openApp('#/cards?by=mine', { selection: 'd=D3' });
    // D3 直接相关：N5（门槛 2033）、N9（2026）、N10（2028）→ 门槛在前。
    expect(getByText(r.container, '张', '.deck-count').textContent).toContain('第 1 / 3 张');
    expect(r.container.querySelector('.qcard-name')!.textContent).toBe('世界模型可交互');
    expect(r.container.querySelector('.qcard-criteria')!.textContent).toContain('世界模型可交互的达成标准');
    await click(getByText(r.container, '下一张', 'button'));
    expect(r.container.querySelector('.qcard-name')!.textContent).toBe('方向阶梯零级');
    await key(document, 'ArrowRight');
    expect(r.container.querySelector('.qcard-name')!.textContent).toBe('方向阶梯一级');
    await key(document, 'ArrowLeft');
    expect(r.container.querySelector('.qcard-name')!.textContent).toBe('方向阶梯零级');
    // 从卡片打开完整页面时带上 deck，节点页顶上能回到这一摞。
    expect(r.container.querySelector('a[href="#/node/N9?deck=mine"]')!.textContent).toContain('打开完整页面');
    await cleanup();
    r = await openApp('#/cards?by=mine');
    expect(r.container.querySelector('.qcard-name')!.textContent).toBe('方向阶梯零级');
    expect(r.container.textContent).toContain('接着上次看到的第 2 张');
  });

  it('按终局出卡片：终点节点加往回两步内的节点', async () => {
    const { container } = await openApp('#/cards?ending=E1', { over: PATH_GRAPH });
    expect(container.querySelector('.deck-count')!.textContent).toContain('/ 6 张');
    expect(container.querySelector('.qcard-name')!.textContent).toBe('起点');
  });
});

describe('全景图', () => {
  beforeEach(() => localStorage.clear());
  afterEach(async () => {
    await cleanup();
    setViewport(1024);
  });

  it('桌面：有画布（键盘可聚焦）、三种分带、两种叠加层、缩放按钮和图例；切分带记在地址里', async () => {
    setViewport(1280);
    const { container } = await openApp('#/map', { selection: 'd=D3' });
    const canvas = container.querySelector('canvas.orbit-canvas')!;
    expect(canvas.getAttribute('tabindex')).toBe('0');
    expect(canvas.getAttribute('aria-label')).toContain('方向键平移');
    const bands = [...container.querySelectorAll('.map-toolbar .seg button')].map((b) => b.textContent);
    // 小图：门槛的方向落在 S1、S2、ZA 三个主线；门槛都没有技能，按学科只有「未归类」一个带。
    expect(bands).toEqual(['按组2', '按产业主线3', '按学科1']);
    await click(container.querySelectorAll('.map-toolbar .seg button')[2]);
    expect(location.hash).toBe('#/map?band=discipline');
    const mine = getByText(container, '我的专业方向', 'button.toggle');
    await click(mine);
    expect(location.hash).toContain('mine=1');
    expect(mine.getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector('[aria-label="放大"]')).not.toBeNull();
    expect(container.querySelector('.map-legend')!.textContent).toContain('与我相关的轨道');
  });

  it('带着 focus 进来：选中那个节点，显示它的来路去路数', async () => {
    setViewport(1280);
    const { container } = await openApp('#/map?focus=N5');
    const sel = container.querySelector('.map-selection')!;
    expect(sel.textContent).toContain('世界模型可交互');
    expect(sel.textContent).toContain('来路 1');
    expect(sel.textContent).toContain('去路 1');
  });

  it('窄屏：按带汇总的密度图，点开一个带是它的门槛列表', async () => {
    setViewport(375);
    const { container } = await openApp('#/map');
    expect(container.querySelector('canvas')).toBeNull();
    const items = [...container.querySelectorAll('.band-item')];
    expect(items.map((i) => i.querySelector('.band-title')!.textContent)).toEqual(['1 经济与分配', '2 科学与技术']);
    await click(items[0]!.querySelector('.band-head'));
    expect([...items[0]!.querySelectorAll('.node-row-link')].map((a) => a.textContent)).toContain('门槛甲');
  });
});

describe('底部抽屉', () => {
  beforeEach(() => localStorage.clear());
  afterEach(async () => {
    await cleanup();
    setViewport(1024);
  });

  it('手机上按住把手往下拖超过 80 像素松手就关闭', async () => {
    setViewport(375);
    const { container } = await openApp('#/years');
    await click(container.querySelector('a[href^="#/year/"]'));
    await flush();
    const link = container.querySelector<HTMLAnchorElement>('.node-row-link')!;
    await click(link);
    await flush();
    const panel = document.querySelector('.peek')!;
    expect(panel.className).toContain('is-open');
    const grip = panel.querySelector('.peek-grip')!;
    const ev = (type: string, y: number) => new PointerEvent(type, { pointerId: 7, pointerType: 'touch', clientX: 100, clientY: y, bubbles: true });
    await act(async () => {
      grip.dispatchEvent(ev('pointerdown', 100));
      grip.dispatchEvent(ev('pointermove', 160));
    });
    expect((panel as HTMLElement).style.transform).toBe('translateY(60px)');
    await act(async () => {
      grip.dispatchEvent(ev('pointermove', 220));
      grip.dispatchEvent(ev('pointerup', 220));
    });
    expect(panel.className).not.toContain('is-open');
  });
});
