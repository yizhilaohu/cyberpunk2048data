// @vitest-environment happy-dom
/**
 * 评论的界面流程（用内存实现，不连网）：没配置后端时照常能用、发评论（三步）、改、删、回复、表态、评论篮、
 * 最近的评论的筛选、管理员登录改状态隐藏导出、全站暂停、诱捕字段和最短填写时间。
 */
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App.tsx';
import { createMemoryApi, type MemoryCommentsApi } from '../src/comments/memory.ts';
import type { CommentsApi } from '../src/comments/types.ts';
import { commentGuards } from '../src/components/Comments.tsx';
import { Providers, click, flush, getByText, queryByText, render } from './dom.tsx';

const ADMIN = { email: 'admin@test.local', password: 'pw' };
let mounted: { unmount(): Promise<void> } | null = null;

async function settle(n = 4) {
  for (let k = 0; k < n; k++) await flush();
}

async function openApp(hash: string, comments: CommentsApi | null | undefined) {
  localStorage.setItem('qidian.onboarded.v1', '1');
  history.replaceState(null, '', hash);
  const r = await render(
    <Providers comments={comments}>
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

/** 给输入框或多行框填字（原生 setter + input 事件，React 才收得到）。 */
async function fill(el: Element | null | undefined, value: string) {
  if (!(el instanceof HTMLTextAreaElement) && !(el instanceof HTMLInputElement)) throw new Error('不是输入框');
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function choose(el: Element | null | undefined, value: string) {
  if (!(el instanceof HTMLSelectElement)) throw new Error('不是下拉框');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await settle();
}

function button(root: ParentNode, text: string): HTMLButtonElement {
  const b = [...root.querySelectorAll<HTMLButtonElement>('button')].find((x) => x.textContent?.trim() === text);
  if (!b) throw new Error(`找不到按钮「${text}」`);
  return b;
}

function section(root: ParentNode, title: string): HTMLElement {
  const h = [...root.querySelectorAll('.cm-section .cm-title')].find((x) => x.textContent?.includes(title));
  if (!h) throw new Error(`找不到评论区「${title}」`);
  return h.closest('.cm-section') as HTMLElement;
}

/** 在一个评论区里写评论：点「写评论」→ 选类型、填内容（第一次还有称呼）→ 发送。 */
async function writeComment(sec: HTMLElement, body: string, opts: { type?: string; nickname?: string } = {}) {
  await click(button(sec, '写评论')); // 第 1 步
  await settle(2);
  const form = sec.querySelector('form.cm-composer')!;
  if (opts.type) await click(button(form, opts.type));
  await fill(form.querySelector('textarea'), body); // 第 2 步（称呼也在这一步）
  if (opts.nickname !== undefined) await fill(form.querySelector('.cm-nick input'), opts.nickname);
  await click(button(form, '发送')); // 第 3 步
  await settle();
}

function memory(): MemoryCommentsApi {
  return createMemoryApi({ admins: [ADMIN] });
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

describe('没配置评论后端', () => {
  it('节点页、终局页、方向页、最近的评论、管理页都照常打开，评论处写「评论暂未开放」；没有评论篮和表态', async () => {
    const { container } = await openApp('#/node/N3', null);
    expect(getByText(container, '台阶二', 'h1')).toBeTruthy();
    expect(container.querySelector('[data-slot="comments"]')!.textContent).toContain('评论暂未开放');
    expect(container.querySelector('.cm-basket-btn')).toBeNull();
    expect(container.querySelector('.cm-react')).toBeNull();
    expect(queryByText(container, '写评论', 'button')).toBeNull();
    for (const hash of ['#/ending/D9', '#/direction/D3', '#/comments', '#/admin', '#/basket']) {
      await go(hash);
      expect(container.querySelector('.cm-off')?.textContent, hash).toContain('评论暂未开放');
    }
    expect(container.querySelector('.pill-admin')).toBeNull();
  });

  it('没有评论层（没包 Provider）时也一样', async () => {
    const { container } = await openApp('#/node/N3', undefined);
    expect(container.querySelector('[data-slot="comments"]')!.textContent).toContain('评论暂未开放');
  });
});

describe('游客发评论、改、删、回复', () => {
  it('三步发出一条评论：第一次在同一步填称呼；称呼记在本机，下次不再问', async () => {
    const api = memory();
    const { container } = await openApp('#/node/N3', api);
    const sec = section(container, '评论');
    expect(sec.textContent).toContain('还没有评论');
    await writeComment(sec, '这一步的年份偏早，\n参考去年的行业报告。', { type: '年份偏早', nickname: '李工' });
    const rows = api.snapshot().comments;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ targetKey: 'node:N3', type: '年份偏早', nickname: '李工', body: '这一步的年份偏早，\n参考去年的行业报告。', targetDirections: ['D2'] });
    const item = sec.querySelector('.cm-item')!;
    expect(item.querySelector('.cm-name')!.textContent).toBe('李工');
    expect(item.querySelector('.cm-you')).not.toBeNull();
    expect(item.querySelector('.cm-type-chip')!.textContent).toBe('年份偏早');
    expect(item.querySelector('.cm-body')!.textContent).toBe('这一步的年份偏早，\n参考去年的行业报告。');
    expect(document.body.textContent).toContain('评论已发出');
    expect(sec.querySelector('.cm-title-n')!.textContent).toBe('1');
    expect(localStorage.getItem('qidian.nickname.v1')).toBe('李工');
    // 第二次：不再问称呼，写明以什么身份发言
    await click(button(sec, '写评论'));
    await settle(2);
    expect(sec.querySelector('.cm-nick')).toBeNull();
    expect(sec.querySelector('.cm-as')!.textContent).toContain('以「李工」的身份发言');
    expect(sec.querySelector('.cm-notice')!.textContent).toContain('评论公开可见');
  });

  it('不填称呼显示「游客-XXXX」；内容按纯文本显示，不解析 HTML', async () => {
    const api = memory();
    const { container } = await openApp('#/node/N3', api);
    await writeComment(section(container, '评论'), '<b>粗体</b><img src=x onerror=alert(1)>');
    const item = container.querySelector('.cm-item')!;
    expect(item.querySelector('.cm-name')!.textContent).toMatch(/^游客-[0-9A-F]{4}$/);
    expect(item.querySelector('.cm-body')!.textContent).toBe('<b>粗体</b><img src=x onerror=alert(1)>');
    expect(item.querySelector('.cm-body b, .cm-body img')).toBeNull();
  });

  it('改自己的评论（显示「已编辑」）；删掉没有回复的评论就不显示了', async () => {
    const api = memory();
    const { container } = await openApp('#/node/N3', api);
    const sec = section(container, '评论');
    await writeComment(sec, '原来的内容');
    await click(button(sec, '改'));
    await fill(sec.querySelector('form.cm-edit textarea'), '改过的内容');
    await click(button(sec, '保存'));
    await settle();
    expect(sec.querySelector('.cm-body')!.textContent).toBe('改过的内容');
    expect(sec.querySelector('.cm-edited')).not.toBeNull();
    await click(button(sec, '删除'));
    expect(sec.querySelector('.cm-confirm')!.textContent).toContain('确定删除');
    await click(sec.querySelector('.cm-confirm .is-danger'));
    await settle();
    expect(sec.querySelector('.cm-item')).toBeNull();
    expect(api.snapshot().comments[0]).toMatchObject({ deleted: true, body: '' });
  });

  it('回复只有一层；有回复的评论删掉后留一个「已删除」的位置', async () => {
    const api = memory();
    api.seed([{ id: 'other', authorId: 'someone-else-0001', targetIds: ['N3'], targetDirections: ['D2'], type: '质疑', body: '别人的评论', nickname: '陈老师' }]);
    const { container } = await openApp('#/node/N3', api);
    const sec = section(container, '评论');
    const theirs = sec.querySelector('[data-comment="other"]')!;
    expect(queryByText(theirs, '改', 'button')).toBeNull(); // 别人的评论没有改和删
    await click(button(theirs, '回复'));
    await settle(2);
    const form = theirs.querySelector('form.cm-composer.is-reply')!;
    expect(form.querySelector('.cm-types')).toBeNull(); // 回复不选类型
    await fill(form.querySelector('textarea'), '我同意');
    await click(button(form, '回复'));
    await settle();
    const reply = sec.querySelector('.cm-replies .cm-item')!;
    expect(reply.textContent).toContain('我同意');
    expect(queryByText(reply, '回复', 'button')).toBeNull(); // 回复下面不能再回复
    expect(api.snapshot().comments.find((c) => c.parentId === 'other')).toMatchObject({ targetKey: 'node:N3', type: null });
    // 原作者删掉了有回复的评论：回复还在，原评论处显示「已删除」
    await mounted!.unmount();
    const api2 = memory();
    api2.seed([
      { id: 'p', authorId: 'someone-else-0001', targetIds: ['N3'], type: '质疑', body: '', deleted: true, createdAt: '2026-12-01T00:00:00Z' },
      { id: 'q', parentId: 'p', authorId: 'someone-else-0002', targetIds: ['N3'], body: '回复还在', createdAt: '2026-12-02T00:00:00Z' },
    ]);
    const again = await openApp('#/node/N3', api2);
    const s2 = section(again.container, '评论');
    expect(s2.querySelector('[data-comment="p"] .cm-body.is-deleted')!.textContent).toBe('（已删除）');
    expect(s2.querySelector('[data-comment="q"]')!.textContent).toContain('回复还在');
  });

  it('诱捕字段被填上时装作发出，其实什么也不发；填得太快会提示', async () => {
    const api = memory();
    const { container } = await openApp('#/node/N3', api);
    const sec = section(container, '评论');
    await click(button(sec, '写评论'));
    await settle(2);
    let form = sec.querySelector('form.cm-composer')!;
    await fill(form.querySelector('input[name="website"]'), 'http://spam.example');
    await fill(form.querySelector('textarea'), '机器人');
    await click(button(form, '发送'));
    await settle();
    expect(api.snapshot().comments).toHaveLength(0);
    commentGuards.minFillMs = 60_000;
    await click(button(sec, '写评论'));
    await settle(2);
    form = sec.querySelector('form.cm-composer')!;
    await fill(form.querySelector('textarea'), '手太快');
    await click(button(form, '发送'));
    await settle();
    expect(form.querySelector('.cm-error')!.textContent).toContain('发得太快');
    expect(api.snapshot().comments).toHaveLength(0);
  });
});

describe('表态和小标记', () => {
  it('合理 / 存疑：点一下投、点另一个改投、再点一次撤回；节点卡上的小标记跟着变', async () => {
    const api = memory();
    const { container } = await openApp('#/node/N5', api);
    const bar = section(container, '评论').querySelector('.cm-react')!;
    const agree = bar.querySelector<HTMLButtonElement>('.is-agree')!;
    const doubt = bar.querySelector<HTMLButtonElement>('.is-doubt')!;
    await click(agree);
    await settle();
    expect(agree.getAttribute('aria-pressed')).toBe('true');
    expect(agree.textContent).toContain('1');
    await click(doubt);
    await settle();
    expect(agree.getAttribute('aria-pressed')).toBe('false');
    expect(doubt.getAttribute('aria-pressed')).toBe('true');
    expect((await api.stats()).get('node:N5')).toEqual({ comments: 0, agree: 0, doubt: 1 });
    // 清单上的小标记
    await go('#/');
    const rowBadge = [...container.querySelectorAll('.node-row')].find((r) => r.textContent?.includes('世界模型可交互'))?.querySelector('.cm-badge');
    expect(rowBadge?.textContent).toContain('存疑 1');
    await go('#/node/N5');
    const doubt2 = section(container, '评论').querySelector<HTMLButtonElement>('.cm-react .is-doubt')!;
    await click(doubt2);
    await settle();
    expect(doubt2.getAttribute('aria-pressed')).toBe('false');
    expect((await api.stats()).get('node:N5') ?? { comments: 0, agree: 0, doubt: 0 }).toEqual({ comments: 0, agree: 0, doubt: 0 });
  });

  it('终局页、方向页、逐张看的卡片、预览面板上都有评论', async () => {
    const api = memory();
    const { container } = await openApp('#/ending/D9', api);
    expect(section(container, '对这个终局的评论')).toBeTruthy();
    await writeComment(section(container, '对这个终局的评论'), '终局的评论');
    expect(api.snapshot().comments[0]!.targetKey).toBe('ending:D9');
    await go('#/direction/D3');
    expect(section(container, '对这个方向的评论')).toBeTruthy();
    await go('#/');
    const link = [...container.querySelectorAll<HTMLAnchorElement>('.node-row-link')].find((a) => a.textContent === '世界模型可交互')!;
    await click(link);
    await settle();
    expect(document.querySelector('.peek .peek-comments .cm-inline-open')).not.toBeNull();
  });
});

describe('逐张看', () => {
  it('卡片上有评论数、表态和评论篮；点「评论」展开评论区', async () => {
    localStorage.setItem('qidian.selection.v1', 'd=D3');
    const api = memory();
    api.seed([{ targetIds: ['N5'], targetDirections: ['D3'], type: '质疑', body: '卡片上的评论' }]);
    const { container } = await openApp('#/cards?by=mine', api);
    const card = container.querySelector('.qcard')!;
    expect(card.querySelector('.qcard-name')!.textContent).toBe('世界模型可交互');
    expect(card.querySelector('.qcard-top .cm-badge')!.textContent).toContain('1');
    expect(card.querySelector('.qcard-comments .cm-basket-btn')).not.toBeNull();
    await click(card.querySelector('.qcard-comments .cm-inline-open'));
    await settle();
    expect(card.querySelector('.cm-section.is-compact')!.textContent).toContain('卡片上的评论');
  });
});

describe('评论篮', () => {
  it('放两个节点进篮子，对这一组写评论；篮子记在本机', async () => {
    const api = memory();
    const { container } = await openApp('#/node/N3', api);
    await click(container.querySelector('.node-actions .cm-basket-btn'));
    expect(container.querySelector('.cm-basket-bar')!.textContent).toContain('再放一个');
    await go('#/node/N1');
    await click(container.querySelector('.node-actions .cm-basket-btn'));
    expect(container.querySelector('.cm-basket-bar')!.textContent).toContain('去写评论');
    expect(JSON.parse(localStorage.getItem('qidian.basket.v1')!)).toEqual(['N3', 'N1']);
    await go('#/basket');
    expect(container.querySelectorAll('.node-list .node-row')).toHaveLength(2);
    await writeComment(section(container, '对这一组节点的评论'), '这两个是一回事', { type: '疑似重复' });
    expect(api.snapshot().comments[0]).toMatchObject({ targetKind: 'group', targetIds: ['N1', 'N3'], targetKey: 'group:N1,N3', type: '疑似重复' });
    // 节点页上提示「另有 1 条评论是对含有它的一组节点写的」
    await go('#/node/N3');
    expect(container.querySelector('.cm-groups')!.textContent).toContain('另有 1 条评论');
    expect(container.querySelector<HTMLAnchorElement>('.cm-groups a')!.getAttribute('href')).toBe('#/basket?ids=N1%2CN3');
  });
});

describe('最近的评论', () => {
  it('按方向、终局、类型、状态筛选；回复跟着原评论的类型和状态', async () => {
    const api = memory();
    api.seed([
      { id: 'a', targetIds: ['N3'], targetDirections: ['D2'], type: '质疑', body: '对台阶二的质疑', createdAt: '2026-12-01T00:00:00Z' },
      { id: 'b', targetIds: ['N11'], targetDirections: ['D4'], type: '年份偏早', status: '已采纳', body: '对终点的年份', createdAt: '2026-12-02T00:00:00Z' },
      { id: 'c', parentId: 'b', targetIds: ['N11'], targetDirections: ['D4'], body: '对终点的回复', createdAt: '2026-12-03T00:00:00Z' },
    ]);
    const { container } = await openApp('#/comments', api);
    const bodies = () => [...container.querySelectorAll('.cm-recent .cm-body')].map((b) => b.textContent);
    expect(bodies()).toEqual(['对终点的回复', '对终点的年份', '对台阶二的质疑']);
    const selects = container.querySelectorAll('.cm-filters select');
    await choose(selects[2], '年份偏早');
    expect(location.hash).toContain('type=');
    expect(bodies()).toEqual(['对终点的回复', '对终点的年份']);
    await go('#/comments?ending=D9');
    expect(bodies()).toEqual(['对终点的回复', '对终点的年份']);
    await go('#/comments?dir=D2');
    expect(bodies()).toEqual(['对台阶二的质疑']);
    await go(`#/comments?status=${encodeURIComponent('已采纳')}`);
    expect(bodies()).toEqual(['对终点的回复', '对终点的年份']);
    expect(container.querySelector('.cm-recent .cm-target')!.textContent).toContain('回复了节点：终点门槛');
  });
});

describe('管理员', () => {
  it('登录后顶栏出现「管理」；能改状态、隐藏、导出；隐藏的游客看不到', async () => {
    const api = memory();
    api.seed([
      { id: 'a', authorId: 'guest-0001', targetIds: ['N3'], targetDirections: ['D2'], type: '质疑', body: '要处理的评论', createdAt: '2026-12-01T00:00:00Z' },
      { id: 'b', authorId: 'guest-0002', targetIds: ['N5'], targetDirections: ['D3'], type: '其他', body: '广告内容', createdAt: '2026-12-02T00:00:00Z' },
    ]);
    const { container } = await openApp('#/admin', api);
    expect(getByText(container, '管理员登录', 'h1')).toBeTruthy();
    const [email, password] = [...container.querySelectorAll<HTMLInputElement>('.admin-login input')];
    await fill(email, ADMIN.email);
    await fill(password, 'wrong');
    await click(button(container, '登录'));
    await settle();
    expect(container.querySelector('.admin-login .cm-error')!.textContent).toContain('邮箱或密码不对');
    await fill(password, ADMIN.password);
    await click(button(container, '登录'));
    await settle();
    expect(getByText(container, '评论管理', 'h1')).toBeTruthy();
    expect(document.querySelector('.pill-admin')).not.toBeNull();
    // 改状态
    const itemA = container.querySelector('[data-comment="a"]')!;
    await choose(itemA.querySelector('.cm-status-pick select'), '已采纳');
    expect(api.snapshot().comments.find((c) => c.id === 'a')!.status).toBe('已采纳');
    expect(container.querySelector('[data-comment="a"] .cm-status')!.textContent).toBe('已采纳');
    // 隐藏
    await click(button(container.querySelector('[data-comment="b"]')!, '隐藏'));
    await settle();
    expect(api.snapshot().comments.find((c) => c.id === 'b')!.hidden).toBe(true);
    expect(container.querySelector('[data-comment="b"] .cm-hidden-tag')).not.toBeNull();
    // 只看隐藏的
    await click(button(container.querySelector('.cm-filters')!, '只看隐藏'));
    expect([...container.querySelectorAll('.cm-recent [data-comment]')].map((x) => x.getAttribute('data-comment'))).toEqual(['b']);
    // 导出（浏览器下载换成假的：happy-dom 不认 download 属性，会真的跳到 blob 地址）
    const blobs: Blob[] = [];
    const files: string[] = [];
    const orig = { create: URL.createObjectURL, revoke: URL.revokeObjectURL, click: HTMLAnchorElement.prototype.click };
    URL.createObjectURL = (b: Blob) => (blobs.push(b), 'blob:x');
    URL.revokeObjectURL = () => undefined;
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      files.push(this.download);
    };
    try {
      await click(button(container, '导出 xlsx'));
      await settle(8);
      expect(blobs).toHaveLength(1);
      expect(blobs[0]!.size).toBeGreaterThan(1000);
      expect(files).toHaveLength(1);
      expect(files[0]).toMatch(/^评论导出-\d{8}\.xlsx$/);
      expect(document.body.textContent).toContain('导出了 1 条评论');
    } finally {
      URL.createObjectURL = orig.create;
      URL.revokeObjectURL = orig.revoke;
      HTMLAnchorElement.prototype.click = orig.click;
    }
    // 退出登录后（游客）看不到被隐藏的
    await click(button(container, '退出登录'));
    await settle();
    await go('#/comments');
    expect([...container.querySelectorAll('.cm-recent [data-comment]')].map((x) => x.getAttribute('data-comment'))).toEqual(['a']);
    expect(document.querySelector('.pill-admin')).toBeNull();
  });

  it('全站暂停后，游客的写评论框和表态都停用；管理员照常', async () => {
    const api = memory();
    await api.signInAdmin(ADMIN.email, ADMIN.password);
    await api.setPaused(true);
    await api.signOut();
    const { container } = await openApp('#/node/N3', api);
    const sec = section(container, '评论');
    for (const b of sec.querySelectorAll<HTMLButtonElement>('.cm-react-btn')) expect(b.disabled).toBe(true);
    await click(button(sec, '写评论'));
    await settle(2);
    expect(sec.querySelector('.cm-paused')!.textContent).toContain('暂停');
    expect(sec.querySelector('form.cm-composer')).toBeNull();
  });
});
