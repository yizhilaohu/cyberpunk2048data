// @vitest-environment happy-dom
/**
 * 第三部分的交互：起步页、顶栏三个标签和浏览全图的切换、概览（选没选方向都一样）、「我的方向」页、
 * 三档开关在各处的效果、相关度标签的原因、逐张看的关联小图、互斥和认不出的关系。
 */
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App.tsx';
import { OverviewPage } from '../src/pages/OverviewPage.tsx';
import { Providers, click, flush, getByText, queryByText, render } from './dom.tsx';
import { EDGES, type N } from './fixtures.ts';

let mounted: { unmount(): Promise<void> } | null = null;

async function cleanup() {
  await mounted?.unmount();
  mounted = null;
  document.body.innerHTML = '';
}

async function openApp(hash: string, opts: { over?: Parameters<typeof Providers>[0]['over']; selection?: string; tiers?: string; fresh?: boolean } = {}) {
  if (opts.selection !== undefined) localStorage.setItem('qidian.selection.v1', opts.selection);
  if (opts.tiers !== undefined) localStorage.setItem('qidian.tiers.v1', opts.tiers);
  if (!opts.fresh) localStorage.setItem('qidian.onboarded.v1', '1');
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

/** 换地址（像点了链接一样），等路由和跳转都走完。 */
async function go(hash: string) {
  await act(async () => {
    location.hash = hash;
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
  await flush();
  await flush();
}

function setViewport(width: number) {
  const w = window as unknown as { happyDOM?: { setViewport(v: { width: number; height: number }): void } };
  w.happyDOM?.setViewport({ width, height: 800 });
}

const MUTEX_EDGES: N[] = [
  ...EDGES,
  { id: 'E90', from: 'N6', relation: '互斥', to: 'N12', reason: '语音普及和孤立节点不能同时成立', group: '1 经济与分配' },
  { id: 'E91', from: 'N12', relation: '奇怪的关系', to: 'N4', reason: '数据里新出现的关系', group: '1 经济与分配' },
];

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe('起步页', () => {
  it('第一次来、没选过方向：首页是三选一的起步页，每个一句话', async () => {
    const { container } = await openApp('#/', { fresh: true });
    expect(getByText(container, '您想从哪里看起', 'h1')).toBeTruthy();
    const choices = [...container.querySelectorAll<HTMLAnchorElement>('.start-choice')];
    expect(choices.map((c) => c.querySelector('.start-title')!.textContent)).toEqual(['我有专业方向', '我关心某种未来', '先随便看看']);
    expect(choices.map((c) => c.getAttribute('href'))).toEqual(['#/select?first=1', '#/endings', '#/']);
    expect(choices.every((c) => (c.querySelector('.start-desc')!.textContent ?? '').length > 8)).toBe(true);
  });

  it('「先随便看看」进概览，之后首页不再出起步页', async () => {
    const { container } = await openApp('#/', { fresh: true });
    await click(getByText(container, '先随便看看', '.start-choice'));
    await flush();
    expect(localStorage.getItem('qidian.onboarded.v1')).toBe('1');
    expect(getByText(container, '图里有什么', 'h2')).toBeTruthy();
    expect(container.querySelector('.page-start')).toBeNull();
    await cleanup();
    const again = await openApp('#/', { fresh: true });
    expect(again.container.querySelector('.page-start')).toBeNull();
  });

  it('「我有专业方向」去选择器，选好后落到「我的方向」；「我关心某种未来」去浏览全图的终局', async () => {
    const { container } = await openApp('#/', { fresh: true });
    await click(getByText(container, '我有专业方向', '.start-choice'));
    await go('#/select?first=1');
    expect(getByText(container, '选择您的专业方向', 'h1')).toBeTruthy();
    // 方向和技能的区别写在选择器顶上；每棵树标题下一句话。
    expect(container.querySelector('.kind-explainer')!.textContent).toContain('判断这件事要懂哪门学问');
    const kindOf = (title: string) => container.querySelector(`.tree[aria-label="${title}"] .tree-kind`)!.textContent;
    expect(kindOf('产业线')).toBe('这一栏选的是「方向」：这件事属于哪个领域。');
    expect(kindOf('社会议题线')).toBe('这一栏选的是「方向」：这件事属于哪个领域。');
    expect(kindOf('学科线')).toBe('这一栏选的是「技能」：判断这件事要懂哪门学问。');
    await click(container.querySelector('button[aria-label="展开机器人"]'));
    await click(getByText(container, '本体', 'label').closest('label')!.querySelector('input'));
    await click(container.querySelector('.action-bar .btn-primary'));
    await flush();
    expect(location.hash).toBe('#/mine');
    expect(getByText(container, '我的方向', 'h1')).toBeTruthy();
    await cleanup();

    localStorage.clear();
    const b = await openApp('#/', { fresh: true });
    await click(getByText(b.container, '我关心某种未来', '.start-choice'));
    await go('#/endings');
    expect(b.container.querySelector('.explore-seg a[aria-current="page"]')!.textContent).toBe('终局');
  });

  it('分享来的节点链接照常打开，不拦；之后回首页也不再出起步页', async () => {
    const { container } = await openApp('#/node/N3', { fresh: true });
    expect(getByText(container, '台阶二', 'h1')).toBeTruthy();
    await go('#/');
    expect(container.querySelector('.page-start')).toBeNull();
    expect(getByText(container, '图里有什么', 'h2')).toBeTruthy();
  });

  it('「重新看起步页」随时能回去（页脚和概览底部都有）', async () => {
    const { container } = await openApp('#/', { selection: 'd=D3' });
    expect(container.querySelectorAll('a[href="#/start"]').length).toBeGreaterThanOrEqual(2);
    await go('#/start');
    expect(getByText(container, '您想从哪里看起', 'h1')).toBeTruthy();
  });

  it('打开带选择的分享链接：带上方向、存到本机、去掉地址里的参数，落到「我的方向」', async () => {
    const { container } = await openApp('#/?d=S1&k=K1', { fresh: true });
    expect(localStorage.getItem('qidian.selection.v1')).toBe('d=S1&k=K1');
    expect(location.hash).toBe('#/mine');
    expect(getByText(container, '已按链接带上一套专业方向').textContent).toContain('2 个方向、1 个技能');
    expect(getByText(container, '我的方向', 'h1')).toBeTruthy();
  });
});

describe('顶栏和浏览全图', () => {
  it('顶栏只有三个标签；右上角是「改方向」和已选个数', async () => {
    const { container } = await openApp('#/', { selection: 'd=D3' });
    expect([...container.querySelectorAll('.topnav .pill')].map((a) => a.textContent)).toEqual(['我的方向', '浏览全图', '概览', '接入 AI 助手']);
    const edit = container.querySelector('.topbar-tools a.pill-strong')!;
    expect(edit.getAttribute('href')).toBe('#/select');
    expect(edit.textContent).toContain('改方向');
    expect(edit.textContent).toContain('1');
  });

  it('四种看法用分段链接切换，切换记在地址里；旧地址照常落到对应的看法', async () => {
    const { container } = await openApp('#/endings');
    const current = () => container.querySelector('.explore-seg a[aria-current="page"]')?.textContent;
    expect([...container.querySelectorAll('.explore-seg a')].map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['终局', '#/endings'],
      ['分类', '#/browse'],
      ['年份', '#/years'],
      ['全景', '#/map'],
    ]);
    expect(current()).toBe('终局');
    expect(container.querySelector('.topnav .pill[aria-current="page"]')!.textContent).toBe('浏览全图');
    await go('#/years');
    expect(current()).toBe('年份');
    await go('#/browse');
    expect(current()).toBe('分类');
  });

  it('#/explore 跳到上次看的那种看法；顶栏「浏览全图」也直接指向它', async () => {
    const { container } = await openApp('#/years');
    await go('#/overview-not-a-page');
    await go('#/explore');
    expect(location.hash).toBe('#/years');
    expect(container.querySelector('.topnav .pill:nth-child(2)')!.getAttribute('href')).toBe('#/years');
  });

  it('子页面的面包屑从「浏览全图 › 那种看法」开始', async () => {
    const { container } = await openApp('#/ending/D9');
    expect([...container.querySelectorAll('.crumbs a')].slice(0, 2).map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['浏览全图', '#/explore'],
      ['终局', '#/endings'],
    ]);
    await go('#/year/2033');
    expect([...container.querySelectorAll('.crumbs a')].slice(0, 2).map((a) => a.textContent)).toEqual(['浏览全图', '年份']);
    await go('#/node/N5');
    expect([...container.querySelectorAll('.crumbs a')].slice(0, 2).map((a) => a.textContent)).toEqual(['浏览全图', '分类']);
  });

  it('全景图带 focus 的旧地址照常打开', async () => {
    setViewport(1280);
    const { container } = await openApp('#/map?focus=N5');
    expect(container.querySelector('.explore-seg a[aria-current="page"]')!.textContent).toBe('全景');
    expect(container.querySelector('.map-selection')!.textContent).toContain('世界模型可交互');
    setViewport(1024);
  });
});

describe('概览', () => {
  it('选没选方向看到的完全一样；没有相关度标签', async () => {
    const a = await render(
      <Providers>
        <OverviewPage />
      </Providers>,
    );
    // React 的 useId 每次渲染编号不同，比较前抹掉。
    const html = (el: HTMLElement) => el.innerHTML.replace(/_r_[0-9a-z]+_/g, '_r_');
    const without = html(a.container);
    await a.unmount();
    localStorage.setItem('qidian.selection.v1', 'd=D3&k=K1');
    localStorage.setItem('qidian.tiers.v1', '1,2,3');
    const b = await render(
      <Providers>
        <OverviewPage />
      </Providers>,
    );
    expect(html(b.container)).toBe(without);
    expect(b.container.querySelector('.tier')).toBeNull();
    // 只介绍和分析整张图：类型、现状、关系的分布都在。
    expect([...b.container.querySelectorAll('.dist-title')].map((h) => h.textContent)).toEqual(['节点的类型', '节点的现状', '连线的关系']);
    await b.unmount();
  });
});

describe('我的方向', () => {
  it('没选方向时给一个明显的入口', async () => {
    const { container } = await openApp('#/mine');
    expect(getByText(container, '先选您的专业方向', 'h2')).toBeTruthy();
    expect(container.querySelector('.page-mine')).toBeNull();
    expect(container.querySelector('a.btn-primary[href="#/select"]')).not.toBeNull();
  });

  it('三档是开关，默认只开直接相关，每档有一句人话，关联档写明可能不准', async () => {
    const { container } = await openApp('#/mine', { selection: 'd=D3' });
    const toggles = [...container.querySelectorAll<HTMLButtonElement>('.tier-toggle')];
    expect(toggles.map((t) => t.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false']);
    expect(toggles.map((t) => t.querySelector('.anum')!.getAttribute('data-value'))).toEqual(['3', '0', '2']);
    expect(toggles.every((t) => (t.querySelector('.tt-note')!.textContent ?? '').length > 6)).toBe(true);
    expect(toggles[1]!.textContent).toContain('关联是按历史年表推出来的，可能不准');
    // 最后一档不能关。
    expect(toggles[0]!.disabled).toBe(true);
  });

  it('按方向分组成卡片，默认收起；展开是一行按年份排的卡片，有方向时间线的能切到时间线', async () => {
    const { container } = await openApp('#/mine', { selection: 'd=D3' });
    const cards = [...container.querySelectorAll('.dir-card')];
    expect(cards.length).toBe(1);
    const head = cards[0]!.querySelector('.dir-head')!;
    expect(head.getAttribute('aria-expanded')).toBe('false');
    expect(head.textContent).toContain('世界模型');
    await click(head);
    expect(head.getAttribute('aria-expanded')).toBe('true');
    const names = () => [...cards[0]!.querySelectorAll('.tl-card .tl-name')].map((n) => n.textContent);
    expect(names()).toEqual(['方向阶梯零级', '方向阶梯一级', '世界模型可交互']);
    // 相关度标签点一下看为什么。
    const chip = cards[0]!.querySelector<HTMLButtonElement>('.tier-btn')!;
    await click(chip);
    expect(cards[0]!.querySelector('.tier-pop')!.textContent).toBe('直接：它的主方向「世界模型」是你选的。');
    await click(getByText(cards[0] as HTMLElement, '时间线', '.seg button'));
    expect(names()).toEqual(['方向阶梯零级', '方向阶梯一级']);
  });

  it('打开上下游：存到本机，多出上下游的方向卡片；搜索、逐张看、全景图的「与我相关」都跟着变', async () => {
    const { container } = await openApp('#/mine', { selection: 'd=D3' });
    await click(container.querySelectorAll('.tier-toggle')[2]);
    expect(localStorage.getItem('qidian.tiers.v1')).toBe('1,3');
    expect([...container.querySelectorAll('.dir-title')].map((t) => t.textContent).sort()).toEqual(['世界模型', '语音']);
    // 列表页上的范围条写着现在算哪几档。
    await go('#/hubs');
    expect(container.querySelector('.scope-bar')!.textContent).toContain('现在算直接和上下游相关');
    // 逐张看：N5、N9、N10 加上 N6、N11。
    await go('#/cards?by=mine');
    expect(container.querySelector('.deck-count')!.textContent).toContain('/ 5 张');
    await cleanup();
    const only = await openApp('#/cards?by=mine', { selection: 'd=D3', tiers: '1' });
    expect(only.container.querySelector('.deck-count')!.textContent).toContain('/ 3 张');
    await cleanup();
    // 全景图（窄屏）每个带写「与我相关」几个。
    setViewport(375);
    const mineCount = async (tiers: string) => {
      const r = await openApp('#/map?mine=1', { selection: 'd=D3', tiers });
      const n = [...r.container.querySelectorAll('.band-mine .num')].reduce((a, x) => a + Number(x.textContent), 0);
      await cleanup();
      return n;
    };
    const direct = await mineCount('1');
    const wide = await mineCount('1,3');
    expect(wide).toBeGreaterThan(direct);
    setViewport(1024);
  });

  it('选技能：打开关联相关后，节点上写明是怎么推出来的', async () => {
    const { container } = await openApp('#/mine', { selection: 'k=K1' });
    expect(container.querySelector('.dir-card')).toBeNull();
    await click(container.querySelectorAll('.tier-toggle')[1]);
    const card = container.querySelector('.dir-card')!;
    await click(card.querySelector('.dir-head'));
    await click(card.querySelector('.tier-btn'));
    expect(card.querySelector('.tier-pop')!.textContent).toContain('在历史年表里和你选的「强化学习」一起出现过 5 次');
    expect(container.querySelector('.summary-brought')!.textContent).toContain('世界模型');
  });

  it('年份密度条：点一段只看那几年，再点取消；「按年份排」是另一种视图', async () => {
    const { container } = await openApp('#/mine', { selection: 'd=D3' });
    const seg = getByText(container, '2031–35', '.yfilter-seg').closest('button')!;
    await click(seg);
    expect(location.hash).toContain('years=2031-2035');
    expect(container.querySelector('.mine-bar .section-title')!.textContent).toContain('1 个节点');
    await click(container.querySelector('.yfilter-seg[aria-pressed="true"]'));
    expect(location.hash).not.toContain('years=');
    await click(getByText(container, '按年份排', '.seg button'));
    expect(location.hash).toContain('view=years');
    expect(container.querySelector('.dir-card')).toBeNull();
    expect(container.querySelector('.th-group, .node-row')).not.toBeNull();
  });
});

describe('逐张看的关联小图', () => {
  it('每张卡片带关联小图；点一张小卡片在原地预览，能跳到它，也能回到队列，进度不丢', async () => {
    const { container } = await openApp('#/cards?by=mine', { selection: 'd=D3' });
    expect(container.querySelector('.qcard-name')!.textContent).toBe('世界模型可交互');
    const inCards = [...container.querySelectorAll('.mini-in .mini-card')];
    expect(inCards.map((c) => c.querySelector('.mini-card-name')!.textContent)).toEqual(['语音普及']);
    expect(inCards[0]!.textContent).toContain('促进这张');
    const outCard = container.querySelector('.mini-out .mini-card')!;
    expect(outCard.className).toContain('rel-pre');
    expect(outCard.textContent).toContain('以这张为前提');
    await click(inCards[0]!.querySelector('button'));
    await flush();
    const preview = container.querySelector('.mini-preview')!;
    expect(preview.textContent).toContain('语音普及的达成标准');
    expect(preview.textContent).toContain('语音促进世界模型');
    expect(getByText(preview as HTMLElement, '跳到这张', 'a').getAttribute('href')).toBe('#/node/N6?deck=mine');
    await click(getByText(preview as HTMLElement, '回到队列', 'button'));
    expect(container.querySelector('.mini-preview')).toBeNull();
    expect(container.querySelector('.deck-count')!.textContent).toContain('第 1 / 3 张');
    // 跳到节点页：顶上有「回到逐张看」。
    await go('#/node/N6?deck=mine');
    expect(getByText(container, '回到逐张看', 'a').getAttribute('href')).toBe('#/cards?by=mine');
  });

  it('阶梯上的节点：图上方写它在阶梯里的位置', async () => {
    const { container } = await openApp('#/cards?by=mine', { selection: 'd=D2' });
    expect(container.querySelector('.qcard-name')!.textContent).toBe('台阶二');
    expect(container.querySelector('.mini-ladder')!.textContent).toContain('「门槛甲」阶梯的第 2 / 2 级');
  });
});

describe('互斥和认不出的关系', () => {
  it('节点页：互斥单列「与它互斥」，不进来路去路；认不出的关系写「其它关系」，不崩', async () => {
    const { container } = await openApp('#/node/N12', { over: { edges: MUTEX_EDGES } });
    const mutex = container.querySelector('.lg-mutex')!;
    expect(mutex.textContent).toContain('与它互斥');
    expect(mutex.textContent).toContain('语音普及');
    expect(mutex.querySelector('.lg-card')!.className).toContain('rel-mut');
    expect(container.querySelector('.lg-in')!.textContent).not.toContain('语音普及');
    const out = container.querySelector('.lg-out .lg-card')!;
    expect(out.className).toContain('rel-other');
    expect(out.textContent).toContain('其它关系');
    expect(out.textContent).toContain('挂接事件');
    expect(container.querySelector('.local-graph .card-sub')!.textContent).toContain('互斥 1 条');
  });

  it('预览面板和逐张看的小图里也单列互斥', async () => {
    const { container } = await openApp('#/cards?by=mine', { over: { edges: MUTEX_EDGES }, selection: 'k=K3' });
    expect(container.querySelector('.qcard-name')!.textContent).toBe('语音普及');
    const mut = container.querySelector('.mini-mut')!;
    expect(mut.textContent).toContain('与它互斥');
    expect(mut.textContent).toContain('孤立节点');
    expect(container.querySelector('.mini-out')!.textContent).not.toContain('孤立节点');
    // 在节点页点互斥那一组里的节点，先出预览；预览里也单列「互斥」。
    await go('#/node/N6');
    await click(container.querySelector('.lg-mutex .lg-card-name'));
    await flush();
    const peek = document.querySelector('.peek.is-open')!;
    expect(peek.querySelector('.peek-name')!.textContent).toBe('孤立节点');
    expect(getByText(peek as HTMLElement, '与它互斥', '.peek-flow-label').textContent).toContain('1');
  });

  it('全景图的图例里有互斥', async () => {
    setViewport(1280);
    const { container } = await openApp('#/map');
    expect(container.querySelector('.map-legend')!.textContent).toContain('互斥');
    expect(queryByText(container, '互斥', '.map-legend .lg-item')!.querySelector('.lg-mut')).not.toBeNull();
    setViewport(1024);
  });
});
