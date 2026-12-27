/**
 * 磁盘读写：仓库根目录、字段表、分类表、数据目录、xlsx。只在 Node 里运行。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  importWorkbook,
  loadRuleLevels,
  loadSchema,
  loadTaxonomy,
  readDataset,
  readXlsx,
  type Dataset,
  type FileMap,
  type Level,
  type Schema,
  type TaxonomyIndex,
  type TimelineEvent,
} from '@cyberpunk2048data/graph-core';

export function findRepoRoot(start = process.cwd()): string {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml')) && existsSync(join(dir, 'schema', 'fields.json'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) throw new Error('找不到仓库根目录（含 pnpm-workspace.yaml 和 schema/fields.json 的目录）');
    dir = parent;
  }
}

/** 用户在命令行里给的路径：相对于他运行命令时所在的目录（pnpm 会把工作目录切到根目录，原目录在 INIT_CWD 里）。 */
export function userPath(p: string): string {
  return isAbsolute(p) ? p : resolve(process.env.INIT_CWD ?? process.cwd(), p);
}

export interface Env {
  root: string;
  schema: Schema;
  taxonomy: TaxonomyIndex;
  timeline: TimelineEvent[] | undefined;
  /** 体检的项目设置（schema/validate.json）里按规则改的级别；没有这个文件时为空。 */
  ruleLevels: Record<string, Level>;
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function loadEnv(root = findRepoRoot()): Env {
  const schema = loadSchema(readJson(join(root, 'schema/fields.json')), readJson(join(root, 'schema/vocab.json')));
  const taxonomy = loadTaxonomy(readJson(join(root, 'data/taxonomy/taxonomy.json')));
  const tl = join(root, 'sources/timeline/facts.json');
  const timeline = existsSync(tl) ? (readJson(tl) as TimelineEvent[]) : undefined;
  const vs = join(root, 'schema/validate.json');
  let ruleLevels: Record<string, Level> = {};
  if (existsSync(vs)) {
    let parsed: unknown;
    try {
      parsed = readJson(vs);
    } catch (e) {
      throw new Error(`schema/validate.json 不是合法的 JSON：${(e as Error).message}`);
    }
    ruleLevels = loadRuleLevels(parsed, 'schema/validate.json');
  }
  return { root, schema, taxonomy, timeline, ruleLevels };
}

/** 数据目录里由本程序管理的子目录。 */
const OWNED = ['graph', 'refs', 'archive'] as const;

function walk(dir: string, base: string, out: FileMap): void {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, base, out);
    else if (name.endsWith('.json') || name.endsWith('.jsonl')) out.set(relative(base, p).split(sep).join('/'), readFileSync(p, 'utf8'));
  }
}

export function readDataDir(dataDir: string): FileMap {
  const files: FileMap = new Map();
  for (const sub of OWNED) walk(join(dataDir, sub), dataDir, files);
  return files;
}

export interface WriteStats {
  written: string[];
  unchanged: number;
  removed: string[];
}

/**
 * 把文件写进数据目录。只写内容变了的文件；parts 覆盖的目录里多出来的旧数据文件删掉
 * （例如某个组没有节点了，它的文件就不该留着）。
 */
export function writeDataDir(dataDir: string, files: FileMap, parts: ReadonlyArray<(typeof OWNED)[number]>): WriteStats {
  const stats: WriteStats = { written: [], unchanged: 0, removed: [] };
  for (const [rel, text] of files) {
    const p = join(dataDir, ...rel.split('/'));
    if (existsSync(p) && readFileSync(p, 'utf8') === text) {
      stats.unchanged++;
      continue;
    }
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, text, 'utf8');
    stats.written.push(rel);
  }
  const existing = new Map<string, string>();
  for (const sub of parts) walk(join(dataDir, sub), dataDir, existing);
  for (const rel of existing.keys()) {
    if (!files.has(rel)) {
      rmSync(join(dataDir, ...rel.split('/')));
      stats.removed.push(rel);
    }
  }
  return stats;
}

export function loadDataDir(dataDir: string, schema: Schema): { dataset: Dataset; files: FileMap } {
  const files = readDataDir(dataDir);
  if (![...files.keys()].some((k) => k.startsWith('graph/'))) throw new Error(`${dataDir} 里没有图数据（graph/ 目录为空）`);
  return { dataset: readDataset(files, schema), files };
}

/**
 * 从 git 的某个版本读数据目录：git:<版本>，例如 git:HEAD~1。
 * 列文件用 -z：不加 -z 时 git 会给非 ASCII 路径（如 archive/待接清单.jsonl）加引号和八进制转义。
 * git show 的路径作为参数直接传给 git（不经过 shell），用的是未转义的原始路径。
 */
export function readGitData(root: string, ref: string, dataRel = 'data'): FileMap {
  const run = (args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 30 });
  const files: FileMap = new Map();
  const list = run(['ls-tree', '-r', '-z', '--name-only', ref, '--', ...OWNED.map((s) => `${dataRel}/${s}`)])
    .split('\0')
    .filter((l) => l.endsWith('.json') || l.endsWith('.jsonl'));
  for (const path of list) files.set(path.slice(dataRel.length + 1), run(['show', `${ref}:${path}`]));
  return files;
}

export interface Source {
  label: string;
  dataset: Dataset;
  files?: FileMap;
}

/** 一个“图状态”的来源：xlsx 文件、数据目录、或 git:<版本>。 */
export function loadSource(env: Env, arg: string): Source {
  if (arg.startsWith('git:')) {
    const ref = arg.slice(4);
    const files = readGitData(env.root, ref);
    return { label: `git 版本 ${ref}`, dataset: readDataset(files, env.schema), files };
  }
  const p = userPath(arg);
  if (!existsSync(p)) throw new Error(`找不到：${p}`);
  const shown = relative(env.root, p).startsWith('..') ? p : relative(env.root, p) || '.';
  if (statSync(p).isDirectory()) {
    const { dataset, files } = loadDataDir(p, env.schema);
    return { label: `数据目录 ${shown}`, dataset, files };
  }
  const wb = readXlsx(new Uint8Array(readFileSync(p)));
  return { label: `工作簿 ${shown}`, dataset: importWorkbook(wb, env.schema).dataset };
}
