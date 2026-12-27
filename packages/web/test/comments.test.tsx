// @vitest-environment happy-dom
/**
 * 评论的界面流程（用内存实现，不连网）：没配置后端时照常能用、发评论（三步）、改、删、回复、表态、评论篮、
 * 最近的评论的筛选、管理员登录改状态隐藏导出、全站暂停、诱捕字段和最短填写时间。
 */
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App.tsx';
import { createMemoryApi, type MemoryCommentsApi } from '../src/comments/memory.ts';
import { CommentsError, MSG, type CommentRow, type CommentsApi, type NewComment } from '../src/comments/types.ts';
import { commentGuards } from '../src/components/Comments.tsx';
import { Providers, click, flush, getByText, queryByText, render } from './dom.tsx';

const ADMIN = { email: 'admin@test.local', password: 'pw' };
let mounted: { unmount(): Promise<void> } | null = null;

async function settle(n = 4) {
  for (let k = 0; k < n; k++) await flush();
}

/** 一直等到条件成立（最多约 2 秒）。 */
async function until(cond: () => boolean, ms = 2000) {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) {
    await flush();
    await act(async () => new Promise((r) => setTimeout(r, 10)));
  }
}

async function openApp(hash: string, comments: CommentsApi | null | undefined, over?: Parameters<typeof Providers>[0]['over']) {
  localStorage.setItem('qidian.onboarded.v1', '1');
  history.replaceState(null, '', hash);
  const r = await render(
    <Providers comments={comments} over={over}>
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
    expect(item.querySelector('.cm-sending')).toBeNull(); // 发出去了，不再标「发送中」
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
    // 管理页不带 tab 是「审核」；评论管理在 tab=comments（页脚的「评论管理」就链到这里）
    const { container } = await openApp('#/admin?tab=comments', api);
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
      await until(() => blobs.length > 0); // 生成 xlsx 要先按需载入写入代码，满载时慢一些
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

describe('次数限制的开关（管理页）', () => {
  const row = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>('.admin-switch .toggle-row')].find((x) => x.textContent!.includes('限制游客写的次数'))!;

  it('平时关着；管理员能打开、再关掉，存进数据库', async () => {
    const api = memory();
    await api.signInAdmin(ADMIN.email, ADMIN.password);
    const { container } = await openApp('#/admin?tab=comments', api);
    await settle();
    const box = () => row(container).querySelector('input')!;
    expect(box().checked).toBe(false);
    expect(row(container).textContent).toContain('平时关着，不限次数');
    await click(box());
    await settle();
    expect(box().checked).toBe(true);
    expect((await api.getSettings()).rateLimited).toBe(true);
    await click(box());
    await settle();
    expect((await api.getSettings()).rateLimited).toBe(false);
  });

  it('数据库还没升级：开关点不动，写明现在一直限着、限多少', async () => {
    const inner = memory();
    await inner.signInAdmin(ADMIN.email, ADMIN.password);
    const api = { ...inner, getSettings: async () => ({ paused: false, inviteOnly: false, rateLimited: null }) };
    const { container } = await openApp('#/admin?tab=comments', api);
    await settle();
    expect(row(container).querySelector('input')!.disabled).toBe(true);
    expect(row(container).querySelector('input')!.checked).toBe(true);
    expect(row(container).textContent).toContain('第八份迁移还没执行');
    expect(row(container).textContent).toContain('评论每 10 分钟 10 条、每天 60 条');
  });

  it('开关没读到（网络抖了）：点不动，说还没读到，不说成数据库没升级', async () => {
    const inner = memory();
    await inner.signInAdmin(ADMIN.email, ADMIN.password);
    const api = { ...inner, getSettings: async () => Promise.reject(new CommentsError('network', MSG.network)) };
    const { container } = await openApp('#/admin?tab=comments', api);
    await settle();
    expect(row(container).querySelector('input')!.disabled).toBe(true);
    expect(row(container).querySelector('input')!.checked).toBe(false);
    expect(row(container).textContent).toContain('还没读到');
    expect(row(container).textContent).not.toContain('还没升级');
  });
});

/** 一个可以手动放行的请求：resolve/reject 之前一直挂着（模拟慢网络）。 */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}

const TOMBS = [
  { kind: '节点', id: 'N90', content: '旧的台阶', action: '合并', merged_into: 'N3', change_log: '和 N3 是同一步' },
  { kind: '节点', id: 'N92', content: '删掉的节点', action: '删除', change_log: '审阅：现状已达成，删除' },
  { kind: '连线', id: 'E90', content: 'N1 促进 N92', action: '删除', change_log: '端点删除' },
  { kind: '终局', id: 'D90', content: '改掉的终局', action: '删除', change_log: '并进 D9' },
];

describe('上线后修正', () => {
  it('评论读不出来（网络）：说明可能要开代理、给「重试」、说明图谱照常；不显示「还没有评论」，也不一直转圈；重试成功后列出评论', async () => {
    const api = memory();
    api.seed([{ id: 'x1', targetIds: ['N3'], body: '一条老评论' }]);
    let down = true;
    const flaky: CommentsApi = { ...api, list: (q) => (down ? Promise.reject(new CommentsError('network', MSG.network)) : api.list(q)) };
    const { container } = await openApp('#/node/N3', flaky);
    const sec = section(container, '评论');
    expect(sec.textContent).toContain(MSG.readFail);
    expect(sec.textContent).toContain(MSG.readFailNote);
    expect(sec.textContent).not.toContain('还没有评论');
    expect(sec.querySelector('.cm-skeleton')).toBeNull();
    // 图谱照常：节点页的标题还在
    expect(getByText(container, '台阶二', 'h1')).toBeTruthy();
    down = false;
    await click(button(sec, '重试'));
    await settle();
    expect(sec.textContent).not.toContain(MSG.readFail);
    expect(sec.querySelector('.cm-body')!.textContent).toBe('一条老评论');
  });

  it('表态：数字立刻变（不等后端）；后端拒绝了退回去并说明；投完不重新读评论列表', async () => {
    const api = memory();
    let gate = deferred<void>();
    let lists = 0;
    const slow: CommentsApi = {
      ...api,
      list: (q) => (lists++, api.list(q)),
      react: async (t, v, meta) => {
        await gate.promise;
        return api.react(t, v, meta);
      },
    };
    const { container } = await openApp('#/node/N3', slow);
    const sec = section(container, '评论');
    const before = lists;
    const agree = () => sec.querySelector<HTMLButtonElement>('.cm-react-btn.is-agree')!;
    await click(agree());
    expect(agree().getAttribute('aria-pressed')).toBe('true');
    expect(agree().querySelector('.num')!.textContent).toBe('1'); // 后端还没回
    gate.resolve();
    await settle();
    expect(agree().querySelector('.num')!.textContent).toBe('1');
    expect(lists).toBe(before); // 没有重新读列表
    // 后端拒绝：退回去
    gate = deferred<void>();
    await click(sec.querySelector('.cm-react-btn.is-doubt')!);
    expect(sec.querySelector('.cm-react-btn.is-doubt .num')!.textContent).toBe('1');
    expect(agree().querySelector('.num')!.textContent).toBe('0');
    gate.reject(new CommentsError('rate', MSG.tooFast));
    await settle();
    expect(sec.querySelector('.cm-react-btn.is-doubt .num')!.textContent).toBe('0');
    expect(agree().querySelector('.num')!.textContent).toBe('1');
    expect(agree().getAttribute('aria-pressed')).toBe('true');
    expect(document.body.textContent).toContain(MSG.tooFast);
  });

  it('发评论：立刻出现、标「发送中」，后端回来后换成真的那一行（不重新读）；没发出去时标出来，可以重试或放弃', async () => {
    const api = memory();
    let gate = deferred<void>();
    let fail: CommentsError | null = null;
    let lists = 0;
    const slow: CommentsApi = {
      ...api,
      list: (q) => (lists++, api.list(q)),
      create: async (c: NewComment) => {
        await gate.promise;
        if (fail) throw fail;
        return api.create(c);
      },
    };
    const { container } = await openApp('#/node/N3', slow);
    const sec = section(container, '评论');
    const before = lists;
    await writeComment(sec, '慢网络下发的评论');
    let item = sec.querySelector('.cm-item')!;
    expect(item.querySelector('.cm-body')!.textContent).toBe('慢网络下发的评论');
    expect(item.querySelector('.cm-sending')!.textContent).toContain('发送中');
    expect(sec.querySelector('.cm-title-n')!.textContent).toBe('1');
    gate.resolve();
    await settle();
    item = sec.querySelector('.cm-item')!;
    expect(item.querySelector('.cm-sending')).toBeNull();
    expect(item.getAttribute('data-comment')).toBe(api.snapshot().comments[0]!.id);
    expect(lists).toBe(before); // 没有重新读列表
    // 没发出去
    gate = deferred<void>();
    fail = new CommentsError('network', MSG.network);
    await writeComment(sec, '这条会失败');
    gate.resolve();
    await settle();
    const failed = sec.querySelector('.cm-item.is-failed')!;
    expect(failed.textContent).toContain('没发出去');
    expect(failed.textContent).toContain(MSG.network);
    expect(sec.querySelector('.cm-title-n')!.textContent).toBe('1');
    expect(document.body.textContent).toContain('可以在列表里点「重试」');
    // 重试成功
    fail = null;
    gate = deferred<void>();
    await click(button(failed, '重试'));
    expect(sec.querySelector('.cm-item .cm-sending')).not.toBeNull();
    gate.resolve();
    await settle();
    expect(sec.querySelector('.cm-item.is-failed')).toBeNull();
    expect(api.snapshot().comments.map((c) => c.body).sort()).toEqual(['慢网络下发的评论', '这条会失败'].sort());
    // 放弃：从列表里拿掉
    gate = deferred<void>();
    fail = new CommentsError('rate', MSG.tooFast);
    await writeComment(sec, '放弃这条');
    gate.resolve();
    await settle();
    await click(button(sec.querySelector('.cm-item.is-failed')!, '放弃'));
    expect(sec.querySelector('.cm-item.is-failed')).toBeNull();
    expect(sec.textContent).not.toContain('放弃这条');
  });

  it('改、删：立刻生效，失败退回', async () => {
    const api = memory();
    let fail = false;
    const flaky: CommentsApi = { ...api, edit: (id, b) => (fail ? Promise.reject(new CommentsError('network', MSG.network)) : api.edit(id, b)) };
    const { container } = await openApp('#/node/N3', flaky);
    const sec = section(container, '评论');
    await writeComment(sec, '原来的');
    fail = true;
    await click(button(sec, '改'));
    await fill(sec.querySelector('.cm-edit textarea'), '改过的');
    await click(button(sec, '保存'));
    await settle();
    expect(sec.querySelector('.cm-body')!.textContent).toBe('原来的');
    expect(document.body.textContent).toContain(MSG.network);
  });

  it('管理员写的评论有和称呼分开的「管理员」标记；游客的称呼不能冒充管理员（先在网页上拦下）', async () => {
    const api = memory();
    api.seed([
      { id: 'a1', targetIds: ['N3'], body: '官方说明', nickname: '管理员', byAdmin: true },
      { id: 'a2', targetIds: ['N3'], body: '游客的', nickname: '小王' },
    ]);
    const { container } = await openApp('#/node/N3', api);
    const sec = section(container, '评论');
    expect(sec.querySelector('[data-comment="a1"] .cm-admin-badge')!.textContent).toContain('管理员');
    expect(sec.querySelector('[data-comment="a1"] .cm-name')!.textContent).toBe('管理员');
    expect(sec.querySelector('[data-comment="a2"] .cm-admin-badge')).toBeNull();
    await writeComment(sec, '我来冒充', { nickname: '网站 Admin' });
    // 提示在按钮那一行（不把「发送」往下推）
    const err = sec.querySelector('.cm-composer-foot .cm-foot-error')!;
    expect(err.textContent).toBe(MSG.nickReserved);
    expect(sec.querySelector('.cm-composer > .cm-error')).toBeNull();
    expect(api.snapshot().comments).toHaveLength(2);
    // 改了称呼：还不能用就留着，能用了马上消失（不用等再点发送）
    const nick = sec.querySelector<HTMLInputElement>('.cm-nick input')!;
    expect(nick.getAttribute('aria-invalid')).toBe('true');
    await fill(nick, '网站 Admin2');
    expect(sec.querySelector('.cm-foot-error')!.textContent).toBe(MSG.nickReserved);
    await fill(nick, '小王');
    expect(sec.querySelector('.cm-foot-error')).toBeNull();
    expect(nick.getAttribute('aria-invalid')).toBe('false');
    await click(button(sec.querySelector('form.cm-composer')!, '发送'));
    await settle();
    expect(api.snapshot().comments).toHaveLength(3);
  });

  it('写这条评论之后节点改过才标出来（按内容指纹）；老评论没指纹的、内容没变的不标', async () => {
    const out = (await import('./fixtures.ts')).fixtureBundle();
    const { makeHistory } = await import('../src/lib/history.ts');
    const { buildModel } = await import('../src/lib/model.ts');
    const fp = makeHistory(buildModel(out.index), out.history).fp('node', 'N3');
    const api = memory();
    api.seed([
      { id: 'f1', targetIds: ['N3'], body: '内容没变', targetFp: fp },
      { id: 'f2', targetIds: ['N3'], body: '之后改过', targetFp: 'ffffff' },
      { id: 'f3', targetIds: ['N3'], body: '老评论没指纹' },
    ]);
    const { container } = await openApp('#/node/N3', api);
    await settle();
    const sec = section(container, '评论');
    expect(sec.querySelector('[data-comment="f1"] .cm-changed')).toBeNull();
    expect(sec.querySelector('[data-comment="f2"] .cm-changed')!.textContent).toBe('写这条评论之后，这个节点改过');
    expect(sec.querySelector('[data-comment="f3"] .cm-changed')).toBeNull();
    expect(sec.querySelector('.cm-version')).toBeNull(); // 不再显示粗糙的「数据 xxx」
  });

  it('并入的节点：它的评论列在并到的节点上，标「原来评的是 N90」，表态分开算；打开旧编号写明去向；删除的写明原因，评论照常能看', async () => {
    const api = memory();
    api.seed([
      { id: 'm1', targetIds: ['N90'], body: '对旧台阶的评论' },
      { id: 'm2', targetIds: ['N3'], body: '对台阶二的评论' },
      { id: 'd1', targetIds: ['N92'], body: '对删掉的节点的评论' },
      { id: 'e1', targetKind: 'edge', targetIds: ['E90'], body: '对删掉的线的评论' },
      { id: 'g1', targetKind: 'ending', targetIds: ['D90'], body: '对删掉的终局的评论' },
    ]);
    await api.ensureGuest();
    await api.react({ kind: 'node', ids: ['N90'] }, '存疑');
    await api.signOut();
    const { container } = await openApp('#/node/N3', api, { tombstones: TOMBS });
    await settle();
    const sec = section(container, '评论');
    expect(sec.querySelectorAll('.cm-item')).toHaveLength(2);
    expect(sec.querySelector('[data-comment="m1"] .cm-origin')!.textContent).toContain('原来评的是 N90');
    expect(sec.querySelector('[data-comment="m2"] .cm-origin')).toBeNull();
    expect(sec.querySelector('.cm-merged-votes')!.textContent).toContain('N90 合理 0 · 存疑 1');
    expect(sec.querySelector('.cm-react-btn.is-doubt .num')!.textContent).toBe('0'); // 不并进 N3 自己的表态
    // 打开旧编号
    await go('#/node/N90');
    await settle();
    expect(container.textContent).toContain('N90 已并入 N3《台阶二》');
    // 旧编号上原来的表态只读显示，不能再投
    expect(container.querySelector('.gone-votes')!.textContent).toContain('存疑 1');
    expect(container.querySelector('.cm-react')).toBeNull();
    // 不能再写新的顶层评论：「写评论」的位置写明去哪里写；已有的评论照样能回复
    expect(queryByText(container, '写评论', 'button')).toBeNull();
    const closed = container.querySelector('.cm-closed')!;
    expect(closed.textContent).toBe('这个节点已并入 N3，新的意见请写到那里。');
    expect(closed.querySelector('a')!.getAttribute('href')).toBe('#/node/N3');
    expect(button(container.querySelector('[data-comment="m1"]')!, '回复')).toBeTruthy();
    expect(container.querySelector('.cm-body')!.textContent).toBe('对旧台阶的评论');
    await go('#/node/N92');
    await settle();
    expect(container.textContent).toContain('N92 已删除');
    expect(container.textContent).toContain('审阅：现状已达成，删除');
    expect(queryByText(container, '写评论', 'button')).toBeNull();
    expect(container.querySelector('.cm-closed')!.textContent).toContain('这个节点已删除，只能回复已有的评论');
    expect(container.querySelector('.cm-body')!.textContent).toBe('对删掉的节点的评论');
    // 最近的评论里也写明去向
    await go('#/comments');
    await settle();
    expect(container.querySelector('[data-comment="m1"] .cm-gone')!.textContent).toContain('N90 已并入 N3《台阶二》');
    expect(container.querySelector('[data-comment="d1"] .cm-gone')!.textContent).toContain('N92 已删除（审阅：现状已达成，删除）');
    expect(container.querySelector('[data-comment="e1"] .cm-gone')!.textContent).toContain('E90 已删除（端点删除）');
    // 删掉的连线、终局：各自的页面写明已删除，评论照常列出
    await go('#/comments?edge=E90');
    expect(container.textContent).toContain('E90 已删除（端点删除）');
    expect(queryByText(container, '写评论', 'button')).toBeNull();
    expect(container.querySelector('.cm-body')!.textContent).toBe('对删掉的线的评论');
    await go('#/ending/D90');
    expect(container.textContent).toContain('D90 已删除');
    expect(queryByText(container, '写评论', 'button')).toBeNull();
    expect(container.textContent).toContain('并进 D9');
    expect(container.querySelector('.cm-body')!.textContent).toBe('对删掉的终局的评论');
  });

  it('最近的评论：第一次是一条条评论样子的骨架；再回来时先显示上次的内容，旁边标「正在更新」，不整页变灰', async () => {
    const api = memory();
    api.seed([{ id: 'r1', targetIds: ['N3'], body: '最近的一条' }]);
    let gate: ReturnType<typeof deferred<void>> | null = deferred<void>();
    const slow: CommentsApi = {
      ...api,
      list: async (q) => {
        if (gate) await gate.promise;
        return api.list(q);
      },
    };
    const { container } = await openApp('#/comments', slow);
    expect(container.querySelector('.cm-skeleton-items')).not.toBeNull();
    gate.resolve();
    await settle();
    expect(container.querySelector('.cm-body')!.textContent).toBe('最近的一条');
    await go('#/node/N1');
    gate = deferred<void>();
    await go('#/comments');
    expect(container.querySelector('.cm-body')!.textContent).toBe('最近的一条');
    expect(container.querySelector('.cm-refreshing')!.textContent).toContain('正在更新');
    expect(container.querySelector('.cm-skeleton-items')).toBeNull();
    gate.resolve();
    gate = null;
    await settle();
    expect(container.querySelector('.cm-refreshing')).toBeNull();
  });
});

export type { CommentRow };
