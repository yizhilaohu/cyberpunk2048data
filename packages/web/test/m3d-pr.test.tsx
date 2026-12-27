// @vitest-environment happy-dom
/**
 * 审核台的 PR 来源，从头到尾（假 GitHub，不联网）：读 PR → 合并基点 → 文件树 → 只下载 blob 不一样的文件 → 清单 → 页面。
 * 另测：接入点用不了时浏览器直接读；数据里混进格式不对的行、脚本文字、奇怪的链接；文件太大；
 * 手机线路抖动（某个文件 503、断线、内容不完整）时自己再试，点「重试」只取缺的。
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { ChangeList, Dataset } from '@cyberpunk2048data/graph-core';
import { BLOB_TRIES, directReader, endpointReader, fallbackReader, GitHubReadError, rawBlobs, FILE_MAX_BYTES, type PrReader } from '../src/review/github.ts';
import { computePr } from '../src/review/pr-compute.ts';
import { stackOf } from '../src/lib/pr-stack.ts';
import { inlineRunner, planPr } from '../src/review/pr-run.ts';
import { PrPage } from '../src/review/pages.tsx';
import { mapPull } from '../src/lib/github-read.ts';
import { blobSha, cleanDataset, commitFiles, commitSha, edge, FakeGitHub, node, realSchema, REPO } from './fake-github.ts';
import { Providers, click, getByText, render, waitFor } from './dom.tsx';

const schema = realSchema();
const clone = (ds: Dataset): Dataset => JSON.parse(JSON.stringify(ds)) as Dataset;

/** main 上一个提交 M0；PR #1（feat-a）加 N10、改 N3 的名字；PR #2（feat-b，接在 #1 上）加 N11、改 N3 的注意；main 后来改了 N2（M1）。 */
function world(): { gh: FakeGitHub; m0: string; a: string; b: string; m1: string } {
  const gh = new FakeGitHub();
  const d0 = cleanDataset();
  const m0 = gh.add({ sha: commitSha('m0'), files: commitFiles(d0, schema) });
  const da = clone(d0);
  da.nodes.push(node('N10', { name: '新的门槛甲', year: 2045 }));
  da.edges.push(edge('E10', 'N1', 'N10'));
  da.nodes.find((n) => n.id === 'N3')!.name = 'PR 一改的名字';
  const a = gh.add({ sha: commitSha('a'), files: commitFiles(da, schema), parent: m0 }, 'feat-a');
  const db = clone(da);
  db.nodes.push(node('N11', { name: '新的门槛乙', year: 2046 }));
  db.edges.push(edge('E11', 'N10', 'N11'));
  db.nodes.find((n) => n.id === 'N3')!.note = 'PR 二加的注意';
  const b = gh.add({ sha: commitSha('b'), files: commitFiles(db, schema, { 'README.md': '说明改了\n' }), parent: a }, 'feat-b');
  const d1 = clone(d0);
  d1.nodes.find((n) => n.id === 'N2')!.note = 'main 上后来加的';
  const m1 = gh.add({ sha: commitSha('m1'), files: commitFiles(d1, schema), parent: m0 }, 'main');
  gh.pulls = [
    { number: 2, title: '加新的门槛乙', body: '评论：00000000-0000-4000-8000-000000000001', head: { ref: 'feat-b', sha: b }, base: { ref: 'feat-a' } },
    { number: 1, title: '加新的门槛甲', head: { ref: 'feat-a', sha: a }, base: { ref: 'main' } },
  ];
  return { gh, m0, a, b, m1 };
}

const keys = (l: ChangeList) => l.cards.map((c) => `${c.type}:${c.key}`).sort();
const owners = (l: ChangeList) => Object.fromEntries(l.cards.flatMap((c) => c.records.filter((r) => r.kind !== 'tombstone').map((r) => [`${r.kind}:${r.id}`, r.owner ?? ''])));

async function run(gh: FakeGitHub, n: number, mode: 'single' | 'stack', reader: PrReader = directReader(gh.fetch, REPO)) {
  const plan = await planPr(reader, n, mode);
  return { plan, list: await inlineRunner(rawBlobs(gh.fetch, Promise.resolve(null)))(plan.job, () => undefined) };
}

describe('PR 的清单', () => {
  it('只看这个 PR：和它的合并基点（下面那个 PR 的头）比；main 后来动过的记录不算进来', async () => {
    const { gh, a, b } = world();
    const { list } = await run(gh, 2, 'single');
    expect(list.source).toMatchObject({ kind: 'pr', ref: '2', title: '#2 加新的门槛乙', mode: 'single', before: { commit: a }, after: { commit: b }, url: `https://github.com/${REPO}/pull/2` });
    expect(list.counts.nodes).toMatchObject({ added: 1, modified: 1, removed: 0 });
    expect(list.counts.edges).toMatchObject({ added: 1, modified: 0, removed: 0 });
    expect(keys(list)).toEqual(['node-added:N11', 'node-fields:N3']);
    // 不是数据的文件也列出来
    expect(list.files).toEqual(['README.md']);
    expect(list.cards.some((c) => c.records.some((r) => r.main))).toBe(false);
  });

  it('连同下面的 PR 和现在的图比：每处改动标出最后是哪个 PR 动的；只在 main 上改的标「main 也动过」，不算到 PR 头上', async () => {
    const { gh, m1, b } = world();
    const { list } = await run(gh, 2, 'stack');
    expect(list.source).toMatchObject({ mode: 'stack', before: { commit: m1 }, after: { commit: b }, stages: [{ ref: '#1', title: '加新的门槛甲' }, { ref: '#2', title: '加新的门槛乙' }] });
    expect(keys(list)).toEqual(['node-added:N10', 'node-added:N11', 'node-fields:N2', 'node-fields:N3']);
    expect(owners(list)).toEqual({ 'node:N10': '#1', 'edge:E10': '#1', 'node:N11': '#2', 'edge:E11': '#2', 'node:N3': '#2', 'node:N2': '' });
    const n2 = list.cards.find((c) => c.key === 'N2')!;
    expect(n2.records[0]!.main).toBe(true);
    expect(n2.hints.map((h) => h.code)).toContain('main-moved');
  });

  it('一摞：顺着目标分支往下找打开着的 PR；找不到下一层就停，说明底下是哪个分支', () => {
    const open = [
      { number: 3, title: '三', head: { ref: 'c', sha: '' }, base: { ref: 'b' } },
      { number: 2, title: '二', head: { ref: 'b', sha: '' }, base: { ref: 'a' } },
    ];
    expect(stackOf(open[0]!, open)).toEqual({ chain: [2, 3], bottom: 'a' });
    expect(stackOf({ number: 9, head: { ref: 'x' }, base: { ref: 'main' } }, open)).toEqual({ chain: [9], bottom: 'main' });
  });

  it('同一个 blob 只下载一次；没变的文件两边共用', async () => {
    const { gh } = world();
    await run(gh, 2, 'single');
    const raw = gh.requests.filter((r) => r.startsWith('raw.githubusercontent.com'));
    const paths = raw.map((r) => r.split('/').slice(4).join('/'));
    // 两边一共的文件里，没变的只取一次：取的次数 = 不同 blob 的个数
    expect(new Set(raw).size).toBe(raw.length);
    expect(paths.filter((p) => p === 'schema/fields.json')).toHaveLength(1);
    expect(paths.filter((p) => p === 'data/graph/endings.jsonl')).toHaveLength(1);
    // 节点文件四个提交里各不一样（两个 PR 头，main 的合并基点和现在）：各取一次
    expect(paths.filter((p) => p === 'data/graph/nodes/01.jsonl')).toHaveLength(4);
  });

  it('接入点用不了（没登录、被拒）：改为浏览器直接读，页面上写明从哪里读的', async () => {
    const { gh } = world();
    const refuse = (async () => new Response(JSON.stringify({ error: '要用网站管理员登录的令牌' }), { status: 401 })) as typeof fetch;
    const reader = fallbackReader(endpointReader('https://x.supabase.co/functions/v1/agent', async () => 'eyJ.a.b', refuse), directReader(gh.fetch, REPO));
    const { list } = await run(gh, 1, 'single', reader);
    expect(list.counts.nodes.added).toBe(1);
    expect(reader.via()).toBe('GitHub（浏览器直接读）');
    // 「没有这个 PR」不换路：换了也一样
    const missing = await planPr(reader, 99, 'single').catch((e: Error) => e);
    expect((missing as Error).message).toContain('没有这个');
  });

  it('PR 改了体检设置：改后那一边按 PR 里的级别体检，总览里写明设置也改了', async () => {
    const { gh, m1 } = world();
    const ds = clone(cleanDataset());
    ds.edges.push(edge('E12', 'N3', 'N1'));
    const settings = JSON.stringify({ version: 1, rule_levels: { 'edge.reversed': 'error' } });
    const c = gh.add({ sha: commitSha('levels'), files: commitFiles(ds, schema, { 'schema/validate.json': settings }), parent: m1 }, 'levels');
    gh.pulls.push({ number: 6, title: '提了级别', head: { ref: 'levels', sha: c }, base: { ref: 'main' } });
    const { list } = await run(gh, 6, 'single');
    expect(list.issues.find((i) => i.rule === 'edge.reversed')?.level).toBe('error');
    expect(list.alerts.map((a) => a.code)).toContain('schema-changed');
  });

  it('格式不对的行：明白报出是哪个文件第几行', async () => {
    const { gh, m1 } = world();
    const files = new Map(gh.commits.get(m1)!.files);
    files.set('data/graph/nodes/01.jsonl', `${files.get('data/graph/nodes/01.jsonl')!}{"id":"N99","name":坏的}\n`);
    const c = gh.add({ sha: commitSha('bad'), files, parent: m1 }, 'bad');
    gh.pulls.push({ number: 5, title: '坏数据', head: { ref: 'bad', sha: c }, base: { ref: 'main' } });
    const e = await run(gh, 5, 'single').catch((x: Error) => x);
    expect(e).toBeInstanceOf(Error);
    expect((e as Error).message).toMatch(/data\/graph\/nodes\/01\.jsonl 第 \d+ 行/);
  });

  it('文件太大：说清楚，不下载', async () => {
    const { gh } = world();
    const { plan } = await run(gh, 1, 'single');
    plan.job.after.tree.files.find((f) => f.path === 'data/graph/nodes/01.jsonl')!.size = FILE_MAX_BYTES + 1;
    const e = await computePr(plan.job, rawBlobs(gh.fetch, Promise.resolve(null))).catch((x: Error) => x);
    expect((e as Error).message).toContain('超过了 40 MB 的上限');
  });

  it('外人写的标题、说明、链接：链接只认 https 的 github.com；文字原样', () => {
    const p = mapPull({ number: 7, title: '<script>alert(1)</script>改年份', user: { login: 'x' }, head: { ref: 'h', sha: 'a'.repeat(40) }, base: { ref: 'main', sha: 'b'.repeat(40) }, html_url: 'javascript:alert(1)' });
    expect(p.url).toBe('');
    expect(p.title).toBe('<script>alert(1)</script>改年份');
    expect(mapPull({ ...p, html_url: 'http://github.com/x' }).url).toBe('');
    expect(mapPull({ ...p, html_url: 'https://evil.example/x' }).url).toBe('');
    expect(mapPull({ ...p, number: 7, head: { ref: 'h', sha: 'not-a-sha' } }).head.sha).toBe('');
  });
});

/** 浏览器的缓存（只有用到的两个方法）。 */
function fakeCache() {
  const kept = new Map<string, string>();
  const cache = { match: async (k: string) => (kept.has(k) ? new Response(kept.get(k)) : undefined), put: async (k: string, r: Response) => void kept.set(k, await r.text()) };
  return { kept, cache: cache as unknown as Cache };
}
const NODES = 'data/graph/nodes/01.jsonl';
const noWait = async () => undefined;

describe('手机线路抖动', () => {
  const load = async (gh: FakeGitHub, cache: Cache | null = null, said: string[] = []) => {
    const plan = await planPr(directReader(gh.fetch, REPO), 1, 'single');
    return computePr(plan.job, rawBlobs(gh.fetch, Promise.resolve(cache), noWait), (p) => said.push(p.text));
  };
  const rawOf = (gh: FakeGitHub) => gh.requests.filter((r) => r.startsWith('raw.')).map((r) => r.split('/').slice(4).join('/'));

  it('某个文件先回 503、再断一次线：自己再试就取到了，清单和没出错时一样；进度里写着正在再试', async () => {
    const { gh } = world();
    const calm = await load(gh);
    gh.faults.set(NODES, [503, 0]);
    const said: string[] = [];
    const list = await load(gh, null, said);
    expect(list.cards.map((c) => c.fp)).toEqual(calm.cards.map((c) => c.fp));
    expect(said).toContain(`${NODES} 没取到（HTTP 503），正在再试……`);
  });

  it('raw.githubusercontent.com 一直不给：按编号向 api.github.com 要同一份内容', async () => {
    const { gh } = world();
    gh.faults.set(NODES, Array(50).fill(503));
    const list = await load(gh);
    expect(list.counts.nodes.added).toBe(1);
    expect(gh.requests.some((r) => r.startsWith(`api.github.com/repos/${REPO}/git/blobs/`))).toBe(true);
  });

  it('收到的内容少了一截（或被换成了别的网页）：不用、不存，接着再试；缓存里要是坏的也重新取', async () => {
    const { gh } = world();
    const { kept, cache } = fakeCache();
    gh.faults.set(NODES, [-1]);
    const list = await load(gh, cache);
    expect(list.counts.nodes.added).toBe(1);
    const good = new Map(kept);
    for (const [key, text] of kept) expect(key.endsWith(blobSha(text))).toBe(true);
    // 把一份缓存弄坏：对不上编号，当没有
    const key = [...kept].find(([, t]) => t.includes('新的门槛甲'))![0];
    kept.set(key, '<html>请先登录无线网络</html>');
    gh.requests = [];
    expect((await load(gh, cache)).counts.nodes.added).toBe(1);
    expect(rawOf(gh)).toEqual([NODES]);
    expect(kept.get(key)).toBe(good.get(key));
  });

  it('有一个文件怎么都取不到：别的照样取完存好，说清差几个；点「重试」只取缺的那个', async () => {
    const { gh } = world();
    const { cache } = fakeCache();
    // 合并基点和头各有一份节点文件，都取不到；按编号取也被拒（读取次数用完了）
    gh.faults.set(NODES, Array(50).fill(503));
    gh.faults.set('blobs', Array(50).fill(403));
    const e = (await load(gh, cache).catch((x: Error) => x)) as GitHubReadError;
    expect(e).toBeInstanceOf(GitHubReadError);
    const total = new Set(rawOf(gh)).size;
    expect(e.message).toMatch(/^取不到 data\/graph\/nodes\/01\.jsonl（HTTP 503，试了 \d 次）。已经取到 \d+ \/ \d+ 个文件，点「重试」接着取。$/);
    const [done, all] = /已经取到 (\d+) \/ (\d+)/.exec(e.message)!.slice(1).map(Number) as [number, number];
    expect(all - done).toBe(rawOf(gh).filter((p) => p === NODES).length / BLOB_TRIES.filter((t) => t.from === 'raw').length);
    expect(total).toBeGreaterThan(3);
    gh.faults.clear();
    gh.requests = [];
    expect((await load(gh, cache)).counts.nodes.added).toBe(1);
    expect(new Set(rawOf(gh))).toEqual(new Set([NODES]));
  });

  it('整个断了：试过几个文件都不行就停下来说，不把每个文件挨个试一遍', async () => {
    const { gh } = world();
    const plan = await planPr(directReader(gh.fetch, REPO), 1, 'single');
    let asked = 0;
    const down = (async () => {
      asked++;
      throw new TypeError('Load failed');
    }) as unknown as typeof fetch;
    const e = await computePr(plan.job, rawBlobs(down, Promise.resolve(null), noWait)).catch((x: Error) => x);
    expect((e as Error).message).toContain('连不上 raw.githubusercontent.com');
    // 同时取 6 个；头两个失败时还没到三个，那两条线会各再拿一个
    expect(asked).toBeLessThanOrEqual(8 * BLOB_TRIES.length);
  });

  it('接入点和直接读都没读成：下次再从接入点试起，不会一直卡在直接读那条路上', async () => {
    const { gh } = world();
    let up = false;
    const viaEndpoint: PrReader = { ...directReader(gh.fetch, REPO), pulls: async () => (up ? directReader(gh.fetch, REPO).pulls() : Promise.reject(new GitHubReadError('接入点出错（502）。', 502))), via: () => '接入点' };
    const used = { ...directReader(gh.fetch, REPO), pulls: async () => Promise.reject(new GitHubReadError('GitHub 的读取次数用完了', 429)) };
    const reader = fallbackReader(viaEndpoint, used);
    expect(((await reader.pulls().catch((x: Error) => x)) as Error).message).toContain('用完了');
    up = true;
    expect(await reader.pulls()).toHaveLength(2);
    expect(reader.via()).toBe('接入点');
  });
});

let mounted: { unmount(): Promise<void> } | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

describe('PR 页', () => {
  it('从头到尾：读 PR、算清单、铺出卡片；换「连同下面的 PR」再算一遍，卡片上标出是哪个 PR；脚本文字原样显示、坏链接不出链接', async () => {
    const { gh, a } = world();
    const bad = clone(cleanDataset());
    bad.nodes.push(node('N12', { name: '<img src=x onerror="alert(1)">名字' }));
    const c = gh.add({ sha: commitSha('x'), files: commitFiles(bad, schema), parent: a }, 'feat-x');
    gh.pulls.push({ number: 8, title: '<script>alert(1)</script>改年份', body: '看这里 javascript:alert(1)', head: { ref: 'feat-x', sha: c }, base: { ref: 'main' }, html_url: 'javascript:alert(1)' });
    const reader = directReader(gh.fetch, REPO);
    const runner = inlineRunner(rawBlobs(gh.fetch, Promise.resolve(null)));
    history.replaceState(null, '', '#/review/pr/2');
    mounted = await render(
      <Providers>
        <PrPage n={2} reader={reader} runner={runner} />
      </Providers>,
    );
    const root = (mounted as unknown as { container: HTMLElement }).container;
    await waitFor(root, '.rv-desk');
    expect(root.querySelector('h1')!.textContent).toContain('#2 加新的门槛乙');
    expect(root.textContent).toContain('读自GitHub（浏览器直接读）');
    expect(root.querySelectorAll('.rv-stack-item')).toHaveLength(2);
    expect(getByText(root, '在 GitHub 上看', 'a').getAttribute('href')).toBe(`https://github.com/${REPO}/pull/2`);
    // 换成整摞一起审（地址里记着，刷新、分享都一样）
    await click(getByText(root, '连同下面的 PR 和现在的图比', 'button'));
    expect(location.hash).toBe('#/review/pr/2?mode=stack');
    await mounted.unmount();
    mounted = await render(
      <Providers>
        <PrPage n={2} reader={reader} runner={runner} />
      </Providers>,
    );
    const again = (mounted as unknown as { container: HTMLElement }).container;
    await waitFor(again, '.rv-desk');
    const n10 = [...again.querySelectorAll('.rv-stack-item')].find((x) => x.textContent!.includes('N10'))!;
    expect(n10.textContent).toContain('#1');
    expect(again.textContent).toContain('main 也动过');
    await mounted.unmount();
    // 外人写的东西：原样显示成文字，不变成标签、不出坏链接
    history.replaceState(null, '', '#/review/pr/8');
    mounted = await render(
      <Providers>
        <PrPage n={8} reader={reader} runner={runner} />
      </Providers>,
    );
    const x = (mounted as unknown as { container: HTMLElement }).container;
    await waitFor(x, '.rv-desk');
    expect(x.querySelector('h1')!.textContent).toContain('<script>alert(1)</script>改年份');
    expect(x.querySelector('script, img[src="x"]')).toBeNull();
    expect([...x.querySelectorAll('a')].some((l) => (l.getAttribute('href') ?? '').startsWith('javascript:'))).toBe(false);
    expect(x.textContent).toContain('<img src=x onerror="alert(1)">名字');
  });
});
