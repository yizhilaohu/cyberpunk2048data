/**
 * 审核台读 GitHub 上的 PR：
 * - 列表、说明、文件树：浏览器自己向 api.github.com 读（仓库是公开的），次数用完、出错、好一会儿没回应时，
 *   让接入点的只读转发也去读（要管理员登录；接入点先带令牌、被拒再不带令牌读），谁先读到用谁的（eitherReader）。
 * - 文件内容：浏览器直接从 raw.githubusercontent.com 取，按 blob 编号缓存（浏览器的 Cache Storage，没有就只放在内存里）。
 *   文件大小、行数都有上限，超了说清楚。
 * 一个 PR 要取五十来个文件，手机、代理的线路常有一两个偶发的 503：取不到就自己再试，还不行就按编号向 api.github.com 要同一份内容；
 * 收到的内容按 blob 编号（就是内容的散列）核对过才用、才缓存。
 */
import {
  DEFAULT_REPO,
  GITHUB_API,
  githubPaths,
  GitHubReadError,
  mapCompare,
  mapPullFull,
  mapPulls,
  mapRef,
  mapTree,
  RAW_BASE,
  REPO_RE,
  type CompareLite,
  type PullFull,
  type PullLite,
  type TreeFile,
  type TreeLite,
} from '../lib/github-read.ts';
import { fetchWhole, isPassing, sleep, steady, steadyFetch } from '../lib/steady.ts';

export { GitHubReadError, type CompareLite, type PullFull, type PullLite, type TreeFile, type TreeLite };

/** 一个文件最大多少字节、多少行；一次比较一共最多下载多少字节。 */
export const FILE_MAX_BYTES = 40 * 1024 * 1024;
export const FILE_MAX_LINES = 300_000;
export const JOB_MAX_BYTES = 400 * 1024 * 1024;

export interface PrReader {
  pulls(): Promise<PullLite[]>;
  pull(n: number): Promise<PullFull>;
  compare(a: string, b: string): Promise<CompareLite>;
  ref(branch: string): Promise<string>;
  tree(commit: string): Promise<TreeLite>;
  /** 仓库（owner/name）。 */
  repo(): string;
  /** 最近一次是从哪里读的（页面上写明）。 */
  via(): string;
}

interface ViaReply {
  repo?: string;
  via?: 'token' | 'public';
}

/** 走接入点的只读转发。只再试一次：它和直接读是两条路，一条不行还有另一条。 */
const viaEndpoint = steadyFetch(undefined, [1_000]);
export function endpointReader(endpoint: string, token: () => Promise<string | null>, get: typeof fetch = viaEndpoint): PrReader {
  const base = `${endpoint.replace(/\/+$/, '')}/admin/github`;
  let repo = DEFAULT_REPO;
  let via = '接入点';
  async function call<T>(path: string): Promise<T & ViaReply> {
    const t = await token();
    if (!t) throw new GitHubReadError('没有登录管理员。', 401);
    let res: Response;
    try {
      res = await get(`${base}${path}`, { headers: { authorization: `Bearer ${t}` } });
    } catch {
      throw new GitHubReadError('连不上接入点。', 0);
    }
    const data = (await res.json().catch(() => null)) as (T & ViaReply & { error?: string }) | null;
    if (!res.ok || !data) throw new GitHubReadError(data?.error ?? `接入点出错（${res.status}）。`, res.status);
    if (data.repo && REPO_RE.test(data.repo)) repo = data.repo;
    via = data.via === 'token' ? '接入点（带令牌）' : '接入点（不带令牌）';
    return data;
  }
  const enc = (s: string) => encodeURIComponent(s).replace(/%2F/g, '/');
  return {
    pulls: async () => mapPulls((await call<{ pulls: unknown }>('/pulls')).pulls),
    pull: async (n) => mapPullFull((await call<{ pull: unknown }>(`/pulls/${n}`)).pull),
    // 接入点已经换成了短的形状，这里再过一遍（只留认得的字段）
    compare: async (a, b) => {
      const c = (await call<{ compare: CompareLite }>(`/compare/${enc(a)}...${enc(b)}`)).compare;
      return mapCompare({ merge_base_commit: { sha: c?.mergeBase }, ahead_by: c?.aheadBy, behind_by: c?.behindBy });
    },
    ref: async (branch) => mapRef({ sha: (await call<{ sha: string }>(`/ref/${enc(branch)}`)).sha }),
    tree: async (commit) => {
      const t = (await call<{ tree: TreeLite }>(`/tree/${commit}`)).tree;
      return mapTree({ tree: (t?.files ?? []).map((f) => ({ ...f, type: 'blob' })) }, commit);
    },
    repo: () => repo,
    via: () => via,
  };
}

/** 浏览器自己向 api.github.com 读（不带令牌；每小时 60 次）。 */
export function directReader(get: typeof fetch = steady, repoName = DEFAULT_REPO): PrReader {
  async function call(path: string): Promise<unknown> {
    let res: Response;
    try {
      res = await get(`${GITHUB_API}/repos/${repoName}${path}`, { headers: { accept: 'application/vnd.github+json' } });
    } catch {
      throw new GitHubReadError('连不上 GitHub（在内地可能需要开启代理）。', 0);
    }
    if (!res.ok) {
      const msg = ((await res.json().catch(() => null)) as { message?: string } | null)?.message ?? '';
      if (res.status === 403 && /rate limit/i.test(msg)) throw new GitHubReadError('GitHub 的读取次数用完了（不带令牌每小时 60 次），过一会儿再试。', 429);
      if (res.status === 404) throw new GitHubReadError('GitHub 上没有这个（PR、分支或提交）。', 404);
      throw new GitHubReadError(`GitHub 出错（HTTP ${res.status}）。`, res.status);
    }
    return res.json();
  }
  return {
    pulls: async () => mapPulls(await call(githubPaths.pulls())),
    pull: async (n) => mapPullFull(await call(githubPaths.pull(n))),
    compare: async (a, b) => mapCompare(await call(githubPaths.compare(a, b))),
    ref: async (branch) => mapRef(await call(githubPaths.ref(branch))),
    tree: async (commit) => mapTree(await call(githubPaths.tree(commit)), commit),
    repo: () => repoName,
    via: () => 'GitHub（浏览器直接读）',
  };
}

/** 先走的那条路多久没回应，就让另一条也去读（毫秒，测试里可以改）。 */
export const eitherWaits = { patience: 2_500 };

/**
 * 两条路都能读，谁快用谁：平时浏览器直接读（一个来回就到）；它出错（次数用完、连不上）或者好一会儿没回应，就让接入点也去读，
 * 谁先读到用谁的，以后先走那一条。都没读到才报错。
 * - 直接读每个网络每小时只有 60 次，手机代理的出口常是很多人共用的，说用完就用完；
 * - 接入点带令牌，不受这个限制，但每次都要先核对登录，慢一倍。
 * 直接读说「没有这个」（404）、参数不对（400），就是没有，不再去问接入点。
 */
export function eitherReader(direct: PrReader, backup: PrReader | null): PrReader {
  if (!backup) return direct;
  let use = direct;
  const missing = (e: unknown) => e instanceof GitHubReadError && (e.status === 404 || e.status === 400);
  const run = <T>(f: (r: PrReader) => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const [first, second] = use === direct ? [direct, backup] : [backup, direct];
      const faults = new Map<PrReader, unknown>();
      let started = false;
      let over = false;
      const go = (r: PrReader) =>
        void f(r).then(
          (x) => {
            if (over) return;
            end();
            use = r;
            resolve(x);
          },
          (e: unknown) => {
            if (over) return;
            faults.set(r, e);
            if (faults.size < 2 && !(r === direct && missing(e))) return other();
            end();
            const b = faults.get(backup);
            reject(missing(b) ? b : (faults.get(direct) ?? b));
          },
        );
      const other = () => {
        if (started) return;
        started = true;
        go(second);
      };
      const timer = setTimeout(other, eitherWaits.patience);
      const end = () => {
        over = true;
        clearTimeout(timer);
      };
      go(first);
    });
  return {
    pulls: () => run((r) => r.pulls()),
    pull: (n) => run((r) => r.pull(n)),
    compare: (a, b) => run((r) => r.compare(a, b)),
    ref: (b) => run((r) => r.ref(b)),
    tree: (c) => run((r) => r.tree(c)),
    repo: () => use.repo(),
    via: () => use.via(),
  };
}

/** 用到的时候才定下来的读法：刚打开页面时登录状态还没读完，不必为它干等。ask 给 null 是没登录管理员，或者网站没配接入点。 */
export function lazyReader(ask: () => Promise<PrReader | null>): PrReader {
  let last: PrReader | null = null;
  const run = async <T>(f: (r: PrReader) => Promise<T>): Promise<T> => {
    const r = await ask();
    if (!r) throw new GitHubReadError('没有登录管理员，或者网站没配接入点。', 401);
    last = r;
    return f(r);
  };
  return {
    pulls: () => run((r) => r.pulls()),
    pull: (n) => run((r) => r.pull(n)),
    compare: (a, b) => run((r) => r.compare(a, b)),
    ref: (b) => run((r) => r.ref(b)),
    tree: (c) => run((r) => r.tree(c)),
    repo: () => last?.repo() ?? DEFAULT_REPO,
    via: () => last?.via() ?? '接入点',
  };
}

// ---------------------------------------------------------------- 文件内容

/** say：要再试的时候说一声（页面上写在进度里）。 */
export type BlobReader = (repo: string, commit: string, file: TreeFile, say?: (text: string) => void) => Promise<string>;

/** 取一个文件时依次从哪里取、取之前先等多久（毫秒）。 */
export const BLOB_TRIES: readonly { from: 'raw' | 'api'; wait: number }[] = [
  { from: 'raw', wait: 0 },
  { from: 'raw', wait: 800 },
  { from: 'api', wait: 1_500 },
  { from: 'raw', wait: 4_000 },
  { from: 'api', wait: 6_000 },
  { from: 'raw', wait: 10_000 },
];

const CACHE_NAME = 'qidian-review-blobs-v1';
const cacheKey = (sha: string) => `https://blob.qidian.invalid/${sha}`;

async function openCache(): Promise<Cache | null> {
  try {
    return typeof caches === 'undefined' ? null : await caches.open(CACHE_NAME);
  } catch {
    return null;
  }
}

/** 查一个文件能不能读：大小、行数。 */
export function checkSize(file: TreeFile, text?: string): void {
  if (file.size > FILE_MAX_BYTES) throw new GitHubReadError(`${file.path} 有 ${(file.size / 1024 / 1024).toFixed(1)} MB，超过了 ${FILE_MAX_BYTES / 1024 / 1024} MB 的上限，没有读。`, 413);
  if (text !== undefined) {
    let lines = 0;
    for (let i = text.indexOf('\n'); i >= 0 && lines <= FILE_MAX_LINES; i = text.indexOf('\n', i + 1)) lines++;
    if (lines > FILE_MAX_LINES) throw new GitHubReadError(`${file.path} 超过 ${FILE_MAX_LINES} 行，没有读。`, 413);
  }
}

/** 是不是这个 blob 的内容：git 的 blob 编号就是内容的散列。浏览器算不了散列（不是 https）时只比大小。 */
async function isBlob(bytes: Uint8Array<ArrayBuffer>, file: TreeFile): Promise<boolean> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return bytes.length === file.size;
  const head = new TextEncoder().encode(`blob ${bytes.length}\0`);
  const all = new Uint8Array(head.length + bytes.length);
  all.set(head);
  all.set(bytes, head.length);
  const hash = new Uint8Array(await subtle.digest('SHA-1', all));
  return [...hash].map((b) => b.toString(16).padStart(2, '0')).join('') === file.sha;
}

/** 下载一个文件：取不到、内容不完整就照 BLOB_TRIES 换着再试；都不行才报错。 */
async function download(get: typeof fetch, pause: typeof sleep, repo: string, commit: string, file: TreeFile, say?: (text: string) => void): Promise<Uint8Array<ArrayBuffer>> {
  const from = {
    raw: () => fetchWhole(get, `${RAW_BASE}/${repo}/${commit}/${file.path.split('/').map(encodeURIComponent).join('/')}`),
    api: () => fetchWhole(get, `${GITHUB_API}/repos/${repo}/git/blobs/${file.sha}`, { headers: { accept: 'application/vnd.github.raw+json' } }),
  };
  const refused = new Set<string>(); // 明说不给的（404、403、429 这类）：再问也一样，不再去那边
  let first: { why: string; status: number } | null = null;
  let tried = 0;
  for (const t of BLOB_TRIES) {
    if (refused.has(t.from)) continue;
    if (t.wait) await pause(t.wait);
    tried++;
    let fault: { why: string; status: number };
    try {
      const res = await from[t.from]();
      if (res.ok) {
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (await isBlob(bytes, file)) return bytes;
        fault = { why: '收到的内容不完整', status: 0 };
      } else {
        fault = { why: `HTTP ${res.status}`, status: res.status };
        if (!isPassing(res.status)) refused.add(t.from);
      }
    } catch {
      fault = { why: `连不上 ${t.from === 'raw' ? 'raw.githubusercontent.com' : 'api.github.com'}`, status: 0 };
    }
    first ??= fault;
    say?.(`${file.path} 没取到（${fault.why}），正在再试……`);
  }
  throw new GitHubReadError(`取不到 ${file.path}（${first!.why}，试了 ${tried} 次）。`, first!.status);
}

/** 从 GitHub 取文件内容，按 blob 编号缓存（同一个 blob 在哪个提交里都只取一次）。 */
export function rawBlobs(get: typeof fetch = (i, init) => fetch(i, init), cache: Promise<Cache | null> = openCache(), pause: typeof sleep = sleep): BlobReader {
  const memory = new Map<string, Promise<string>>();
  return (repo, commit, file, say) => {
    checkSize(file);
    let p = memory.get(file.sha);
    if (!p) {
      p = (async () => {
        const c = await cache;
        const hit = await c?.match(cacheKey(file.sha)).catch(() => undefined);
        const kept = hit ? new Uint8Array(await hit.arrayBuffer()) : null;
        const good = !!kept && (await isBlob(kept, file));
        const bytes = good ? kept : await download(get, pause, repo, commit, file, say);
        const text = new TextDecoder().decode(bytes);
        checkSize(file, text);
        if (!good) await c?.put(cacheKey(file.sha), new Response(bytes, { headers: { 'content-type': 'text/plain; charset=utf-8' } })).catch(() => undefined);
        return text;
      })();
      p.catch(() => memory.delete(file.sha));
      memory.set(file.sha, p);
    }
    return p;
  };
}
