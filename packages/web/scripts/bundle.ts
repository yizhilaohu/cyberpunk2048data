/**
 * 把数据集编成网站用的静态 JSON（格式见 src/lib/bundle.ts）。纯函数：不碰磁盘，冒烟测试直接调用它。
 * 读数据用 graph-core；分类表、关联表按 JSON 原样读，认不出的字段忽略，缺的字段给空值，不写死任何个数或名称。
 */
import { createHash } from 'node:crypto';
import {
  getId,
  getInt,
  getList,
  getStr,
  isPersistent,
  loadSchema,
  readDataset,
  type FileMap,
  type Rec,
  type Schema,
} from '@cyberpunk2048data/graph-core';
import {
  BUNDLE_FORMAT,
  FP_LEN,
  type HistoryBundle,
  type TombstoneRec,
  type Affinity,
  type AffinitySkill,
  type DataVersion,
  type DetailShard,
  type DetailValue,
  type Derived,
  type EdgeColumns,
  type EndingRec,
  type FieldLabel,
  type IndexBundle,
  type NodeColumns,
  type Perspective,
  type SearchBundle,
  type LicenseInfo,
  type Taxonomy,
  type VocabInfo,
} from '../src/lib/bundle.ts';
import {
  attachRoles,
  backgroundConditions,
  deriveOrbits,
  deriveTimelines,
  edgeFlags,
  isBlankValue,
  isDraftCriteria,
  nodeFlags,
  resistNodes,
} from '../src/lib/derive.ts';
import { deriveLadders } from '../src/lib/ladder.ts';
import { shardOf } from '../src/lib/shard.ts';
import { isMissingBasis, parsePerspective } from '../src/lib/text.ts';

export const DEFAULT_SHARDS = 64;
export const HUB_COUNT = 100;

export interface BundleInput {
  /** 相对 data/ 的路径 → 文本，只需要 graph/ 下的文件。 */
  files: FileMap;
  fieldsDoc: unknown;
  vocabDoc: unknown;
  taxonomyDoc: unknown;
  /** 方向×技能关联表；没有这个文件时传 undefined。 */
  affinityDoc: unknown;
  version: DataVersion;
  /** 仓库根目录 LICENSE 的原文；没有这个文件时不传。 */
  licenseText?: string;
  shards?: number;
}

export interface BundleOutput {
  index: IndexBundle;
  search: SearchBundle;
  details: DetailShard[];
  /** 评论用的指纹和墓碑（hash 由调用方填）。 */
  history: HistoryBundle;
  warnings: string[];
}

/** 不算「内容」的栏：编号、变更记录、来源这类记账用的。 */
const NOT_CONTENT = new Set(['id', 'change_log', 'origin', 'direction_original', 'source']);

/** 一条记录自己内容的短指纹：按栏名排序后取散列，空栏不算（以后加了新栏、旧记录没填，指纹不变）。 */
export function contentFp(rec: Rec, keys?: readonly string[]): string {
  const ks = (keys ?? Object.keys(rec)).filter((k) => !NOT_CONTENT.has(k)).sort();
  const parts: [string, unknown][] = [];
  for (const k of ks) {
    const v = rec[k];
    if (v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0)) continue;
    parts.push([k, v]);
  }
  return createHash('sha1').update(JSON.stringify(parts)).digest('hex').slice(0, FP_LEN);
}

const TOMB_KIND: Record<string, TombstoneRec['kind']> = { 节点: 'node', 连线: 'edge', 终局: 'ending' };

/** 墓碑：同一个编号取最后一条；编号现在又在数据里的不收。 */
function tombstonesOf(rows: readonly Rec[], alive: { node: Set<string>; edge: Set<string>; ending: Set<string> }): TombstoneRec[] {
  const last = new Map<string, TombstoneRec>();
  for (const r of rows) {
    const kind = TOMB_KIND[getStr(r, 'kind') ?? ''];
    const id = getId(r);
    const action = getStr(r, 'action');
    if (!kind || !id || (action !== '删除' && action !== '合并')) continue;
    const to = getStr(r, 'merged_into') ?? '';
    last.set(`${kind}:${id}`, { kind, id, action, ...(action === '合并' && to ? { to } : {}), name: getStr(r, 'content') ?? '', why: getStr(r, 'change_log') ?? '' });
  }
  return [...last.values()].filter((t) => !alive[t.kind].has(t.id));
}

type Obj = Record<string, unknown>;

function obj(x: unknown): Obj {
  return typeof x === 'object' && x !== null && !Array.isArray(x) ? (x as Obj) : {};
}

function objs(x: unknown): Obj[] {
  return Array.isArray(x) ? x.filter((v): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)) : [];
}

function s(x: unknown): string {
  return typeof x === 'string' ? x : typeof x === 'number' ? String(x) : '';
}

function strs(x: unknown): string[] {
  return Array.isArray(x) ? x.map(s).filter((v) => v !== '') : [];
}

export function versionFrom(commit: string | undefined, date: string | undefined): DataVersion {
  const c = (commit ?? '').trim();
  const d = (date ?? '').trim();
  if (c === '' && d === '') return { commit: '', date: '', label: '本地' };
  return { commit: c, date: d, label: c && d ? `${c}（${d}）` : c || d };
}

/** 从 LICENSE 原文里取 SPDX 编号、版权行和第一个网址；没有 SPDX 编号就当作认不出。 */
export function readLicense(text: string | undefined): LicenseInfo | undefined {
  if (!text) return undefined;
  const spdx = /SPDX-License-Identifier:\s*([A-Za-z0-9.+-]+)/.exec(text)?.[1];
  if (!spdx) return undefined;
  const holder = /Copyright\s*(?:\(c\)|©)?\s*(.+)/i.exec(text)?.[1]?.trim() ?? '';
  const url = /https?:\/\/\S+/.exec(text)?.[0]?.replace(/[.,;)]+$/, '') ?? '';
  // CC-BY-NC-4.0 → CC BY-NC 4.0；别的编号原样显示。
  const cc = /^CC-([A-Z-]+)-(\d+(?:\.\d+)?)$/.exec(spdx);
  const name = cc ? `CC ${cc[1]} ${cc[2]}` : spdx;
  return { spdx, name, holder, url };
}

export function readTaxonomy(doc: unknown): Taxonomy {
  const t = obj(doc);
  // 出处按仓库合并：同一个仓库的文件、授权、版权声明各列一次。
  const byRepo = new Map<string, { files: Set<string>; licences: Set<string>; copyrights: Set<string> }>();
  for (const v of Object.values(obj(t.provenance))) {
    const p = obj(v);
    const repo = s(p.repository);
    if (!repo) continue;
    let e = byRepo.get(repo);
    if (!e) byRepo.set(repo, (e = { files: new Set(), licences: new Set(), copyrights: new Set() }));
    if (s(p.file)) e.files.add(s(p.file));
    if (s(p.licence)) e.licences.add(s(p.licence));
    if (s(p.copyright)) e.copyrights.add(s(p.copyright));
  }
  const credits = [...byRepo.entries()].map(([repo, e]) =>
    [`${repo}${e.files.size ? `（${[...e.files].join('、')}）` : ''}`, e.licences.size ? `授权 ${[...e.licences].join('、')}` : '', ...e.copyrights]
      .filter(Boolean)
      .join('，'),
  );
  return {
    lines: objs(t.lines).map((l) => ({ id: s(l.id), title: s(l.title), level1: s(l.level1), level2: s(l.level2) })),
    sectors: objs(t.sectors).map((x) => ({ id: s(x.id), title: s(x.title), titleEn: s(x.title_en), line: s(x.line) })),
    directions: objs(t.directions).map((x) => ({
      id: s(x.id),
      title: s(x.title),
      titleEn: s(x.title_en),
      sector: s(x.sector),
      line: s(x.line),
      scope: s(x.scope),
    })),
    disciplines: objs(t.disciplines).map((x) => ({ id: s(x.id), title: s(x.title) })),
    skills: objs(t.skills).map((x) => ({ id: s(x.id), title: s(x.title), discipline: s(x.discipline), scope: s(x.scope) })),
    legacy: objs(t.legacy_map).map((x) => ({ id: s(x.legacy), to: strs(x.to), rule: s(x.rule) })),
    credits,
  };
}

/**
 * 关联表：每个方向的技能，统计出来的在前（保持文件里的先后），分类表规定的补充技能在后（统计里已有的不重复）。
 * 关联表缺某个方向时，用分类表里该方向的 skills / skills_extra 兜底。
 */
export function readAffinity(doc: unknown, taxonomyDoc: unknown): Affinity {
  const out: Affinity = {};
  for (const d of objs(obj(doc).directions)) {
    const id = s(d.direction);
    if (!id) continue;
    const curatedBasis = s(d.basis) !== '' && s(d.basis) !== 'timeline';
    const skills: AffinitySkill[] = [];
    const seen = new Set<string>();
    for (const k of objs(d.skills)) {
      const skill = s(k.skill);
      if (!skill || seen.has(skill)) continue;
      seen.add(skill);
      const count = typeof k.count === 'number' ? k.count : null;
      skills.push({ skill, count, weight: typeof k.weight === 'number' ? k.weight : null, curated: curatedBasis || count === null });
    }
    for (const k of objs(d.skills_extra)) {
      const skill = s(k.skill);
      if (!skill || seen.has(skill)) {
        // 已在统计里的补充技能：标成分类表规定，不论次数都算。
        const hit = skills.find((x) => x.skill === skill);
        if (hit) hit.curated = true;
        continue;
      }
      seen.add(skill);
      skills.push({ skill, count: null, weight: null, curated: true });
    }
    out[id] = { events: typeof d.events === 'number' ? d.events : null, skills };
  }
  for (const d of objs(obj(taxonomyDoc).directions)) {
    const id = s(d.id);
    if (!id || out[id]) continue;
    const list = [...strs(d.skills), ...strs(d.skills_extra)];
    if (list.length === 0) continue;
    out[id] = { events: null, skills: [...new Set(list)].map((skill) => ({ skill, count: null, weight: null, curated: true })) };
  }
  return out;
}

function orbitTaxonomy(t: Taxonomy) {
  return {
    sectorOfDirection: new Map(t.directions.map((d) => [d.id, d.sector])),
    legacyTarget: new Map(t.legacy.filter((l) => l.to.length).map((l) => [l.id, l.to[0]!])),
    sectors: t.sectors.map((x) => ({ id: x.id, title: x.title })),
    disciplineOfSkill: new Map(t.skills.map((k) => [k.id, k.discipline])),
    disciplines: t.disciplines,
  };
}

function fieldLabels(schema: Schema, entity: 'node' | 'edge'): FieldLabel[] {
  return schema.entities[entity].fields.map((f) => ({ key: f.key, label: f.label, type: f.type }));
}

function vocabInfo(schema: Schema): Record<string, VocabInfo> {
  const out: Record<string, VocabInfo> = {};
  for (const [k, v] of Object.entries(schema.vocab)) out[k] = { label: v.label, values: [...v.values], notes: { ...v.notes } };
  return out;
}

function detailOf(rec: Rec, keys: readonly string[]): Record<string, DetailValue> {
  const out: Record<string, DetailValue> = {};
  for (const k of keys) {
    const v = rec[k];
    // 只有竖线的值（例如「|」）当作空值。
    if (typeof v === 'string' && !isBlankValue(v)) out[k] = v;
    else if (typeof v === 'number') out[k] = v;
    else if (Array.isArray(v)) {
      const list = v.map(s).filter((x) => x !== '');
      if (list.length) out[k] = list;
    }
  }
  const extra = obj(rec.extra);
  for (const [k, v] of Object.entries(extra)) {
    const t = s(v);
    if (!isBlankValue(t)) out[`extra.${k}`] = t;
  }
  return out;
}

export function buildBundle(input: BundleInput): BundleOutput {
  const warnings: string[] = [];
  const shards = input.shards ?? DEFAULT_SHARDS;
  const schema = loadSchema(input.fieldsDoc, input.vocabDoc);
  const ds = readDataset(input.files, schema);
  const taxonomy = readTaxonomy(input.taxonomyDoc);
  const affinity = readAffinity(input.affinityDoc, input.taxonomyDoc);

  // 节点：编号重复时只收第一条（与 graph-core 的 GraphIndex 一致），并报出来。
  const nodeRecs: Rec[] = [];
  const indexOf = new Map<string, number>();
  for (const n of ds.nodes) {
    const id = getId(n);
    if (id === '') {
      warnings.push('有一个节点没有编号，已跳过');
      continue;
    }
    if (indexOf.has(id)) {
      warnings.push(`节点编号重复：${id}，网站只用第一条`);
      continue;
    }
    indexOf.set(id, nodeRecs.length);
    nodeRecs.push(n);
  }

  const nodes: NodeColumns = {
    id: [],
    name: [],
    year: [],
    yearMin: [],
    yearMax: [],
    type: [],
    status: [],
    category: [],
    group: [],
    direction: [],
    secondary: [],
    skills: [],
    threshold: [],
    step: [],
    perspective: [],
  };
  const criteria: string[] = [];
  const perspectiveTitles = new Map<number, Map<string, number>>();
  for (const n of nodeRecs) {
    nodes.id.push(getId(n));
    nodes.name.push(getStr(n, 'name') ?? '');
    nodes.year.push(getInt(n, 'year') ?? null);
    nodes.yearMin.push(getInt(n, 'year_min') ?? null);
    nodes.yearMax.push(getInt(n, 'year_max') ?? null);
    nodes.type.push(getStr(n, 'node_type') ?? '');
    nodes.status.push(getStr(n, 'status') ?? '');
    nodes.category.push(getStr(n, 'category') ?? '');
    nodes.group.push(getStr(n, 'group') ?? '');
    nodes.direction.push(getStr(n, 'direction') ?? '');
    nodes.secondary.push(getList(n, 'directions_secondary'));
    nodes.skills.push(getList(n, 'skills'));
    nodes.threshold.push(getStr(n, 'threshold') ?? null);
    nodes.step.push(getInt(n, 'step') ?? null);
    const p = parsePerspective(getStr(n, 'perspective'));
    nodes.perspective.push(p?.num ?? 0);
    if (p) {
      let titles = perspectiveTitles.get(p.num);
      if (!titles) perspectiveTitles.set(p.num, (titles = new Map()));
      titles.set(p.title, (titles.get(p.title) ?? 0) + 1);
    }
    const crit = getStr(n, 'criteria') ?? '';
    criteria.push(isBlankValue(crit) ? '' : crit);
  }

  // 连线：两端都在节点表里才能画；端点找不到的报出来。编号重复只收第一条。
  const edges: EdgeColumns = { id: [], from: [], to: [], relation: [] };
  const edgeRecs: Rec[] = [];
  const purposes: string[] = [];
  const seenEdge = new Set<string>();
  for (const e of ds.edges) {
    const id = getId(e);
    if (seenEdge.has(id)) {
      warnings.push(`连线编号重复：${id}，网站只用第一条`);
      continue;
    }
    seenEdge.add(id);
    const from = indexOf.get(getStr(e, 'from') ?? '');
    const to = indexOf.get(getStr(e, 'to') ?? '');
    if (from === undefined || to === undefined) {
      warnings.push(`连线 ${id} 的端点不在节点表里，已跳过`);
      continue;
    }
    edges.id.push(id);
    edges.from.push(from);
    edges.to.push(to);
    edges.relation.push(getStr(e, 'relation') ?? '');
    purposes.push(getStr(e, 'purpose') ?? '');
    edgeRecs.push(e);
  }

  const endings: EndingRec[] = ds.endings.map((d) => {
    const ids = getList(d, 'nodes');
    const idx: number[] = [];
    for (const nid of ids) {
      const i = indexOf.get(nid);
      if (i === undefined) warnings.push(`终局 ${getId(d)} 的终点节点 ${nid} 不在节点表里`);
      else idx.push(i);
    }
    const id = getId(d);
    return { id, name: getStr(d, 'name') ?? id, family: getStr(d, 'family') ?? (/^[A-Za-z]+/.exec(id)?.[0] ?? ''), nodes: idx };
  });

  // 阶梯只收挂在门槛节点下的；「所属门槛」写方向编号的是方向时间线，另算。
  const ladders = deriveLadders(nodes).filter((l) => l.threshold >= 0);
  const timelines = deriveTimelines(nodes);
  const background = backgroundConditions(endings, nodes.status);
  const derived: Derived = {
    nodeFlags: nodeFlags(
      nodeRecs.length,
      criteria.map(isDraftCriteria),
      resistNodes(nodeRecs.length, edges),
      background,
    ),
    attachRole: attachRoles(nodes, edges),
    edgeFlags: edgeFlags({ ...edges, year: nodes.year, type: nodes.type, purpose: purposes, persistent: nodeRecs.map(isPersistent) }),
    timelines,
    background,
    orbits: deriveOrbits(nodes, timelines, orbitTaxonomy(taxonomy)),
  };

  // 统计。
  const directionCounts: Record<string, { primary: number; secondary: number }> = {};
  const bump = (id: string, k: 'primary' | 'secondary') => {
    const c = (directionCounts[id] ??= { primary: 0, secondary: 0 });
    c[k]++;
  };
  const skillCounts: Record<string, number> = {};
  const yearCounts: Record<string, number> = {};
  const missingBasis: number[] = [];
  nodeRecs.forEach((n, i) => {
    if (nodes.direction[i]) bump(nodes.direction[i]!, 'primary');
    for (const d of new Set(nodes.secondary[i])) if (d !== nodes.direction[i]) bump(d, 'secondary');
    for (const k of new Set(nodes.skills[i])) skillCounts[k] = (skillCounts[k] ?? 0) + 1;
    const y = nodes.year[i];
    if (y !== null && y !== undefined) yearCounts[String(y)] = (yearCounts[String(y)] ?? 0) + 1;
    if (isMissingBasis(getStr(n, 'status_basis'))) missingBasis.push(i);
  });
  const degree = new Array<number>(nodeRecs.length).fill(0);
  for (let k = 0; k < edges.id.length; k++) {
    degree[edges.from[k]!]!++;
    degree[edges.to[k]!]!++;
  }
  const hubs = degree
    .map((d, i) => [d, i] as const)
    .filter(([d]) => d > 0)
    .sort((a, b) => b[0] - a[0] || a[1] - b[1])
    .slice(0, HUB_COUNT)
    .map(([, i]) => i);
  const perspectives: Perspective[] = [...perspectiveTitles.entries()]
    .map(([num, titles]) => {
      // 同一个编号有几种写法时，取用得最多的（同样多取最长的）。
      const title = [...titles.entries()].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)[0]![0];
      const count = [...titles.values()].reduce((a, b) => a + b, 0);
      return { num, title, count };
    })
    .sort((a, b) => a.num - b.num);

  // 详情分片：节点的全部存盘字段，加碰到它的连线的文字字段。
  const nodeKeys = schema.entities.node.storedFields.map((f) => f.key);
  const edgeTextKeys = schema.entities.edge.storedFields
    .map((f) => f.key)
    .filter((k) => !['id', 'from', 'to', 'relation', 'group'].includes(k));
  const details: DetailShard[] = Array.from({ length: shards }, () => ({ nodes: {}, edges: {} }));
  nodeRecs.forEach((n, i) => {
    details[shardOf(nodes.id[i]!, shards)]!.nodes[nodes.id[i]!] = detailOf(n, nodeKeys);
  });
  edgeRecs.forEach((e, k) => {
    const text = detailOf(e, edgeTextKeys);
    const a = shardOf(nodes.id[edges.from[k]!]!, shards);
    const b = shardOf(nodes.id[edges.to[k]!]!, shards);
    details[a]!.edges[edges.id[k]!] = text;
    if (b !== a) details[b]!.edges[edges.id[k]!] = text;
  });

  const index: IndexBundle = {
    format: BUNDLE_FORMAT,
    version: input.version,
    ...(readLicense(input.licenseText) ? { license: readLicense(input.licenseText)! } : {}),
    hash: '',
    shards,
    fields: { node: fieldLabels(schema, 'node'), edge: fieldLabels(schema, 'edge') },
    vocab: vocabInfo(schema),
    taxonomy,
    affinity,
    nodes,
    edges,
    endings,
    ladders,
    derived,
    stats: { directionCounts, skillCounts, yearCounts, degree, hubs, missingBasis, perspectives },
  };
  const history: HistoryBundle = {
    hash: '',
    fp: {
      node: nodeRecs.map((n) => contentFp(n, nodeKeys)).join(''),
      edge: edgeRecs.map((e) => contentFp(e, schema.entities.edge.storedFields.map((f) => f.key).filter((k) => k !== 'group'))).join(''),
      ending: ds.endings.map((d) => contentFp(d)).join(''),
    },
    tombstones: tombstonesOf(ds.tombstones, { node: new Set(nodes.id), edge: new Set(edges.id), ending: new Set(endings.map((d) => d.id)) }),
  };
  return { index, search: { hash: '', criteria }, details, history, warnings };
}
