// @vitest-environment happy-dom
/**
 * 版本：合成几个版本的改动、更新记录页（没有版本、只有第一次导入时也好看）、版本差异页（?focus=、比较两个版本、合并的标出来）、
 * 节点页的版本线。版本文件用假的 fetch 给。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App.tsx';
import { createMemoryApi } from '../src/comments/memory.ts';
import type { CommentsApi } from '../src/comments/types.ts';
import type { VersionDiffFile, VersionEntry, VersionsFile } from '../src/lib/graph-edit.ts';
import { composeRecords, countsText, nodeVersions, versionRecords, versionsBetween } from '../src/lib/versions.ts';
import { resetVersionCache } from '../src/pages/VersionsPage.tsx';
import { Providers, click, flush, getByText, queryByText, render, waitFor } from './dom.tsx';

const Z = { added: 0, removed: 0, modified: 0 };
const C = { nodes: Z, edges: Z, endings: Z, tombstones: 0 };
const sha = (c: string) => c.repeat(40).slice(0, 40);
const entry = (c: string, title: string, nodes: string[] = [], initial = false): VersionEntry => ({ commit: sha(c), short: sha(c).slice(0, 7), date: '2026-12-17T10:00:00Z', title, body: '', initial, counts: C, nodes });
const file = (c: string, parts: Partial<VersionDiffFile>): VersionDiffFile => ({
  format: 1,
  commit: sha(c),
  parent: '',
  nodes: { added: [], removed: [], modified: [] },
  edges: { added: [], removed: [], modified: [] },
  endings: { added: [], removed: [], modified: [] },
  tombstones: { added: [] },
  names: {},
  ...parts,
});

describe('合成几个版本的改动', () => {
  const labels = { nodes: { name: '名字', year: '粗略年份', note: '注意' } };
  it('一个版本：新加、删除列整条记录，修改列字段；删掉的是并进别的节点就标出来；连线写成「起点 关系 终点」', () => {
    const f = file('a', {
      nodes: { added: [{ id: 'N9', name: '新的', year: 2040 }], removed: [{ id: 'N4', name: '旧的' }], modified: [{ id: 'N1', changes: [{ field: 'note', label: '注意', after: '加的' }] }] },
      edges: { added: [], removed: [], modified: [{ id: 'E3', changes: [{ field: 'to', label: '终点编号', before: 'N4', after: 'N2' }] }] },
      tombstones: { added: [{ kind: '节点', id: 'N4', action: '合并', merged_into: 'N2' }] },
      names: { N1: '门槛甲' },
      ends: { E3: ['N1', '促进', 'N2'] },
    });
    const r = versionRecords(f, labels);
    expect(r.find((x) => x.id === 'N9')).toMatchObject({ state: 'added', fields: [{ label: '名字', after: '新的' }, { label: '粗略年份', after: 2040 }] });
    expect(r.find((x) => x.id === 'N4')).toMatchObject({ state: 'removed', mergedInto: 'N2' });
    expect(r.find((x) => x.id === 'N1')).toMatchObject({ state: 'modified', name: '门槛甲' });
    expect(r.find((x) => x.id === 'E3')).toMatchObject({ name: 'N1 促进 N2', from: 'N1', to: 'N2' });
  });

  it('几个版本：先加后改算新加（取最后的值）；先加后删算没有；先删后加算修改；改回原样的字段不列', () => {
    const v1 = file('a', { nodes: { added: [{ id: 'N9', name: '新的' }], removed: [{ id: 'N4', name: '旧的', year: 2030 }], modified: [{ id: 'N1', changes: [{ field: 'note', label: '注意', before: '原来', after: '改了' }] }] } });
    const v2 = file('b', { nodes: { added: [{ id: 'N4', name: '旧的', year: 2031 }], removed: [], modified: [{ id: 'N9', changes: [{ field: 'name', label: '名字', before: '新的', after: '改名了' }] }, { id: 'N1', changes: [{ field: 'note', label: '注意', before: '改了', after: '原来' }] }] } });
    const v3 = file('c', { nodes: { added: [{ id: 'N10', name: '临时' }], removed: [], modified: [] } });
    const v4 = file('d', { nodes: { added: [], removed: [{ id: 'N10', name: '临时' }], modified: [] } });
    const r = composeRecords([v1, v2, v3, v4], labels);
    expect(r.map((x) => `${x.state} ${x.id}`)).toEqual(['modified N4', 'added N9']);
    expect(r.find((x) => x.id === 'N9')!.fields.find((x) => x.key === 'name')!.after).toBe('改名了');
    expect(r.find((x) => x.id === 'N4')!.fields).toEqual([{ key: 'year', label: '粗略年份', before: 2030, after: 2031 }]);
  });

  it('版本之间、节点的版本线、计数的说法', () => {
    const list = [entry('c', '三', ['N1']), entry('b', '二', ['N2']), entry('a', '一', ['N1']), entry('e', '导入', [], true)];
    expect(versionsBetween(list, '', sha('c')).map((v) => v.title)).toEqual(['三']);
    expect(versionsBetween(list, sha('e'), sha('c')).map((v) => v.title)).toEqual(['一', '二', '三']);
    expect(versionsBetween(list, sha('a'), sha('c')).map((v) => v.title)).toEqual(['二', '三']);
    expect(nodeVersions(list, 'N1').map((v) => v.title)).toEqual(['三', '一']);
    expect(countsText(C)).toBe('没有图的改动');
    expect(countsText({ ...C, nodes: { added: 1, removed: 0, modified: 2 }, edges: { added: 0, removed: 3, modified: 0 } })).toBe('节点新加 1、修改 2；连线删除 3');
  });
});

let mounted: { unmount(): Promise<void> } | null = null;
const realFetch = globalThis.fetch;
let files: Record<string, unknown> = {};

async function openApp(hash: string, comments?: CommentsApi) {
  localStorage.setItem('qidian.onboarded.v1', '1');
  history.replaceState(null, '', hash);
  mounted = await render(
    <Providers comments={comments}>
      <App />
    </Providers>,
  );
  for (let k = 0; k < 8; k++) await flush();
  return mounted as unknown as { container: HTMLElement };
}

beforeEach(() => {
  resetVersionCache();
  localStorage.clear();
  files = {};
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const key = Object.keys(files).find((k) => String(input).endsWith(k));
    return key ? new Response(JSON.stringify(files[key]), { headers: { 'content-type': 'application/json' } }) : new Response('not found', { status: 404 });
  }) as typeof fetch;
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  globalThis.fetch = realFetch;
});

describe('页面', () => {
  it('更新记录：只有第一次导入时说还没有更新，并列出导入的那一版；没有版本文件也不报错', async () => {
    files['data/versions/index.json'] = { format: 1, versions: [entry('e', 'initial import', [], true)] } satisfies VersionsFile;
    const { container } = await openApp('#/versions');
    expect(getByText(container, '还没有更新')).toBeTruthy();
    expect(getByText(container, '第一次导入：整张图从这里开始')).toBeTruthy();
    await mounted!.unmount();
    resetVersionCache();
    files = {};
    const again = await openApp('#/versions');
    expect(getByText(again.container, '还没有更新')).toBeTruthy();
  });

  it('更新记录列出每个版本：时间、提交说明、管理员的说明、计数，点进去是版本差异', async () => {
    files['data/versions/index.json'] = { format: 1, versions: [{ ...entry('a', 'Update graph: 1 node changed', ['N1']), body: '改了门槛甲的注意', counts: { ...C, nodes: { added: 0, removed: 0, modified: 1 } } }, entry('e', 'initial import', [], true)] };
    const { container } = await openApp('#/versions');
    const link = getByText(container, 'Update graph: 1 node changed', 'a') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe(`#/version/${sha('a')}`);
    expect(getByText(container, '改了门槛甲的注意')).toBeTruthy();
    expect(getByText(container, '节点修改 1')).toBeTruthy();
    expect(queryByText(container, '还没有更新')).toBeNull();
  });

  it('版本差异：?focus= 把这个节点和连着它的线放在最前并标出来；比较两个版本合成中间的改动；节点页有版本线', async () => {
    files['data/versions/index.json'] = {
      format: 1,
      versions: [entry('b', '第二次', ['N3']), entry('a', '第一次', ['N1', 'N4']), entry('e', 'initial import', [], true)],
    };
    files[`data/versions/${sha('a')}.json`] = file('a', {
      nodes: { added: [], removed: [], modified: [{ id: 'N1', changes: [{ field: 'note', label: '注意', after: '第一次加的' }] }] },
      edges: { added: [], removed: [], modified: [{ id: 'E2', changes: [{ field: 'reason', label: '一句理由', before: '旧', after: '新' }] }] },
      names: { N1: '门槛甲' },
      ends: { E2: ['N3', '前提', 'N1'] },
    });
    files[`data/versions/${sha('b')}.json`] = file('b', { nodes: { added: [], removed: [], modified: [{ id: 'N3', changes: [{ field: 'year', label: '粗略年份', before: 2030, after: 2031 }] }] }, names: { N3: '台阶二' } });
    const one = await openApp(`#/version/${sha('a')}?focus=N3`);
    await waitFor(one.container, '.rv-stack-item');
    // 审核台（改动少，一张张铺在一页上）：含有 N3 的卡（一头是 N3 的线 E2）放在最前并标出来。
    const recs = [...one.container.querySelectorAll('.rv-stack-item')];
    expect(recs[0]!.textContent).toContain('E2');
    expect(recs[0]!.textContent).toContain('前提');
    expect(recs[0]!.classList.contains('is-focus')).toBe(true);
    expect(recs[1]!.textContent).toContain('门槛甲');
    await mounted!.unmount();
    const both = await openApp(`#/version/${sha('b')}?from=${sha('e')}`);
    await waitFor(both.container, '.rv-desk');
    const text = both.container.textContent ?? '';
    expect(text).toContain('合成了 2 个版本的改动');
    expect(text).toContain('台阶二');
    expect(text).toContain('第一次加的');
    await mounted!.unmount();
    const node = await openApp('#/node/N1');
    const line = node.container.querySelector('.node-versions')!;
    expect(line.textContent).toContain('第一次');
    expect(line.querySelector('a')!.getAttribute('href')).toBe(`#/version/${sha('a')}?focus=N1`);
    await mounted!.unmount();
    const quiet = await openApp('#/node/N5');
    expect(quiet.container.querySelector('.node-versions')!.textContent).toContain('第一次导入以来没有改过');
  });

  it('登录的管理员：页头有「去逐条标记」，点一下到图下面标记的地方；没登录的没有', async () => {
    files['data/versions/index.json'] = { format: 1, versions: [entry('a', '第一次', ['N1']), entry('e', 'initial import', [], true)] };
    files[`data/versions/${sha('a')}.json`] = file('a', { nodes: { added: [], removed: [], modified: [{ id: 'N1', changes: [{ field: 'note', label: '注意', after: '加的' }] }] }, names: { N1: '门槛甲' } });
    const guest = await openApp(`#/version/${sha('a')}`);
    await waitFor(guest.container, '.rv-desk');
    expect(queryByText(guest.container, '去逐条标记', 'button')).toBeNull();
    await mounted!.unmount();
    const who = { email: 'admin@example.com', password: 'demo-password' };
    const api = createMemoryApi({ admins: [who] });
    await api.signInAdmin(who.email, who.password);
    const { container } = await openApp(`#/version/${sha('a')}`, api);
    await waitFor(container, '.rv-markbar');
    const seen: Element[] = [];
    const real = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      seen.push(this);
    };
    try {
      await click(getByText(container, '去逐条标记', 'button'));
    } finally {
      Element.prototype.scrollIntoView = real;
    }
    expect(seen).toEqual([container.querySelector('.rv-desk')]);
  });

  it('找不到的版本：说一句，给回到更新记录的链接', async () => {
    files['data/versions/index.json'] = { format: 1, versions: [] };
    const { container } = await openApp(`#/version/${sha('f').slice(0, 7)}`);
    expect(getByText(container, '更新记录里没有这个版本')).toBeTruthy();
  });

  it('完整提交号但列表里还没有（刚发布）：请稍后刷新，不报错', async () => {
    files['data/versions/index.json'] = { format: 1, versions: [] };
    const { container } = await openApp(`#/version/${sha('f')}?focus=N1,N2`);
    expect(container.textContent).toContain('这一版刚发布，网站几分钟后更新，请稍后刷新');
    expect(container.textContent).not.toContain('更新记录里没有这个版本');
  });
});
