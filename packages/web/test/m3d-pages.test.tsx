// @vitest-environment happy-dom
/**
 * 审核台的两个页面（不联网）：
 * - 清单文件：打开命令行出的文件就逐条审；再进这个页面还在；不是清单的文件明白说；关掉回到选文件。
 * - 管理页「审核」：进行中的草稿、打开着的 PR、最近的版本、打开清单文件，每行写几处改动、我审了多少、有几处有问题。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildChangeList, type ChangeList, type Dataset } from '@cyberpunk2048data/graph-core';
import { App } from '../src/App.tsx';
import type { AdminClient, ReviewReply } from '../src/admin/client.ts';
import { createMemoryApi } from '../src/comments/memory.ts';
import type { CommentsApi } from '../src/comments/types.ts';
import { resetVersionCache } from '../src/pages/VersionsPage.tsx';
import { markStoreFor, resetMarkStores } from '../src/review/Host.tsx';
import { FilePage, ReviewList } from '../src/review/pages.tsx';
import type { PrReader } from '../src/review/github.ts';
import { cleanDataset, edge, node, realSchema } from './fake-github.ts';
import { Providers, click, flush, getByText, render, waitFor } from './dom.tsx';

const schema = realSchema();
const ADMIN = { email: 'admin@example.com', password: 'demo-password' };
const clone = (ds: Dataset): Dataset => JSON.parse(JSON.stringify(ds)) as Dataset;

function changes(kind: 'file' | 'draft' | 'version', ref: string): ChangeList {
  const a = cleanDataset();
  const b = clone(a);
  b.nodes.push(node('N7', { name: '清单里新加的', year: 2044 }));
  b.edges.push(edge('E7', 'N1', 'N7'));
  b.nodes.find((n) => n.id === 'N3')!.note = '改了注意';
  return buildChangeList({ before: a, after: b, schema, source: { kind, ref, title: `${kind} 的清单`, before: { label: 'git:main' }, after: { label: 'git:我的分支' } } });
}

let mounted: { unmount(): Promise<void> } | null = null;
let api: CommentsApi;
beforeEach(async () => {
  localStorage.clear();
  resetMarkStores();
  resetVersionCache();
  api = createMemoryApi({ admins: [ADMIN] });
  await api.signInAdmin(ADMIN.email, ADMIN.password);
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  vi.restoreAllMocks();
});

async function pick(c: HTMLElement, name: string, text: string) {
  const input = c.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, 'files', { value: [new File([text], name, { type: 'application/json' })], configurable: true });
  input.dispatchEvent(new Event('change', { bubbles: true }));
  for (let k = 0; k < 20 && !c.querySelector('.rv-desk, .rv-alert.is-error'); k++) await flush();
}

describe('清单文件', () => {
  it('打开就逐条审；再进这个页面还在；不是清单的文件明白说；关掉回到选文件', async () => {
    history.replaceState(null, '', '#/review/file');
    mounted = await render(
      <Providers comments={api}>
        <FilePage />
      </Providers>,
    );
    let c = (mounted as unknown as { container: HTMLElement }).container;
    await waitFor(c, '.rv-file-drop');
    expect(c.textContent).toContain('把清单文件拖到这里，或点这里选一个');
    await pick(c, '坏的.json', '{"format":"别的东西"}');
    expect(c.querySelector('.rv-alert.is-error')!.textContent).toContain('不是修改清单');
    await pick(c, '清单.json', JSON.stringify(changes('file', 'git:main → git:我的分支')));
    await waitFor(c, '.rv-desk');
    expect(c.querySelector('h1')!.textContent).toBe('file 的清单');
    expect(c.querySelectorAll('.rv-stack-item')).toHaveLength(2);
    expect(c.querySelector('.rv-alert.is-error')).toBeNull();
    await mounted.unmount();
    // 再进来：还在（这台电脑上）
    mounted = await render(
      <Providers comments={api}>
        <FilePage />
      </Providers>,
    );
    c = (mounted as unknown as { container: HTMLElement }).container;
    await waitFor(c, '.rv-desk');
    expect(c.querySelectorAll('.rv-stack-item')).toHaveLength(2);
    await click(getByText(c, '关掉', 'button'));
    await waitFor(c, '.rv-file-drop');
    expect(c.querySelector('.rv-desk')).toBeNull();
  });
});

describe('管理页「审核」', () => {
  it('列出草稿、PR、版本和清单文件；写着几处改动、我审了多少、几处有问题', async () => {
    const draftList = changes('draft', '7');
    const versionList = changes('version', 'c'.repeat(40));
    const client = { review: async () => ({ draft: { id: 7, rev: 1, status: 'open', base_commit: '', note: '照评论改年份', responds_to: [], created_at: '', updated_at: '' }, nodes: [], edges: [], endings: [], changes: draftList }) as unknown as ReviewReply } as unknown as AdminClient;
    const reader = {
      pulls: async () => [{ number: 10, title: '早期信号', user: 'someone', draft: false, head: { ref: 'b', sha: 'b'.repeat(40) }, base: { ref: 'a', sha: '' }, updatedAt: '', url: '' }],
      via: () => '接入点（不带令牌）',
    } as unknown as PrReader;
    // 这个 PR 以前打开过：记着几张卡和指纹
    localStorage.setItem('qidian.review.pr.v1', JSON.stringify({ '10:single': { head: 'b'.repeat(40), mode: 'single', cards: 3, fps: ['x1', 'x2', 'x3'] } }));
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const u = String(input);
      const body = u.endsWith('data/versions/index.json')
        ? { format: 1, versions: [{ commit: 'c'.repeat(40), short: 'ccccccc', date: '2026-12-25T00:00:00Z', title: 'Update graph: 1 node added', body: '', initial: false, counts: {}, nodes: [] }] }
        : u.endsWith('data/versions/changes-index.json')
          ? { format: 1, versions: { ['c'.repeat(40)]: { cards: versionList.cards.length, hinted: 0, changed: 3, fps: versionList.cards.map((x) => x.fp) } } }
          : null;
      return body ? new Response(JSON.stringify(body)) : new Response('not found', { status: 404 });
    });
    const s = markStoreFor((await api.getSession())!.userId, api);
    s.set(versionList.cards[0]!.fp, { record: versionList.cards[0]!.key, scope: 'card', source: { kind: 'version', ref: 'c'.repeat(40) } }, { verdict: 'problem' });
    s.set('x2', { record: 'N1', scope: 'card', source: { kind: 'pr', ref: '10' } }, { verdict: 'ok' });
    mounted = await render(
      <Providers comments={api}>
        <ReviewList reader={reader} client={client} />
      </Providers>,
    );
    const c = (mounted as unknown as { container: HTMLElement }).container;
    await waitFor(c, '.rv-src[href="#/version/' + 'c'.repeat(40) + '"]');
    for (let k = 0; k < 5; k++) await flush();
    const row = (href: string) => c.querySelector<HTMLElement>(`.rv-src[href="${href}"]`)!.textContent!;
    expect(row('#/admin?tab=draft')).toContain('草稿 #7 照评论改年份');
    expect(row('#/admin?tab=draft')).toContain('2 处改动');
    // 版本和草稿里是同样的改动：只在版本上标过「有问题」，指纹一样，所以两行都算上
    expect(row('#/admin?tab=draft')).toContain('我审了 1');
    expect(row('#/admin?tab=draft')).toContain('有问题 1');
    expect(row(`#/version/${'c'.repeat(40)}`)).toContain('我审了 1');
    expect(row(`#/version/${'c'.repeat(40)}`)).toContain('有问题 1');
    expect(row('#/review/pr/10')).toContain('#10 早期信号');
    expect(row('#/review/pr/10')).toContain('3 处改动');
    expect(row('#/review/pr/10')).toContain('我审了 1');
    expect(row('#/review/file')).toContain('打开清单文件');
    expect(c.textContent).toContain('读自接入点（不带令牌）');
  });

  it('管理页不带 tab 就是「审核」，放第一个；评论管理在 tab=comments', async () => {
    localStorage.setItem('qidian.onboarded.v1', '1');
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('not found', { status: 404 }));
    history.replaceState(null, '', '#/admin');
    mounted = await render(
      <Providers comments={api}>
        <App />
      </Providers>,
    );
    const c = (mounted as unknown as { container: HTMLElement }).container;
    await waitFor(c, '.rv-sources');
    expect([...c.querySelectorAll('.admin-tabs a')].map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['审核', '#/admin'],
      ['评论', '#/admin?tab=comments'],
      ['改图草稿', '#/admin?tab=draft'],
      ['管理员钥匙', '#/admin?tab=keys'],
    ]);
    expect(c.querySelector('.admin-tabs a.is-on')!.textContent).toBe('审核');
    expect(c.querySelector('h1')!.textContent).toBe('审核');
  });
});
