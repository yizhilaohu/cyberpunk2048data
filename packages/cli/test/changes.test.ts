/** pnpm cli changes：在临时 git 仓库和临时数据目录里走一遍；本机有那摞 PR 的提交时，再用真实数据对一遍数。不联网。 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { emptyDataset, parseChangeList, RULES, writeDataset, type Dataset } from '@cyberpunk2048data/graph-core';
import { cmdChanges, makeChanges } from '../src/changes.ts';
import { findRepoRoot, loadEnv } from '../src/io.ts';

const root = findRepoRoot();
let repo: string;

function git(...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=测试', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' });
}

const node = (id: string, extra: Record<string, unknown> = {}) => ({ id, name: `节点${id}`, criteria: '标准', category: '能力', scope: '全球', status: '尚无迹象', year: 2030, direction: 'A01', group: '1 经济与分配', node_type: '门槛', direction_original: 'A01', ...extra });

function version1(): Dataset {
  const ds = emptyDataset();
  ds.nodes = [node('N1'), node('N2', { year: 2035 }), node('N3', { year: 2040 })];
  ds.edges = [
    { id: 'E1', from: 'N1', relation: '促进', to: 'N2', reason: '甲推动乙', group: '1 经济与分配', basis_type: '文献' },
    { id: 'E2', from: 'N2', relation: '前提', to: 'N3', reason: '乙是丙的前提', group: '1 经济与分配' },
  ];
  ds.endings = [{ id: 'D1', name: '共同繁荣', family: 'D', nodes: ['N3'] }];
  return ds;
}

function version2(): Dataset {
  const ds = version1();
  ds.nodes.push(node('N4', { name: '新节点', year: 2045, agent_reason: '请负责人看一下' }));
  ds.nodes[1]!.year = 2038;
  ds.edges = ds.edges.filter((e) => e.id !== 'E1');
  ds.edges.push({ id: 'E3', from: 'N3', relation: '促进', to: 'N4', reason: '丙推动丁', group: '1 经济与分配' });
  ds.tombstones = [{ kind: '连线', id: 'E1', content: 'N1 促进 N2', action: '删除', change_log: '时间顺序修正（2026-12-21）：删掉', source: '时间顺序修正' }];
  return ds;
}

function writeData(dir: string, ds: Dataset) {
  const env = loadEnv(root);
  for (const [rel, text] of writeDataset(ds, env.schema)) {
    const p = join(dir, 'data', ...rel.split('/'));
    mkdirSync(join(p, '..'), { recursive: true });
    writeFileSync(p, text);
  }
}

function copyTables(dir: string) {
  for (const t of ['schema/fields.json', 'schema/vocab.json', 'data/taxonomy/taxonomy.json']) {
    mkdirSync(join(dir, t, '..'), { recursive: true });
    copyFileSync(join(root, t), join(dir, t));
  }
  writeFileSync(join(dir, 'pnpm-workspace.yaml'), 'packages: []\n');
}

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), 'cp2048-changes-'));
  git('init', '-q');
  copyTables(repo);
  writeData(repo, version1());
  git('add', '-A');
  git('commit', '-q', '-m', 'v1');
  writeData(repo, version2());
  mkdirSync(join(repo, 'scripts'), { recursive: true });
  writeFileSync(join(repo, 'scripts', 'fix.py'), 'print(1)\n');
  // 改词表（加一个说明），清单里要写明两边各用各的读。
  const vocab = JSON.parse(readFileSync(join(repo, 'schema/vocab.json'), 'utf8')) as { note?: string };
  vocab.note = '测试改了词表';
  writeFileSync(join(repo, 'schema/vocab.json'), JSON.stringify(vocab, null, 2) + '\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'v2');
});
afterAll(() => rmSync(repo, { recursive: true, force: true }));

describe('pnpm cli changes', () => {
  it('比两个 git 版本：增删改、卡片、提示、不是数据的文件、词表也改了', () => {
    const env = loadEnv(repo);
    const l = makeChanges(env, { a: 'git:HEAD~1', b: 'git:HEAD', generatedAt: '2026-12-26T00:00:00Z' });
    expect(l.counts.nodes).toMatchObject({ added: 1, modified: 1, removed: 0 });
    expect(l.counts.edges).toMatchObject({ added: 1, modified: 0, removed: 1 });
    expect(l.counts.tombstones.added).toBe(1);
    expect(l.cards.map((c) => `${c.type}:${c.key}`).sort()).toEqual(['edge-removed:E1', 'node-added:N4', 'node-year:N2']);
    expect(l.files).toEqual(['schema/vocab.json', 'scripts/fix.py']);
    expect(l.alerts.map((a) => a.code)).toEqual(['schema-changed']);
    // 标题：分支、HEAD~1 这类写法后面注上提交号；直接写提交号的只写一遍
    const sha = (r: string) => git('rev-parse', r).trim();
    expect(l.source.title).toBe(`HEAD~1（${sha('HEAD~1').slice(0, 7)}） → HEAD（${sha('HEAD').slice(0, 7)}）`);
    const byCommit = makeChanges(env, { a: `git:${sha('HEAD~1').slice(0, 7)}`, b: `git:${sha('HEAD')}` });
    expect(byCommit.source.title).toBe(`${sha('HEAD~1').slice(0, 7)} → ${sha('HEAD').slice(0, 7)}`);
    expect(l.source.before.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(l.checked).toBe(true);
    const n4 = l.cards.find((c) => c.key === 'N4')!;
    expect(n4.hints.map((h) => [h.by, h.code])).toEqual([['ask', 'ask-owner']]);
    expect(l.cards.find((c) => c.key === 'E1')!.hints.map((h) => h.code).sort()).toEqual(['evidence-cut', 'lost-in', 'lost-out']);
  });

  it('比两个数据目录；带抽查意见文件；写出的文件网站读得回来', () => {
    const a = mkdtempSync(join(tmpdir(), 'cp2048-a-'));
    const b = mkdtempSync(join(tmpdir(), 'cp2048-b-'));
    try {
      writeData(a, version1());
      writeData(b, version2());
      writeFileSync(join(b, 'hints.jsonl'), '{"record":"E3","grade":"weak","reason":"推动关系偏弱"}\n');
      const out = join(b, 'out', '清单.json');
      const logs: string[] = [];
      const spy = vi.spyOn(console, 'log').mockImplementation((...x: unknown[]) => void logs.push(x.join(' ')));
      let code: number;
      try {
        code = cmdChanges(loadEnv(root), [join(a, 'data'), join(b, 'data')], (n) => ({ out, hints: join(b, 'hints.jsonl') })[n as 'out']);
      } finally {
        spy.mockRestore();
      }
      expect(code).toBe(0);
      expect(logs.join('\n')).toContain('节点 +1 改 1 −0');
      const back = parseChangeList(readFileSync(out, 'utf8'));
      expect(back.cards.find((c) => c.key === 'N4')!.hints.find((h) => h.by === 'check')).toMatchObject({ grade: 'weak', ref: 'E3' });
      expect(back.source.title).toBe(`${basename(a)}/data → ${basename(b)}/data`);
      expect(back.files).toEqual([]); // 数据目录不知道别的文件
    } finally {
      rmSync(a, { recursive: true, force: true });
      rmSync(b, { recursive: true, force: true });
    }
  });

  it('两边各用各的体检设置：改后那一版把年份颠倒提成了错误，新带来的就按错误列', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cp2048-levels-'));
    const side = (name: string, ds: Dataset, levels: Record<string, string>) => {
      writeData(join(dir, name), ds);
      mkdirSync(join(dir, name, 'schema'), { recursive: true });
      writeFileSync(join(dir, name, 'schema/validate.json'), JSON.stringify({ version: 1, rule_levels: levels }));
      return join(dir, name, 'data');
    };
    try {
      const reversed = version1();
      reversed.edges.push({ id: 'E3', from: 'N3', relation: '促进', to: 'N1', reason: '丙推动甲', group: '1 经济与分配' });
      const a = side('a', version1(), {});
      const level = (b: string) => makeChanges(loadEnv(root), { a, b }).issues.find((i) => i.rule === 'edge.reversed')?.level;
      expect(level(side('b', reversed, { 'edge.reversed': 'error' }))).toBe('error');
      expect(level(side('c', reversed, {}))).toBe(RULES.find((r) => r.id === 'edge.reversed')!.level);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('少了参数时说清用法', () => {
    expect(() => cmdChanges(loadEnv(root), ['git:HEAD'], () => undefined)).toThrow('用法');
  });
});

// 验收第 1 条：改前 18e99e5（main），改后 d412495（本机分支 fix/pr-stack-small-errors）。干净检出里没有这两个提交时跳过。
const has = (c: string) => {
  try {
    execFileSync('git', ['cat-file', '-e', `${c}^{commit}`], { cwd: root, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};
describe.skipIf(!has('18e99e5') || !has('d412495'))('真实数据对数（本机有那摞 PR 的提交时）', () => {
  it('增删改的个数和第 3 节那张表的提示都对得上', () => {
    const l = makeChanges(loadEnv(root), { a: 'git:18e99e5', b: 'git:d412495' });
    expect(l.counts.nodes).toMatchObject({ added: 436, modified: 223, removed: 1 });
    expect(l.counts.edges).toMatchObject({ added: 1555, modified: 152, removed: 259 });
    expect(l.counts.endings.modified).toBe(4);
    expect(l.counts.tombstones.added).toBe(261);
    expect(l.counts.sources.added).toBe(1182);
    expect(l.counts.citations.added).toBe(541);
    const ids = (code: string) => [...new Set(l.cards.flatMap((c) => c.hints.filter((h) => h.code === code).map((h) => h.about ?? h.ref ?? c.anchor)))].sort();
    expect(ids('ending-terminal')).toEqual(['C6', 'E5', 'H2', 'H3']);
    expect(ids('evidence-cut')).toHaveLength(24);
    // 删之前年份倒着的 133 条，去掉维持线 17 条、删除理由说的是别的事的 1 条（E1093）
    expect(ids('removed-for-order')).toHaveLength(115);
    expect(ids('removed-for-order')).not.toContain('E1093');
    expect(ids('lost-out')).toEqual(['N7709', 'N7971', 'N8122', 'N8175']);
    expect(ids('lost-in')).toEqual(['N202', 'N4649']);
    expect(ids('node-removed')).toEqual(['N8005']);
    expect(ids('year-shift')).toEqual(['N3080', 'N3097', 'N3948', 'N4396', 'N7603', 'N7804']);
    expect(ids('relation-changed')).toEqual(['E17458']);
    expect(ids('ask-owner')).toEqual(['E17458', 'N8565', 'N8582']);
    expect(ids('status-started')).toHaveLength(11);
    // 把握低：节点和线 6 处，墓碑 2 条（E948、E5547 的墓碑在删线卡里）
    expect(ids('low-confidence')).toEqual(['E20688', 'E20689', 'E20692', 'E20723', 'E20725', 'E20727', 'E5547', 'E948']);
    expect(l.unreviewed).toBe(2251);
    // 每条改动都有卡盖到
    const covered = new Set(l.cards.flatMap((c) => c.records.map((r) => `${r.kind}:${r.kind === 'tombstone' ? r.n : r.id}`)));
    const total = 436 + 223 + 1 + 1555 + 152 + 259 + 4 + 261 + 1182 + 541;
    expect(covered.size).toBe(total);
    expect(l.changed).toBe(total);
  }, 60_000);
});
