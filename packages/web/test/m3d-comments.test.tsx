// @vitest-environment happy-dom
/**
 * 审核台和评论对上（任务书第 6 节）、草稿发布前的把关（第 7 节）：
 * 卡片上列相关的评论和原话；关联了却没改到的列出来；记录上有评论的提醒；版本页回应还待处理的；
 * 评论列表写「草稿 #7 正在改」「PR #10 改到了」；发布前「有问题」要再确认一次；从草稿里拿掉一处。
 */
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildChangeList, type ChangeList, type ChangeSource, type Dataset } from '@cyberpunk2048data/graph-core';
import { DraftPanel } from '../src/admin/AdminGraph.tsx';
import { AdminError, type AdminClient, type ReviewReply } from '../src/admin/client.ts';
import { ToastProvider } from '../src/components/Toast.tsx';
import { createMemoryApi } from '../src/comments/memory.ts';
import type { CommentRow, CommentsApi, Target } from '../src/comments/types.ts';
import { commentIdsIn } from '../src/lib/comment-loop.ts';
import { mapPull } from '../src/lib/github-read.ts';
import { pullsIn, VersionComments } from '../src/review/CommentParts.tsx';
import { changesOf, linkComments, removeTargetsOf, withCommentHints } from '../src/review/comments.ts';
import { directReader } from '../src/review/github.ts';
import ReviewHost, { resetMarkStores } from '../src/review/Host.tsx';
import { commentProgress } from '../src/review/in-progress.ts';
import { saveSummary } from '../src/review/summary.ts';
import { cleanDataset, commitSha, edge, FakeGitHub, node, realSchema, REPO } from './fake-github.ts';
import { click, flush, getByText, Providers, queryByText, render, waitFor } from './dom.tsx';

const schema = realSchema();
const ADMIN = { email: 'admin@example.com', password: 'demo-password' };
const COMMIT = 'c'.repeat(40);
const clone = (ds: Dataset): Dataset => JSON.parse(JSON.stringify(ds)) as Dataset;
const DRAFT: ChangeSource = { kind: 'draft', ref: '7', title: '测试草稿', before: { label: '底图' }, after: { label: '草稿' } };

/** N1 改了注意；新节点 N6（草稿里是 +N1）连着 N2；E3（N4 → N5）换了起点到 N2；N7 删掉；E4（N4 → N5 抑制）换成 E6。 */
function before(): Dataset {
  const ds = cleanDataset();
  ds.nodes.push(node('N4'), node('N5'), node('N7'));
  ds.edges.push(edge('E3', 'N4', 'N5'), edge('E4', 'N4', 'N5', { relation: '抑制' }));
  return ds;
}
function after(): Dataset {
  const ds = clone(before());
  ds.nodes.find((n) => n.id === 'N1')!.note = '照评论改的';
  ds.nodes = ds.nodes.filter((n) => n.id !== 'N7');
  ds.nodes.push(node('N6'));
  ds.edges = ds.edges.filter((e) => e.id !== 'E4');
  ds.edges.push(edge('E5', 'N2', 'N6'), edge('E6', 'N3', 'N5', { refined_from: 'E4' }));
  ds.edges.find((e) => e.id === 'E3')!.from = 'N2';
  ds.tombstones.push({ kind: '节点', id: 'N7', content: '', action: '删除' }, { kind: '连线', id: 'E4', content: '', action: '删除' });
  return ds;
}
const listOf = (source: ChangeSource = DRAFT): ChangeList => buildChangeList({ before: before(), after: after(), schema, source, temp: source.kind === 'draft' ? { N6: '+N1', E5: '+E1', E6: '+E2' } : {} });

let api: CommentsApi;
let mounted: { container: HTMLElement; unmount(): Promise<void> } | null = null;
beforeEach(async () => {
  localStorage.clear();
  resetMarkStores();
  history.replaceState(null, '', '#/test');
  api = createMemoryApi({ admins: [ADMIN] });
  await api.signInAdmin(ADMIN.email, ADMIN.password);
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  vi.unstubAllGlobals();
});
const say = (target: Target, body: string): Promise<CommentRow> => api.create({ target, type: '质疑', body, nickname: '读者', authorDirections: [], targetDirections: [], dataVersion: 'x' });
const on = (id: string): Target => ({ kind: id.startsWith('E') ? 'edge' : 'node', ids: [id] });
const cardEl = (c: HTMLElement, key: string) => [...c.querySelectorAll<HTMLElement>('.rv-stack-item')].find((x) => x.querySelector('.rv-id')?.textContent === key)!;

describe('评论和清单对上', () => {
  it('按 focusFor 的口径：对象本身、连线的一头（换之前的那头也算）；没碰到的、读不到的分开', async () => {
    const list = listOf();
    const n1 = await say(on('N1'), '直接说 N1');
    const n4 = await say(on('N4'), 'E3 换之前的起点');
    const n2 = await say(on('N2'), '新线的一头');
    const n3 = await say({ kind: 'direction', ids: ['A01'] }, '说的是方向');
    const gone = '0'.repeat(8) + '-0000-4000-8000-' + '0'.repeat(12);
    const l = linkComments(list, await api.list({ limit: 100 }), [n1.id, n3.id, gone]);
    expect(l.cardsOf.get(n1.id)).toEqual(['N1']);
    expect([...l.cardsOf.get(n4.id)!].sort()).toEqual(['E3', 'E4']);
    expect([...l.cardsOf.get(n2.id)!].sort()).toEqual(['E3', 'N6']);
    expect(l.missed.map((c) => c.id)).toEqual([n3.id]);
    expect(l.unknown).toEqual([gone]);
    expect(changesOf(list).filter((r) => r.id === 'E3').map((r) => r.from)).toEqual(['N2', 'N4']);
  });

  it('「记录上有评论」只提示直接说这条记录的；要删掉的说得重一点；原来的清单不动', async () => {
    const list = listOf();
    await say(on('N1'), '一条');
    const done = await say(on('N7'), '处理过的');
    await api.setStatus(done.id, '不采纳');
    await say(on('N7'), '还没处理的');
    await say(on('N2'), '只是一头');
    const l2 = withCommentHints(list, linkComments(list, await api.list({ limit: 100 })));
    const hints = (k: string) => l2.cards.find((c) => c.key === k)!.hints.filter((h) => h.code.startsWith('commented')).map((h) => `${h.by} ${h.text}`);
    expect(hints('N1')).toEqual(['rule N1 上有 1 条评论，1 条还没处理。']);
    expect(hints('N7')).toEqual(['rule N7 上有 2 条评论，1 条还没处理。删掉以后这些评论就没了对象，先看看它们说的是什么。']);
    expect(hints('N6')).toEqual([]);
    expect(list.cards.flatMap((c) => c.hints).some((h) => h.code.startsWith('commented'))).toBe(false);
  });

  it('说明里的「评论：<编号>」；PR 列表带上编号（接入点转过一遍也不丢，作者和链接也不丢）', () => {
    const [a, b] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
    expect(commentIdsIn(`照评论改。\n评论：${a}、${b.toUpperCase()}\n别的 ${a}`)).toEqual([a, b]);
    expect(commentIdsIn('评论：很多')).toEqual([]);
    const raw = { number: 10, title: 't', user: { login: 'someone' }, body: `评论: ${a}`, comments: 3, head: {}, base: {}, html_url: 'https://github.com/o/r/pull/10', updated_at: '2026-12-26T00:00:00Z' };
    const once = mapPull(raw);
    expect(once).toMatchObject({ user: 'someone', comments: [a], url: 'https://github.com/o/r/pull/10', updatedAt: '2026-12-26T00:00:00Z' });
    expect(mapPull(JSON.parse(JSON.stringify(once)))).toEqual(once);
    expect(pullsIn('Merge pull request #10 from x/y\n\n早期信号 (#12)，见 #99')).toEqual([10, 12]);
  });

  it('卡片上列出评论和原话（草稿要回应的标出来）；没改到的写在最上面；没登录管理员看不到', async () => {
    const c1 = await say(on('N1'), '<b>这里说反了</b>');
    const lost = await say({ kind: 'direction', ids: ['A01'] }, '这个方向缺节点');
    const linked = [c1.id, lost.id];
    mounted = await render(
      <Providers comments={api}>
        <ReviewHost list={listOf()} linked={linked} />
      </Providers>,
    );
    await waitFor(mounted.container, '.rv-cms');
    const n1 = cardEl(mounted.container, 'N1');
    expect(n1.querySelector('.rv-cms')!.textContent).toContain('相关的评论（1 条）');
    expect(n1.querySelector('.rv-cms')!.textContent).toContain('这份草稿要回应的');
    expect(n1.querySelector('.rv-cms .rv-pre')!.textContent).toBe('<b>这里说反了</b>');
    expect(n1.querySelector('.rv-cms .rv-pre b')).toBeNull();
    const missed = mounted.container.querySelector('[aria-label="没有改到的评论"]')!;
    expect(missed.textContent).toContain('关联了下面 1 条评论，却没有一处改动碰到');
    expect(missed.textContent).toContain('这个方向缺节点');
    await mounted.unmount();
    mounted = await render(
      <Providers comments={null}>
        <ReviewHost list={listOf()} linked={linked} />
      </Providers>,
    );
    await waitFor(mounted.container, '.rv-desk');
    await flush();
    expect(mounted.container.querySelector('.rv-cms')).toBeNull();
  });

  it('筛选：有没有相关评论', async () => {
    await say(on('N1'), '一条');
    history.replaceState(null, '', '#/test?b=all&card=N1');
    mounted = await render(
      <Providers comments={api}>
        <ReviewHost list={listOf()} compactMax={1} />
      </Providers>,
    );
    await waitFor(mounted.container, '[aria-label="按评论筛"]');
    const sel = mounted.container.querySelector<HTMLSelectElement>('[aria-label="按评论筛"]')!;
    const pick = async (v: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(sel, v);
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      });
      return mounted!.container.querySelectorAll('.rv-row').length;
    };
    const total = mounted.container.querySelectorAll('.rv-row').length;
    expect(await pick('open')).toBe(1);
    expect(await pick('no')).toBe(total - 1);
  });
});

describe('版本页：回应这个版本动过、还待处理的评论', () => {
  it('PR 说明里写着的预先勾上；勾选的改状态、发带差异页链接的回复；没勾的不动', async () => {
    const named = await say(on('N1'), 'PR 里写着编号的');
    const other = await say(on('N2'), '只是碰到');
    const far = await say(on('N3'), '已经处理过');
    await api.setStatus(far.id, '不采纳');
    const gh = new FakeGitHub();
    gh.pulls = [{ number: 10, title: 'x', body: `评论：${named.id}`, head: { ref: 'a', sha: commitSha('a') }, base: { ref: 'main' } }];
    const list = listOf({ kind: 'version', ref: COMMIT, title: 'v', before: { label: 'a' }, after: { label: 'b' } });
    let done = 0;
    mounted = await render(
      <Providers comments={api}>
        <ToastProvider>
          <VersionComments v={{ commit: COMMIT, short: 'ccccccc', date: new Date(Date.now() - 60_000).toISOString().replace('Z', '+00:00'), message: 'Merge pull request #10 from x' }} list={list} rows={await api.list({ limit: 100 })} reader={directReader(gh.fetch, REPO)} onDone={() => done++} />
        </ToastProvider>
      </Providers>,
    );
    const c = mounted.container;
    for (let i = 0; i < 20 && !queryByText(c, '回应勾选的 1 条', 'button'); i++) await flush();
    const boxes = [...c.querySelectorAll<HTMLInputElement>('.rv-respond-list input')];
    expect(boxes.map((b) => b.checked)).toEqual([true, false]);
    expect(c.textContent).toContain('写在这一版以后');
    await click(getByText(c, '回应勾选的 1 条', 'button'));
    for (let i = 0; i < 20 && !done; i++) await flush();
    const rows = await api.list({ limit: 100 });
    const now = rows.find((r) => r.id === named.id)!;
    expect(now).toMatchObject({ status: '已采纳', resolvedCommit: COMMIT });
    expect(now.resolvedFocus).toContain('N1');
    const reply = rows.find((r) => r.parentId === named.id)!;
    expect(reply.body).toContain(`#/version/${COMMIT}?focus=N1`);
    expect(rows.find((r) => r.id === other.id)!.status).toBe('待处理');
    expect(rows.filter((r) => r.parentId === other.id)).toEqual([]);
  });
});

const EMPTY = { added: 0, removed: 0, modified: 0 };
const reviewOf = (list: ChangeList, respondsTo: string[] = []): ReviewReply => ({
  draft: { id: 7, rev: 4, status: 'open', base_commit: 'a'.repeat(40), note: '说明', responds_to: respondsTo, responses: {}, created_at: '2026-12-26T00:00:00Z', updated_at: '2026-12-26T00:00:00Z' },
  snapshot: 'a'.repeat(40),
  ops: [{ index: 0, text: '一步' }],
  summary: { nodes: EMPTY, edges: EMPTY, endings: EMPTY, tombstones: 0 },
  nodes: [],
  edges: [],
  endings: [],
  tombstones: [],
  ids: {},
  conflicts: [],
  effects: [],
  validation: { errors: [], warnings: [], infos: 0 },
  graph: { nodes: [], edges: [], truncated: false },
  publishable: true,
  blockers: [],
  publish: { configured: true, message: '' },
  changes: JSON.parse(JSON.stringify(list)),
});

describe('评论列表：已经有人在改', () => {
  it('草稿要回应的、草稿改到的、PR 说明里写着的、打开过的 PR 改到的；点进去到那张卡', async () => {
    const list = listOf();
    const linked = await say(on('N1'), '草稿要回应');
    const touched = await say(on('N7'), '草稿碰到');
    const inPr = await say(on('N9'), 'PR 说明里写着');
    const resolved = await say(on('N1'), '处理过的不写');
    await api.setStatus(resolved.id, '已解决');
    const gh = new FakeGitHub();
    const head = commitSha('h');
    gh.pulls = [{ number: 10, title: 'x', body: `评论：${inPr.id}`, head: { ref: 'a', sha: head }, base: { ref: 'main' } }];
    saveSummary(10, { head, mode: 'single', cards: 1, fps: [], changed: [{ card: 'E3', kind: 'edge', id: 'E3', from: 'N7', to: 'N5' }] });
    const client = { review: async () => reviewOf(list, [linked.id]) } as unknown as AdminClient;
    const p = await commentProgress(await api.list({ limit: 100 }), client, directReader(gh.fetch, REPO));
    expect(p.get(linked.id)).toEqual([{ text: '草稿 #7 正在改', href: '#/admin?tab=draft&card=N1' }]);
    expect(p.get(touched.id)).toEqual([
      { text: '草稿 #7 改到了它说的对象', href: '#/admin?tab=draft&card=N7' },
      { text: 'PR #10 改到了', href: '#/review/pr/10?b=all&card=E3' },
    ]);
    expect(p.get(inPr.id)).toEqual([{ text: 'PR #10 改到了', href: '#/review/pr/10' }]);
    expect(p.has(resolved.id)).toBe(false);
  });
});

describe('草稿的把关', () => {
  function fake(over: Partial<AdminClient> = {}) {
    const calls: string[] = [];
    const client = {
      review: async () => reviewOf(listOf()),
      drafts: async () => [],
      publish: async (rev: number) => (calls.push(`publish ${rev}`), { published: true, commit: COMMIT, title: '', files: [], ids: {}, marked: true, message: '已发布' }),
      removeChange: async (rev: number, targets: { kind: string; id: string }[]) => (calls.push(`remove ${rev} ${targets.map((t) => `${t.kind}:${t.id}`).join(' ')}`), { rev: rev + 1, removed: [] }),
      ...over,
    } as unknown as AdminClient;
    return { client, calls };
  }
  async function open(client: AdminClient) {
    mounted = await render(
      <Providers comments={api}>
        <ToastProvider>
          <DraftPanel client={client} />
        </ToastProvider>
      </Providers>,
    );
    await waitFor(mounted.container, '.rv-stack-item');
    return mounted.container;
  }

  it('有标成「有问题」的（整张卡、单条线）：列出来再确认一次；不确认就不发布；小草稿不为没标记提醒', async () => {
    const asked: string[] = [];
    let answer = false;
    vi.stubGlobal('confirm', (t: string) => (asked.push(t), answer));
    const { client, calls } = fake();
    const c = await open(client);
    await click(cardEl(c, 'N1').querySelector('.rv-mbtn.is-problem'));
    await click(cardEl(c, 'N6').querySelector('.rv-flagbtn'));
    await click(getByText(c, '发布', 'button.btn-primary'));
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('有 2 处标着「有问题」');
    expect(asked[0]).toContain('· N1「');
    expect(asked[0]).toContain('· +E1「在 +N1 的卡里」');
    expect(calls).toEqual([]);
    answer = true;
    await click(getByText(c, '发布', 'button.btn-primary'));
    await flush();
    expect(asked).toHaveLength(3);
    expect(asked[2]).toContain('发布到 main');
    expect(asked[2]).not.toContain('没标');
    expect(calls).toEqual(['publish 4']);
  });

  it('没有标成有问题的：只问平常那一次', async () => {
    const asked: string[] = [];
    vi.stubGlobal('confirm', (t: string) => (asked.push(t), true));
    const { client, calls } = fake();
    const c = await open(client);
    await click(getByText(c, '发布', 'button.btn-primary'));
    await flush();
    expect(asked).toHaveLength(1);
    expect(calls).toEqual(['publish 4']);
  });

  it('从草稿里拿掉这一处：新节点用临时编号；删旧线换新线的两条一起；单条线也能拿；拿不掉时写明是哪几步', async () => {
    vi.stubGlobal('confirm', () => true);
    const { client, calls } = fake();
    const c = await open(client);
    const btn = (key: string) => getByText(cardEl(c, key), '从草稿里拿掉这一处', 'button');
    await click(btn('N6'));
    await flush();
    await click(btn('E4'));
    await flush();
    expect(calls).toEqual(['remove 4 node:+N1', 'remove 4 edge:E4 edge:+E2']);
    await click(cardEl(c, 'N6').querySelector('.rv-flagbtn'));
    await click(getByText(cardEl(c, 'N6'), '从草稿里拿掉这条线', 'button'));
    await flush();
    expect(calls.at(-1)).toBe('remove 4 edge:+E1');
    await mounted!.unmount();
    const bad = fake({ removeChange: async () => Promise.reject(new AdminError('拿不掉：还有 1 步依赖它。', 409, 'depends', ['第 5 步（改连线 E9）：指着 +N1'])) });
    const c2 = await open(bad.client);
    await click(getByText(cardEl(c2, 'N6'), '从草稿里拿掉这一处', 'button'));
    await flush();
    expect(c2.querySelector('.draft-problems')!.textContent).toContain('第 5 步（改连线 E9）');
  });

  it('别的来源没有这个按钮；文献和引用的卡没有可拿的记录', async () => {
    mounted = await render(
      <Providers comments={api}>
        <ReviewHost list={listOf({ ...DRAFT, kind: 'pr' })} />
      </Providers>,
    );
    await waitFor(mounted.container, '.rv-stack-item');
    expect(queryByText(mounted.container, '从草稿里拿掉这一处', 'button')).toBeNull();
    expect(removeTargetsOf({ records: [{ kind: 'citation', id: 'CIT1', state: 'added', fp: 'x' }] } as never)).toEqual([]);
  });
});
