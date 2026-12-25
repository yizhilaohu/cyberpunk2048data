/** 命令行各命令在临时目录里走一遍。 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { main } from '../src/main.ts';
import { findRepoRoot, readDataDir } from '../src/io.ts';

const root = findRepoRoot();
const XLSX = join(root, 'sources/excel/奇点纪元_第1至10组_加密.xlsx');
let dir: string;
let logs: string[];

function run(...argv: string[]): number {
  logs = [];
  const spy = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void logs.push(a.join(' ')));
  const err = vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void logs.push(a.join(' ')));
  try {
    return main(argv);
  } finally {
    spy.mockRestore();
    err.mockRestore();
  }
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'cp2048-'));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('命令行', () => {
  it('help', () => {
    expect(run('help')).toBe(0);
    expect(logs.join('\n')).toContain('pnpm cli <命令>');
    expect(run('乱写')).toBe(2);
  });

  it('import 写出数据目录，并建好空的文献文件', () => {
    const data = join(dir, 'data');
    expect(run('import', XLSX, '--data', data)).toBe(0);
    expect(logs.join('\n')).toContain('节点 4649，连线 9371，组 10，终局 55，终点节点 166，墓碑记录 1409');
    expect(existsSync(join(data, 'graph/nodes/01.jsonl'))).toBe(true);
    expect(readFileSync(join(data, 'refs/sources.jsonl'), 'utf8')).toBe('');
    // 再导入一次：什么都不变。
    expect(run('import', XLSX, '--data', data)).toBe(0);
    expect(logs.join('\n')).toContain('写入 0 个文件');
  });

  it('import 保留已有的文献，删掉不再需要的旧分组文件', () => {
    const data = join(dir, 'data');
    writeFileSync(join(data, 'refs/sources.jsonl'), '{"id":"S001","type":"报告","title":"某报告"}\n');
    writeFileSync(join(data, 'graph/nodes/99.jsonl'), '');
    expect(run('import', XLSX, '--data', data)).toBe(0);
    expect(readFileSync(join(data, 'refs/sources.jsonl'), 'utf8')).toContain('S001');
    expect(existsSync(join(data, 'graph/nodes/99.jsonl'))).toBe(false);
    writeFileSync(join(data, 'refs/sources.jsonl'), '');
  });

  it('validate 通过，写出 Markdown 和 JSON 报告', () => {
    const out = join(dir, 'report.md');
    // 按项目设置，原表里年份颠倒的线是错误；复现原表的检查总览要按默认级别。
    expect(run('validate', '--data', join(dir, 'data'), '--out', join(dir, 'report-settings.md'), '--no-dup')).toBe(1);
    expect(readFileSync(join(dir, 'report-settings.md'), 'utf8')).toContain('错误（项目设置；默认提示）');
    expect(run('validate', '--data', join(dir, 'data'), '--out', out, '--no-dup', '--default-levels')).toBe(0);
    const md = readFileSync(out, 'utf8');
    expect(md).toContain('**结论：通过');
    expect(md).toContain('| 年份颠倒的线 | 235 | 235 | ✓ |');
    expect(JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8')).ok).toBe(true);
  });

  it('export 后与原表、与数据目录都没有差异', () => {
    const out = join(dir, 'out.xlsx');
    expect(run('export', out, '--data', join(dir, 'data'))).toBe(0);
    expect(run('diff', join(dir, 'data'), out, '--exit-code')).toBe(0);
    expect(logs.join('\n')).toContain('没有差异');
    expect(run('diff', XLSX, out, '--exit-code')).toBe(0);
  });

  it('改了数据之后：diff 列出改动，validate 查出写法不规范，fmt 整理后通过', () => {
    const data = join(dir, 'data');
    const file = join(data, 'graph/nodes/09.jsonl');
    const lines = readFileSync(file, 'utf8').trim().split('\n');
    const first = JSON.parse(lines[0]!);
    first.year = 2049;
    lines[0] = JSON.stringify(first, null, 1).replace(/\n/g, ''); // 键序对，但多了空格
    writeFileSync(file, lines.join('\n') + '\n');
    expect(run('diff', XLSX, data, '--exit-code', '--json', join(dir, 'diff.json'))).toBe(1);
    expect(logs.join('\n')).toContain(`~ ${first.id}`);
    expect(JSON.parse(readFileSync(join(dir, 'diff.json'), 'utf8')).summary.nodes.modified).toBe(1);
    expect(run('validate', '--data', data, '--out', join(dir, 'r2.md'), '--no-dup', '--default-levels')).toBe(1);
    expect(logs.join('\n')).toContain('graph/nodes/09.jsonl：写法与规范写法不同');
    expect(run('fmt', '--data', data)).toBe(0);
    expect(run('validate', '--data', data, '--out', join(dir, 'r3.md'), '--no-dup', '--default-levels')).toBe(0);
    expect(readDataDir(data).get('graph/nodes/09.jsonl')).toContain(`"year":2049`);
  });

  it('数据文件里写着别名“删”：validate 给一条提示，fmt 统一成“删除”，再 fmt 不变', () => {
    const data = join(dir, 'data');
    const file = join(data, 'graph/tombstones.jsonl');
    const before = readFileSync(file, 'utf8');
    expect(before).not.toContain('"action":"删"');
    const lines = before.trim().split('\n');
    const picked = lines.map((l, i) => (l.includes('"action":"删除"') ? i : -1)).filter((i) => i >= 0).slice(0, 3);
    for (const i of picked) lines[i] = lines[i]!.replace('"action":"删除"', '"action":"删"');
    writeFileSync(file, lines.join('\n') + '\n');
    expect(run('validate', '--data', data, '--out', join(dir, 'r4.md'), '--no-dup', '--default-levels')).toBe(0);
    expect(readFileSync(join(dir, 'r4.md'), 'utf8')).toContain('墓碑记录“处理方式”有 3 处写作“删”，规范写法是“删除”；运行 pnpm cli fmt 统一');
    expect(run('fmt', '--data', data)).toBe(0);
    expect(logs.join('\n')).toContain('graph/tombstones.jsonl');
    expect(logs.join('\n')).toContain('统一别名：墓碑记录“处理方式”有 3 处写作“删”，规范写法是“删除”，已改为“删除”');
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(run('fmt', '--data', data)).toBe(0);
    expect(logs.join('\n')).toContain('改写 0 个文件');
    expect(logs.join('\n')).not.toContain('统一别名');
  });

  it('roundtrip 通过', () => {
    expect(run('roundtrip', XLSX, '--out', join(dir, 'rt.md'))).toBe(0);
    const md = readFileSync(join(dir, 'rt.md'), 'utf8');
    expect(md).toContain('两次导入得到的 33 个数据文件逐字节相同');
    expect(md).toContain('### 别名统一（不算不相等）');
    expect(md).toContain('| 已删或已合并 | 处理 | 删 | 删除 | 270 |');
    expect(md).toContain('“处理”栏有 270 格写作“删”，已统一为“删除”');
  });
});
