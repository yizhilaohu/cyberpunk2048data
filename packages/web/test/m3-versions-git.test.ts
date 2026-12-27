/**
 * 网站构建时算版本的那段代码，接在一个临时的 git 仓库上（只在系统临时目录里建、用完就删；不碰任何 git 配置，作者信息用命令行参数给）。
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { emptyDataset, loadSchema, writeDataset, type ChangeList, type Dataset } from '@cyberpunk2048data/graph-core';
import { buildVersions, gitReader } from '../scripts/versions.ts';
import { versionRecords } from '../src/lib/versions.ts';
import { lightChangeList } from '../src/review/light.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const schema = loadSchema(JSON.parse(readFileSync(join(root, 'schema/fields.json'), 'utf8')), JSON.parse(readFileSync(join(root, 'schema/vocab.json'), 'utf8')));
let dir = '';
const commits: string[] = [];

const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  }).trim();

function write(ds: Dataset) {
  // 和规范写法一致：没有记录的分组文件就不存在（先清掉再写）。
  rmSync(join(dir, 'data', 'graph'), { recursive: true, force: true });
  for (const [p, t] of writeDataset(ds, schema, { parts: ['graph', 'refs'] })) {
    const f = join(dir, 'data', p);
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, t);
  }
}
const node = (id: string, extra: Record<string, unknown> = {}) => ({ id, name: `节点${id}`, criteria: '标准', category: '能力', scope: '全球', status: '尚无迹象', year: 2035, direction: 'A01', group: '1 经济与分配', node_type: '门槛', direction_original: 'A01', ...extra });

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'qd-versions-'));
  git('init', '-q');
  const ds = emptyDataset();
  ds.nodes = [node('N1'), node('N2')];
  ds.edges = [{ id: 'E1', from: 'N1', relation: '促进', to: 'N2', reason: 'r', group: '1 经济与分配' }];
  write(ds);
  git('add', '-A');
  git('commit', '-q', '-m', 'initial import');
  commits.push(git('rev-parse', 'HEAD'));
  ds.nodes[0]!.name = '改过的名字';
  ds.nodes.push(node('N3', { year: 2040 }));
  write(ds);
  git('add', '-A');
  git('commit', '-q', '-m', 'Update graph: 1 node changed, 1 added', '-m', '管理员的说明');
  commits.push(git('rev-parse', 'HEAD'));
  writeFileSync(join(dir, 'README.md'), '不算版本\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'Docs only');
  ds.nodes = ds.nodes.filter((n) => n.id !== 'N2');
  ds.edges = [];
  ds.tombstones = [{ kind: '节点', id: 'N2', content: '节点N2', action: '删除', change_log: '测试' }];
  write(ds);
  git('add', '-A');
  git('commit', '-q', '-m', 'Update graph: 1 node removed, 1 edge removed');
  commits.push(git('rev-parse', 'HEAD'));
});

afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('由 git 历史算版本', () => {
  it('只列改过数据的提交，新的在前；第一次导入只列不算 diff；每个版本和上一个提交比', () => {
    const g = gitReader(dir);
    expect(g.head()).toMatch(/^[0-9a-f]{40}$/);
    const v = buildVersions(g, schema);
    expect(v.index.versions.map((x) => x.title)).toEqual(['Update graph: 1 node removed, 1 edge removed', 'Update graph: 1 node changed, 1 added', 'initial import']);
    expect(v.index.versions.map((x) => x.commit)).toEqual([...commits].reverse());
    expect(v.index.versions[2]).toMatchObject({ initial: true });
    expect(v.index.versions[1]).toMatchObject({ body: '管理员的说明', nodes: ['N3', 'N1'], counts: { nodes: { added: 1, removed: 0, modified: 1 } } });
    expect(v.diffs.map((d) => d.commit)).toEqual([commits[2], commits[1]]);
    const last = v.diffs[0]!;
    // 和上一个提交（只改了文档的那个）比
    expect(last.parent).not.toBe(commits[1]);
    expect(last.nodes.removed.map((r) => r.id)).toEqual(['N2']);
    expect(last.edges.removed.map((r) => r.id)).toEqual(['E1']);
    expect(last.ends).toEqual({ E1: ['N1', '促进', 'N2'] });
    expect(last.tombstones.added).toEqual([expect.objectContaining({ id: 'N2', action: '删除' })]);
    expect(last.names).toMatchObject({ N2: '节点N2', N1: '改过的名字' });
    // 画局部图的上下文：删掉的 N2 和删掉的线 E1 的另一头 N1（只在改前）
    expect(Object.keys(last.graph!.nodes).sort()).toEqual(['N1', 'N2']);
    expect(last.graph!.nodes.N2![0]).toBe('节点N2');
    expect(last.graph!.edges).toEqual([['E1', 'N1', '促进', 'N2', 1]]);
  });

  it('每个版本另算一份修改清单（审核台用），算好一份交出去一份；小索引里有几张卡和卡片的指纹', () => {
    const g = gitReader(dir);
    const got: [string, ChangeList][] = [];
    const v = buildVersions(g, schema, { onChanges: (commit, list) => got.push([commit, list]) });
    expect(got.map(([c]) => c)).toEqual([commits[2], commits[1]]);
    const [, removed] = got[0]!;
    expect(removed.source).toMatchObject({ kind: 'version', ref: commits[2], title: 'Update graph: 1 node removed, 1 edge removed' });
    expect(removed.source.before.commit).toBe(v.diffs[0]!.parent);
    // 删掉的节点一张卡，连带删掉的线和墓碑都在这张卡里
    expect(removed.cards.map((c) => [c.type, c.key, c.records.map((r) => `${r.kind}:${r.id}`)])).toEqual([['node-removed', 'N2', ['node:N2', 'edge:E1', 'tombstone:N2']]]);
    expect(removed.counts.nodes).toMatchObject({ before: 3, after: 2, removed: 1 });
    expect(removed.checked).toBe(true);
    // 只改了文档的提交夹在中间：清单里的「非数据文件」不算它（只和上一个提交比）
    expect(removed.files).toEqual([]);
    const [, first] = got[1]!;
    expect(first.cards.map((c) => [c.type, c.key]).sort()).toEqual([
      ['node-added', 'N3'],
      ['node-fields', 'N1'],
    ]);
    expect(first.source.note).toBe('管理员的说明');
    expect(v.changes.versions[commits[1]!]).toEqual({ cards: 2, hinted: first.cards.filter((c) => c.hints.length).length, changed: 2, fps: first.cards.map((c) => c.fp) });
    // 不要清单时不算（老的调用方式照旧）
    expect(buildVersions(g, schema).changes.versions).toEqual({});
    // 老网站只有差异文件：拼的轻量清单分卡一样，每处改动的指纹也一样（标记两边都认）
    for (const [commit, full] of got) {
      const diff = v.diffs.find((d) => d.commit === commit)!;
      const KIND = { nodes: 'node', edges: 'edge', endings: 'ending' } as const;
      const light = lightChangeList({
        records: versionRecords(diff).map((r) => ({ ...r, kind: KIND[r.kind] })),
        tombstones: diff.tombstones.added,
        context: diff.graph,
        names: diff.names,
        ends: diff.ends ?? {},
        source: full.source,
      });
      const fps = (l: ChangeList) => l.cards.flatMap((c) => c.records.map((r) => `${c.key}:${r.kind}:${r.id}:${r.fp}`)).sort();
      expect(light.partial).toBe(true);
      expect(fps(light)).toEqual(fps(full));
      expect(light.cards.map((c) => c.fp).sort()).toEqual(full.cards.map((c) => c.fp).sort());
    }
  });

  it('不是 git 仓库：没有提交号，也没有版本', () => {
    const plain = mkdtempSync(join(tmpdir(), 'qd-nogit-'));
    try {
      const g = gitReader(plain);
      expect(g.head()).toBe('');
      expect(buildVersions(g, schema).index.versions).toEqual([]);
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });
});

describe('原始数据快照的清单、接入点的网址', () => {
  it('清单只认图和文献的数据文件和那几个固定文件，提交号要是完整的', async () => {
    const { parseRawManifest } = await import('../src/lib/graph-edit.ts');
    expect(parseRawManifest({ format: 1, commit: 'a'.repeat(40), files: ['data/graph/nodes/01.jsonl', 'data/refs/sources.jsonl', '../etc/passwd', 'data/graph/../x.json', 'schema/fields.json', 'README.md'] })).toEqual({
      format: 1,
      commit: 'a'.repeat(40),
      files: ['data/graph/nodes/01.jsonl', 'data/refs/sources.jsonl', 'schema/fields.json'],
    });
    expect(parseRawManifest({ format: 1, commit: 'abc', files: [] })!.commit).toBe('');
    expect(parseRawManifest({ format: 2, files: [] })).toBeNull();
  });

  it('接入点的网址只认 https，本机开发时的 http://localhost、127.0.0.1 也认', async () => {
    const { parseSiteFile } = await import('../src/lib/site.ts');
    const agent = (url: string) => parseSiteFile({ agent: { url } }).agent;
    expect(agent('https://abc.supabase.co/functions/v1/agent')).toEqual({ url: 'https://abc.supabase.co/functions/v1/agent' });
    expect(agent('http://127.0.0.1:55422/functions/v1/agent')).not.toBeNull();
    expect(agent('http://localhost:8000/functions/v1/agent')).not.toBeNull();
    expect(agent('http://example.com/functions/v1/agent')).toBeNull();
  });
});
