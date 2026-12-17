/**
 * 版本：main 上改过 data/graph/ 或 data/refs/ 的提交。网站构建时由 git 历史算出（只在 Node 里用）：
 *   - 版本列表（新的在前）：提交号、时间、提交说明、各类增删改的个数、动过的节点；
 *   - 每个版本一个 diff 文件（和上一个提交比，graph-core 的 diffGraphs），用到才取；
 *     文件里另带画局部图要的一点上下文（改动的记录、改动的线的两端和它们的一跳邻居，change-graph.ts）。
 * 第一次导入的提交（eeb7343）是整张图从无到有，只列在表里，不算 diff。
 * 另给原始数据快照用：构建时 main 的完整提交号。
 *
 * 读 git 的部分包在 GitReader 里（真的实现调 git 命令；测试可以换一个临时仓库）。
 */
import { execFileSync } from 'node:child_process';
import { diffGraphs, getId, getStr, readDataset, type Dataset, type FileMap, type GraphDiff, type Schema } from '@cyberpunk2048data/graph-core';
import { buildGraphContext } from '../src/lib/change-graph.ts';
import { INITIAL_IMPORT, VERSIONS_FORMAT, type EntityDiffJson, type VersionDiffFile, type VersionEntry, type VersionsFile } from '../src/lib/graph-edit.ts';

export const VERSION_PATHS = ['data/graph', 'data/refs'] as const;

export interface CommitInfo {
  commit: string;
  date: string;
  title: string;
  body: string;
  parents: string[];
}

export interface GitReader {
  /** 当前检出的完整提交号；不是 git 仓库时为空。 */
  head(): string;
  /** 改过这几个目录的提交（新的在前；只沿第一父提交）。 */
  log(paths: readonly string[]): CommitInfo[];
  /** 某个提交里这几个目录的全部文件（仓库里的相对路径 → 文本）。 */
  files(commit: string, paths: readonly string[]): Map<string, string>;
  /** 几个目录在某个提交里的树的编号（内容相同的提交编号相同，用来少读几次）。 */
  treeKey(commit: string, paths: readonly string[]): string;
}

const SEP = '\x1f';
const END = '\x1e';

/** 用 git 命令读（在 root 目录下）。不是 git 仓库、或没装 git：head 为空，log 为空。 */
export function gitReader(root: string): GitReader {
  const git = (args: string[], maxBuffer = 256 * 1024 * 1024) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer, stdio: ['ignore', 'pipe', 'ignore'] });
  let ok = true;
  try {
    git(['rev-parse', '--git-dir']);
  } catch {
    ok = false;
  }
  return {
    head: () => (ok ? git(['rev-parse', 'HEAD']).trim() : ''),
    log(paths) {
      if (!ok) return [];
      const out = git(['log', '--first-parent', `--format=%H${SEP}%cI${SEP}%P${SEP}%s${SEP}%b${END}`, '--', ...paths]);
      return out
        .split(END)
        .map((x) => x.replace(/^\n/, ''))
        .filter((x) => x.trim())
        .map((x) => {
          const [commit = '', date = '', parents = '', title = '', body = ''] = x.split(SEP);
          return { commit, date, title, body: body.trim(), parents: parents.split(' ').filter(Boolean) };
        });
    },
    files(commit, paths) {
      const out = new Map<string, string>();
      const names = git(['ls-tree', '-r', '--name-only', commit, '--', ...paths]).split('\n').filter((p) => /\.jsonl?$/.test(p));
      for (const p of names) out.set(p, git(['show', `${commit}:${p}`]));
      return out;
    },
    treeKey(commit, paths) {
      return paths.map((p) => {
        try {
          return git(['rev-parse', `${commit}:${p}`]).trim();
        } catch {
          return '-';
        }
      }).join('|');
    },
  };
}

function datasetOf(files: ReadonlyMap<string, string>, schema: Schema): Dataset {
  const rel: FileMap = new Map();
  for (const [p, t] of files) rel.set(p.replace(/^data\//, ''), t);
  return readDataset(rel, schema);
}

const entityJson = (x: GraphDiff['nodes']): EntityDiffJson => ({ added: x.added, removed: x.removed, modified: x.modified.map((m) => ({ id: m.id, changes: m.changes })) });
const counts = (x: GraphDiff['nodes']) => ({ added: x.added.length, removed: x.removed.length, modified: x.modified.length });

export interface VersionsOutput {
  index: VersionsFile;
  diffs: VersionDiffFile[];
}

/** 由 git 历史算出版本列表和每个版本的 diff。 */
export function buildVersions(git: GitReader, schema: Schema): VersionsOutput {
  const log = git.log(VERSION_PATHS);
  const cache = new Map<string, Dataset>();
  const at = (commit: string): Dataset => {
    const key = git.treeKey(commit, VERSION_PATHS);
    let ds = cache.get(key);
    if (!ds) cache.set(key, (ds = datasetOf(git.files(commit, VERSION_PATHS), schema)));
    return ds;
  };
  const versions: VersionEntry[] = [];
  const diffs: VersionDiffFile[] = [];
  for (const c of log) {
    const initial = c.commit.startsWith(INITIAL_IMPORT) || !c.parents.length;
    const base = { commit: c.commit, short: c.commit.slice(0, 7), date: c.date, title: c.title, body: c.body, initial };
    if (initial) {
      versions.push({ ...base, counts: { nodes: { added: 0, removed: 0, modified: 0 }, edges: { added: 0, removed: 0, modified: 0 }, endings: { added: 0, removed: 0, modified: 0 }, tombstones: 0 }, nodes: [] });
      continue;
    }
    const parent = c.parents[0]!;
    const before = at(parent);
    const after = at(c.commit);
    const d = diffGraphs(before, after, schema);
    const names: Record<string, string> = {};
    const name = (r: Record<string, unknown>) => {
      const id = getId(r);
      const n = getStr(r, 'name');
      if (n) names[id] = n;
    };
    for (const r of [...d.nodes.removed, ...d.endings.removed]) name(r);
    const afterNodes = new Map(after.nodes.map((n) => [getId(n), n]));
    for (const r of [...d.nodes.added, ...d.endings.added]) name(r);
    for (const m of d.nodes.modified) name(afterNodes.get(m.id) ?? { id: m.id });
    for (const m of d.endings.modified) name(after.endings.find((e) => getId(e) === m.id) ?? { id: m.id });
    // 连线涉及的节点也给名字（页面上写「N1 促进 N3」时用）。
    const allNodes = new Map([...before.nodes, ...after.nodes].map((n) => [getId(n), n]));
    for (const e of [...d.edges.added, ...d.edges.removed]) for (const k of ['from', 'to']) {
      const n = allNodes.get(getStr(e, k) ?? '');
      if (n) name(n);
    }
    const ends: Record<string, [string, string, string]> = {};
    const afterEdges = new Map(after.edges.map((e) => [getId(e), e]));
    const end = (e: Record<string, unknown> | undefined) => (e ? ([getStr(e, 'from') ?? '', getStr(e, 'relation') ?? '', getStr(e, 'to') ?? ''] as [string, string, string]) : null);
    for (const e of [...d.edges.added, ...d.edges.removed]) ends[getId(e)] = end(e)!;
    for (const m of d.edges.modified) {
      const e = end(afterEdges.get(m.id));
      if (e) ends[m.id] = e;
    }
    for (const [from, , to] of Object.values(ends)) for (const id of [from, to]) {
      const n = allNodes.get(id);
      if (n) name(n);
    }
    const touched = new Set<string>([...d.nodes.added.map(getId), ...d.nodes.removed.map(getId), ...d.nodes.modified.map((m) => m.id)]);
    versions.push({
      ...base,
      counts: { nodes: counts(d.nodes), edges: counts(d.edges), endings: counts(d.endings), tombstones: d.tombstones.added.length },
      nodes: [...touched],
    });
    const changedEdges = [...d.edges.added.map(getId), ...d.edges.removed.map(getId), ...d.edges.modified.map((m) => m.id)];
    const graph = buildGraphContext(before, after, touched, changedEdges);
    diffs.push({ format: VERSIONS_FORMAT, commit: c.commit, parent, nodes: entityJson(d.nodes), edges: entityJson(d.edges), endings: entityJson(d.endings), tombstones: { added: d.tombstones.added }, names, ends, graph });
  }
  return { index: { format: VERSIONS_FORMAT, versions }, diffs };
}
