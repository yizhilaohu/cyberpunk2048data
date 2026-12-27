/**
 * 冒烟测试：用仓库里的真实数据走一遍打包和相关度。
 * 数字只用「不少于」、不变量，或按定义从数据现算的值（不写死节点数、连线数、某类线的条数），数据增长后仍然成立。
 */
import { isPersistent, loadSchema, readDataset } from '@cyberpunk2048data/graph-core';
import { describe, expect, it } from 'vitest';
import { buildBundle, versionFrom } from '../scripts/bundle.ts';
import { readInputs } from '../scripts/repo.ts';
import { EDGE_FLAG, NODE_FLAG, PRESENT_STATUSES } from '../src/lib/derive.ts';
import { traceBack } from '../src/lib/graph.ts';
import { hindrances, reachableEndings, shortestPath, summarizePath } from '../src/lib/paths.ts';
import { buildModel } from '../src/lib/model.ts';
import { computeRelevance, linkedDirections } from '../src/lib/relevance.ts';
import { buildSearchIndex, search } from '../src/lib/search.ts';
import { FORWARD_RELATIONS, MUTEX_RELATION, THRESHOLD_TYPE } from '../src/lib/vocab.ts';
import { buildTrees, decodeSelection, encodeSelection, makeSelection } from '../src/lib/selection.ts';
import { repoRoot } from './fixtures.ts';

const inputs = readInputs(repoRoot);
const out = buildBundle({
  ...inputs,
  version: versionFrom(undefined, undefined),
});
/** 持续型节点的编号（注意栏以「持续型」开头），按定义从数据现算。 */
const persistentIds = new Set(readDataset(inputs.files, loadSchema(inputs.fieldsDoc, inputs.vocabDoc)).nodes.filter(isPersistent).map((n) => String(n.id)));
const { index } = out;
const m = buildModel(index);
const trees = buildTrees(index.taxonomy);
const g = { direction: index.nodes.direction, secondary: index.nodes.secondary, skills: index.nodes.skills, edgeFrom: index.edges.from, edgeTo: index.edges.to };

function findGroup(title: string) {
  for (const t of trees) for (const gr of t.groups) if (gr.title === title) return { tree: t, group: gr };
  throw new Error(`分类表里找不到「${title}」`);
}

function findSkill(title: string): string {
  const s = index.taxonomy.skills.find((k) => k.title === title);
  if (!s) throw new Error(`分类表里找不到技能「${title}」`);
  return s.id;
}

describe('真实数据', () => {
  it('打包：节点、连线、终局、阶梯都在，没有丢连线', () => {
    expect(index.nodes.id.length).toBeGreaterThan(4000);
    expect(index.edges.id.length).toBeGreaterThan(9000);
    expect(index.endings.length).toBeGreaterThanOrEqual(55);
    expect(index.ladders.length).toBeGreaterThan(300);
    expect(out.warnings.filter((w) => w.includes('端点不在节点表里'))).toEqual([]);
    expect(out.details.reduce((a, d) => a + Object.keys(d.nodes).length, 0)).toBe(index.nodes.id.length);
    // 首屏索引不含长文本：任何一个节点的达成标准都不在 index 里。
    expect(JSON.stringify(index.nodes)).not.toContain(out.search.criteria[0]!.slice(0, 30));
  });

  it('具身智能的例子：勾产业主线「机器人与具身系统」得到不少于 9 个方向、不少于 184 个直接相关节点', () => {
    const { tree, group } = findGroup('机器人与具身系统');
    expect(tree.kind).toBe('direction');
    expect(group.leaves.length).toBeGreaterThanOrEqual(9);
    const sel = makeSelection(
      group.leaves.map((l) => l.id),
      [],
    );
    const r = computeRelevance(g, index.affinity, { directions: new Set(sel.directions), skills: new Set() });
    expect(r.counts.direct).toBeGreaterThanOrEqual(184);
    expect(r.counts.linked).toBe(0);
    expect(r.counts.adjacent).toBeGreaterThan(0);
  });

  it('再勾学科「机械与控制工程」和两个技能，关联相关带出世界模型、强化学习、视觉、多模态、数字孪生这一类方向', () => {
    const robots = findGroup('机器人与具身系统').group;
    const mech = findGroup('机械与控制工程');
    expect(mech.tree.kind).toBe('skill');
    const skills = [...mech.group.leaves.map((l) => l.id), findSkill('强化学习与决策规划'), findSkill('视觉与多模态学习')];
    const sel = makeSelection(
      robots.leaves.map((l) => l.id),
      skills,
    );
    const r = computeRelevance(g, index.affinity, { directions: new Set(sel.directions), skills: new Set(sel.skills) });
    const titles = r.brought.map((b) => m.directionById.get(b.direction)?.title);
    for (const t of ['工业设计制造与数字孪生', '世界模型与可交互环境', '视频与多模态基础模型', '决策与强化学习模型', '视觉理解与图像生成']) {
      expect(titles).toContain(t);
    }
    // 节点补上技能后，一部分节点会从关联相关升为直接相关，所以这里只要求有关联相关。
    expect(r.counts.linked).toBeGreaterThan(0);
    expect(r.counts.direct).toBeGreaterThanOrEqual(184);
    // 带出的方向都不是所选的方向。
    expect(r.brought.every((b) => !sel.directions.includes(b.direction))).toBe(true);
    // 链接来回一次不变。
    expect(decodeSelection(new URLSearchParams(encodeSelection(sel, trees)), trees)).toEqual(sel);
    expect(linkedDirections(index.affinity, new Set(sel.skills)).size).toBeGreaterThanOrEqual(r.brought.length);
  });

  it('按终局：「D3 大失业」往回两步内的门槛在几十个以内', () => {
    const di = index.endings.findIndex((d) => d.name === '大失业');
    expect(di).toBeGreaterThanOrEqual(0);
    const dist = traceBack(m, index.endings[di]!.nodes);
    const within2 = [...dist.values()].filter((d) => d <= 2).length;
    expect(within2).toBeGreaterThan(index.endings[di]!.nodes.length);
    // 只是门槛骨架上的一小块，不是整张图。
    expect(within2).toBeLessThan(index.nodes.type.filter((t) => t === THRESHOLD_TYPE).length / 4);
  });

  it('搜索：编号和名字都能搜到，全量一次远低于 100 毫秒', () => {
    const idx = buildSearchIndex(index.nodes.id, index.nodes.name, out.search.criteria);
    const name = index.nodes.name[100]!;
    expect(search(idx, index.nodes.id[100]!)[0]!.node).toBe(100);
    expect(search(idx, name).some((h) => h.node === 100)).toBe(true);
    const t0 = performance.now();
    search(idx, '机器人');
    search(idx, 'AI 就业');
    expect(performance.now() - t0).toBeLessThan(100);
  });

  it('旧编号的节点能查到方向信息，不会崩', () => {
    for (const d of new Set(index.nodes.direction)) {
      if (!m.directionById.has(d)) {
        // 分类表里没有的编号要么是旧编号，要么照原样显示。
        expect(typeof d).toBe('string');
      }
    }
    expect(index.stats.perspectives.length).toBeGreaterThan(0);
    expect(index.stats.hubs.length).toBeGreaterThan(0);
  });

  describe('读图的派生信息（和按定义从数据现算的值对照，数据增长后仍成立）', () => {
    const d = index.derived;
    const nodes = index.nodes;
    const edges = index.edges;
    const count = (list: number[], bit: number) => list.filter((x) => x & bit).length;
    const ids = new Set(nodes.id);
    const isMutex = (k: number) => edges.relation[k] === MUTEX_RELATION;

    it('方向时间线的键是方向编号、门槛阶梯的键是节点编号，两者不重叠；时间线按年份排，上面的节点不在阶梯里', () => {
      const keys = new Set(nodes.threshold.filter((t): t is string => !!t && !ids.has(t)));
      expect(d.timelines.length).toBe(keys.size);
      expect(d.timelines.length).toBeGreaterThan(0);
      expect(index.ladders.length).toBeGreaterThan(0);
      expect(index.ladders.every((l) => ids.has(l.key))).toBe(true);
      const tlKeys = new Set(d.timelines.map((t) => t.key));
      expect(index.ladders.some((l) => tlKeys.has(l.key))).toBe(false);
      for (const t of d.timelines) {
        expect(ids.has(t.key)).toBe(false);
        const ys = t.nodes.map((i) => nodes.year[i] ?? 9999);
        expect(ys.every((y, k) => k === 0 || ys[k - 1]! <= y)).toBe(true);
        for (const i of t.nodes) expect(m.ladderPos[i]).toBeNull();
      }
    });

    it('背景条件就是「被两个及以上终局共用、现状已达成或已起步」的终点节点', () => {
      const shared = new Map<number, number>();
      for (const e of index.endings) for (const i of new Set(e.nodes)) shared.set(i, (shared.get(i) ?? 0) + 1);
      const expected = [...shared.entries()].filter(([i, c]) => c >= 2 && PRESENT_STATUSES.has(nodes.status[i]!)).map(([i]) => i);
      expect(d.background.map((b) => b.node).sort((a, b) => a - b)).toEqual(expected.sort((a, b) => a - b));
      expect(d.background.every((b) => b.endings.length >= 2)).toBe(true);
    });

    it('年份颠倒的线、维持线、阻力节点、门槛之间的骨架线：和按定义现算的一致（互斥线都不算）', () => {
      let inverted = 0;
      let maintenance = 0;
      let skeleton = 0;
      const outAll = new Array<number>(m.n).fill(0);
      const outInh = new Array<number>(m.n).fill(0);
      for (let k = 0; k < edges.id.length; k++) {
        if (isMutex(k)) continue;
        const a = edges.from[k]!;
        const b = edges.to[k]!;
        const ya = nodes.year[a];
        const yb = nodes.year[b];
        if (ya != null && yb != null && yb < ya) {
          const rel = edges.relation[k];
          if ((rel === '促进' || rel === '抑制') && persistentIds.has(nodes.id[b]!)) maintenance++;
          else inverted++;
        }
        if (nodes.type[a] === THRESHOLD_TYPE && nodes.type[b] === THRESHOLD_TYPE) skeleton++;
        outAll[a]!++;
        if (edges.relation[k] === '抑制') outInh[a]!++;
      }
      const resist = outAll.filter((c, i) => c > 0 && c === outInh[i]).length;
      expect(count(d.edgeFlags, EDGE_FLAG.inverted)).toBe(inverted);
      expect(count(d.edgeFlags, EDGE_FLAG.maintenance)).toBe(maintenance);
      expect(count(d.edgeFlags, EDGE_FLAG.skeleton)).toBe(skeleton);
      expect(count(d.nodeFlags, NODE_FLAG.resist)).toBe(resist);
      // 时间顺序修正以后颠倒的线是 0（体检把它当错误），但维持线还在：两样合起来不为 0，说明这个对照不是空的。
      expect(inverted + maintenance).toBeGreaterThan(0);
      expect(resist).toBeGreaterThan(0);
      // 「按主干显示」的旧线是骨架线的一部分。
      const trunk = count(d.edgeFlags, EDGE_FLAG.trunkLike);
      expect(trunk).toBeGreaterThan(0);
      expect(d.edgeFlags.every((f) => !(f & EDGE_FLAG.trunkLike) || f & EDGE_FLAG.skeleton)).toBe(true);
    });

    it('全景图：每个节点恰好在一行里，三种分带都把每一行放进一个带', () => {
      const seen = new Array<number>(m.n).fill(0);
      for (const r of d.orbits.rows) for (const i of r.nodes) seen[i]!++;
      expect(seen.every((c) => c === 1)).toBe(true);
      expect(d.orbits.rows.length).toBe(index.ladders.length + d.timelines.length + d.orbits.rows.filter((r) => r.kind === 'th' && !index.ladders.some((l) => l.threshold === r.anchor)).length);
      for (const b of d.orbits.banding) expect(b.of).toHaveLength(d.orbits.rows.length);
    });

    // 抽样：每隔若干个节点取一个，覆盖整张图又不太慢。
    const sample = Array.from({ length: Math.ceil(m.n / 61) }, (_, k) => k * 61).filter((i) => i < m.n);

    it('路径：默认不经过背景条件；打开开关后不会更长；步数和年份倒退按路上的线现算', () => {
      const bg = new Set(d.background.map((b) => b.node));
      let checked = 0;
      for (const i of sample) {
        for (const r of reachableEndings(m, i).slice(0, 2)) {
          const p = shortestPath(m, i, r.ending)!;
          expect(p.edges.length).toBe(r.steps);
          expect(p.nodes.slice(1).some((x) => bg.has(x))).toBe(false);
          const pb = shortestPath(m, i, r.ending, { includeBackground: true });
          if (pb) expect(pb.edges.length).toBeLessThanOrEqual(p.edges.length);
          const s = summarizePath(m, p);
          expect(s.steps).toBe(p.edges.length);
          // 连向持续型节点的维持线不算年份倒退
          const inv = p.edges.filter((k) => {
            const ya = nodes.year[edges.from[k]!];
            const yb = nodes.year[edges.to[k]!];
            const rel = edges.relation[k];
            const maintenance = (rel === '促进' || rel === '抑制') && persistentIds.has(nodes.id[edges.to[k]!]!);
            return ya != null && yb != null && yb < ya && !maintenance;
          });
          expect(s.inverted).toHaveLength(inv.length);
          checked++;
        }
      }
      expect(checked).toBeGreaterThan(0);
    });

    it('走不到终局：没有前提或促进去路、自己也不是终点的节点；阻碍：阻力节点的抑制去路', () => {
      const targets = new Set(index.endings.flatMap((e) => e.nodes));
      const deadEnds = sample.filter((i) => !targets.has(i) && !(m.outEdges[i] ?? []).some((k) => FORWARD_RELATIONS.has(edges.relation[k]!)));
      expect(deadEnds.length).toBeGreaterThan(0);
      for (const i of deadEnds) expect(reachableEndings(m, i, { includeBackground: true })).toEqual([]);
      const resist = d.nodeFlags.map((f, i) => (f & NODE_FLAG.resist ? i : -1)).filter((i) => i >= 0).slice(0, 40);
      for (const i of resist) {
        const inh = new Set((m.outEdges[i] ?? []).filter((k) => edges.relation[k] === '抑制').map((k) => edges.to[k]!));
        expect(new Set(hindrances(m, i).map((h) => h.target))).toEqual(inh);
      }
    });
  });
});
