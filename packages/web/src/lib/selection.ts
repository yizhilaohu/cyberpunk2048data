/**
 * 专业方向的选择（不依赖 React）：三棵树的结构、父项的勾选状态、选择的链接编码。
 *
 * 选择只记叶子：方向编号和技能编号。父项（产业主线、学科、议题大类）的状态由叶子推出来：
 * 全选、部分选、没选。存本机和写进链接时，整组都选了就只写父项编号，读回来时展开成它现在的全部叶子，
 * 链接更短，分类表以后给这一组加了新方向也会跟着带上。
 */
import type { Taxonomy } from './bundle.ts';

export interface Selection {
  /** 已选的方向编号，排好序、不重复。 */
  directions: string[];
  /** 已选的技能编号，排好序、不重复。 */
  skills: string[];
}

export const EMPTY_SELECTION: Selection = Object.freeze({ directions: [], skills: [] }) as Selection;

export type LeafKind = 'direction' | 'skill';

export interface TreeLeaf {
  id: string;
  title: string;
  titleEn: string;
}

export interface TreeGroup {
  id: string;
  title: string;
  titleEn: string;
  leaves: TreeLeaf[];
}

export interface Tree {
  /** 线的编号（industry、discipline、society……）。 */
  id: string;
  title: string;
  level1: string;
  level2: string;
  kind: LeafKind;
  groups: TreeGroup[];
}

/**
 * 由分类表建树。有 sectors 的线是「大类 → 方向」；没有 sectors 的那条线（学科线）是「学科 → 技能」。
 * 先后：第一条方向线（产业线），学科线，其余方向线（社会议题线），与任务书一致。
 * 方向的 sector 在 sectors 里找不到时，归到所在线的「其它」组，不丢。
 */
export function buildTrees(t: Taxonomy): Tree[] {
  const dirTrees: Tree[] = [];
  let skillTree: Tree | undefined;
  const lineIds = new Set(t.lines.map((l) => l.id));
  const lines = [...t.lines];
  for (const d of t.directions) {
    if (d.line && !lineIds.has(d.line)) {
      lineIds.add(d.line);
      lines.push({ id: d.line, title: d.line, level1: '大类', level2: '方向' });
    }
  }
  for (const line of lines) {
    const sectors = t.sectors.filter((s) => s.line === line.id);
    const dirs = t.directions.filter((d) => d.line === line.id);
    if (sectors.length === 0 && dirs.length === 0) {
      if (!skillTree && t.disciplines.length) skillTree = skillTreeOf(t, line.id, line.title, line.level1, line.level2);
      continue;
    }
    const groups: TreeGroup[] = sectors.map((s) => ({
      id: s.id,
      title: s.title,
      titleEn: s.titleEn,
      leaves: dirs.filter((d) => d.sector === s.id).map((d) => ({ id: d.id, title: d.title, titleEn: d.titleEn })),
    }));
    const sectorIds = new Set(sectors.map((s) => s.id));
    const orphans = dirs.filter((d) => !sectorIds.has(d.sector));
    if (orphans.length) groups.push({ id: `${line.id}:other`, title: '其它', titleEn: '', leaves: orphans.map((d) => ({ id: d.id, title: d.title, titleEn: d.titleEn })) });
    dirTrees.push({ id: line.id, title: line.title, level1: line.level1, level2: line.level2, kind: 'direction', groups: groups.filter((g) => g.leaves.length > 0) });
  }
  if (!skillTree && t.disciplines.length) skillTree = skillTreeOf(t, 'discipline', '学科线', '一级学科', '二级技能');
  const out = dirTrees.slice(0, 1);
  if (skillTree) out.push(skillTree);
  out.push(...dirTrees.slice(1));
  return out;
}

function skillTreeOf(t: Taxonomy, id: string, title: string, level1: string, level2: string): Tree {
  const groups: TreeGroup[] = t.disciplines.map((d) => ({
    id: d.id,
    title: d.title,
    titleEn: '',
    leaves: t.skills.filter((k) => k.discipline === d.id).map((k) => ({ id: k.id, title: k.title, titleEn: '' })),
  }));
  const known = new Set(t.disciplines.map((d) => d.id));
  const orphans = t.skills.filter((k) => !known.has(k.discipline));
  if (orphans.length) groups.push({ id: `${id}:other`, title: '其它', titleEn: '', leaves: orphans.map((k) => ({ id: k.id, title: k.title, titleEn: '' })) });
  return { id, title, level1, level2, kind: 'skill', groups: groups.filter((g) => g.leaves.length > 0) };
}

function norm(list: Iterable<string>): string[] {
  return [...new Set(list)].sort();
}

export function makeSelection(directions: Iterable<string>, skills: Iterable<string>): Selection {
  return { directions: norm(directions), skills: norm(skills) };
}

export function selectionSize(sel: Selection): number {
  return sel.directions.length + sel.skills.length;
}

function listOf(sel: Selection, kind: LeafKind): string[] {
  return kind === 'direction' ? sel.directions : sel.skills;
}

function withList(sel: Selection, kind: LeafKind, list: Iterable<string>): Selection {
  return kind === 'direction' ? makeSelection(list, sel.skills) : makeSelection(sel.directions, list);
}

export type CheckState = 'none' | 'some' | 'all';

export function groupState(sel: Selection, kind: LeafKind, group: TreeGroup): CheckState {
  const set = new Set(listOf(sel, kind));
  let hit = 0;
  for (const l of group.leaves) if (set.has(l.id)) hit++;
  if (hit === 0) return 'none';
  return hit === group.leaves.length ? 'all' : 'some';
}

export function isLeafSelected(sel: Selection, kind: LeafKind, id: string): boolean {
  return listOf(sel, kind).includes(id);
}

export function toggleLeaf(sel: Selection, kind: LeafKind, id: string): Selection {
  const set = new Set(listOf(sel, kind));
  if (set.has(id)) set.delete(id);
  else set.add(id);
  return withList(sel, kind, set);
}

/** 勾父项：全选时变成全不选，否则（没选或部分选）把下面全部选上。 */
export function toggleGroup(sel: Selection, kind: LeafKind, group: TreeGroup): Selection {
  const set = new Set(listOf(sel, kind));
  const all = groupState(sel, kind, group) === 'all';
  for (const l of group.leaves) {
    if (all) set.delete(l.id);
    else set.add(l.id);
  }
  return withList(sel, kind, set);
}

/** 把整棵树（或整组）里已选的去掉。 */
export function clearTree(sel: Selection, tree: Tree): Selection {
  const ids = new Set(tree.groups.flatMap((g) => g.leaves.map((l) => l.id)));
  return withList(
    sel,
    tree.kind,
    listOf(sel, tree.kind).filter((x) => !ids.has(x)),
  );
}

// ---- 链接编码 ----

/** 编号里只会有字母、数字和少数符号；链接里用逗号分隔，参数名 d（方向）和 k（技能）。 */
function encodeIds(ids: readonly string[]): string {
  return ids.map((x) => encodeURIComponent(x)).join(',');
}

function compress(sel: Selection, trees: readonly Tree[], kind: LeafKind): string[] {
  const chosen = new Set(listOf(sel, kind));
  const out: string[] = [];
  const covered = new Set<string>();
  for (const tree of trees) {
    if (tree.kind !== kind) continue;
    for (const g of tree.groups) {
      if (g.id.includes(':')) continue; // 「其它」组没有正式编号，不压缩
      if (g.leaves.length > 0 && g.leaves.every((l) => chosen.has(l.id))) {
        out.push(g.id);
        for (const l of g.leaves) covered.add(l.id);
      }
    }
  }
  for (const id of listOf(sel, kind)) if (!covered.has(id)) out.push(id);
  return out;
}

/** 选择 → 查询串（不带问号），例如 `d=SECTORR,M09&k=DISC07,K17`。空选择返回空串。 */
export function encodeSelection(sel: Selection, trees: readonly Tree[]): string {
  const d = compress(sel, trees, 'direction');
  const k = compress(sel, trees, 'skill');
  const parts: string[] = [];
  if (d.length) parts.push(`d=${encodeIds(d)}`);
  if (k.length) parts.push(`k=${encodeIds(k)}`);
  return parts.join('&');
}

/** 链接里有没有选择参数。 */
export function hasSelectionParams(params: URLSearchParams): boolean {
  return params.has('d') || params.has('k');
}

/**
 * 查询参数 → 选择。父项编号展开成它现在的全部叶子；分类表里认不出的编号忽略。
 * 参数里 d、k 写错了位置（把技能写进 d）也照认，只要编号认得出。
 */
export function decodeSelection(params: URLSearchParams, trees: readonly Tree[]): Selection {
  const groupLeaves = new Map<string, { kind: LeafKind; ids: string[] }>();
  const leafKind = new Map<string, LeafKind>();
  for (const tree of trees) {
    for (const g of tree.groups) {
      groupLeaves.set(g.id, { kind: tree.kind, ids: g.leaves.map((l) => l.id) });
      for (const l of g.leaves) leafKind.set(l.id, tree.kind);
    }
  }
  const dirs: string[] = [];
  const skills: string[] = [];
  const raw = [...params.getAll('d'), ...params.getAll('k')].flatMap((v) => v.split(','));
  for (const piece of raw) {
    let id: string;
    try {
      id = decodeURIComponent(piece).trim();
    } catch {
      continue;
    }
    if (!id) continue;
    const g = groupLeaves.get(id);
    if (g) {
      (g.kind === 'direction' ? dirs : skills).push(...g.ids);
      continue;
    }
    const k = leafKind.get(id);
    if (k === 'direction') dirs.push(id);
    else if (k === 'skill') skills.push(id);
  }
  return makeSelection(dirs, skills);
}

// ---- 搜索树 ----

export function leafMatches(leaf: TreeLeaf, q: string): boolean {
  if (!q) return true;
  return leaf.title.toLowerCase().includes(q) || leaf.titleEn.toLowerCase().includes(q) || leaf.id.toLowerCase().includes(q);
}

/** 按搜索词过滤一棵树：组名命中就保留整组，否则只留命中的叶子；没有命中的组去掉。 */
export function filterTree(tree: Tree, query: string): Tree {
  const q = query.trim().toLowerCase();
  if (!q) return tree;
  const groups: TreeGroup[] = [];
  for (const g of tree.groups) {
    const groupHit = g.title.toLowerCase().includes(q) || g.titleEn.toLowerCase().includes(q) || g.id.toLowerCase().includes(q);
    if (groupHit) groups.push(g);
    else {
      const leaves = g.leaves.filter((l) => leafMatches(l, q));
      if (leaves.length) groups.push({ ...g, leaves });
    }
  }
  return { ...tree, groups };
}
