/**
 * 读 GitHub 上的 PR 用到的几样东西（审核台用），接入点的只读转发（packages/mcp 的 remote/github-read.ts）和浏览器自己读（review/github.ts）都用这里的写法：
 * 只留要用的几个字段，文字截短，链接只认 https 的 github.com。标题、说明都可能是外人写的，页面上一律当纯文字显示。
 */
import { commentIdsIn } from './comment-loop.ts';

export const GITHUB_API = 'https://api.github.com';
export const RAW_BASE = 'https://raw.githubusercontent.com';
/** 网站没配接入点、或接入点没说时用的仓库。 */
export const DEFAULT_REPO = 'yizhilaohu/cyberpunk2048data';
export const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
export const SHA_RE = /^[0-9a-f]{40}$/;
/** 分支名：不许有「..」、开头不许是「-」、不许有空白和奇怪的字符。 */
export const BRANCH_RE = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]{1,120}$/;
/** 文件树最多收几条（整个仓库的）。 */
export const TREE_MAX = 30_000;

export interface PullLite {
  number: number;
  title: string;
  user: string;
  draft: boolean;
  head: { ref: string; sha: string };
  base: { ref: string; sha: string };
  updatedAt: string;
  url: string;
  /** 说明里写着「评论：<编号>」的评论编号（没有就不写这一栏）。 */
  comments?: string[];
}

export interface PullFull extends PullLite {
  body: string;
  state: 'open' | 'closed';
  merged: boolean;
}

export interface CompareLite {
  mergeBase: string;
  aheadBy: number;
  behindBy: number;
}

export interface TreeFile {
  path: string;
  sha: string;
  size: number;
}

export interface TreeLite {
  sha: string;
  files: TreeFile[];
}

type Raw = Record<string, unknown>;
const isObj = (v: unknown): v is Raw => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, max) : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const sha = (v: unknown) => (typeof v === 'string' && SHA_RE.test(v) ? v : '');

/** 只认 https 的 github.com 链接。 */
export function githubUrl(v: unknown): string {
  if (typeof v !== 'string') return '';
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && u.hostname === 'github.com' ? u.href : '';
  } catch {
    return '';
  }
}

export class GitHubReadError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'GitHubReadError';
  }
}

function side(v: unknown): { ref: string; sha: string } {
  const o = isObj(v) ? v : {};
  return { ref: str(o.ref, 200), sha: sha(o.sha) };
}

export function mapPull(v: unknown): PullLite {
  if (!isObj(v) || typeof v.number !== 'number') throw new GitHubReadError('GitHub 返回的 PR 格式不对。', 502);
  // 接入点转过来的已经是整理好的样子（user 是名字、url、updatedAt、comments 是编号），浏览器再过一遍时要认得，不能丢。
  const user = isObj(v.user) ? str(v.user.login, 100) : str(v.user, 100);
  const comments = commentIdsIn(Array.isArray(v.comments) ? `评论：${v.comments.filter((x) => typeof x === 'string').join(' ')}` : str(v.body, 20_000));
  return { number: v.number, title: str(v.title, 300), user, draft: v.draft === true, head: side(v.head), base: side(v.base), updatedAt: str(v.updated_at ?? v.updatedAt, 40), url: githubUrl(v.html_url ?? v.url), ...(comments.length ? { comments } : {}) };
}

export function mapPullFull(v: unknown): PullFull {
  const p = mapPull(v);
  const o = v as Raw;
  return { ...p, body: str(o.body, 20_000), state: o.state === 'closed' ? 'closed' : 'open', merged: o.merged === true };
}

export function mapPulls(v: unknown): PullLite[] {
  if (!Array.isArray(v)) throw new GitHubReadError('GitHub 返回的 PR 列表格式不对。', 502);
  return v.slice(0, 100).map(mapPull);
}

export function mapCompare(v: unknown): CompareLite {
  const o = isObj(v) ? v : {};
  const mb = isObj(o.merge_base_commit) ? sha(o.merge_base_commit.sha) : '';
  if (!mb) throw new GitHubReadError('GitHub 没给出合并基点。', 502);
  return { mergeBase: mb, aheadBy: num(o.ahead_by), behindBy: num(o.behind_by) };
}

export function mapRef(v: unknown): string {
  const o = isObj(v) ? v : {};
  // /git/ref/heads/<分支> 给 object.sha（/commits/<分支> 给 sha）
  const s = sha(o.sha) || (isObj(o.object) ? sha(o.object.sha) : '');
  if (!s) throw new GitHubReadError('GitHub 没给出这个分支的提交号。', 502);
  return s;
}

export function mapTree(v: unknown, commit: string): TreeLite {
  const o = isObj(v) ? v : {};
  if (o.truncated === true) throw new GitHubReadError('仓库的文件树太大，GitHub 没有一次给全。', 502);
  if (!Array.isArray(o.tree)) throw new GitHubReadError('GitHub 返回的文件树格式不对。', 502);
  const files: TreeFile[] = [];
  for (const e of o.tree) {
    if (!isObj(e) || e.type !== 'blob') continue;
    const path = str(e.path, 500);
    const s = sha(e.sha);
    if (!path || !s || path.includes('..')) continue;
    files.push({ path, sha: s, size: num(e.size) });
    if (files.length >= TREE_MAX) break;
  }
  return { sha: commit, files };
}

/** 去 GitHub 上读的几个地址（相对 /repos/<仓库>）。 */
export const githubPaths = {
  pulls: () => '/pulls?state=open&per_page=100&sort=updated&direction=desc',
  pull: (n: number) => `/pulls/${n}`,
  compare: (a: string, b: string) => `/compare/${encodeURIComponent(a).replace(/%2F/g, '/')}...${encodeURIComponent(b).replace(/%2F/g, '/')}?per_page=1`,
  ref: (branch: string) => `/git/ref/heads/${encodeURIComponent(branch).replace(/%2F/g, '/')}`,
  tree: (commit: string) => `/git/trees/${commit}?recursive=1`,
};

export const okRef = (v: string) => SHA_RE.test(v) || BRANCH_RE.test(v);
