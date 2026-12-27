/**
 * 假的 GitHub（不联网）：几个提交各有一份文件（路径 → 文本），几个打开着的 PR。
 * 认 api.github.com 的 PR 列表、单个 PR、合并基点、分支、文件树，和 raw.githubusercontent.com 的文件内容；
 * 记下每个请求（测试看走了哪条路、文件有没有重复下载）。能照着安排出错：503、断线、内容不完整。
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyDataset, loadSchema, writeDataset, type Dataset, type Rec, type Schema } from '@cyberpunk2048data/graph-core';

export const REPO = 'owner/repo';
// happy-dom 下的 URL 不是 Node 的，用 import.meta.dirname 找仓库根目录。
const ROOT = join(import.meta.dirname, '../../..');
const TABLES = ['schema/fields.json', 'schema/vocab.json', 'data/taxonomy/taxonomy.json'];

export interface FakeCommit {
  sha: string;
  files: Map<string, string>;
  /** 第一个父提交（算合并基点用）。 */
  parent?: string;
}

export interface FakePull {
  number: number;
  title: string;
  body?: string;
  user?: string;
  head: { ref: string; sha: string };
  base: { ref: string };
  html_url?: string;
}

let cachedSchema: Schema | undefined;
export function realSchema(): Schema {
  cachedSchema ??= loadSchema(JSON.parse(readFileSync(join(ROOT, 'schema/fields.json'), 'utf8')), JSON.parse(readFileSync(join(ROOT, 'schema/vocab.json'), 'utf8')));
  return cachedSchema;
}

/** 和 graph-core 测试里一样的小图：N1 →促进→ N2 →前提→ N3（终局 D1 的终点）。 */
export function node(id: string, extra: Rec = {}): Rec {
  return { id, name: `节点${id}的名字`, criteria: `节点${id}的达成标准`, category: '能力', scope: '全球', status: '尚无迹象', year: 2035, direction: 'A01', group: '1 经济与分配', node_type: '门槛', direction_original: 'A01', ...extra };
}
export function edge(id: string, from: string, to: string, extra: Rec = {}): Rec {
  return { id, from, relation: '促进', to, reason: `${from} 推动 ${to}`, group: '1 经济与分配', ...extra };
}
export function cleanDataset(): Dataset {
  const ds = emptyDataset();
  ds.nodes = [
    node('N1', { name: '富国建成分享渠道', criteria: '多数高收入国家立法设立常设机制', year: 2026, status: '已达成' }),
    node('N2', { name: '机器人进入千家万户', criteria: '过半家庭拥有通用机器人', node_type: '里程碑', threshold: 'N3', step: 1 }),
    node('N3', { name: '全民基本收入立法通过', criteria: '首个主要经济体立法设立全民基本收入', year: 2040 }),
  ];
  ds.edges = [edge('E1', 'N1', 'N2', { basis_type: '无依据' }), edge('E2', 'N2', 'N3', { relation: '前提', basis_type: '按定义' })];
  ds.endings = [{ id: 'D1', name: '共同繁荣', family: 'D', nodes: ['N3'] }];
  return ds;
}

export const blobSha = (text: string) => createHash('sha1').update(`blob ${Buffer.byteLength(text)}\0${text}`).digest('hex');
let n = 0;
export const commitSha = (label: string) => createHash('sha1').update(`commit ${label} ${n++}`).digest('hex');

/** 一个提交的文件：数据（规范写法）加仓库里现在的字段表、词表、分类表。 */
export function commitFiles(ds: Dataset, schema: Schema, extra: Record<string, string> = {}): Map<string, string> {
  const files = new Map<string, string>();
  for (const t of TABLES) files.set(t, readFileSync(join(ROOT, t), 'utf8'));
  for (const [p, t] of writeDataset(ds, schema, { parts: ['graph', 'refs'] })) files.set(`data/${p}`, t);
  for (const [p, t] of Object.entries(extra)) files.set(p, t);
  return files;
}

export class FakeGitHub {
  commits = new Map<string, FakeCommit>();
  branches = new Map<string, string>();
  pulls: FakePull[] = [];
  requests: string[] = [];
  /** 带令牌的请求一律回这个状态（测试令牌被拒）。 */
  rejectToken = 0;
  /** 安排出错：raw 的文件路径，或 blobs（按编号取内容）→ 依次怎么出错，用完就正常。503 这类是状态码，0 是断线，-1 是内容少了一截。 */
  faults = new Map<string, number[]>();

  private serve(key: string, text: string | undefined): Response {
    const f = this.faults.get(key)?.shift();
    if (f === 0) throw new TypeError('Load failed');
    if (f && f > 0) return new Response('出错了', { status: f });
    if (text === undefined) return new Response('404', { status: 404 });
    return new Response(f === -1 ? text.slice(0, text.length >> 1) : text);
  }

  add(c: FakeCommit, branch?: string): string {
    this.commits.set(c.sha, c);
    if (branch) this.branches.set(branch, c.sha);
    return c.sha;
  }

  private ancestors(sha: string): string[] {
    const out: string[] = [];
    for (let s: string | undefined = sha; s; s = this.commits.get(s)?.parent) out.push(s);
    return out;
  }

  private resolve(ref: string): string {
    return this.commits.has(ref) ? ref : (this.branches.get(ref) ?? '');
  }

  fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const auth = new Headers(init?.headers).get('authorization');
    this.requests.push(`${url.hostname}${url.pathname}${auth ? ' (token)' : ''}`);
    const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
    if (url.hostname === 'raw.githubusercontent.com') {
      const [, , , commit, ...rest] = url.pathname.split('/');
      const path = rest.map(decodeURIComponent).join('/');
      return this.serve(path, this.commits.get(commit!)?.files.get(path));
    }
    if (url.hostname !== 'api.github.com') return new Response('不认识的地址', { status: 404 });
    if (auth && this.rejectToken) return json({ message: 'Resource not accessible by personal access token' }, this.rejectToken);
    const p = url.pathname.replace(`/repos/${REPO}`, '');
    let m: RegExpExecArray | null;
    if (p === '/pulls') return json(this.pulls.map((x) => this.pullJson(x)));
    if ((m = /^\/pulls\/(\d+)$/.exec(p))) {
      const x = this.pulls.find((y) => y.number === Number(m![1]));
      return x ? json({ ...this.pullJson(x), body: x.body ?? '', state: 'open', merged: false }) : json({ message: 'Not Found' }, 404);
    }
    if ((m = /^\/compare\/(.+)\.\.\.(.+)$/.exec(p))) {
      const a = this.ancestors(this.resolve(decodeURIComponent(m[1]!)));
      const b = this.ancestors(this.resolve(decodeURIComponent(m[2]!)));
      const base = b.find((x) => a.includes(x));
      return base ? json({ merge_base_commit: { sha: base }, ahead_by: b.indexOf(base), behind_by: a.indexOf(base) }) : json({ message: 'Not Found' }, 404);
    }
    if ((m = /^\/git\/ref\/heads\/(.+)$/.exec(p))) {
      const s = this.branches.get(decodeURIComponent(m[1]!));
      return s ? json({ object: { sha: s } }) : json({ message: 'Not Found' }, 404);
    }
    if ((m = /^\/git\/blobs\/([0-9a-f]{40})$/.exec(p))) {
      return this.serve('blobs', [...this.commits.values()].flatMap((c) => [...c.files.values()]).find((t) => blobSha(t) === m![1]));
    }
    if ((m = /^\/git\/trees\/([0-9a-f]{40})$/.exec(p))) {
      const c = this.commits.get(m[1]!);
      if (!c) return json({ message: 'Not Found' }, 404);
      return json({ sha: m[1], truncated: false, tree: [...c.files].map(([path, t]) => ({ path, type: 'blob', sha: blobSha(t), size: Buffer.byteLength(t) })) });
    }
    return json({ message: 'Not Found' }, 404);
  };

  private pullJson(x: FakePull) {
    return { number: x.number, title: x.title, user: { login: x.user ?? 'someone' }, draft: false, head: { ref: x.head.ref, sha: x.head.sha }, base: { ref: x.base.ref, sha: this.branches.get(x.base.ref) ?? '' }, updated_at: '2026-12-26T00:00:00Z', body: x.body ?? '', html_url: x.html_url ?? `https://github.com/${REPO}/pull/${x.number}` };
  }
}
