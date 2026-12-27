// @vitest-environment happy-dom
/**
 * 网络抖动时网站怎么办（不联网）：
 * - 读：连不上、断在半路、卡住、5xx 自己再试；404 这类不试；写的请求不重发；
 * - 审核台的代码块没载入成功：等网络通了整页刷新一次，刚刷新过还不行就给出提示，网站不会变白；
 * - 审核页一打开就读，不等登录状态；读 GitHub 的次数用完了就走接入点；登录服务把同一个人再报一遍，审核页不重画。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommentsApi, Session } from '../src/comments/types.ts';
import { createMemoryApi } from '../src/comments/memory.ts';
import { Oops } from '../src/components/Oops.tsx';
import { loadPiece, pieceHooks } from '../src/lib/piece.ts';
import { SITE_FORMAT } from '../src/lib/site.ts';
import { DEFAULT_REPO } from '../src/lib/github-read.ts';
import { again, steadyDefaults, steadyFetch } from '../src/lib/steady.ts';
import { rawBlobs } from '../src/review/github.ts';
import { resetMarkStores } from '../src/review/Host.tsx';
import { PrPage } from '../src/review/pages.tsx';
import { inlineRunner } from '../src/review/pr-run.ts';
import { readerWaits } from '../src/review/use-reader.ts';
import { cleanDataset, commitFiles, commitSha, FakeGitHub, node, realSchema, REPO } from './fake-github.ts';
import { flush, Providers, render, waitFor } from './dom.tsx';

const keep = { ...steadyDefaults, session: readerWaits.session, reload: pieceHooks.reload, now: pieceHooks.now };
let mounted: { unmount(): Promise<void> } | null = null;
beforeEach(() => {
  steadyDefaults.waits = [0, 0];
  localStorage.clear();
  sessionStorage.clear();
  resetMarkStores();
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  Object.assign(steadyDefaults, { waits: keep.waits, stall: keep.stall });
  readerWaits.session = keep.session;
  Object.assign(pieceHooks, { reload: keep.reload, now: keep.now });
  vi.restoreAllMocks();
});

/** 依次照安排回应的 fetch：数字是状态码，'断' 是连不上，'卡' 是一直没有回应，'半' 是收到一半断了。 */
function plan(steps: (number | '断' | '卡' | '半')[]) {
  const seen: string[] = [];
  const get = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push(`${init?.method ?? 'GET'} ${String(input)}`);
    const s = steps.shift() ?? 200;
    if (s === '断') throw new TypeError('Load failed');
    const broken = (after: number) =>
      new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode('{"half":'));
          init?.signal?.addEventListener('abort', () => c.error(new DOMException('aborted', 'AbortError')));
          if (after >= 0) setTimeout(() => c.error(new TypeError('network connection was lost')), after);
        },
      });
    if (s === '半') return new Response(broken(0));
    if (s === '卡') return new Response(broken(-1));
    return new Response(JSON.stringify({ ok: s }), { status: s });
  }) as typeof fetch;
  return { get, seen };
}

describe('读的请求自己再试', () => {
  it('503、连不上、收到一半断了：隔一会儿再试，取到为止；试完还不行，把最后一次的样子交出去', async () => {
    const a = plan([503, '断']);
    expect(await (await steadyFetch(a.get)('/a')).json()).toEqual({ ok: 200 });
    expect(a.seen).toHaveLength(3);
    const b = plan(['半']);
    expect(await (await steadyFetch(b.get)('/b')).json()).toEqual({ ok: 200 });
    const c = plan([503, 503, 503, 503]);
    expect((await steadyFetch(c.get)('/c')).status).toBe(503);
    expect(c.seen).toHaveLength(3);
    const d = plan(['断', '断', '断', '断']);
    await expect(steadyFetch(d.get)('/d')).rejects.toThrow('Load failed');
  });

  it('好一会儿没有新内容：当断了，重新来', async () => {
    steadyDefaults.stall = 20;
    const a = plan(['卡']);
    expect(await (await steadyFetch(a.get)('/a')).json()).toEqual({ ok: 200 });
    expect(a.seen).toHaveLength(2);
  });

  it('404、403、429 再试也一样，不试；写的请求出错也不重发（怕写两遍）', async () => {
    for (const s of [404, 403, 429]) {
      const a = plan([s]);
      expect((await steadyFetch(a.get)('/a')).status).toBe(s);
      expect(a.seen).toHaveLength(1);
    }
    const w = plan([503]);
    expect((await steadyFetch(w.get)('/w', { method: 'POST', body: '{}' })).status).toBe(503);
    expect(w.seen).toEqual(['POST /w']);
  });

  it('可以重复做的事（载入评论服务的代码）：没做成再做，都不成报最后一次的错', async () => {
    let n = 0;
    expect(await again(async () => (++n < 3 ? Promise.reject(new Error(`第 ${n} 次`)) : n))).toBe(3);
    await expect(again(async () => Promise.reject(new Error('不行')))).rejects.toThrow('不行');
  });
});

describe('审核台的代码块没载入成功', () => {
  it('网络通了就整页刷新一次；一分钟内刷新过还不行就报错；网络没通不刷新', async () => {
    let clock = 1_000_000;
    let reloads = 0;
    pieceHooks.now = () => clock;
    pieceHooks.reload = () => void reloads++;
    const bad = () => Promise.reject(new TypeError('Failed to fetch dynamically imported module'));
    let up = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => (up ? new Response('<!doctype html>') : Promise.reject(new TypeError('Load failed'))));
    expect(await loadPiece(async () => '载入了')).toBe('载入了');
    await expect(loadPiece(bad)).rejects.toThrow('dynamically imported');
    expect(reloads).toBe(0);
    up = true;
    void loadPiece(bad);
    await vi.waitFor(() => expect(reloads).toBe(1));
    clock += 5_000;
    await expect(loadPiece(bad)).rejects.toThrow('dynamically imported');
    expect(reloads).toBe(1);
    clock += 60_000;
    void loadPiece(bad);
    await vi.waitFor(() => expect(reloads).toBe(2));
  });

  it('某一页出错：只有这一页显示提示和「刷新」，别的照常', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const Broken = () => {
      throw new Error('Importing a module script failed.');
    };
    const m = await render(
      <div>
        <nav>导航还在</nav>
        <Oops>
          <Broken />
        </Oops>
      </div>,
    );
    mounted = m;
    expect(m.container.textContent).toContain('导航还在');
    expect(m.container.textContent).toContain('这一页没能打开');
    expect(m.container.querySelector('button')!.textContent).toBe('刷新');
    error.mockRestore();
  });
});

describe('登录状态和审核页', () => {
  const ADMIN = { email: 'admin@example.com', password: 'demo-password' };

  /** 一个 PR；网站配了接入点（转发和直接读用同一个假 GitHub，记下走的是哪条路）；登录状态要等 open() 才读得完。usedUp：直接读的次数用完了。 */
  let number = 100;
  async function scene(usedUp = false) {
    const n = ++number; // 同一个 PR 在网站打开期间只算一次：每个场景用自己的编号
    const gh = new FakeGitHub();
    const schema = realSchema();
    const d0 = cleanDataset();
    const m0 = gh.add({ sha: commitSha('m0'), files: commitFiles(d0, schema) }, 'main');
    const d1 = structuredClone(d0);
    d1.nodes.push(node('N10', { name: '新的门槛甲', year: 2045 }));
    const head = gh.add({ sha: commitSha('a'), files: commitFiles(d1, schema), parent: m0 }, 'feat');
    gh.pulls = [{ number: n, title: '加新的门槛甲', head: { ref: 'feat', sha: head }, base: { ref: 'main' } }];
    const paths: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('data/site.json')) return new Response(JSON.stringify({ format: SITE_FORMAT, comments: null, data: { commit: '', date: '', label: '本地', hash: '' }, mcp: null, agent: { url: 'https://x.supabase.co/functions/v1/agent' } }));
      const m = /\/agent\/admin\/github\/(.*)$/.exec(url);
      if (m) {
        paths.push(`接入点 ${m[1]}`);
        const to = m[1]!.replace(/^ref\//, 'git/ref/heads/').replace(/^tree\//, 'git/trees/');
        const res = await gh.fetch(`https://api.github.com/repos/owner/repo/${to}`);
        const j = (await res.json()) as Record<string, never> & { object?: { sha: string }; tree?: unknown; merge_base_commit?: { sha: string } };
        const body = to.startsWith('compare/')
          ? { compare: { mergeBase: j.merge_base_commit!.sha, aheadBy: 1, behindBy: 0 } }
          : to.startsWith('git/ref/')
            ? { sha: j.object!.sha }
            : to.startsWith('git/trees/')
              ? { tree: { files: j.tree } }
              : { pull: { ...j, comments: [] } };
        return new Response(JSON.stringify({ repo: 'owner/repo', via: 'token', ...body }));
      }
      if (url.startsWith('https://api.github.com')) {
        paths.push(`直接读 ${url}`);
        if (usedUp) return new Response(JSON.stringify({ message: 'API rate limit exceeded for 1.2.3.4.' }), { status: 403 });
      }
      return gh.fetch(url.replace(DEFAULT_REPO, REPO));
    });
    const inner = createMemoryApi({ admins: [ADMIN] });
    await inner.signInAdmin(ADMIN.email, ADMIN.password);
    let open = () => undefined as void;
    const ready = new Promise<void>((r) => (open = r));
    const tell = new Set<(s: Session | null) => void>();
    const api: CommentsApi = {
      ...inner,
      getSession: async () => (await ready, inner.getSession()),
      onSessionChange: (cb) => (tell.add(cb), () => void tell.delete(cb)),
      accessToken: async () => 'header.payload.sig',
    };
    history.replaceState(null, '', `#/review/pr/${n}`);
    const m = await render(
      <Providers comments={api}>
        <PrPage n={n} runner={inlineRunner(rawBlobs(gh.fetch, Promise.resolve(null), async () => undefined))} />
      </Providers>,
    );
    mounted = m;
    return { c: m.container, paths, open, tell, session: () => inner.getSession() };
  }

  it('登录状态还没读完：不干等，浏览器直接读，审核台照样出来', async () => {
    const { c, paths } = await scene();
    await waitFor(c, '.rv-desk');
    expect(c.textContent).toContain('读自GitHub（浏览器直接读）');
    expect(paths.every((p) => p.startsWith('直接读'))).toBe(true);
  });

  it('直接读的次数用完了：登录状态一读完就走接入点，页面上写明', async () => {
    readerWaits.session = 600_000; // 不是等过时限才走的
    const { c, paths, open } = await scene(true);
    for (let k = 0; k < 10; k++) await flush();
    expect(c.querySelector('.rv-desk')).toBeNull();
    expect(c.textContent).not.toContain('没能算出');
    open();
    await waitFor(c, '.rv-desk');
    expect(c.textContent).toContain('读自接入点（带令牌）');
    // 头一轮碰过壁，后面就先走接入点
    expect(paths.filter((p) => p.startsWith('直接读')).length).toBeLessThanOrEqual(2);
  });

  it('次数用完了，评论服务又一直连不上：等过时限就说清楚、给「重试」，不一直转圈', async () => {
    readerWaits.session = 10;
    const { c } = await scene(true);
    await waitFor(c, '.empty');
    expect(c.textContent).toContain('读取次数用完了');
    expect([...c.querySelectorAll('button')].some((x) => x.textContent!.includes('重试'))).toBe(true);
  });

  it('切走再切回来，登录服务把同一个人再报一遍：审核页不重画（筛选、滚动、写到一半的说明都还在）', async () => {
    const { c, open, tell, session } = await scene();
    open();
    await waitFor(c, '.rv-desk .rv-mbtn');
    const desk = c.querySelector('.rv-desk')!;
    const same = await session();
    for (const cb of tell) cb({ ...same! });
    for (let k = 0; k < 5; k++) await flush();
    expect(c.querySelector('.rv-desk')).toBe(desk);
  });
});
