// @vitest-environment happy-dom
/**
 * 审核台的 PR 来源，从头到尾（假 GitHub，不联网）：读 PR → 合并基点 → 文件树 → 只下载 blob 不一样的文件 → 清单 → 页面。
 * 另测：浏览器直接读和接入点两条路怎么配合；数据里混进格式不对的行、脚本文字、奇怪的链接；文件太大；
 * 手机线路抖动（某个文件 503、断线、内容不完整）时自己再试，点「重试」只取缺的；
 * 再打开同一个 PR：先显示上次的，核对过再换成新的，GitHub 不理人也看得成。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChangeList, Dataset } from '@cyberpunk2048data/graph-core';
import { BLOB_TRIES, directReader, eitherReader, eitherWaits, endpointReader, GitHubReadError, rawBlobs, FILE_MAX_BYTES, type PrReader } from '../src/review/github.ts';
import { AT_ONCE, computePr } from '../src/review/pr-compute.ts';
import { stackOf } from '../src/lib/pr-stack.ts';
import { inlineRunner, planPr } from '../src/review/pr-run.ts';
import { PrPage, resetPrPages } from '../src/review/pages.tsx';
import { mapPull } from '../src/lib/github-read.ts';
import { blobSha, cleanDataset, commitFiles, commitSha, edge, FakeGitHub, node, realSchema, REPO } from './fake-github.ts';
import { Providers, click, flush, getByText, render, waitFor } from './dom.tsx';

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

  it('下载时大的先取，一次取好几个，也不会一下子全发出去', async () => {
    const { gh } = world();
    const plan = await planPr(directReader(gh.fetch, REPO), 1, 'single');
    // 假仓库只有十来个文件，垫一些空的，凑到比一批多
    const extra = Array.from({ length: 20 }, (_, i) => ({ path: `data/graph/nodes/${20 + i}.jsonl`, sha: `extra${i}`, size: 10 + i }));
    plan.job.after.tree = { ...plan.job.after.tree, files: [...plan.job.after.tree.files, ...extra] };
    const read = rawBlobs(gh.fetch, Promise.resolve(null), noWait);
    const sizes: number[] = [];
    let flying = 0;
    let most = 0;
    await computePr(plan.job, async (repo, commit, file) => {
      sizes.push(file.size);
      most = Math.max(most, ++flying);
      await new Promise((r) => setTimeout(r, 2));
      const text = file.sha.startsWith('extra') ? '' : await read(repo, commit, file);
      flying--;
      return text;
    });
    expect(sizes.length).toBeGreaterThan(AT_ONCE);
    expect(sizes).toEqual([...sizes].sort((a, b) => b - a));
    expect(most).toBe(AT_ONCE);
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
    // 头两个失败时还没到三个，那两条线会各再拿一个
    expect(asked).toBeLessThanOrEqual((AT_ONCE + 2) * BLOB_TRIES.length);
  });
});

describe('读 GitHub 的两条路：浏览器直接读、接入点', () => {
  const keep = eitherWaits.patience;
  afterEach(() => void (eitherWaits.patience = keep));
  /** 记下走了哪条路的读法；how 决定这条路现在怎么样。 */
  function paths(gh: FakeGitHub) {
    const seen: string[] = [];
    const path = (name: string, how: () => Promise<void>): PrReader => {
      const r = directReader(gh.fetch, REPO);
      const go = <A extends unknown[], T>(f: (...a: A) => Promise<T>) => async (...args: A): Promise<T> => (seen.push(name), await how(), f(...args));
      return { pulls: go(r.pulls), pull: go(r.pull), compare: go(r.compare), ref: go(r.ref), tree: go(r.tree), repo: r.repo, via: () => name };
    };
    return { seen, path };
  }
  const fine = async () => undefined;
  const fail = (message: string, status: number) => async () => Promise.reject(new GitHubReadError(message, status));
  const usedUp = fail('GitHub 的读取次数用完了（不带令牌每小时 60 次），过一会儿再试。', 429);

  it('平时直接读，不去麻烦接入点；没有这个 PR 就是没有，也不去问接入点', async () => {
    const { gh } = world();
    const { seen, path } = paths(gh);
    const reader = eitherReader(path('直接读', fine), path('接入点', fine));
    const { list } = await run(gh, 1, 'single', reader);
    expect(list.counts.nodes.added).toBe(1);
    expect(reader.via()).toBe('直接读');
    const missing = await planPr(reader, 99, 'single').catch((e: Error) => e);
    expect((missing as Error).message).toContain('没有这个');
    expect(new Set(seen)).toEqual(new Set(['直接读']));
  });

  it('直接读的次数用完了：马上让接入点读，读成以后先走接入点，不再每次先碰一回壁', async () => {
    const { gh } = world();
    const { seen, path } = paths(gh);
    const reader = eitherReader(path('直接读', usedUp), path('接入点', fine));
    const { list } = await run(gh, 1, 'single', reader);
    expect(list.counts.nodes.added).toBe(1);
    expect(reader.via()).toBe('接入点');
    seen.length = 0;
    await reader.pulls();
    expect(seen).toEqual(['接入点']);
  });

  it('直接读一直没回应：过一会儿接入点也去读，谁先读到用谁的，不干等', async () => {
    eitherWaits.patience = 5;
    const { gh } = world();
    const { path } = paths(gh);
    const reader = eitherReader(path('直接读', () => new Promise(() => undefined)), path('接入点', fine));
    expect(await reader.pulls()).toHaveLength(2);
    expect(reader.via()).toBe('接入点');
  });

  it('没登录、接入点也走不了：报直接读的错（那才是原因）；两条路里只要有一条好了，再点「重试」就行', async () => {
    const { gh } = world();
    const { path } = paths(gh);
    let how: () => Promise<void> = usedUp;
    const reader = eitherReader(path('直接读', usedUp), path('接入点', () => how()));
    how = fail('没有登录管理员，或者网站没配接入点。', 401);
    expect(((await reader.pulls().catch((x: Error) => x)) as Error).message).toContain('用完了');
    how = fine;
    expect(await reader.pulls()).toHaveLength(2);
  });

  it('接入点回 401：读法说清楚是没登录', async () => {
    const refuse = (async () => new Response(JSON.stringify({ error: '要用网站管理员登录的令牌' }), { status: 401 })) as typeof fetch;
    const e = await endpointReader('https://x.supabase.co/functions/v1/agent', async () => 'eyJ.a.b', refuse).pulls().catch((x: GitHubReadError) => x);
    expect([(e as GitHubReadError).status, (e as GitHubReadError).message]).toEqual([401, '要用网站管理员登录的令牌']);
  });

  it('能一起问的一起问：不管比哪种，三个来回以内就把 PR、合并基点、文件树都读齐，同一棵树不读两遍', async () => {
    const { gh } = world();
    for (const [n, mode] of [[1, 'single'], [2, 'single'], [2, 'stack']] as const) {
      const r = directReader(gh.fetch, REPO);
      let round = 0;
      const calls: string[] = [];
      let last = 0;
      const slow = <A extends unknown[], T>(name: string, f: (...a: A) => Promise<T>) => async (...args: A): Promise<T> => {
        const mine = round + 1;
        calls.push(`${name} ${args.join(' ')}`);
        const x = await f(...args);
        await new Promise((ok) => setTimeout(ok, 15));
        round = Math.max(round, mine);
        last = Math.max(last, mine);
        return x;
      };
      await planPr({ ...r, pulls: slow('列表', r.pulls), pull: slow('PR', r.pull), compare: slow('比较', r.compare), ref: slow('分支', r.ref), tree: slow('树', r.tree) }, n, mode);
      expect([n, mode, last <= 3]).toEqual([n, mode, true]);
      expect(new Set(calls).size).toBe(calls.length);
    }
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

describe('再打开同一个 PR：不等 GitHub，先显示上次的', () => {
  /** 浏览器的缓存仓库：按名字分开，关了网页还在。 */
  const disk = new Map<string, ReturnType<typeof fakeCache>>();
  const named = (name: string) => disk.get(name) ?? disk.set(name, fakeCache()).get(name)!;
  beforeEach(() => {
    disk.clear();
    resetPrPages();
    vi.stubGlobal('caches', { open: async (name: string) => named(name).cache });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    resetPrPages();
  });

  /** 清单算了几遍。 */
  let runs = 0;
  /** 网站重新打开（内存里的都没了，缓存还在），到 PR #2 这一页。 */
  async function open(gh: FakeGitHub, reader: PrReader = directReader(gh.fetch, REPO)): Promise<HTMLElement> {
    await mounted?.unmount();
    resetPrPages();
    history.replaceState(null, '', '#/review/pr/2');
    runs = 0;
    const run = inlineRunner(rawBlobs(gh.fetch, Promise.resolve(named('文件').cache), noWait));
    const m = await render(
      <Providers>
        <PrPage n={2} reader={reader} runner={(job, step) => (runs++, run(job, step))} />
      </Providers>,
    );
    mounted = m;
    return m.container;
  }
  const says = async (c: HTMLElement, text: string) => {
    for (let k = 0; k < 200 && !c.textContent!.includes(text); k++) await flush();
    expect(c.textContent).toContain(text);
  };
  /** 每个回答都等放行。 */
  const slow = (gh: FakeGitHub) => {
    let go = () => undefined as void;
    const gate = new Promise<void>((r) => (go = r));
    const r = directReader(gh.fetch, REPO);
    return { go: () => go(), reader: { ...r, pull: async (n: number) => (await gate, r.pull(n)), ref: async (b: string) => (await gate, r.ref(b)) } satisfies PrReader };
  };
  const refuse = (gh: FakeGitHub): PrReader => ({ ...directReader(gh.fetch, REPO), pull: async () => Promise.reject(new GitHubReadError('GitHub 暂时没有回应。', 503)) });

  it('没有变：GitHub 还没回话审核台就出来了；核对完只改那行字，审核台不重画，也不再下载', async () => {
    const { gh } = world();
    await says(await open(gh), '读自GitHub（浏览器直接读）');
    gh.requests = [];
    const { go, reader } = slow(gh);
    const c = await open(gh, reader);
    await waitFor(c, '.rv-desk');
    expect(c.textContent).toMatch(/先显示上次打开时（\d+\/\d+ \d\d:\d\d）的内容，正在核对有没有新提交……/);
    expect(gh.requests).toEqual([]);
    const desk = c.querySelector('.rv-desk');
    go();
    await says(c, '读自GitHub（浏览器直接读）');
    expect(c.textContent).not.toContain('先显示上次');
    expect(c.textContent).not.toContain('有变化');
    expect(c.querySelector('.rv-desk')).toBe(desk);
    expect(gh.requests.filter((r) => r.startsWith('raw.'))).toEqual([]);
    expect(runs).toBe(1);
  });

  it('有了新提交：先显示上次的，读到以后换成新的、写明换过；再打开就不再说', async () => {
    const { gh, b } = world();
    await says(await open(gh), '读自GitHub');
    const ds = clone(cleanDataset());
    ds.nodes.push(node('N77', { name: '后来又推的门槛', year: 2047 }));
    const next = gh.add({ sha: commitSha('b2'), files: commitFiles(ds, schema), parent: b }, 'feat-b');
    gh.pulls.find((p) => p.number === 2)!.head = { ref: 'feat-b', sha: next };
    const { go, reader } = slow(gh);
    const c = await open(gh, reader);
    await waitFor(c, '.rv-desk');
    expect(c.textContent).toContain('N11');
    expect(c.textContent).not.toContain('N77');
    go();
    await says(c, '上次打开以后这个 PR 有变化，已换成最新的。');
    expect(c.textContent).toContain('N77');
    const again = await open(gh);
    await says(again, '读自GitHub');
    expect(again.textContent).toContain('N77');
    expect(again.textContent).not.toContain('有变化');
  });

  it('GitHub 不理人：上次的照样看得成，写明没核对成；点「重试」再问', async () => {
    const { gh } = world();
    await says(await open(gh), '读自GitHub');
    let down = true;
    const good = directReader(gh.fetch, REPO);
    const c = await open(gh, { ...good, pull: (n) => (down ? refuse(gh).pull(n) : good.pull(n)) });
    await says(c, '没能核对有没有新提交：GitHub 暂时没有回应。');
    expect(c.querySelector('.rv-desk')).not.toBeNull();
    expect(c.textContent).toContain('可以照常标');
    down = false;
    await click(getByText(c, '重试', 'button'));
    await says(c, '读自GitHub');
    expect(c.textContent).not.toContain('没能核对有没有新提交');
  });

  it('上次的内容算不出来了（缓存被清、又断网）：和没打开过一样，等 GitHub；都不行才报错', async () => {
    const { gh } = world();
    await says(await open(gh), '读自GitHub');
    disk.delete('文件');
    gh.faults.set(NODES, Array(BLOB_TRIES.length * 3).fill(503));
    gh.faults.set('blobs', Array(50).fill(403));
    const c = await open(gh, refuse(gh));
    await waitFor(c, '.empty');
    expect(c.textContent).toContain('GitHub 暂时没有回应。');
    gh.faults.clear();
    await click(getByText(c, '重试', 'button'));
    await waitFor(c, '.rv-desk'); // 文件又取得到了：上次的能看
    await says(c, '没能核对有没有新提交');
  });
});
