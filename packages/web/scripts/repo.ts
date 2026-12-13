/** 读仓库里的数据文件（只在 Node 里用）：打包脚本和冒烟测试共用。 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import type { FileMap } from '@cyberpunk2048data/graph-core';

export function findRepoRoot(start: string): string {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml')) && existsSync(join(dir, 'schema', 'fields.json'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) throw new Error('找不到仓库根目录（含 pnpm-workspace.yaml 和 schema/fields.json 的目录）');
    dir = parent;
  }
}

/** 读 data/graph/ 下的全部 .json / .jsonl，键是相对 data/ 的路径。 */
export function readGraphFiles(root: string): FileMap {
  const dataDir = join(root, 'data');
  const files: FileMap = new Map();
  const walk = (dir: string) => {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir).sort()) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name.endsWith('.json') || name.endsWith('.jsonl')) files.set(relative(dataDir, p).split(sep).join('/'), readFileSync(p, 'utf8'));
    }
  };
  walk(join(dataDir, 'graph'));
  return files;
}

export function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}

/** 打包需要的全部输入文档。关联表不存在时为 undefined。 */
export function readInputs(root: string) {
  const affinityPath = join(root, 'data/taxonomy/direction_skill_affinity.json');
  const licensePath = join(root, 'LICENSE');
  return {
    files: readGraphFiles(root),
    fieldsDoc: readJson(join(root, 'schema/fields.json')),
    vocabDoc: readJson(join(root, 'schema/vocab.json')),
    taxonomyDoc: readJson(join(root, 'data/taxonomy/taxonomy.json')),
    affinityDoc: existsSync(affinityPath) ? readJson(affinityPath) : undefined,
    licenseText: existsSync(licensePath) ? readFileSync(licensePath, 'utf8') : undefined,
  };
}
