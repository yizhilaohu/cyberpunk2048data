/**
 * pnpm cli release 与上游导入脚本的端到端测试：用仓库当前提交里的真实数据导出发布包，
 * 再用 integrations/upstream/import_scenario.py 导入到临时目录，核对条数和校验值。
 * 本机没有 python3 时跳过 Python 的部分。条数只与包自己写的比，不钉具体数字（分类和节点还会变）。
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { canonicalJson } from '@cyberpunk2048data/graph-core';
import { main } from '../src/main.ts';
import { findRepoRoot } from '../src/io.ts';
import { DEFAULT_LICENSE, makeRelease, writeRelease } from '../src/release.ts';

const root = findRepoRoot();
const IMPORTER = join(root, 'integrations/upstream/import_scenario.py');
const PYTHON = spawnSync('python3', ['--version'], { encoding: 'utf8' }).status === 0 ? 'python3' : undefined;

let dir: string;
let logs: string[];

function run(...argv: string[]): number {
  logs = [];
  const spy = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void logs.push(a.join(' ')));
  try {
    return main(argv);
  } finally {
    spy.mockRestore();
  }
}

function tree(d: string): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const walk = (x: string) => {
    for (const name of readdirSync(x).sort()) {
      const p = join(x, name);
      if (statSync(p).isDirectory()) walk(p);
      else out.set(relative(d, p).split(sep).join('/'), readFileSync(p));
    }
  };
  walk(d);
  return out;
}

function expectSameTree(a: string, b: string): void {
  const ta = tree(a);
  const tb = tree(b);
  expect([...tb.keys()]).toEqual([...ta.keys()]);
  for (const [k, v] of ta) expect(tb.get(k)!.equals(v), k).toBe(true);
}

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

function python(args: string[], cwd = dir) {
  return spawnSync(PYTHON!, args, { cwd, encoding: 'utf8', maxBuffer: 1 << 26 });
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'cp2048-release-'));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('pnpm cli release', () => {
  it('同一个提交、同一个版本号导出两次，所有文件逐字节相同', { timeout: 60_000 }, () => {
    expect(run('release', '--version', 'v0.0.0-test', '--out', join(dir, 'a'))).toBe(0);
    expect(logs.join('\n')).toContain('内容校验值');
    expect(run('release', '--version', 'v0.0.0-test', '--out', join(dir, 'b'))).toBe(0);
    expectSameTree(join(dir, 'a'), join(dir, 'b'));
    const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout.trim();
    const manifest = JSON.parse(readFileSync(join(dir, 'a', 'manifest.json'), 'utf8'));
    expect(manifest.commit).toBe(head);
    expect(manifest.version).toBe('v0.0.0-test');
    for (const e of manifest.files) {
      const bytes = readFileSync(join(dir, 'a', ...String(e.path).split('/')));
      expect(bytes.length).toBe(e.bytes);
      expect(sha(bytes)).toBe(e.sha256);
    }
  });

  it('包里的条数与仓库数据一致，内容校验值能从文件重新算出', { timeout: 60_000 }, () => {
    const graph = JSON.parse(readFileSync(join(dir, 'a', 'scenario-graph.json'), 'utf8'));
    for (const k of ['nodes', 'edges', 'endings', 'tombstones']) expect(graph.content[k]).toHaveLength(graph.counts[k]);
    expect(graph.counts.nodes).toBeGreaterThan(1000);
    expect(sha(canonicalJson(graph.content))).toBe(graph.content_sha256);
    const terminal = graph.content.nodes.filter((n: { endings: string[] }) => n.endings.length > 0).length;
    expect(terminal).toBe(graph.counts.terminal_nodes);
    expect(graph.release.commit_date).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    // 许可证和版权是发布命令的默认值；上游署名取自 sources/timeline/SOURCE.json。
    expect(graph.license).toMatchObject({ spdx: 'CC-BY-NC-4.0', url: 'https://creativecommons.org/licenses/by-nc/4.0/', copyright: 'Copyright (c) 2026 cyberpunk2048 team' });
    expect(graph.license).toMatchObject(DEFAULT_LICENSE);
    const src = JSON.parse(readFileSync(join(root, 'sources/timeline/SOURCE.json'), 'utf8'));
    expect(graph.attribution).toHaveLength(1);
    expect(graph.attribution[0]).toMatchObject({ source: 'cyberpunk2048', repository: src.repository, commit: src.commit, copyright: src.copyright, license: src.licence });
  });

  it('换版本号只改发布信息，内容校验值不变', { timeout: 60_000 }, () => {
    const { pkg } = makeRelease({ root, version: 'v0.0.0-other' });
    const a = JSON.parse(readFileSync(join(dir, 'a', 'manifest.json'), 'utf8'));
    expect(pkg.contentSha256).toBe(a.content_sha256);
  });

  it('输出目录有别的东西时拒绝；是旧的发布包时覆盖并清掉旧文件', { timeout: 60_000 }, () => {
    const other = join(dir, 'other');
    mkdirSync(other);
    writeFileSync(join(other, '别人的文件.txt'), 'x');
    expect(() => run('release', '--version', 'v0.0.0-test', '--out', other)).toThrow(/不是空目录/);
    expect(readFileSync(join(other, '别人的文件.txt'), 'utf8')).toBe('x');

    const { pkg } = makeRelease({ root, version: 'v0.0.0-test' });
    const old = join(dir, 'old');
    writeRelease(pkg, old);
    const manifest = JSON.parse(readFileSync(join(old, 'manifest.json'), 'utf8'));
    manifest.files.push({ path: 'csv/过时的表.csv', bytes: 1, sha256: '0' });
    manifest.files.push({ path: '../逃出去.txt', bytes: 1, sha256: '0' });
    writeFileSync(join(old, 'manifest.json'), JSON.stringify(manifest));
    writeFileSync(join(old, 'csv', '过时的表.csv'), 'x');
    writeFileSync(join(dir, '逃出去.txt'), '不许删');
    writeRelease(pkg, old);
    expect(existsSync(join(old, 'csv', '过时的表.csv'))).toBe(false);
    expect(readFileSync(join(dir, '逃出去.txt'), 'utf8')).toBe('不许删');
    expectSameTree(join(dir, 'a'), old);
  });

  it('参数不对时报错', () => {
    expect(() => run('release')).toThrow(/要给出版本号/);
    expect(() => run('release', '--version', '../x', '--out', join(dir, 'bad'))).toThrow(/版本号/);
    expect(() => run('release', '--version', 'v1', '--ref', 'no-such-ref-xyz', '--out', join(dir, 'bad'))).toThrow(/找不到 git 版本/);
    expect(existsSync(join(dir, 'bad'))).toBe(false);
  });
});

describe.skipIf(!PYTHON)('上游导入脚本（Python）', () => {
  it('Python 独立读出的条数和内容校验值与包里写的一致', { timeout: 60_000 }, () => {
    const code = [
      'import hashlib, json, sys',
      'g = json.load(open(sys.argv[1], encoding="utf-8"))',
      'c = g["content"]',
      'body = json.dumps(c, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")',
      'out = {k: len(c[k]) for k in ("nodes", "edges", "endings", "tombstones")}',
      'out["sha"] = hashlib.sha256(body).hexdigest()',
      'print(json.dumps(out))',
    ].join('\n');
    const r = python(['-c', code, join(dir, 'a', 'scenario-graph.json')]);
    expect(r.status, r.stderr).toBe(0);
    const got = JSON.parse(r.stdout);
    const graph = JSON.parse(readFileSync(join(dir, 'a', 'scenario-graph.json'), 'utf8'));
    expect(got).toEqual({ nodes: graph.counts.nodes, edges: graph.counts.edges, endings: graph.counts.endings, tombstones: graph.counts.tombstones, sha: graph.content_sha256 });
  });

  it('真实发布包导入到临时目录：文件原样、SOURCE.json 的条数和校验值对得上，两次导入逐字节相同', { timeout: 60_000 }, () => {
    const graph = JSON.parse(readFileSync(join(dir, 'a', 'scenario-graph.json'), 'utf8'));
    const dest = join(dir, 'upstream', 'data', 'scenario');
    const args = [IMPORTER, '--package', join(dir, 'a'), '--dest', dest, '--taxonomy', join(root, 'sources/timeline'), '--upstream-commit', graph.based_on.commit];
    const r = python(args);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain(`内容校验值 ${graph.content_sha256}（已核对）`);
    const source = JSON.parse(readFileSync(join(dest, 'SOURCE.json'), 'utf8'));
    expect(source.content_sha256).toBe(graph.content_sha256);
    expect(source.counts).toEqual(graph.counts);
    expect(source.commit).toBe(graph.release.commit);
    expect(source.license).toEqual(graph.license);
    expect(source.attribution).toEqual(graph.attribution);
    expect(r.stdout).toContain('许可证 CC-BY-NC-4.0，Copyright (c) 2026 cyberpunk2048 team');
    const imported = tree(dest);
    for (const [k, v] of tree(join(dir, 'a'))) expect(imported.get(k)!.equals(v), k).toBe(true);
    const first = tree(dest);
    expect(python(args).status).toBe(0);
    const second = tree(dest);
    expect([...second.keys()]).toEqual([...first.keys()]);
    for (const [k, v] of first) expect(second.get(k)!.equals(v), k).toBe(true);
  });

  it('包里改一个字节，导入脚本拒绝并且不写任何文件', { timeout: 60_000 }, () => {
    const bad = join(dir, 'tampered');
    cpSync(join(dir, 'a'), bad, { recursive: true });
    const p = join(bad, 'scenario-graph.json');
    const bytes = readFileSync(p);
    bytes[Math.floor(bytes.length / 2)]! ^= 0x01;
    writeFileSync(p, bytes);
    const dest = join(dir, 'tampered-dest');
    const r = python([IMPORTER, '--package', bad, '--dest', dest]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('SHA-256 不对：scenario-graph.json');
    expect(existsSync(dest)).toBe(false);
  });

  it('导入脚本自己的 unittest 全部通过', { timeout: 120_000 }, () => {
    const r = python(['-m', 'unittest', 'discover', '-s', join(root, 'integrations/upstream/tests')], root);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stderr).toMatch(/\nOK/);
  });
});
