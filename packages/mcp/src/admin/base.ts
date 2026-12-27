/**
 * 草稿的底图：仓库里的数据文件（路径和仓库里一样，例如 data/graph/nodes/01.jsonl、schema/fields.json）→ 数据集、字段表、分类表。
 * 两个来处用同一个函数：
 * - 配了 GitHub 令牌时：main 现在的样子（每次先问一下 main 指着哪个提交，变了才重新读文件）。发布刚完、网站还没重新发布时也是新的。
 * - 没配令牌（或 GitHub 暂时连不上）时：网站的原始数据快照（data/raw/，构建时放的）。
 * 发布时总是从 GitHub 读 main 上最新的同一批文件。都按提交号缓存在内存里。
 */
import {
  loadRuleLevels,
  loadSchema,
  loadTaxonomy,
  readDataset,
  validate,
  type Dataset,
  type FileMap,
  type Issue,
  type Level,
  type Schema,
  type TaxonomyIndex,
} from '@cyberpunk2048data/graph-core';
import { isRawDataPath, parseRawManifest, RAW_DIR, RAW_FIXED, RAW_MANIFEST } from '@cyberpunk2048data/web/lib/graph-edit.ts';
import { log } from '../log.ts';
import { ToolError } from '../tools.ts';
import type { GitHub } from './publish.ts';

export interface BaseGraph {
  /** 来自哪个提交（完整提交号；本机没有 git 时为空）。 */
  commit: string;
  ds: Dataset;
  schema: Schema;
  taxonomy: TaxonomyIndex | undefined;
  /** 体检设置（schema/validate.json）里按规则改的级别；底图里没有这个文件时为空。 */
  ruleLevels?: Record<string, Level>;
  /** 仓库里的相对路径 → 文本：只含图和文献的数据文件（发布时和改后的比，只提交变了的）。网站快照不留（省内存）。 */
  files: Map<string, string>;
  /** 底图本身的校验问题（审阅时只列草稿新带来的）。用到才算，算一次。 */
  issues(): Issue[];
}

const json = (text: string | undefined, what: string): unknown => {
  if (text === undefined) throw new ToolError(`底图缺 ${what}`, 502);
  try {
    return JSON.parse(text);
  } catch {
    throw new ToolError(`底图的 ${what} 不是 JSON`, 502);
  }
};

/** 校验时用的选项（审阅和发布前的检查一致，和 CI 一样按体检设置的级别）：不找疑似重复（太慢，也不拦发布）。 */
export const validateOptions = (taxonomy: TaxonomyIndex | undefined, ruleLevels: Record<string, Level> = {}) => ({ taxonomy, duplicates: false, ruleLevels });

/** 仓库文件 → 底图。 */
export function baseFromRepoFiles(commit: string, repo: ReadonlyMap<string, string>, keepFiles = true): BaseGraph {
  const schema = loadSchema(json(repo.get('schema/fields.json'), 'schema/fields.json'), json(repo.get('schema/vocab.json'), 'schema/vocab.json'));
  const taxText = repo.get('data/taxonomy/taxonomy.json');
  const taxonomy = taxText === undefined ? undefined : loadTaxonomy(json(taxText, 'data/taxonomy/taxonomy.json'));
  const settingsText = repo.get('schema/validate.json');
  let ruleLevels: Record<string, Level> = {};
  if (settingsText !== undefined) {
    try {
      ruleLevels = loadRuleLevels(json(settingsText, 'schema/validate.json'), 'schema/validate.json', { ignoreUnknown: true });
    } catch (e) {
      throw new ToolError(`底图的体检设置有误：${(e as Error).message}`, 502);
    }
  }
  const files = new Map<string, string>();
  const rel: FileMap = new Map();
  for (const [p, text] of repo) {
    if (!isRawDataPath(p)) continue;
    if (keepFiles) files.set(p, text);
    rel.set(p.slice('data/'.length), text);
  }
  const ds = readDataset(rel, schema);
  // 工作簿布局里只用「不认识的栏」的先后（写数据文件时 extra 里各栏的顺序）；存档表不读。
  const wb = repo.get('data/archive/workbook.json');
  if (wb !== undefined) {
    const ec = ((json(wb, 'data/archive/workbook.json') as { extra_columns?: Record<string, unknown> }).extra_columns ?? {}) as Record<string, unknown>;
    const cols = (v: unknown) => (Array.isArray(v) ? v.map((c) => ({ name: String((c as { name?: unknown }).name ?? ''), after: typeof (c as { after?: unknown }).after === 'string' ? ((c as { after: string }).after as string) : null })) : []);
    ds.layout.extraColumns = { node: cols(ec.node), edge: cols(ec.edge), tombstone: cols(ec.tombstone) };
  }
  let issues: Issue[] | null = null;
  return {
    commit,
    ds,
    schema,
    taxonomy,
    ruleLevels,
    files,
    issues: () => (issues ??= validate(ds, schema, validateOptions(taxonomy, ruleLevels)).issues),
  };
}

const NO_SNAPSHOT = '网站上还没有原始数据快照（data/raw/），改图的工具暂时不能用：要等网站按新版本重新发布一次。';

/** 从网站取原始数据快照；同一个提交只取一次。 */
export class SnapshotLoader {
  private cached: { key: string; base: BaseGraph } | null = null;
  private pending: Promise<BaseGraph> | null = null;

  constructor(
    private readonly site: string,
    private readonly get: typeof fetch,
  ) {}

  load(): Promise<BaseGraph> {
    this.pending ??= this.refresh().finally(() => {
      this.pending = null;
    });
    return this.pending;
  }

  private async text(path: string): Promise<string> {
    const res = await this.get(`${this.site}${path}`);
    if (!res.ok) throw new ToolError(res.status === 404 ? NO_SNAPSHOT : `网站的 ${path} 取不到（${res.status}）`, 502);
    return res.text();
  }

  private async refresh(): Promise<BaseGraph> {
    const manifest = parseRawManifest(JSON.parse(await this.text(RAW_MANIFEST)));
    if (!manifest) throw new ToolError(NO_SNAPSHOT, 502);
    // 本机构建没有提交号：按文件清单当缓存的键（内容变了清单不一定变，本机开发时无所谓）。
    const key = manifest.commit || `local:${manifest.files.join(',')}`;
    if (this.cached?.key === key && manifest.commit) return this.cached.base;
    const repo = new Map<string, string>();
    const wanted = [...new Set([...manifest.files, ...RAW_FIXED])];
    const texts = await Promise.all(
      wanted.map(async (p) => {
        try {
          return [p, await this.text(`${RAW_DIR}${p}`)] as const;
        } catch (e) {
          // 工作簿布局、分类表、体检设置缺了也能用（只影响列的先后、方向的校验、规则的级别）；字段表和数据文件缺了不行。
          if (p === 'data/archive/workbook.json' || p === 'data/taxonomy/taxonomy.json' || p === 'schema/validate.json') return null;
          throw e;
        }
      }),
    );
    for (const t of texts) if (t) repo.set(t[0], t[1]);
    const base = baseFromRepoFiles(manifest.commit, repo, false);
    log(`草稿底图已载入：${manifest.commit ? manifest.commit.slice(0, 7) : '本地'}，节点 ${base.ds.nodes.length} 个。`);
    this.cached = { key, base };
    return base;
  }
}

/** 用 GitHub 的接口读某个提交里的仓库文件（图和文献的数据文件，外加字段表、词表、分类表、工作簿布局）。 */
export async function readRepoAt(gh: GitHub, commit: string): Promise<Map<string, string>> {
  const tree = await gh.commitTree(commit);
  const entries = (await gh.tree(tree)).filter((e) => e.type === 'blob' && (isRawDataPath(e.path) || (RAW_FIXED as readonly string[]).includes(e.path)));
  const repo = new Map<string, string>(await Promise.all(entries.map(async (e) => [e.path, await gh.blob(e.sha)] as const)));
  if (!repo.has('schema/fields.json')) throw new ToolError('main 上找不到 schema/fields.json。', 502);
  return repo;
}

/** 草稿的底图从哪里来：配了 GitHub 令牌就是 main 现在的样子（按提交号缓存），读不到时退回网站的快照。 */
export class BaseLoader {
  private cached: { commit: string; base: BaseGraph } | null = null;
  private pending = new Map<string, Promise<BaseGraph>>();

  constructor(
    private readonly snapshot: SnapshotLoader,
    private readonly github: GitHub | null,
  ) {}

  /** 某个提交的底图（发布时用：先问到 main 的提交号，再按它读）。 */
  at(commit: string): Promise<BaseGraph> {
    if (this.cached?.commit === commit) return Promise.resolve(this.cached.base);
    let p = this.pending.get(commit);
    if (!p) {
      p = readRepoAt(this.github!, commit)
        .then((repo) => {
          const base = baseFromRepoFiles(commit, repo);
          this.cached = { commit, base };
          log(`草稿底图已载入（main ${commit.slice(0, 7)}），节点 ${base.ds.nodes.length} 个。`);
          return base;
        })
        .finally(() => this.pending.delete(commit));
      this.pending.set(commit, p);
    }
    return p;
  }

  async load(): Promise<BaseGraph> {
    if (!this.github) return this.snapshot.load();
    try {
      return await this.at(await this.github.head());
    } catch (e) {
      log('从 GitHub 读 main 没成功，改用网站的快照：', (e as Error).message);
      return this.snapshot.load();
    }
  }
}
