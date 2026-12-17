/**
 * 发布一份草稿：用服务器端的 GitHub 令牌（Supabase 函数密钥 QIDIAN_GITHUB_TOKEN）把草稿写成 main 上的一个提交。
 *
 *   1. 读 main 现在的提交和它的文件树，取 data/graph/、data/refs/ 下的数据文件和字段表、词表、分类表、工作簿布局；
 *   2. 把草稿的操作按编号重放上去（main 在草稿开始以后变了也照样重放；同一个字段两边都改了就停下来报冲突）；
 *   3. 再校验一遍（草稿新带来的错误一个都不许有；警告不拦）；
 *   4. 按规范写法写出数据文件，只提交变了的文件（新建 blob → 以 main 的树为底建新树 → 建提交，父提交是第 1 步读到的那个）；
 *   5. 移动 main 指向新提交，不强推：这期间 main 又变了，GitHub 会拒绝，就报「main 刚刚变了，请再点一次发布」。
 * 提交说明是英文的（Update graph: 3 nodes changed, 1 added, 2 edges removed），下面接管理员写的说明。
 * 用个人令牌推的提交会触发 pages.yml（GitHub 只对 Actions 自带的令牌推的提交不触发工作流），网站随后自动重新发布。
 * 令牌只放在请求头里，不进日志、不进任何返回。
 */
import { commitTitle, diffGraphs, writeDataset } from '@cyberpunk2048data/graph-core';
import { changedFromDiff, type ChangedRecord } from '@cyberpunk2048data/web/lib/comment-loop.ts';
import { log } from '../log.ts';
import { baseFromRepoFiles, readRepoAt, type BaseLoader } from './base.ts';
import type { DraftRecord } from './db.ts';
import { buildReview } from './review.ts';

export const DEFAULT_REPO = 'yizhilaohu/cyberpunk2048data';
export const BRANCH = 'main';
export const GITHUB_API = 'https://api.github.com';

export interface TreeEntry {
  path: string;
  type: string;
  sha: string;
}

/** 发布用到的几个 GitHub 接口（git data API）。测试里换成假的。 */
export interface GitHub {
  head(): Promise<string>;
  commitTree(commit: string): Promise<string>;
  tree(tree: string): Promise<TreeEntry[]>;
  blob(sha: string): Promise<string>;
  createBlob(text: string): Promise<string>;
  createTree(baseTree: string, entries: { path: string; sha: string | null }[]): Promise<string>;
  createCommit(message: string, tree: string, parent: string): Promise<string>;
  /** 不强推：main 已经不在 expected 上了回 false。 */
  moveBranch(commit: string): Promise<boolean>;
}

export class GitHubError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const dec = new TextDecoder();

function fromBase64(b64: string): string {
  const bin = atob(b64.replace(/\s+/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return dec.decode(bytes);
}

/** 真的 GitHub：令牌只放在请求头里。 */
export function githubApi(token: string, repo: string, get: typeof fetch, userAgent: string): GitHub {
  const base = `${GITHUB_API}/repos/${repo}`;
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await get(`${base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/vnd.github+json',
          'x-github-api-version': '2022-11-28',
          'user-agent': userAgent,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch (e) {
      throw new GitHubError(`连不上 GitHub：${(e as Error).message}`, 0);
    }
    if (!res.ok) {
      const msg = ((await res.json().catch(() => null)) as { message?: string } | null)?.message ?? '';
      log(`GitHub ${method} ${path.replace(/[0-9a-f]{40}/g, '…')} 出错：`, res.status, msg.slice(0, 120));
      throw new GitHubError(msg || `HTTP ${res.status}`, res.status);
    }
    return (await res.json()) as T;
  }
  return {
    head: async () => (await call<{ object: { sha: string } }>('GET', `/git/ref/heads/${BRANCH}`)).object.sha,
    commitTree: async (c) => (await call<{ tree: { sha: string } }>('GET', `/git/commits/${c}`)).tree.sha,
    async tree(t) {
      const r = await call<{ tree: TreeEntry[]; truncated?: boolean }>('GET', `/git/trees/${t}?recursive=1`);
      if (r.truncated) throw new GitHubError('仓库的文件树太大，GitHub 没有一次给全', 500);
      return r.tree;
    },
    async blob(sha) {
      const r = await call<{ content: string; encoding: string }>('GET', `/git/blobs/${sha}`);
      return r.encoding === 'base64' ? fromBase64(r.content) : r.content;
    },
    createBlob: async (text) => (await call<{ sha: string }>('POST', '/git/blobs', { content: text, encoding: 'utf-8' })).sha,
    createTree: async (baseTree, entries) => (await call<{ sha: string }>('POST', '/git/trees', { base_tree: baseTree, tree: entries.map((e) => ({ path: e.path, mode: '100644', type: 'blob', sha: e.sha })) })).sha,
    createCommit: async (message, tree, parent) => (await call<{ sha: string }>('POST', '/git/commits', { message, tree, parents: [parent] })).sha,
    async moveBranch(commit) {
      try {
        await call('PATCH', `/git/refs/heads/${BRANCH}`, { sha: commit, force: false });
        return true;
      } catch (e) {
        if (e instanceof GitHubError && e.status === 422) return false;
        throw e;
      }
    },
  };
}

export type PublishResult =
  | { status: 'published'; commit: string; title: string; files: string[]; ids: Record<string, string>; head: string; changed: ChangedRecord[] }
  | { status: 'conflict'; messages: string[]; head: string }
  | { status: 'invalid'; messages: string[]; head: string }
  | { status: 'empty'; head: string }
  | { status: 'moved'; head: string };

/** 英文的提交说明：第一行是改了什么，下面是管理员写的说明。 */
export function commitMessage(title: string, draft: DraftRecord): string {
  const note = draft.note.trim();
  return `${title}\n\n${note ? `${note}\n\n` : ''}Published from the website's admin page (draft #${draft.id}).\n`;
}

/** 把草稿写成 main 上的一个提交（见文件开头）。 */
export async function publishDraft(gh: GitHub, draft: DraftRecord, loader?: BaseLoader): Promise<PublishResult> {
  const head = await gh.head();
  const treeSha = await gh.commitTree(head);
  const base = loader ? await loader.at(head) : baseFromRepoFiles(head, await readRepoAt(gh, head));
  const review = buildReview(base, draft);
  if (review.conflicts.length) return { status: 'conflict', head, messages: review.conflicts.map((c) => `第 ${c.index + 1} 步：${c.message}`) };
  if (review.validation.errors.length) return { status: 'invalid', head, messages: review.validation.errors.map((i) => i.message) };
  const applied = review.applied!;
  const diff = diffGraphs(base.ds, applied.ds, base.schema);
  const written = writeDataset(applied.ds, base.schema, { parts: ['graph', 'refs'] });
  const next = new Map([...written].map(([p, t]) => [`data/${p}`, t]));
  const changes: { path: string; text: string | null }[] = [];
  for (const [p, t] of [...next].sort(([a], [b]) => (a < b ? -1 : 1))) if (base.files.get(p) !== t) changes.push({ path: p, text: t });
  for (const p of [...base.files.keys()].sort()) if (!next.has(p)) changes.push({ path: p, text: null });
  if (!changes.length) return { status: 'empty', head };
  const tree = await gh.createTree(
    treeSha,
    await Promise.all(changes.map(async (c) => ({ path: c.path, sha: c.text === null ? null : await gh.createBlob(c.text) }))),
  );
  const title = commitTitle(diff);
  const commit = await gh.createCommit(commitMessage(title, draft), tree, head);
  if (!(await gh.moveBranch(commit))) return { status: 'moved', head };
  const changed = changedFromDiff(diff, applied.ds.edges as Record<string, unknown>[]);
  return { status: 'published', commit, title, files: changes.map((c) => c.path), ids: applied.ids, head, changed };
}
