/**
 * 由 GitHub 上两个提交的文件树算一个 PR 的修改清单（在后台线程里跑，见 pr-worker.ts；没有后台线程时在页面里跑）。
 *
 * - 只看这个 PR：改前是它和目标分支的合并基点，改后是它的头。
 * - 连同它下面的 PR 和现在的图比：改前是 main 现在的样子，改后是最上面那个 PR 的头；每处改动记下最后是哪个 PR 动的
 *   （相邻两层的头之间比，最底下那层和它跟 main 的合并基点比；只读 blob 不一样的文件）。
 * - main 在合并基点以后也动过的记录（合并基点和 main 现在之间比，也只读不一样的文件）标出来，并入时可能冲突。
 * 两边各用各的字段表、词表、分类表和体检设置；体检的口径和接入点、命令行一样（checkForChanges）。
 */
import {
  buildChangeList,
  canonical,
  checkForChanges,
  diffEntity,
  diffLog,
  getId,
  loadRuleLevels,
  loadSchema,
  loadTaxonomy,
  ParseError,
  readDataset,
  type ChangeList,
  type Dataset,
  type Level,
  type Schema,
  type TaxonomyIndex,
} from '@cyberpunk2048data/graph-core';
import { checkSize, GitHubReadError, JOB_MAX_BYTES, type BlobReader, type PullFull, type TreeFile, type TreeLite } from './github.ts';

export const DATA_FILE = /^data\/(graph|refs)\/[^/]+(\/[^/]+)?\.(jsonl|json)$/;
export const TABLE_FILES = ['schema/fields.json', 'schema/vocab.json', 'data/taxonomy/taxonomy.json', 'schema/validate.json'] as const;
const NOT_DATA = /^data\/(graph|refs)\//;

export interface PrSide {
  label: string;
  commit: string;
  tree: TreeLite;
}

export interface PrJob {
  repo: string;
  mode: 'single' | 'stack';
  pull: PullFull;
  before: PrSide;
  after: PrSide;
  /** 一摞一起审：从下往上每个 PR 的头（最后一个是这个 PR）。 */
  stages?: (PrSide & { ref: string; title: string })[];
  /** 合并基点和 main 现在：两者之间动过的记录要标出来。 */
  main?: { base: PrSide; head: PrSide };
  /** 测试用：固定生成时间。 */
  generatedAt?: string;
}

export interface PrProgress {
  done: number;
  total: number;
  text: string;
}

const isWanted = (path: string) => DATA_FILE.test(path) || (TABLE_FILES as readonly string[]).includes(path);
const shaOf = (t: TreeLite) => new Map(t.files.filter((f) => isWanted(f.path)).map((f) => [f.path, f]));

/** 两棵树里 blob 不一样的（要的）文件路径。 */
function changedPaths(a: TreeLite, b: TreeLite): string[] {
  const x = shaOf(a);
  const y = shaOf(b);
  return [...new Set([...x.keys(), ...y.keys()])].filter((p) => x.get(p)?.sha !== y.get(p)?.sha).sort();
}

interface Loaded {
  schema: Schema;
  taxonomy: TaxonomyIndex | undefined;
  ruleLevels: Record<string, Level>;
  tables: Map<string, string>;
}

function tablesOf(texts: Map<string, string>, label: string, fallback?: Schema): Loaded {
  const tables = new Map<string, string>();
  for (const t of TABLE_FILES) if (texts.has(t)) tables.set(t, texts.get(t)!);
  const json = (p: string) => {
    try {
      return JSON.parse(tables.get(p)!) as unknown;
    } catch {
      throw new GitHubReadError(`${label}的 ${p} 不是 JSON。`, 422);
    }
  };
  const fields = tables.get('schema/fields.json');
  const vocab = tables.get('schema/vocab.json');
  if ((!fields || !vocab) && !fallback) throw new GitHubReadError(`${label}里没有字段表或词表（schema/fields.json、schema/vocab.json）。`, 422);
  const schema = fields && vocab ? loadSchema(json('schema/fields.json'), json('schema/vocab.json')) : fallback!;
  const taxonomy = tables.has('data/taxonomy/taxonomy.json') ? loadTaxonomy(json('data/taxonomy/taxonomy.json')) : undefined;
  const ruleLevels = tables.has('schema/validate.json') ? loadRuleLevels(json('schema/validate.json'), `${label}的 schema/validate.json`, { ignoreUnknown: true }) : {};
  return { schema, taxonomy, ruleLevels, tables };
}

/** 文件 → 数据集（路径去掉 data/）。格式不对的行明白报出是哪个文件第几行。 */
function datasetOf(texts: Map<string, string>, paths: Iterable<string>, schema: Schema, label: string): Dataset {
  const files = new Map<string, string>();
  for (const p of paths) if (DATA_FILE.test(p) && texts.has(p)) files.set(p.slice('data/'.length), texts.get(p)!);
  try {
    return readDataset(files, schema);
  } catch (e) {
    const where = e instanceof ParseError ? `data/${e.message}` : (e as Error).message;
    throw new GitHubReadError(`${label}的数据读不了：${where}`, 422);
  }
}

/** 记录级的改动（kind:id）：只比给的这些文件。 */
function touched(before: Dataset, after: Dataset, schema: Schema): { keys: Set<string>; tombs: string[] } {
  const E = schema.entities;
  const keys = new Set<string>();
  const add = (kind: string, d: { added: Record<string, unknown>[]; removed: Record<string, unknown>[]; modified: { id: string }[] }) => {
    for (const r of [...d.added, ...d.removed]) keys.add(`${kind}:${getId(r)}`);
    for (const m of d.modified) keys.add(`${kind}:${m.id}`);
  };
  add('node', diffEntity(E.node, before.nodes, after.nodes));
  add('edge', diffEntity(E.edge, before.edges, after.edges));
  add('ending', diffEntity(E.ending, before.endings, after.endings));
  add('source', diffEntity(E.source, before.sources, after.sources));
  add('citation', diffEntity(E.citation, before.citations, after.citations));
  const t = diffLog(E.tombstone, before.tombstones, after.tombstones);
  return { keys, tombs: t.added.map((r) => canonical(r)) };
}

/** 同时取几个文件。每个文件要等一秒多才开始来内容，同时取得少了时间都花在排队上（2026-12-27 实测 33 个文件：同时 6 个要 9 到 11 秒，16 个要 5 秒）。 */
export const AT_ONCE = 16;

export async function computePr(job: PrJob, blob: BlobReader, progress: (p: PrProgress) => void = () => undefined): Promise<ChangeList> {
  // ------------------------------------------------ 要下载哪些文件（同一个 blob 只下一次）
  const want = new Map<string, { file: TreeFile; commit: string }>();
  const need = (side: PrSide, paths?: readonly string[]) => {
    const m = shaOf(side.tree);
    for (const p of paths ?? [...m.keys()]) {
      const f = m.get(p);
      if (f && !want.has(f.sha)) want.set(f.sha, { file: f, commit: side.commit });
    }
  };
  need(job.before);
  need(job.after);
  const stages = job.mode === 'stack' ? (job.stages ?? []) : [];
  // 最底下那个 PR 和它跟 main 的合并基点比（不是和 main 现在比）：只在 main 上改的记录不算到哪个 PR 头上，另标「main 也动过」。
  const below = (i: number): PrSide => (i ? stages[i - 1]! : (job.main?.base ?? job.before));
  const stagePaths = stages.map((s, i) => changedPaths(below(i).tree, s.tree));
  stages.forEach((s, i) => {
    need(below(i), stagePaths[i]);
    need(s, stagePaths[i]);
  });
  const mainPaths = job.main && job.main.base.commit !== job.main.head.commit ? changedPaths(job.main.base.tree, job.main.head.tree) : [];
  if (job.main && mainPaths.length) {
    need(job.main.base, mainPaths);
    need(job.main.head, mainPaths);
  }
  const all = [...want.values()].sort((a, b) => b.file.size - a.file.size); // 大的先取，免得最后只剩一个大的在等
  for (const x of all) checkSize(x.file);
  const bytes = all.reduce((s, x) => s + x.file.size, 0);
  if (bytes > JOB_MAX_BYTES) throw new GitHubReadError(`要下载 ${(bytes / 1024 / 1024).toFixed(0)} MB，超过了 ${JOB_MAX_BYTES / 1024 / 1024} MB 的上限。`, 413);

  // ------------------------------------------------ 下载（同时 AT_ONCE 个）
  // 有一个取不到也接着取别的：取到的都缓存着，点「重试」只补缺的。取不到的多了（多半是整个断了）就不再往下取。
  const bySha = new Map<string, string>();
  let done = 0;
  progress({ done, total: all.length, text: `要读 ${all.length} 个文件（${(bytes / 1024 / 1024).toFixed(1)} MB，读过的不再下载）` });
  let next = 0;
  const lost: GitHubReadError[] = [];
  const worker = async () => {
    while (next < all.length && lost.length < 3) {
      const x = all[next++]!;
      try {
        bySha.set(x.file.sha, await blob(job.repo, x.commit, x.file, (text) => progress({ done, total: all.length, text })));
      } catch (e) {
        if (!(e instanceof GitHubReadError) || e.status === 413) throw e;
        lost.push(e);
        continue;
      }
      done++;
      progress({ done, total: all.length, text: x.file.path });
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, all.length) }, worker));
  if (lost.length) throw new GitHubReadError(`${lost[0]!.message}已经取到 ${done} / ${all.length} 个文件，点「重试」接着取。`, lost[0]!.status);
  const textsOf = (side: PrSide) => {
    const m = new Map<string, string>();
    for (const [p, f] of shaOf(side.tree)) {
      const t = bySha.get(f.sha);
      if (t !== undefined) m.set(p, t);
    }
    return m;
  };

  // ------------------------------------------------ 两边的数据
  progress({ done, total: all.length, text: '比较两边的数据……' });
  const tb = textsOf(job.before);
  const ta = textsOf(job.after);
  const lb = tablesOf(tb, job.before.label);
  const la = tablesOf(ta, job.after.label);
  const before = datasetOf(tb, tb.keys(), lb.schema, job.before.label);
  const after = datasetOf(ta, ta.keys(), la.schema, job.after.label);

  // ------------------------------------------------ 一摞：每处改动最后是哪个 PR 动的
  let owners: Map<string, string> | undefined;
  if (stages.length) {
    owners = new Map();
    const tombOwner = new Map<string, string>();
    stages.forEach((s, i) => {
      const prev = below(i);
      const paths = stagePaths[i]!;
      if (!paths.length) return;
      const tp = textsOf(prev);
      const ts = textsOf(s);
      const sp = tablesOf(tp, prev.label, lb.schema).schema;
      const ss = tablesOf(ts, s.label, la.schema).schema;
      const t = touched(datasetOf(tp, paths, sp, prev.label), datasetOf(ts, paths, ss, s.label), ss);
      for (const k of t.keys) owners!.set(k, s.ref);
      for (const c of t.tombs) tombOwner.set(c, s.ref);
    });
    diffLog(la.schema.entities.tombstone, before.tombstones, after.tombstones).added.forEach((r, n) => {
      const o = tombOwner.get(canonical(r));
      if (o) owners!.set(`tombstone:+${n}`, o);
    });
  }

  // ------------------------------------------------ main 在合并基点以后也动过的
  let mainTouched: Set<string> | undefined;
  if (job.main && mainPaths.length) {
    const t0 = textsOf(job.main.base);
    const t1 = textsOf(job.main.head);
    const s0 = tablesOf(t0, job.main.base.label, lb.schema).schema;
    const s1 = tablesOf(t1, job.main.head.label, la.schema).schema;
    mainTouched = touched(datasetOf(t0, mainPaths, s0, 'main 的合并基点'), datasetOf(t1, mainPaths, s1, 'main'), s1).keys;
  }

  // ------------------------------------------------ 清单
  progress({ done, total: all.length, text: '体检、分卡……' });
  const xb = shaOf(job.before.tree);
  const xa = shaOf(job.after.tree);
  const allB = new Map(job.before.tree.files.map((f) => [f.path, f.sha]));
  const allA = new Map(job.after.tree.files.map((f) => [f.path, f.sha]));
  const files = [...new Set([...allB.keys(), ...allA.keys()])].filter((p) => allB.get(p) !== allA.get(p) && !NOT_DATA.test(p)).sort();
  const schemaChanged = TABLE_FILES.filter((t) => xb.get(t)?.sha !== xa.get(t)?.sha && (xb.has(t) || xa.has(t)));
  const p = job.pull;
  return buildChangeList({
    before,
    after,
    schema: { before: lb.schema, after: la.schema },
    source: {
      kind: 'pr',
      ref: String(p.number),
      title: `#${p.number} ${p.title}`,
      ...(p.body ? { note: p.body } : {}),
      ...(p.url ? { url: p.url } : {}),
      before: { label: job.before.label, commit: job.before.commit },
      after: { label: job.after.label, commit: job.after.commit },
      mode: job.mode,
      ...(stages.length ? { stages: stages.map((s) => ({ ref: s.ref, title: s.title })) } : {}),
    },
    ...(job.generatedAt ? { generatedAt: job.generatedAt } : {}),
    files,
    schemaChanged,
    issues: { before: checkForChanges(before, lb.schema, { taxonomy: lb.taxonomy, ruleLevels: lb.ruleLevels }), after: checkForChanges(after, la.schema, { taxonomy: la.taxonomy, ruleLevels: la.ruleLevels }) },
    ...(owners ? { owners } : {}),
    ...(mainTouched ? { mainTouched } : {}),
  });
}
