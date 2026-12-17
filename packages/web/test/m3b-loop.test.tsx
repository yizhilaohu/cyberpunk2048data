// @vitest-environment happy-dom
/**
 * 评论闭环的网站部分：差异页标出哪些编号、回复文字和链接、补做时认哪些没做完（纯函数）；
 * 评论下的「确认，没问题」「还有问题」（只有作者、只在已采纳或已解决时）；顶栏的提醒（小红点、列表、看过就清）；
 * 管理页草稿里关联的评论（改状态和文字、去掉一条、没保存不让发布）和发布后的回应（失败列出来、补做）。
 */
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App.tsx';
import { DraftPanel } from '../src/admin/AdminGraph.tsx';
import type { AdminClient, ReviewReply } from '../src/admin/client.ts';
import { createMemoryApi, type MemoryCommentsApi } from '../src/comments/memory.ts';
import type { CommentsApi } from '../src/comments/types.ts';
import { ToastProvider } from '../src/components/Toast.tsx';
import { SEEN_PREFIX } from '../src/components/Updates.tsx';
import { changedFromDiff, DEFAULT_REPLY, diffLink, focusFor, jobsFromHistory, replyText, unresponded } from '../src/lib/comment-loop.ts';
import { Providers, click, flush, getByText, queryByText, render } from './dom.tsx';

let mounted: { unmount(): Promise<void> } | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function settle(n = 8) {
  for (let k = 0; k < n; k++) {
    await flush();
    await act(async () => new Promise((r) => setTimeout(r, 0)));
  }
}

async function openApp(hash: string, comments: CommentsApi) {
  localStorage.setItem('qidian.onboarded.v1', '1');
  history.replaceState(null, '', hash);
  mounted = await render(
    <Providers comments={comments}>
      <App />
    </Providers>,
  );
  await settle();
  return mounted as unknown as { container: HTMLElement };
}

const C = 'c'.repeat(40);
const ADMIN = { email: 'admin@example.com', password: 'demo-password' };

describe('纯函数', () => {
  const changed = [
    { kind: 'node' as const, id: 'N3' },
    { kind: 'edge' as const, id: 'E9', from: 'N3', to: 'N21' },
    { kind: 'node' as const, id: 'N21' },
    { kind: 'node' as const, id: 'N4', mergedInto: 'N2' },
    { kind: 'node' as const, id: 'N8' },
  ];
  it('focusFor：对象本身 + 碰到它的改动（连线两端、合并的去向）；一条都没碰到就全标；去重、有上限', () => {
    expect(focusFor({ targetKind: 'node', targetIds: ['N3'] }, changed)).toEqual(['N3', 'E9', 'N21']);
    // 并进了对象里的节点也算碰到
    expect(focusFor({ targetKind: 'node', targetIds: ['N2'] }, changed)).toEqual(['N2', 'N4']);
    // 对象这次没改到、但被评论了：照样标出对象本身，外加全部改动
    expect(focusFor({ targetKind: 'node', targetIds: ['N5'] }, changed)).toEqual(['N5', 'N3', 'E9', 'N21', 'N4', 'N2', 'N8']);
    // 方向：没有图里的编号，全标
    expect(focusFor({ targetKind: 'direction', targetIds: ['D1'] }, changed)).toEqual(['N3', 'E9', 'N21', 'N4', 'N2', 'N8']);
    // 一组节点、一段（成员和点出的节点）
    expect(focusFor({ targetKind: 'group', targetIds: ['N8', 'N9'] }, changed)).toEqual(['N8', 'N9']);
    expect(focusFor({ targetKind: 'segment', targetIds: ['seg:x'], members: ['N1', 'N21'], flaggedIds: ['N21'] }, changed)).toEqual(['N1', 'N21', 'E9', 'N3']);
    const many = Array.from({ length: 400 }, (_, i) => ({ kind: 'node' as const, id: `N${i}` }));
    expect(focusFor({ targetKind: 'direction', targetIds: [] }, many)).toHaveLength(300);
  });

  it('changedFromDiff：新加、删掉、改过的节点连线终局；改过的连线从发布后的图里取两端；合并从新墓碑里认', () => {
    const out = changedFromDiff(
      {
        nodes: { added: [{ id: 'N21' }], removed: [{ id: 'N4' }], modified: [{ id: 'N1' }] },
        edges: { added: [{ id: 'E9', from: 'N3', to: 'N21' }], removed: [], modified: [{ id: 'E1' }] },
        endings: { added: [], removed: [], modified: [{ id: 'D1' }] },
        tombstones: { added: [{ kind: '节点', id: 'N4', action: '合并', merged_into: 'N2' }] },
      },
      [{ id: 'E1', from: 'N1', to: 'N2' }],
    );
    expect(out).toEqual([
      { kind: 'node', id: 'N21' },
      { kind: 'node', id: 'N4', mergedInto: 'N2' },
      { kind: 'node', id: 'N1' },
      { kind: 'edge', id: 'E9', from: 'N3', to: 'N21' },
      { kind: 'edge', id: 'E1', from: 'N1', to: 'N2' },
      { kind: 'ending', id: 'D1' },
    ]);
  });

  it('回复文字：{链接} 换成差异页链接；删掉了就接在最后；空的用默认文字', () => {
    const link = diffLink('https://x.test/site', C, ['N1', 'E 2']);
    expect(link).toBe(`https://x.test/site/#/version/${C}?focus=N1,E%202`);
    expect(diffLink('https://x.test/', C, [])).toBe(`https://x.test/#/version/${C}`);
    expect(replyText('改好了：{链接}，请看。', link)).toBe(`改好了：${link}，请看。`);
    expect(replyText('改好了。', link)).toBe(`改好了。\n改动见：${link}`);
    expect(replyText('  ', link)).toBe(DEFAULT_REPLY.replace('{链接}', link));
  });

  it('补做认哪些没做完：不是这次、也不是之后发布的提交；删掉的、回复不算', () => {
    const rows = [
      { id: 'a', resolvedCommit: '', parentId: null, deleted: false },
      { id: 'b', resolvedCommit: C, parentId: null, deleted: false },
      { id: 'c', resolvedCommit: 'd'.repeat(40), parentId: null, deleted: false },
      { id: 'd', resolvedCommit: '', parentId: null, deleted: true },
    ] as never[];
    expect(unresponded(rows, ['a', 'b', 'c', 'd'], C).map((r: { id: string }) => r.id)).toEqual(['a', 'c']);
    expect(unresponded(rows, ['a', 'b', 'c', 'd'], C, ['d'.repeat(40)]).map((r: { id: string }) => r.id)).toEqual(['a']);
    const jobs = jobsFromHistory([
      { id: 3, status: 'published', published_commit: 'd'.repeat(40), responds_to: ['c'] },
      { id: 2, status: 'discarded', published_commit: null, responds_to: ['x'] },
      { id: 1, status: 'published', published_commit: C, responds_to: ['a', 'b', 'c'], responses: { a: { status: '已解决' } } },
      { id: 0, status: 'published', published_commit: 'e'.repeat(40), responds_to: [] },
    ]);
    expect(jobs.map((j) => [j.draftId, j.newer])).toEqual([
      [3, []],
      [1, ['d'.repeat(40)]],
    ]);
  });
});

/** 一个游客（内存后端），带着自己已被回应过的一条评论和管理员的回复。 */
async function visitorWithResolved(over: Record<string, unknown> = {}): Promise<{ api: MemoryCommentsApi; me: string }> {
  const api = createMemoryApi({ admins: [ADMIN] });
  const me = (await api.ensureGuest()).userId;
  api.seed([
    { id: 'mine', authorId: me, targetIds: ['N3'], targetKey: 'node:N3', targetDirections: ['D2'], type: '质疑', body: 'N3 的说法不准确', nickname: '小王', status: '已采纳', statusAt: '2026-12-17T10:00:00Z', resolvedCommit: C, resolvedFocus: ['N3'], createdAt: '2026-12-16T10:00:00Z', ...over },
    { id: 'reply', authorId: 'admin-0001', parentId: 'mine', targetIds: ['N3'], targetKey: 'node:N3', body: `已按这条意见修改，改动见：https://x.test/#/version/${C}?focus=N3。`, byAdmin: true, createdAt: '2026-12-17T10:00:01Z' },
    { id: 'theirs', authorId: 'someone-else-0001', targetIds: ['N3'], targetKey: 'node:N3', type: '质疑', body: '别人的评论', status: '已采纳', authorAck: 'confirmed', authorAckAt: '2026-12-17T11:00:00Z', createdAt: '2026-12-15T10:00:00Z' },
  ]);
  return { api, me };
}

describe('评论下的确认', () => {
  it('作者本人、已采纳：两个按钮和看改动的链接；别人的只看到「作者已确认」；点确认 → 标上', async () => {
    const { api } = await visitorWithResolved();
    const { container } = await openApp('#/node/N3', api);
    const mine = container.querySelector('[data-comment="mine"]')!;
    const theirs = container.querySelector('[data-comment="theirs"]')!;
    expect(getByText(mine, '确认，没问题', 'button')).toBeTruthy();
    expect(getByText(mine, '还有问题', 'button')).toBeTruthy();
    expect(getByText(mine, '看这次改动', 'a').getAttribute('href')).toBe(`#/version/${C}?focus=N3`);
    expect(queryByText(theirs, '确认，没问题', 'button')).toBeNull();
    expect(theirs.querySelector('.cm-ack-tag')!.textContent).toBe('作者已确认');
    await click(getByText(mine, '确认，没问题', 'button'));
    await settle();
    const after = container.querySelector('[data-comment="mine"]')!;
    expect(after.querySelector('.cm-ack-tag')!.textContent).toBe('作者已确认');
    expect(queryByText(after, '确认，没问题', 'button')).toBeNull();
    expect(getByText(after, '还有问题', 'button')).toBeTruthy();
    expect(api.snapshot().comments.find((c) => c.id === 'mine')).toMatchObject({ status: '已采纳', authorAck: 'confirmed' });
  });

  it('点「还有问题」→ 回到待处理，打开回复框请作者写一句；按钮不再出现', async () => {
    const { api } = await visitorWithResolved();
    const { container } = await openApp('#/node/N3', api);
    await click(getByText(container.querySelector('[data-comment="mine"]')!, '还有问题', 'button'));
    await settle();
    const mine = container.querySelector('[data-comment="mine"]')!;
    expect(mine.querySelector('.cm-ack-tag')!.textContent).toBe('作者认为还有问题');
    expect(mine.textContent).toContain('请在下面写一句哪里还不对');
    expect(mine.querySelector('form.cm-composer.is-reply')).not.toBeNull();
    expect(queryByText(mine, '还有问题', 'button')).toBeNull();
    expect(api.snapshot().comments.find((c) => c.id === 'mine')).toMatchObject({ status: '待处理', authorAck: 'disputed' });
  });

  it('待处理、不采纳的：作者也没有按钮', async () => {
    const { api } = await visitorWithResolved({ status: '不采纳', resolvedCommit: '', resolvedFocus: [] });
    const { container } = await openApp('#/node/N3', api);
    const mine = container.querySelector('[data-comment="mine"]')!;
    expect(queryByText(mine, '确认，没问题', 'button')).toBeNull();
    expect(mine.querySelector('.cm-ack')).toBeNull();
  });
});

describe('顶栏的提醒', () => {
  it('有新回复和状态变化：小红点带数字；点开是列表（谁回复了什么、新状态、差异页）；看过就清，下次不再提醒', async () => {
    const { api, me } = await visitorWithResolved();
    const { container } = await openApp('#/overview', api);
    const dot = container.querySelector('.updates-dot');
    expect(dot?.textContent).toBe('1');
    await click(container.querySelector('.updates-trigger'));
    await settle();
    const pop = container.querySelector('.updates-pop')!;
    expect(pop.textContent).toContain('「N3 的说法不准确」');
    expect(pop.textContent).toContain('状态改成了 已采纳');
    expect(pop.textContent).toContain('管理员：已按这条意见修改，改动见：（链接见下）。');
    expect(getByText(pop, '看这次改动', 'a').getAttribute('href')).toBe(`#/version/${C}?focus=N3`);
    expect(getByText(pop, '去确认或回复', 'a').getAttribute('href')).toBe('#/node/N3');
    expect(container.querySelector('.updates-dot')).toBeNull();
    // 记下的是这批里最晚的时间，不是本机时钟
    expect(localStorage.getItem(SEEN_PREFIX + me)).toBe('2026-12-17T10:00:01Z');
    await click(container.querySelector('.updates-trigger'));
    await settle();
    expect(container.querySelector('.updates')).toBeNull();
    await mounted!.unmount();
    mounted = null;
    const again = await openApp('#/overview', api);
    expect(again.container.querySelector('.updates')).toBeNull();
  });

  it('没有身份不查也不显示；评论服务连不上不打扰', async () => {
    const api = createMemoryApi({ admins: [ADMIN] });
    const spy = vi.spyOn(api, 'myComments');
    const a = await openApp('#/overview', api);
    expect(a.container.querySelector('.updates')).toBeNull();
    expect(spy).not.toHaveBeenCalled();
    await mounted!.unmount();
    mounted = null;
    const { api: broken } = await visitorWithResolved();
    vi.spyOn(broken, 'myComments').mockRejectedValue(new Error('连不上'));
    const b = await openApp('#/overview', broken);
    expect(b.container.querySelector('.updates')).toBeNull();
    expect(b.container.textContent).not.toContain('连不上');
  });
});

describe('管理页：关联的评论和发布后的回应', () => {
  async function adminWith(): Promise<MemoryCommentsApi> {
    const api = createMemoryApi({ admins: [ADMIN] });
    api.seed([{ id: 'v1', authorId: 'visitor-0001', targetIds: ['N3'], targetKey: 'node:N3', type: '质疑', body: '游客对 N3 的意见，比较长的一段话', nickname: '小王' }]);
    await api.signInAdmin(ADMIN.email, ADMIN.password);
    return Object.assign(Object.create(api) as MemoryCommentsApi, api, { demo: false });
  }
  const review = (over: Partial<NonNullable<ReviewReply['draft']>> = {}): ReviewReply => ({
    draft: { id: 7, rev: 4, status: 'open', base_commit: 'a'.repeat(40), note: '', responds_to: ['v1'], responses: {}, created_at: '2026-12-17T09:00:00Z', updated_at: '2026-12-17T09:30:00Z', ...over },
    snapshot: 'a'.repeat(40),
    ops: [{ index: 0, text: '改节点 N3：名字' }],
    summary: { nodes: { added: 0, removed: 0, modified: 1 }, edges: { added: 0, removed: 0, modified: 0 }, endings: { added: 0, removed: 0, modified: 0 }, tombstones: 0 },
    nodes: [],
    edges: [],
    endings: [],
    effects: [],
    conflicts: [],
    validation: { errors: [], warnings: [] },
    graph: { nodes: [], edges: [] },
    publishable: true,
    blockers: [],
    publish: { configured: true, message: '' },
  }) as unknown as ReviewReply;

  async function mountPanel(client: AdminClient, api: CommentsApi) {
    mounted = await render(
      <Providers comments={api}>
        <ToastProvider>
          <DraftPanel client={client} />
        </ToastProvider>
      </Providers>,
    );
    await settle();
    return mounted as unknown as { container: HTMLElement };
  }

  it('列出关联的评论（摘要、作者、对象、状态）；改了没保存不让发布；保存、去掉一条都带着版本号', async () => {
    const calls: unknown[] = [];
    const client = {
      review: async () => review(),
      drafts: async () => [],
      setResponses: async (rev: number, r: unknown) => (calls.push(['responses', rev, r]), rev + 1),
      setRespondsTo: async (rev: number, ids: string[]) => (calls.push(['responds', rev, ids]), rev + 1),
    } as unknown as AdminClient;
    const { container } = await mountPanel(client, await adminWith());
    const box = container.querySelector('.draft-linked')!;
    expect(box.textContent).toContain('发布后回应这些评论（1 条）');
    expect(box.textContent).toContain('小王');
    expect(box.textContent).toContain('游客对 N3 的意见');
    expect(box.textContent).toContain('现在「待处理」');
    expect((box.querySelector('textarea') as HTMLTextAreaElement).value).toBe(DEFAULT_REPLY);
    const select = box.querySelector('select') as HTMLSelectElement;
    await act(async () => {
      select.value = '已解决';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle();
    expect((getByText(container, '发布', 'button') as HTMLButtonElement).disabled).toBe(true);
    await click(getByText(container, '保存回应设置', 'button'));
    await settle();
    expect(calls[0]).toEqual(['responses', 4, { v1: { status: '已解决', text: DEFAULT_REPLY } }]);
    vi.stubGlobal('confirm', vi.fn(() => true));
    await click(getByText(container, '这次不回应', 'button'));
    await settle();
    expect(calls.at(-1)).toEqual(['responds', 4, []]);
  });

  it('发布后马上回应（管理员身份发回复、改状态）；失败的列出来，补做成功后消失，回复不重发', async () => {
    const api = await adminWith();
    let failOnce = true;
    const realResolve = api.resolve.bind(api);
    vi.spyOn(api, 'resolve').mockImplementation(async (id, r) => {
      if (failOnce) {
        failOnce = false;
        throw new Error('评论服务出错了');
      }
      return realResolve(id, r);
    });
    let open = true;
    const client = {
      review: async () => (open ? review({ responses: { v1: { status: '已解决', text: '改好了：{链接}' } } }) : { ...review(), draft: null }),
      drafts: async () => (open ? [] : [{ id: 7, status: 'published', note: '', op_count: 1, created_at: '', updated_at: '', closed_at: '2026-12-17T10:00:00Z', published_commit: C, responds_to: ['v1'], responses: { v1: { status: '已解决', text: '改好了：{链接}', focus: ['N3'] } } }]),
      publish: async () => {
        open = false;
        return { published: true, commit: C, title: 'Update graph', files: [], ids: {}, marked: true, message: '已发布到 main。', draft_id: 7, responds_to: ['v1'], responses: { v1: { status: '已解决', text: '改好了：{链接}', focus: ['N3'] } }, responses_saved: true };
      },
    } as unknown as AdminClient;
    vi.stubGlobal('confirm', vi.fn(() => true));
    const { container } = await mountPanel(client, api);
    await click(getByText(container, '发布', 'button'));
    await settle(12);
    const panel = container.querySelector('.draft-responses')!;
    expect(panel.textContent).toContain('评论回应还没做完');
    expect(panel.textContent).toContain('评论服务出错了');
    const replies = () => api.snapshot().comments.filter((c) => c.parentId === 'v1' && c.byAdmin);
    expect(replies()).toHaveLength(1);
    expect(replies()[0]!.body).toBe(`改好了：${location.origin}${location.pathname.replace(/[^/]*$/, '')}#/version/${C}?focus=N3`);
    await click(getByText(panel, '补做', 'button'));
    await settle(12);
    expect(container.querySelector('.draft-responses')).toBeNull();
    expect(replies()).toHaveLength(1);
    expect(api.snapshot().comments.find((c) => c.id === 'v1')).toMatchObject({ status: '已解决', resolvedCommit: C, resolvedFocus: ['N3'] });
  });
});
