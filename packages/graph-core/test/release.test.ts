import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildRelease,
  canonicalJson,
  CanonicalJsonError,
  RELEASE_FILES,
  RELEASE_FORMAT,
  RELEASE_FORMAT_VERSION,
  MANIFEST_FORMAT,
  ReleaseError,
  sha256Hex,
  toCsv,
  validateReleaseInfo,
  type ReleasePackage,
} from '../src/index.ts';
import { realSchema } from './helpers.ts';
import { FIXTURE_DIR, FIXTURE_INFO, FIXTURE_UPSTREAM_COMMIT, fixtureDataset, fixtureInput, fixtureTimelineSource } from './release-fixture.ts';

const decoder = new TextDecoder();
const nodeSha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');

function fileOf(pkg: ReleasePackage, path: string): Uint8Array {
  const f = pkg.files.find((x) => x.path === path);
  if (!f) throw new Error(`包里没有 ${path}`);
  return f.bytes;
}

function jsonOf(pkg: ReleasePackage, path: string): any {
  return JSON.parse(decoder.decode(fileOf(pkg, path)));
}

describe('sha256Hex', () => {
  it('对上 FIPS 180-4 的标准向量', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe('248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
    expect(sha256Hex('a'.repeat(1_000_000))).toBe('cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0');
  });

  it('各种长度（跨过 55/56/64 字节的分块边界）与 node:crypto 一致', () => {
    let seed = 12345;
    const rnd = () => (seed = (seed * 1103515245 + 12345) >>> 0) & 0xff;
    for (let len = 0; len <= 300; len++) {
      const bytes = Uint8Array.from({ length: len }, rnd);
      expect(sha256Hex(bytes)).toBe(nodeSha(bytes));
    }
  });

  it('字符串按 UTF-8 编码', () => {
    for (const s of ['奇点纪元', '😀 emoji', 'é \u0000', '中'.repeat(100)]) expect(sha256Hex(s)).toBe(nodeSha(Buffer.from(s, 'utf8')));
  });
});

describe('canonicalJson', () => {
  it('键按 Unicode 码位排序（与 Python 的 sort_keys 一致，不是 UTF-16 码元顺序）', () => {
    // U+FFFF 在码位上小于 U+1F600，但按 UTF-16 码元比较时 😀 的高代理 D83D 更小。
    expect(canonicalJson({ '\uFFFF': 1, '😀': 2, b: 3, a: 4, 中: 5, B: 6 })).toBe('{"B":6,"a":4,"b":3,"中":5,"\uFFFF":1,"😀":2}');
  });

  it('无空白、数组保持次序、嵌套对象同样排序、undefined 的键略去', () => {
    expect(canonicalJson({ z: [3, 1, { y: null, x: true }], a: undefined, m: 'v' })).toBe('{"m":"v","z":[3,1,{"x":true,"y":null}]}');
  });

  it('字符串转义与 JSON.stringify 相同，非 ASCII 原样写', () => {
    const s = 'q"b\\n\n\r\t\b\f\u0001\u001f\u007f /<>中😀';
    expect(canonicalJson(s)).toBe(JSON.stringify(s));
    expect(canonicalJson(s)).toContain('中😀');
  });

  it('只收安全整数；小数、NaN、无穷、超出 2^53 的数、孤立代理一律拒绝', () => {
    expect(canonicalJson([0, -5, 9007199254740991])).toBe('[0,-5,9007199254740991]');
    for (const bad of [1.5, NaN, Infinity, -Infinity, 2 ** 53, '\uD800', 'a\uDC00b', { ['\uD83D']: 1 }]) {
      expect(() => canonicalJson(bad)).toThrow(CanonicalJsonError);
    }
  });
});

describe('validateReleaseInfo', () => {
  const license = { spdx: 'CC-BY-NC-4.0', url: 'https://creativecommons.org/licenses/by-nc/4.0/', copyright: 'Copyright (c) 2026 某团队' };
  const ok = { version: 'v1.0.0', commit: 'abcdef0', commitDate: '2026-12-12T10:00:00+01:00', license };
  it('收合规的版本号', () => {
    for (const version of ['v1.0.0', '2026.12', 'v0.1.0-rc.1', '版本一', 'a+b_c']) expect(() => validateReleaseInfo({ ...ok, version })).not.toThrow();
  });
  it('拒绝会跑出目录或带空白的版本号、不像提交编号的提交、不像日期的日期', () => {
    for (const version of ['', '../x', 'a/b', 'a b', '-x', '.hidden', 'x'.repeat(65)]) expect(() => validateReleaseInfo({ ...ok, version })).toThrow(ReleaseError);
    for (const commit of ['', 'abc', 'XYZXYZXYZ', 'ABCDEF0']) expect(() => validateReleaseInfo({ ...ok, commit })).toThrow(ReleaseError);
    for (const commitDate of ['', 'yesterday', '12/12/2026']) expect(() => validateReleaseInfo({ ...ok, commitDate })).toThrow(ReleaseError);
  });
  it('拒绝不像 SPDX 的许可证标识、不是网址的许可证网址、空的版权声明', () => {
    for (const spdx of ['', 'CC BY-NC 4.0', '-x']) expect(() => validateReleaseInfo({ ...ok, license: { ...license, spdx } })).toThrow(/SPDX/);
    for (const url of ['', 'creativecommons.org/licenses/by-nc/4.0/', 'https://']) expect(() => validateReleaseInfo({ ...ok, license: { ...license, url } })).toThrow(/网址/);
    expect(() => validateReleaseInfo({ ...ok, license: { ...license, copyright: '  ' } })).toThrow(/版权/);
  });
});

describe('toCsv', () => {
  it('开头 BOM、CRLF 换行、含逗号引号换行的格子加引号、短行补齐', () => {
    expect(toCsv([['a', 'b,c'], ['"x"', 'y\nz'], ['only']])).toBe('\uFEFFa,"b,c"\r\n"""x""","y\nz"\r\nonly,\r\n');
  });
});

describe('buildRelease', () => {
  const pkg = buildRelease(fixtureInput());
  const graph = jsonOf(pkg, RELEASE_FILES.graph);
  const manifest = jsonOf(pkg, RELEASE_FILES.manifest);
  const schema = realSchema();

  it('同样的输入组两次，每个文件逐字节相同', () => {
    const again = buildRelease(fixtureInput());
    expect(again.files.map((f) => f.path)).toEqual(pkg.files.map((f) => f.path));
    for (const f of pkg.files) expect(Buffer.from(fileOf(again, f.path)).equals(Buffer.from(f.bytes))).toBe(true);
  });

  it('文件按路径排好，清单在最后', () => {
    const paths = pkg.files.map((f) => f.path);
    expect(paths.at(-1)).toBe(RELEASE_FILES.manifest);
    expect(paths.slice(0, -1)).toEqual(Object.values(RELEASE_FILES).filter((p) => p !== RELEASE_FILES.manifest).sort());
  });

  it('清单列出除自己以外的每个文件，字节数和 SHA-256 都对', () => {
    expect(manifest.format).toBe(MANIFEST_FORMAT);
    expect(manifest.format_version).toBe(RELEASE_FORMAT_VERSION);
    expect(manifest.version).toBe(FIXTURE_INFO.version);
    expect(manifest.commit).toBe(FIXTURE_INFO.commit);
    expect(manifest.files.map((e: any) => e.path)).toEqual(pkg.files.slice(0, -1).map((f) => f.path));
    for (const e of manifest.files) {
      const bytes = fileOf(pkg, e.path);
      expect(e.bytes).toBe(bytes.length);
      expect(e.sha256).toBe(nodeSha(bytes));
    }
    for (const f of pkg.files) expect(f.sha256).toBe(nodeSha(f.bytes));
  });

  it('内容校验值可以从写出的文件重新算出来', () => {
    expect(graph.content_sha256).toBe(pkg.contentSha256);
    expect(manifest.content_sha256).toBe(pkg.contentSha256);
    expect(nodeSha(Buffer.from(canonicalJson(graph.content), 'utf8'))).toBe(pkg.contentSha256);
  });

  it('内容校验值只看内容，不随版本号、提交变', () => {
    const other = buildRelease({ ...fixtureInput(), info: { version: 'v9', commit: 'fedcba9876543', commitDate: '2030-01-01', license: { ...FIXTURE_INFO.license, copyright: 'Copyright (c) 2030 别的团队' } } });
    expect(other.contentSha256).toBe(pkg.contentSha256);
    expect(Buffer.from(fileOf(other, RELEASE_FILES.manifest)).equals(Buffer.from(fileOf(pkg, RELEASE_FILES.manifest)))).toBe(false);
  });

  it('改一个字就换校验值', () => {
    const ds = fixtureDataset();
    ds.nodes[0]!.name = `${String(ds.nodes[0]!.name)}。`;
    expect(buildRelease({ ...fixtureInput(), dataset: ds }).contentSha256).not.toBe(pkg.contentSha256);
  });

  it('格式、发布信息、许可证、所依据的上游、条数', () => {
    expect(graph.format).toBe(RELEASE_FORMAT);
    expect(graph.format_version).toBe(RELEASE_FORMAT_VERSION);
    expect(graph.release).toEqual({
      project: 'cyberpunk2048data',
      repository: FIXTURE_INFO.repository,
      version: FIXTURE_INFO.version,
      commit: FIXTURE_INFO.commit,
      commit_date: FIXTURE_INFO.commitDate,
    });
    expect(graph.license.spdx).toBe('CC-BY-NC-4.0');
    expect(graph.license.url).toBe('https://creativecommons.org/licenses/by-nc/4.0/');
    expect(graph.license.copyright).toBe(FIXTURE_INFO.license.copyright);
    expect(graph.license).not.toHaveProperty('status');
    expect(graph.based_on.commit).toBe(FIXTURE_UPSTREAM_COMMIT);
    expect(graph.based_on.timeline_as_of).toBe('2026-01-01');
    expect(graph.based_on.taxonomy.repository).toBe('https://example.org/upstream');
    expect(graph.counts).toEqual({
      nodes: 4,
      edges: 3,
      endings: 1,
      terminal_nodes: 1,
      tombstones: 1,
      taxonomy_extension: { sectors: 1, directions: 1, disciplines: 1, skills: 1, legacy_codes: 1 },
    });
    for (const k of ['nodes', 'edges', 'endings', 'tombstones'] as const) expect(graph.content[k]).toHaveLength(graph.counts[k]);
  });

  it('上游材料的署名单独一项，全部取自年表的 SOURCE.json', () => {
    const src = fixtureTimelineSource() as Record<string, string>;
    expect(Object.keys(graph).indexOf('attribution')).toBe(Object.keys(graph).indexOf('license') + 1);
    expect(graph.attribution).toHaveLength(1);
    expect(graph.attribution[0]).toEqual({
      source: 'upstream',
      repository: src.repository,
      commit: src.commit,
      file: src.file,
      copyright: src.copyright,
      license: src.licence,
      changes: src.changes,
      covers: expect.stringContaining('技术方向'),
    });
    // 换一份 SOURCE.json，署名跟着变：没有写死。
    const other = { ...src, repository: 'https://github.com/someone/other-timeline.git', copyright: 'Copyright (c) 2027 某人', licence: 'CC BY 4.0' };
    const g2 = jsonOf(buildRelease({ ...fixtureInput(), timelineSource: other }), RELEASE_FILES.graph);
    expect(g2.attribution[0]).toMatchObject({ source: 'other-timeline', copyright: 'Copyright (c) 2027 某人', license: 'CC BY 4.0' });
  });

  it('SOURCE.json 缺版权或许可证时拒绝发布；没有用到上游材料时没有署名', () => {
    const src = fixtureTimelineSource() as Record<string, string>;
    for (const drop of ['copyright', 'licence', 'repository']) {
      const broken = { ...src };
      delete broken[drop];
      expect(() => buildRelease({ ...fixtureInput(), timelineSource: broken }), drop).toThrow(/署名写不全/);
    }
    expect(jsonOf(buildRelease({ ...fixtureInput(), timelineSource: {} }), RELEASE_FILES.graph).attribution).toEqual([]);
  });

  it('每个节点都带算好的 endings 列表，不在终局里的是空数组', () => {
    const endings = Object.fromEntries(graph.content.nodes.map((n: any) => [n.id, n.endings]));
    expect(endings).toEqual({ N1: [], N2: [], N3: ['D1'], N4: [] });
  });

  it('记录的键按字段表的先后，extra 在最后，派生栏不进 JSON', () => {
    const order = schema.entities.node.fields.map((f) => f.key);
    for (const n of graph.content.nodes) {
      const keys = Object.keys(n).filter((k) => k !== 'extra');
      expect(keys).toEqual(order.filter((k) => keys.includes(k)));
      expect(n).not.toHaveProperty('leads_to');
    }
    const n3 = graph.content.nodes.find((n: any) => n.id === 'N3');
    expect(Object.keys(n3).at(-1)).toBe('extra');
    expect(n3.extra).toEqual({ 团队备注: '平台不认识的栏' });
    expect(graph.content.edges[0]).not.toHaveProperty('from_name');
  });

  it('按编号的自然顺序排（N2 在 N10 前）', () => {
    const ds = fixtureDataset();
    ds.nodes[3]!.id = 'N10';
    const g = jsonOf(buildRelease({ ...fixtureInput(), dataset: ds }), RELEASE_FILES.graph);
    expect(g.content.nodes.map((n: any) => n.id)).toEqual(['N1', 'N2', 'N3', 'N10']);
  });

  it('字段说明与字段表一致：每类记录的非派生字段，键、中文名、类型、词表都对得上', () => {
    for (const ent of ['node', 'edge', 'ending', 'tombstone'] as const) {
      const defs = schema.entities[ent].fields.filter((f) => f.storage !== 'derived');
      const notes = graph.fields[ent];
      expect(notes.map((x: any) => x.key)).toEqual(defs.map((f) => f.key));
      defs.forEach((f, i) => {
        const note = notes[i];
        expect(note.label).toBe(f.label);
        expect(note.type).toBe(f.type);
        expect(Boolean(note.required)).toBe(Boolean(f.required));
        if (f.vocab) expect(note.values).toEqual([...schema.vocab[f.vocab]!.values]);
        else expect(note).not.toHaveProperty('values');
      });
    }
    expect(Object.keys(graph.types)).toEqual(expect.arrayContaining(Object.values(schema.entities).flatMap((e) => e.fields.map((f) => f.type))));
  });

  it('平台扩展只收 source 不是 upstream 的条目，主线只收用到的', () => {
    const ext = graph.content.taxonomy_extension;
    expect(ext.lines.map((x: any) => x.id)).toEqual(['society']);
    expect(ext.sectors.map((x: any) => x.id)).toEqual(['ZA']);
    expect(ext.directions.map((x: any) => x.id)).toEqual(['ZA1']);
    expect(ext.disciplines.map((x: any) => x.id)).toEqual(['DISCX1']);
    expect(ext.skills.map((x: any) => x.id)).toEqual(['KX01']);
    expect(ext.legacy_map).toEqual([{ legacy: 'Z01', rule: 'all', to: ['ZA1'] }]);
  });

  it('scenario-graph.json 一条记录一行，LF 换行，末尾有换行', () => {
    const text = decoder.decode(fileOf(pkg, RELEASE_FILES.graph));
    expect(text.endsWith('}\n')).toBe(true);
    expect(text).not.toContain('\r');
    const nodeLines = text.split('\n').filter((l) => l.trimStart().startsWith('{"id":"N'));
    expect(nodeLines).toHaveLength(4);
    for (const l of nodeLines) expect(() => JSON.parse(l.trim().replace(/,$/, ''))).not.toThrow();
  });

  it('CSV：BOM、CRLF、中文表头与字段表一致、要加引号的格子加了引号', () => {
    for (const p of [RELEASE_FILES.nodesCsv, RELEASE_FILES.edgesCsv, RELEASE_FILES.endingsCsv, RELEASE_FILES.tombstonesCsv]) {
      const bytes = fileOf(pkg, p);
      expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
      expect(decoder.decode(bytes).endsWith('\r\n')).toBe(true);
    }
    const endings = decoder.decode(fileOf(pkg, RELEASE_FILES.endingsCsv)).replace(/^\uFEFF/, '');
    expect(endings).toBe(`${schema.entities.ending.fields.map((f) => f.label).join(',')}\r\nD1,共同繁荣,D,N3\r\n`);
    const nodes = decoder.decode(fileOf(pkg, RELEASE_FILES.nodesCsv)).replace(/^\uFEFF/, '');
    const header = nodes.slice(0, nodes.indexOf('\r\n')).split(',');
    for (const f of schema.entities.node.fields) if (f.excel) expect(header).toContain(f.excel);
    expect(header).toContain('团队备注');
    expect(nodes).toContain('"含逗号, ""引号""\n和换行"');
    const tomb = decoder.decode(fileOf(pkg, RELEASE_FILES.tombstonesCsv));
    expect(tomb).toContain('N9,被并掉的节点,合并,N3');
  });

  it('互斥线照常进包：relation 取值有四种，CSV 里两端名字照常派生，但不计入“通向”', () => {
    expect(graph.fields.edge.find((f: any) => f.key === 'relation').values).toEqual(expect.arrayContaining(['前提', '促进', '抑制', '互斥']));
    expect(graph.content.edges.find((e: any) => e.id === 'E3')).toMatchObject({ from: 'N2', relation: '互斥', to: 'N4', purpose: '分岔' });
    const edges = decoder.decode(fileOf(pkg, RELEASE_FILES.edgesCsv));
    expect(edges).toContain('E3,N2,互斥,N4,');
    expect(edges).toContain('机器人进入千家万户,不在任何终局里的节点');
    const nodes = decoder.decode(fileOf(pkg, RELEASE_FILES.nodesCsv));
    const n2 = nodes.split('\r\n').find((l) => l.startsWith('N2,'))!;
    expect(n2).toContain('前提 N3 全民基本收入立法通过');
    expect(n2).not.toContain('N4');
    expect(graph.notes.some((x: string) => x.includes('互斥'))).toBe(true);
  });

  it('数据里还有词表别名没统一时拒绝发布，提示先跑 fmt', () => {
    const ds = fixtureDataset();
    ds.tombstones.push({ kind: '连线', id: 'E8', action: '删' });
    expect(() => buildRelease({ ...fixtureInput(), dataset: ds })).toThrow(/别名没统一[\s\S]*“删”[\s\S]*pnpm cli fmt/);
  });

  it('编号重复时拒绝发布', () => {
    const ds = fixtureDataset();
    ds.nodes.push({ ...ds.nodes[0]! });
    expect(() => buildRelease({ ...fixtureInput(), dataset: ds })).toThrow(/编号重复/);
    const ds2 = fixtureDataset();
    ds2.edges.push({ ...ds2.edges[0]! });
    expect(() => buildRelease({ ...fixtureInput(), dataset: ds2 })).toThrow(ReleaseError);
  });
});

// ---------------------------------------------------------------- 提交在仓库里的样例包

function listFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(relative(dir, p).split(sep).join('/'));
    }
  };
  if (existsSync(dir)) walk(dir);
  return out.sort();
}

describe('integrations/upstream/fixtures/sample', () => {
  const pkg = buildRelease(fixtureInput());

  it('与现组的样例包逐字节相同（不同时用 UPDATE_FIXTURES=1 pnpm test 重新生成）', () => {
    if (process.env.UPDATE_FIXTURES === '1') {
      rmSync(FIXTURE_DIR, { recursive: true, force: true });
      for (const f of pkg.files) {
        const p = join(FIXTURE_DIR, ...f.path.split('/'));
        mkdirSync(dirname(p), { recursive: true });
        writeFileSync(p, f.bytes);
      }
    }
    expect(listFiles(FIXTURE_DIR)).toEqual(pkg.files.map((f) => f.path).sort());
    for (const f of pkg.files) {
      const committed = readFileSync(join(FIXTURE_DIR, ...f.path.split('/')));
      expect(committed.equals(Buffer.from(f.bytes)), `${f.path} 与现组的不同，运行 UPDATE_FIXTURES=1 pnpm test 重新生成`).toBe(true);
    }
  });
});
