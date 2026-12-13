/**
 * 发布包：给上游 cyberpunk2048 和其它使用者的、带版本号的图谱快照。
 *
 * 包里的文件：
 *   scenario-graph.json   格式名和版本、发布信息、所依据的上游、条数、内容校验值、字段说明、内容本身
 *   csv/nodes.csv 等      节点、连线、终局、墓碑记录各一张，中文表头，UTF-8 带 BOM，Excel 直接打开不乱码
 *   manifest.json         每个文件的 SHA-256 和字节数
 *
 * 输出是确定的：同样的数据、同样的发布信息，所有文件逐字节相同。核心库不取当前时间，
 * 提交和提交日期由调用方（命令行读 git）传进来。这里不碰磁盘，浏览器里也能跑。
 */
import { describeAliasUse, findAliases } from '../aliases.ts';
import { exportWorkbook } from '../excel/export.ts';
import { GraphIndex } from '../graph.ts';
import { compareIds, sortById } from '../ids.ts';
import { getExtra, getId, getList, isEmptyValue, type Cell, type Dataset, type Rec } from '../model.ts';
import { EXTRA_KEY, LIST_TYPES, type EntityDef, type FieldDef, type Schema } from '../schema.ts';
import { canonicalJson, compareCodePoints, ordered, plain, prettyJson, records, type Ordered } from './json.ts';
import { sha256Hex } from './sha256.ts';

export const RELEASE_FORMAT = 'cyberpunk2048data/scenario-graph';
export const RELEASE_FORMAT_VERSION = 1;
export const MANIFEST_FORMAT = 'cyberpunk2048data/release-manifest';
export const PROJECT_NAME = 'cyberpunk2048data';

export const RELEASE_FILES = {
  graph: 'scenario-graph.json',
  manifest: 'manifest.json',
  nodesCsv: 'csv/nodes.csv',
  edgesCsv: 'csv/edges.csv',
  endingsCsv: 'csv/endings.csv',
  tombstonesCsv: 'csv/tombstones.csv',
} as const;

export interface ReleaseLicense {
  /** SPDX 标识，例如 CC-BY-NC-4.0。 */
  spdx: string;
  /** 许可证的网址。 */
  url: string;
  /** 版权声明，例如 Copyright (c) 2026 cyberpunk2048 team。 */
  copyright: string;
}

export interface ReleaseInfo {
  /** 版本号，例如 v0.1.0、组会版-2026-12。也是输出目录名，所以不许有空白和斜杠。 */
  version: string;
  /** 本仓库的提交（完整的十六进制编号）。 */
  commit: string;
  /** 提交日期（git 的 ISO 8601 写法，例如 2026-12-12T14:38:01+01:00）。 */
  commitDate: string;
  /** 本仓库的网址；还没发布到 GitHub 时为空。 */
  repository?: string | undefined;
  /** 本仓库的许可证和版权（默认值由发布命令给出）。 */
  license: ReleaseLicense;
}

export interface ReleaseInput {
  dataset: Dataset;
  schema: Schema;
  /** data/taxonomy/taxonomy.json 的内容。 */
  taxonomy: unknown;
  /** sources/timeline/SOURCE.json 的内容。 */
  timelineSource: unknown;
  info: ReleaseInfo;
}

export interface ReleaseFile {
  path: string;
  bytes: Uint8Array;
  sha256: string;
}

export interface ReleaseCounts {
  nodes: number;
  edges: number;
  endings: number;
  terminal_nodes: number;
  tombstones: number;
  taxonomy_extension: { sectors: number; directions: number; disciplines: number; skills: number; legacy_codes: number };
}

export interface ReleasePackage {
  /** 按路径排序；manifest.json 在最后。 */
  files: ReleaseFile[];
  contentSha256: string;
  counts: ReleaseCounts;
  /** scenario-graph.json 解析后的样子。 */
  graph: Record<string, unknown>;
}

export class ReleaseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReleaseError';
  }
}

const VERSION_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N}._+-]{0,63}$/u;

export function validateReleaseInfo(info: ReleaseInfo): void {
  if (!VERSION_PATTERN.test(info.version)) {
    throw new ReleaseError(`版本号“${info.version}”不合规矩：以字母或数字开头，只用字母、数字和 . _ + -，最长 64 个字符（它也是目录名）`);
  }
  if (!/^[0-9a-f]{7,64}$/.test(info.commit)) throw new ReleaseError(`提交编号“${info.commit}”应为小写十六进制`);
  if (!/^\d{4}-\d{2}-\d{2}/.test(info.commitDate)) throw new ReleaseError(`提交日期“${info.commitDate}”应为 ISO 8601 写法`);
  const l = info.license;
  if (!/^[A-Za-z0-9][A-Za-z0-9.+-]*$/.test(l.spdx)) throw new ReleaseError(`许可证的 SPDX 标识“${l.spdx}”不合规矩`);
  if (!/^https?:\/\/\S+$/.test(l.url)) throw new ReleaseError(`许可证网址“${l.url}”应以 http:// 或 https:// 开头`);
  if (l.copyright.trim() === '') throw new ReleaseError('版权声明不能为空');
}

const LICENSE_NOTE = '本发布包（情景图谱数据和分类表）按 license 里的许可证发布，版权见 license.copyright。其中来自上游的材料另有署名，见 attribution；转用时两处署名都要保留。';

/** attribution 里每一项都说明它覆盖哪些内容。 */
const TIMELINE_COVERS = '分类表里来自上游年表的部分：产业主线、技术方向、学科、技能的编号和名称';

const TYPE_NOTES: [string, string][] = [
  ['id', '编号，字符串。节点 N 加数字，连线 E 加数字，终局一个大写字母加数字'],
  ['text', '文字，字符串，原样保留'],
  ['integer', '整数，JSON 数字'],
  ['enum', '枚举，字符串，取值见该字段的 values'],
  ['node_ref', '节点编号'],
  ['node_list', '节点编号的数组'],
  ['direction', '方向编号：技术方向（上游）、社会议题（见 content.taxonomy_extension），或待重新归类的旧编号 Z01–Z12（见 legacy_map）'],
  ['direction_list', '方向编号的数组'],
  ['skill_list', '技能编号的数组：上游的二级技能，或平台扩展的技能（见 content.taxonomy_extension）'],
  ['threshold_ref', '门槛节点的编号，或方向编号（方向阶梯）'],
  ['ending_list', '终局编号的数组'],
  ['source_ref', '文献编号'],
  ['graph_ref', '节点、连线或终局的编号'],
];

const NOTES = [
  '记录里空的字段不写出来（节点的 endings 除外）；字段的先后见 fields。',
  '记录里的 extra 是团队 Excel 里平台不认识的栏，原样保留，键是栏名。',
  '每个节点都带 endings：本节点所在的终局（由 content.endings 各终局的 nodes 算出），不在任何终局里时是空数组；终点节点就是 endings 不为空的节点。',
  '墓碑记录（已删或已合并）是日志，按发生先后排列，编号可能重复，也可能后来又被现存记录用上；按编号解析时先找现存记录。',
  '派生栏（节点的“通向”、连线两端的名字）不在 scenario-graph.json 里，由连线算出；CSV 里有，便于在 Excel 里看。',
  '连线的 relation 有四种：前提、促进、抑制、互斥。互斥表示两个节点不能在 2055 年前都达成，没有方向，from 是编号小的一端；沿线走的时候（例如找一个节点能走到哪些终局）不要把互斥线当路。',
  'content_sha256 是对 content 按规范写法（键按码位排序、无空白、UTF-8）算的 SHA-256，等同于 Python 的 json.dumps(content, ensure_ascii=False, sort_keys=True, separators=(",", ":"))。',
];

function obj(x: unknown): Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x) ? (x as Record<string, unknown>) : {};
}

function arr(x: unknown): Record<string, unknown>[] {
  return Array.isArray(x) ? x.filter((v) => typeof v === 'object' && v !== null).map((v) => v as Record<string, unknown>) : [];
}

function str(x: unknown): string | null {
  return typeof x === 'string' && x !== '' ? x : null;
}

function copy(v: unknown): unknown {
  return Array.isArray(v) ? [...v] : v;
}

function checkUnique(label: string, list: readonly Rec[]): void {
  const seen = new Set<string>();
  const dups = new Set<string>();
  for (const r of list) {
    const id = getId(r);
    if (seen.has(id)) dups.add(id);
    seen.add(id);
  }
  if (dups.size > 0) throw new ReleaseError(`${label}编号重复，不能发布：${[...dups].sort(compareIds).join('、')}`);
}

/** 一条记录按字段表的先后写出；投影栏用 projected 给的值；不认识的键排在后面；extra 最后。 */
function packRecord(entity: EntityDef, rec: Rec, projected: Record<string, unknown> = {}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const known = new Set<string>([EXTRA_KEY]);
  for (const f of entity.fields) {
    known.add(f.key);
    if (f.storage === 'derived') continue;
    const v = f.storage === 'projected' ? projected[f.key] : rec[f.key];
    // 投影栏（节点的 endings）总是写出，空的写空数组，上游不必判断有没有这个键。
    if (f.storage === 'projected' ? v !== undefined : !isEmptyValue(v)) out[f.key] = copy(v);
  }
  for (const k of Object.keys(rec).filter((x) => !known.has(x) && !isEmptyValue(rec[x])).sort()) out[k] = copy(rec[k]);
  const extra = getExtra(rec);
  if (extra && Object.keys(extra).length > 0) out[EXTRA_KEY] = { ...extra };
  return out;
}

function fieldNote(entity: EntityDef, f: FieldDef, schema: Schema): Record<string, unknown> {
  const out: Record<string, unknown> = { key: f.key, label: f.label, type: f.type };
  if (LIST_TYPES.has(f.type)) out.list = true;
  if (f.required) out.required = true;
  if (f.excel !== undefined) out.excel = f.excel;
  if (f.vocab !== undefined) out.values = [...schema.vocab[f.vocab]!.values];
  if (f.maxItems !== undefined) out.max_items = f.maxItems;
  if (entity.name === 'node' && f.storage === 'projected') {
    out.description = '本节点所在的终局编号，由 content.endings 里各终局的 nodes 算出';
  } else if (f.description !== undefined) out.description = f.description;
  return out;
}

function fieldsSection(schema: Schema): Ordered {
  const E = schema.entities;
  return ordered(
    (['node', 'edge', 'ending', 'tombstone'] as const).map((k) => [
      k,
      records(E[k].fields.filter((f) => f.storage !== 'derived').map((f) => fieldNote(E[k], f, schema))),
    ]),
  );
}

/** 分类表里平台扩展的部分：source 不是 upstream 的主线、方向、学科、技能，加上旧编号的对应。 */
function taxonomyExtension(taxonomy: unknown): { section: Ordered; counts: ReleaseCounts['taxonomy_extension'] } {
  const t = obj(taxonomy);
  const ext = (k: string) => arr(t[k]).filter((x) => x.source !== undefined && x.source !== 'upstream');
  const sectors = ext('sectors');
  const directions = ext('directions');
  const disciplines = ext('disciplines');
  const skills = ext('skills');
  const usedLines = new Set([...sectors, ...directions].map((x) => String(x.line ?? '')));
  const lines = arr(t.lines).filter((l) => usedLines.has(String(l.id)));
  const legacy = arr(t.legacy_map);
  return {
    section: ordered([
      ['lines', records(lines)],
      ['sectors', records(sectors)],
      ['directions', records(directions)],
      ['disciplines', records(disciplines)],
      ['skills', records(skills)],
      ['legacy_map', records(legacy)],
      ['legacy_map_note', str(t.legacy_map_note) ?? undefined],
    ]),
    counts: { sectors: sectors.length, directions: directions.length, disciplines: disciplines.length, skills: skills.length, legacy_codes: legacy.length },
  };
}

/** 网址最后一段，例如 https://github.com/ShuKK777/cyberpunk2048 → cyberpunk2048。 */
function lastSegment(url: string): string {
  const parts = url.replace(/[?#].*$/, '').replace(/\.git$/, '').split('/').filter((p) => p !== '');
  return parts.at(-1) ?? url;
}

/**
 * 上游材料的署名，全部取自 sources/timeline/SOURCE.json，不写死。
 * SOURCE.json 是空的（没有用到上游材料）时没有署名；用到了却缺仓库、版权或许可证，就不能发布。
 */
function attribution(timelineSource: unknown): Record<string, unknown>[] {
  const src = obj(timelineSource);
  if (Object.keys(src).length === 0) return [];
  const repository = str(src.repository);
  const copyright = str(src.copyright);
  const licence = str(src.licence) ?? str(src.license);
  const missing = [repository ? '' : 'repository', copyright ? '' : 'copyright', licence ? '' : 'licence'].filter((x) => x !== '');
  if (missing.length > 0) throw new ReleaseError(`sources/timeline/SOURCE.json 缺少 ${missing.join('、')}，上游材料的署名写不全，不能发布`);
  // 记录数组里的元素按插入先后写出（见 json.ts 的 compactJson），所以这里用普通对象；值为 undefined 的键不写。
  return [
    {
      source: lastSegment(repository!),
      repository,
      commit: str(src.commit) ?? undefined,
      file: str(src.file) ?? undefined,
      copyright,
      license: licence,
      changes: str(src.changes) ?? undefined,
      covers: TIMELINE_COVERS,
    },
  ];
}

function basedOn(taxonomy: unknown, timelineSource: unknown): Ordered {
  const src = obj(timelineSource);
  const prov = obj(obj(taxonomy).provenance);
  return ordered([
    ['repository', str(src.repository) ?? str(obj(prov.upstream).repository)],
    ['commit', str(src.commit) ?? str(obj(prov.timeline).commit)],
    ['timeline_as_of', str(src.as_of) ?? str(obj(prov.timeline).as_of)],
    ['timeline', ordered(Object.entries(src))],
    ['taxonomy', ordered(Object.entries(obj(prov.upstream)))],
  ]);
}

// ---------------------------------------------------------------- CSV

const BOM = '﻿';

function csvCell(c: Cell | undefined): string {
  if (c === null || c === undefined) return '';
  return /[",\r\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c;
}

/** RFC 4180：逗号分隔、CRLF 换行、需要时加双引号；开头加 BOM，Excel 才认得出 UTF-8。 */
export function toCsv(rows: readonly (readonly Cell[])[]): string {
  const width = Math.max(0, ...rows.map((r) => r.length));
  return BOM + rows.map((r) => Array.from({ length: width }, (_, i) => csvCell(r[i])).join(',') + '\r\n').join('');
}

// ---------------------------------------------------------------- 组包

const encoder = new TextEncoder();

function file(path: string, text: string): ReleaseFile {
  const bytes = encoder.encode(text);
  return { path, bytes, sha256: sha256Hex(bytes) };
}

export function buildRelease(input: ReleaseInput): ReleasePackage {
  const { dataset: ds, schema, info } = input;
  validateReleaseInfo(info);
  const E = schema.entities;
  checkUnique('节点', ds.nodes);
  checkUnique('连线', ds.edges);
  checkUnique('终局', ds.endings);
  const aliases = findAliases(ds, schema);
  if (aliases.length > 0) {
    throw new ReleaseError(`数据里还有词表别名没统一，不能发布：${aliases.map((u) => describeAliasUse(u, schema)).join('；')}。先运行 pnpm cli fmt`);
  }
  const index = new GraphIndex(ds);

  const nodes = sortById(ds.nodes).map((n) => packRecord(E.node, n, { endings: index.endingsOf(getId(n)).map(getId) }));
  const edges = sortById(ds.edges).map((e) => packRecord(E.edge, e));
  const endings = sortById(ds.endings).map((d) => packRecord(E.ending, { ...d, nodes: [...new Set(getList(d, 'nodes'))].sort(compareIds) }));
  const tombstones = ds.tombstones.map((t) => packRecord(E.tombstone, t));
  const ext = taxonomyExtension(input.taxonomy);

  const content = ordered([
    ['nodes', records(nodes)],
    ['edges', records(edges)],
    ['endings', records(endings)],
    ['tombstones', records(tombstones)],
    ['taxonomy_extension', ext.section],
  ]);
  const contentSha256 = sha256Hex(canonicalJson(plain(content), 'content'));
  const terminal = new Set(endings.flatMap((d) => (d.nodes as string[]) ?? []).filter((n) => index.nodeById.has(n)));
  const counts: ReleaseCounts = {
    nodes: nodes.length,
    edges: edges.length,
    endings: endings.length,
    terminal_nodes: terminal.size,
    tombstones: tombstones.length,
    taxonomy_extension: ext.counts,
  };

  const graph = ordered([
    ['format', RELEASE_FORMAT],
    ['format_version', RELEASE_FORMAT_VERSION],
    [
      'release',
      ordered([
        ['project', PROJECT_NAME],
        ['repository', info.repository ?? null],
        ['version', info.version],
        ['commit', info.commit],
        ['commit_date', info.commitDate],
      ]),
    ],
    [
      'license',
      ordered([
        ['spdx', info.license.spdx],
        ['url', info.license.url],
        ['copyright', info.license.copyright],
        ['note', LICENSE_NOTE],
      ]),
    ],
    ['attribution', records(attribution(input.timelineSource))],
    ['based_on', basedOn(input.taxonomy, input.timelineSource)],
    [
      'counts',
      ordered([
        ['nodes', counts.nodes],
        ['edges', counts.edges],
        ['endings', counts.endings],
        ['terminal_nodes', counts.terminal_nodes],
        ['tombstones', counts.tombstones],
        ['taxonomy_extension', ordered(Object.entries(counts.taxonomy_extension))],
      ]),
    ],
    ['content_sha256', contentSha256],
    ['notes', records(NOTES)],
    ['types', ordered(TYPE_NOTES)],
    ['fields', fieldsSection(schema)],
    ['content', content],
  ]);

  // CSV：节点、连线、墓碑记录与导出的 Excel 同栏（含现算的派生栏）；终局单独一张。
  const wb = exportWorkbook(ds, schema);
  const sheet = (name: string | undefined) => wb.sheets.find((s) => s.name === name)?.rows ?? [];
  const endingFields = E.ending.fields;
  const endingRows: Cell[][] = [endingFields.map((f) => f.label)];
  for (const d of endings) endingRows.push(endingFields.map((f) => (Array.isArray(d[f.key]) ? (d[f.key] as string[]).join('、') : ((d[f.key] as string | undefined) ?? null))));

  const files: ReleaseFile[] = [
    file(RELEASE_FILES.graph, prettyJson(graph)),
    file(RELEASE_FILES.nodesCsv, toCsv(sheet(E.node.sheet))),
    file(RELEASE_FILES.edgesCsv, toCsv(sheet(E.edge.sheet))),
    file(RELEASE_FILES.endingsCsv, toCsv(endingRows)),
    file(RELEASE_FILES.tombstonesCsv, toCsv(sheet(E.tombstone.sheet))),
  ].sort((a, b) => compareCodePoints(a.path, b.path));

  const manifest = ordered([
    ['format', MANIFEST_FORMAT],
    ['format_version', RELEASE_FORMAT_VERSION],
    ['project', PROJECT_NAME],
    ['version', info.version],
    ['commit', info.commit],
    ['content_sha256', contentSha256],
    ['files', records(files.map((f) => ({ path: f.path, bytes: f.bytes.length, sha256: f.sha256 })))],
  ]);
  files.push(file(RELEASE_FILES.manifest, prettyJson(manifest)));

  return { files, contentSha256, counts, graph: plain(graph) as Record<string, unknown> };
}
