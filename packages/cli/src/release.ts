/**
 * pnpm cli release：从 git 的某个提交组一个发布包，写到 dist/release/<版本号>/。
 *
 * 数据、字段表、分类表、年表来源都从这个提交里读（git show），不读工作区，
 * 所以工作区里没提交的改动不会混进一个标着提交编号的包；同一个提交、同一个版本号，两次输出逐字节相同。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  buildRelease,
  loadRuleLevels,
  loadSchema,
  loadTaxonomy,
  readDataset,
  RELEASE_FILES,
  validate,
  type Level,
  type ReleaseLicense,
  type ReleasePackage,
} from '@cyberpunk2048data/graph-core';
import { readGitData } from './io.ts';

/**
 * 发布包的许可证和版权（项目负责人定的：整个仓库按 CC BY-NC 4.0，见仓库根目录的 LICENSE）。
 * 上游材料的署名不在这里，由组包时从 sources/timeline/SOURCE.json 取。
 */
export const DEFAULT_LICENSE: ReleaseLicense = {
  spdx: 'CC-BY-NC-4.0',
  url: 'https://creativecommons.org/licenses/by-nc/4.0/',
  copyright: 'Copyright (c) 2026 cyberpunk2048 team',
};

export interface ReleaseOptions {
  root: string;
  version: string;
  /** git 版本，默认 HEAD。 */
  ref?: string;
  repository?: string;
  /** 不给时用 DEFAULT_LICENSE。 */
  license?: ReleaseLicense;
}

export interface ReleaseResult {
  pkg: ReleasePackage;
  commit: string;
  commitDate: string;
}

function git(root: string, args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 30 });
}

function gitJson(root: string, commit: string, path: string): unknown {
  try {
    return JSON.parse(git(root, ['show', `${commit}:${path}`]));
  } catch (e) {
    throw new Error(`提交 ${commit.slice(0, 12)} 里读不到 ${path}（${(e as Error).message.split('\n')[0]}）`);
  }
}

export function makeRelease(opts: ReleaseOptions): ReleaseResult {
  const ref = opts.ref ?? 'HEAD';
  let commit: string;
  try {
    commit = git(opts.root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).trim();
  } catch {
    throw new Error(`找不到 git 版本：${ref}`);
  }
  const commitDate = git(opts.root, ['log', '-1', '--format=%cI', commit]).trim();
  const schema = loadSchema(gitJson(opts.root, commit, 'schema/fields.json'), gitJson(opts.root, commit, 'schema/vocab.json'));
  const taxonomy = gitJson(opts.root, commit, 'data/taxonomy/taxonomy.json');
  const timelineSource = gitJson(opts.root, commit, 'sources/timeline/SOURCE.json');
  const dataset = readDataset(readGitData(opts.root, commit), schema);
  if (dataset.nodes.length === 0) throw new Error(`提交 ${commit.slice(0, 12)} 里没有图数据`);
  // 早于体检设置的提交里没有 schema/validate.json，按默认级别；文件在但写错了要报出来。
  const hasSettings = git(opts.root, ['ls-tree', '--name-only', commit, 'schema/validate.json']).trim() !== '';
  const ruleLevels: Record<string, Level> = hasSettings ? loadRuleLevels(gitJson(opts.root, commit, 'schema/validate.json'), `提交 ${commit.slice(0, 12)} 的 schema/validate.json`, { ignoreUnknown: true }) : {};
  const report = validate(dataset, schema, { taxonomy: loadTaxonomy(taxonomy), duplicates: false, ruleLevels });
  if (!report.ok) {
    const first = report.issues.filter((i) => i.level === 'error').slice(0, 5).map((i) => `  - ${i.message}`);
    throw new Error(`提交 ${commit.slice(0, 12)} 的数据体检有 ${report.counts.error} 项错误，不能发布：\n${first.join('\n')}`);
  }
  const pkg = buildRelease({ dataset, schema, taxonomy, timelineSource, info: { version: opts.version, commit, commitDate, repository: opts.repository, license: opts.license ?? DEFAULT_LICENSE } });
  return { pkg, commit, commitDate };
}

/**
 * 写到输出目录。目录里如果是上一次的发布包（有 manifest.json），先删掉它登记的文件；
 * 目录里有别的东西就拒绝，免得误删。
 */
export function writeRelease(pkg: ReleasePackage, outDir: string): void {
  if (existsSync(outDir) && readdirSync(outDir).length > 0) {
    const manifestPath = join(outDir, RELEASE_FILES.manifest);
    if (!existsSync(manifestPath)) throw new Error(`${outDir} 不是空目录，也不是之前的发布包，不往里写`);
    const old = JSON.parse(readFileSync(manifestPath, 'utf8')) as { files?: { path?: unknown }[] };
    for (const f of old.files ?? []) {
      const p = String(f.path ?? '');
      if (p === '' || p.startsWith('/') || p.split('/').includes('..')) continue;
      rmSync(join(outDir, ...p.split('/')), { force: true });
    }
    rmSync(manifestPath, { force: true });
  }
  for (const f of pkg.files) {
    const p = join(outDir, ...f.path.split('/'));
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, f.bytes);
  }
}
