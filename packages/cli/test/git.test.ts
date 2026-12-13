/** git:<版本> 形式的读取（版本图要靠它）。不联网：在临时目录里建一个 git 仓库。 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { emptyDataset, readDataset, writeDataset } from '@cyberpunk2048data/graph-core';
import { loadEnv, readGitData } from '../src/io.ts';

const env = loadEnv();
let repo: string;

function git(...args: string[]): string {
  // 只给这个临时仓库的提交设作者，不碰任何 git 配置文件。
  return execFileSync('git', ['-c', 'user.name=测试', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' });
}

function writeFiles(files: Map<string, string>): void {
  for (const [rel, text] of files) {
    const p = join(repo, 'data', ...rel.split('/'));
    mkdirSync(join(p, '..'), { recursive: true });
    writeFileSync(p, text);
  }
}

function sample(name: string) {
  const ds = emptyDataset();
  ds.nodes = [{ id: 'N1', name, criteria: '标准', category: '能力', scope: '全球', status: '尚无迹象', year: 2030, direction: 'A01', group: '1 经济与分配', node_type: '门槛', direction_original: 'A01' }];
  ds.layout.sheets = [
    { name: '节点', kind: 'node' },
    { name: '连线', kind: 'edge' },
    { name: '待接清单', kind: 'archive' },
    { name: '检查总览', kind: 'archive' },
  ];
  ds.archive = [
    { name: '待接清单', rows: [['接上了吗', '已有节点'], ['已接', 'N1 甲']] },
    { name: '检查总览', rows: [['项目', '数值'], ['节点数', '1']] },
  ];
  return ds;
}

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), 'cp2048-git-'));
  git('init', '-q');
  writeFiles(writeDataset(sample('第一版'), env.schema));
  git('add', '-A');
  git('commit', '-q', '-m', '第一版');
  writeFiles(writeDataset(sample('第二版'), env.schema));
  git('add', '-A');
  git('commit', '-q', '-m', '第二版');
});
afterAll(() => rmSync(repo, { recursive: true, force: true }));

describe('从 git 版本读数据', () => {
  it('带中文文件名的存档表也读得到', () => {
    const files = readGitData(repo, 'HEAD');
    expect([...files.keys()]).toContain('archive/待接清单.jsonl');
    expect([...files.keys()]).toContain('archive/检查总览.jsonl');
    const ds = readDataset(files, env.schema);
    expect(ds.archive.map((a) => a.name)).toEqual(['待接清单', '检查总览']);
    expect(ds.nodes[0]!.name).toBe('第二版');
  });
  it('读得到更早的版本', () => {
    expect(readDataset(readGitData(repo, 'HEAD~1'), env.schema).nodes[0]!.name).toBe('第一版');
  });
  it('读出来的文件与写进去的逐字节相同', () => {
    const expected = writeDataset(sample('第二版'), env.schema);
    const files = readGitData(repo, 'HEAD');
    for (const [k, v] of expected) if (v !== '') expect(files.get(k), k).toBe(v);
  });
});
