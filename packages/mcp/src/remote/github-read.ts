/**
 * 审核台读 PR 用的只读转发（都在 …/agent/admin/github/ 下，要网站管理员登录的令牌）：
 *
 *   GET admin/github/pulls                     打开着的 PR
 *   GET admin/github/pulls/<编号>               一个 PR（标题、说明、两头的分支和提交号）
 *   GET admin/github/compare/<甲>...<乙>        合并基点（甲、乙是分支名或完整提交号）
 *   GET admin/github/ref/<分支>                 分支现在的提交号
 *   GET admin/github/tree/<提交号>              那个提交的文件树（路径、blob 编号、大小）
 *
 * 只转要用的几个字段（web 的 lib/github-read.ts），不转文件内容（浏览器直接去 raw.githubusercontent.com 取）。
 * 令牌能不能读 PR 没核实过：先带令牌读，被拒（401、403、404）就不带令牌再读一次（仓库是公开的）。令牌只在请求头里，不进日志、不进返回。
 */
import { githubPaths, GitHubReadError, mapCompare, mapPullFull, mapPulls, mapRef, mapTree, okRef, BRANCH_RE, GITHUB_API, SHA_RE, type PullLite } from '@cyberpunk2048data/web/lib/github-read.ts';
import { log } from '../log.ts';

export interface GitHubReadDeps {
  fetch: typeof fetch;
  token?: string | undefined;
  repo: string;
  userAgent: string;
}

/** 打开着的 PR（get_review 整摞读意见时，算这一摞有哪几个）：和转发走同一条路，令牌先试、被拒就不带。 */
export async function openPulls(d: GitHubReadDeps): Promise<PullLite[]> {
  return mapPulls((await get(d, githubPaths.pulls())).json);
}

type Reply = { status: number; body: unknown };

async function get(d: GitHubReadDeps, path: string): Promise<{ json: unknown; via: 'token' | 'public' }> {
  const once = async (token: string | undefined) => {
    try {
      return await d.fetch(`${GITHUB_API}/repos/${d.repo}${path}`, {
        headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': d.userAgent, ...(token ? { authorization: `Bearer ${token}` } : {}) },
      });
    } catch (e) {
      throw new GitHubReadError(`连不上 GitHub：${(e as Error).message}`, 502);
    }
  };
  let via: 'token' | 'public' = d.token ? 'token' : 'public';
  let res = await once(d.token);
  if (d.token && (res.status === 401 || res.status === 403 || res.status === 404)) {
    log('GitHub 带令牌读被拒，改为不带令牌：', res.status);
    via = 'public';
    res = await once(undefined);
  }
  if (!res.ok) {
    const msg = ((await res.json().catch(() => null)) as { message?: string } | null)?.message ?? '';
    if (res.status === 403 && /rate limit/i.test(msg)) throw new GitHubReadError('GitHub 的读取次数用完了（不带令牌每小时 60 次），过一会儿再试。', 429);
    if (res.status === 404) throw new GitHubReadError('GitHub 上没有这个（PR、分支或提交）。', 404);
    throw new GitHubReadError(`GitHub 出错（HTTP ${res.status}）${msg ? `：${msg.slice(0, 200)}` : ''}`, 502);
  }
  return { json: await res.json(), via };
}

export async function githubReadRoute(d: GitHubReadDeps, route: string): Promise<Reply> {
  const rest = route.slice('/admin/github/'.length);
  try {
    let m: RegExpExecArray | null;
    if (rest === 'pulls') {
      const r = await get(d, githubPaths.pulls());
      return { status: 200, body: { repo: d.repo, via: r.via, pulls: mapPulls(r.json) } };
    }
    if ((m = /^pulls\/(\d{1,7})$/.exec(rest))) {
      const r = await get(d, githubPaths.pull(Number(m[1])));
      return { status: 200, body: { repo: d.repo, via: r.via, pull: mapPullFull(r.json) } };
    }
    if ((m = /^compare\/(.+?)\.\.\.(.+)$/.exec(rest))) {
      const [a, b] = [decodeURIComponent(m[1]!), decodeURIComponent(m[2]!)];
      if (!okRef(a) || !okRef(b)) return { status: 400, body: { error: '分支名或提交号不对。' } };
      const r = await get(d, githubPaths.compare(a, b));
      return { status: 200, body: { repo: d.repo, via: r.via, compare: mapCompare(r.json) } };
    }
    if ((m = /^ref\/(.+)$/.exec(rest))) {
      const branch = decodeURIComponent(m[1]!);
      if (!BRANCH_RE.test(branch)) return { status: 400, body: { error: '分支名不对。' } };
      const r = await get(d, githubPaths.ref(branch));
      return { status: 200, body: { repo: d.repo, via: r.via, sha: mapRef(r.json) } };
    }
    if ((m = /^tree\/([0-9a-f]{40})$/.exec(rest)) && SHA_RE.test(m[1]!)) {
      const r = await get(d, githubPaths.tree(m[1]!));
      return { status: 200, body: { repo: d.repo, via: r.via, tree: mapTree(r.json, m[1]!) } };
    }
    return { status: 404, body: { error: '没有这个地址。' } };
  } catch (e) {
    if (e instanceof GitHubReadError) return { status: e.status, body: { error: e.message } };
    throw e;
  }
}
