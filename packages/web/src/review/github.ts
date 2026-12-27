/**
 * 审核台读 GitHub 上的 PR：
 * - 列表、说明、文件树：先走接入点的只读转发（要管理员登录；接入点先带令牌、被拒再不带令牌读），
 *   接入点用不了（没配、没登录、出错）就浏览器自己向 api.github.com 读（仓库是公开的）。
 * - 文件内容：浏览器直接从 raw.githubusercontent.com 取，按 blob 编号缓存（浏览器的 Cache Storage，没有就只放在内存里）。
 *   文件大小、行数都有上限，超了说清楚。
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

/** 走接入点的只读转发。 */
export function endpointReader(endpoint: string, token: () => Promise<string | null>, get: typeof fetch = (i, init) => fetch(i, init)): PrReader {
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
export function directReader(get: typeof fetch = (i, init) => fetch(i, init), repoName = DEFAULT_REPO): PrReader {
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

/**
 * 先用接入点，出错（没登录、没配、被拒、连不上）就换浏览器直接读，以后都直接读。
 * 「没有这个」（404）和参数不对（400）不换：换了也一样。
 */
export function fallbackReader(primary: PrReader | null, secondary: PrReader): PrReader {
  let use: PrReader = primary ?? secondary;
  async function run<T>(f: (r: PrReader) => Promise<T>): Promise<T> {
    if (use === secondary) return f(secondary);
    try {
      return await f(use);
    } catch (e) {
      if (e instanceof GitHubReadError && (e.status === 404 || e.status === 400)) throw e;
      use = secondary;
      return f(secondary);
    }
  }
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

// ---------------------------------------------------------------- 文件内容

export type BlobReader = (repo: string, commit: string, file: TreeFile) => Promise<string>;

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

/** 从 raw.githubusercontent.com 取，按 blob 编号缓存（同一个 blob 在哪个提交里都只取一次）。 */
export function rawBlobs(get: typeof fetch = (i, init) => fetch(i, init), cache: Promise<Cache | null> = openCache()): BlobReader {
  const memory = new Map<string, Promise<string>>();
  return (repo, commit, file) => {
    checkSize(file);
    let p = memory.get(file.sha);
    if (!p) {
      p = (async () => {
        const c = await cache;
        const hit = await c?.match(cacheKey(file.sha)).catch(() => undefined);
        if (hit) return hit.text();
        let res: Response;
        try {
          res = await get(`${RAW_BASE}/${repo}/${commit}/${file.path.split('/').map(encodeURIComponent).join('/')}`);
        } catch {
          throw new GitHubReadError(`取不到 ${file.path}（连不上 raw.githubusercontent.com）。`, 0);
        }
        if (!res.ok) throw new GitHubReadError(`取不到 ${file.path}（HTTP ${res.status}）。`, res.status);
        const text = await res.text();
        checkSize(file, text);
        await c?.put(cacheKey(file.sha), new Response(text, { headers: { 'content-type': 'text/plain; charset=utf-8' } })).catch(() => undefined);
        return text;
      })();
      p.catch(() => memory.delete(file.sha));
      memory.set(file.sha, p);
    }
    return p;
  };
}
