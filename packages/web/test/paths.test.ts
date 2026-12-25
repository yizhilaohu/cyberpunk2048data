import { describe, expect, it } from 'vitest';
import { buildModel } from '../src/lib/model.ts';
import { alternativePaths, hindrances, reachableEndings, shortestPath, summarizePath, targetsOf } from '../src/lib/paths.ts';
import { deckForEnding, deckForSelection, queueOrder, resumeAt } from '../src/lib/queue.ts';
import { fixtureBundle, PATH_GRAPH } from './fixtures.ts';

const { index } = fixtureBundle(PATH_GRAPH);
const m = buildModel(index);
const at = (id: string) => m.indexOf.get(id)!;
const ids = (list: number[]) => list.map((i) => index.nodes.id[i]);
const eid = (list: number[]) => list.map((k) => index.edges.id[k]);

describe('路径追踪', () => {
  it('背景条件按数据算出来；默认不当终点，终局只有背景条件一个终点时仍用它', () => {
    expect(index.derived.background.map((b) => index.nodes.id[b.node])).toEqual(['N8']);
    expect(ids(targetsOf(m, 0))).toEqual(['N6']);
    expect(ids(targetsOf(m, 2))).toEqual(['N8']);
    expect(ids(targetsOf(m, 0, { includeBackground: true }))).toEqual(['N8', 'N6']);
  });

  it('能到的终局按最少步数排；默认不经背景条件走到 E1、E2', () => {
    const r = reachableEndings(m, at('N1'));
    expect(r.map((x) => [index.endings[x.ending]!.id, x.steps])).toEqual([
      ['E3', 1],
      ['E1', 2],
    ]);
    const all = reachableEndings(m, at('N1'), { includeBackground: true });
    expect(all.map((x) => [index.endings[x.ending]!.id, x.steps])).toEqual([
      ['E1', 1],
      ['E2', 1],
      ['E3', 1],
    ]);
  });

  it('最短路：同样短时取编号小的下一个节点，同一对节点之间先取前提线', () => {
    const p = shortestPath(m, at('N1'), 0)!;
    expect(ids(p.nodes)).toEqual(['N1', 'N2', 'N6']);
    expect(eid(p.edges)).toEqual(['E3', 'E4']);
    // 打开开关：背景条件也当终点，一步就到。
    expect(ids(shortestPath(m, at('N1'), 0, { includeBackground: true })!.nodes)).toEqual(['N1', 'N8']);
  });

  it('另一条路：不经过已给出的路上的中间门槛，最多三条；没有中间门槛时避开全部中间节点', () => {
    const main = shortestPath(m, at('N1'), 0)!;
    const alts = alternativePaths(m, at('N1'), 0, main);
    expect(alts.map((p) => ids(p.nodes))).toEqual([
      ['N1', 'N3', 'N6'],
      ['N1', 'N4', 'N5', 'N6'],
    ]);
    expect(alternativePaths(m, at('N1'), 0, main, {}, 1)).toHaveLength(1);
  });

  it('一步直达时，另一条路避开那个终点', () => {
    const main = shortestPath(m, at('N1'), 0, { includeBackground: true })!;
    const alts = alternativePaths(m, at('N1'), 0, main, { includeBackground: true });
    expect(ids(alts[0]!.nodes)).toEqual(['N1', 'N2', 'N6']);
  });

  it('路上的年份颠倒和跨方向', () => {
    const p = shortestPath(m, at('N1'), 0, { avoid: new Set([at('N2')]) })!;
    expect(ids(p.nodes)).toEqual(['N1', 'N3', 'N6']);
    expect(summarizePath(m, p)).toEqual({ steps: 2, inverted: [1], maintenance: [], directionChanges: 2, directions: ['D1', 'D2', 'D4'] });
  });

  it('终点是持续型节点时，起点更晚的那一步是维持线，不算年份颠倒', () => {
    const nodes = PATH_GRAPH.nodes.map((n) => (n.id === 'N6' ? { ...n, note: '持续型（须保持到 2055 年底）' } : n));
    const pm = buildModel(fixtureBundle({ ...PATH_GRAPH, nodes }).index);
    const p = shortestPath(pm, pm.indexOf.get('N1')!, 0, { avoid: new Set([pm.indexOf.get('N2')!]) })!;
    expect(summarizePath(pm, p)).toMatchObject({ inverted: [], maintenance: [1] });
  });

  it('走不到：没有能到的终局，最短路为 null', () => {
    expect(reachableEndings(m, at('N10'))).toEqual([]);
    expect(shortestPath(m, at('N10'), 0)).toBeNull();
    expect(reachableEndings(m, at('N7'))).toEqual([{ ending: 1, steps: 0, terminal: at('N7') }]);
  });

  it('阻力节点：列出它阻碍的节点，以及那些节点通向的终局', () => {
    expect(index.derived.nodeFlags[at('N9')]! & 2).toBeTruthy();
    const h = hindrances(m, at('N9'));
    expect(h.map((x) => [index.nodes.id[x.target], x.endings.map((d) => [index.endings[d.ending]!.id, d.steps])])).toEqual([['N2', [['E1', 1]]]]);
    expect(hindrances(m, at('N1'))).toEqual([]);
  });
});

describe('卡片队列', () => {
  it('先门槛、再其它，各自按年份、编号；重复的只留一次', () => {
    expect(ids(queueOrder(m, [at('N5'), at('N3'), at('N4'), at('N1'), at('N3')]))).toEqual(['N1', 'N3', 'N4', 'N5']);
  });

  it('按终局：终点节点（不含背景条件）加往回两步内的节点', () => {
    // 门槛按年份：N1 2026、N2 2030、N6 2045、N3 2050；其它按年份：N4 2032、N5 2033。背景条件 N8 不在里面。
    expect(ids(deckForEnding(m, 0))).toEqual(['N1', 'N2', 'N6', 'N3', 'N4', 'N5']);
  });

  it('按专业方向：只要「我的方向」里开着的档位（由调用方给判断）', () => {
    const tiers: Record<string, number> = { N1: 1, N4: 2, N5: 3 };
    const keepOf = (on: number[]) => (i: number) => on.includes(tiers[index.nodes.id[i]!] ?? 0);
    expect(ids(deckForSelection(m, keepOf([1])))).toEqual(['N1']);
    expect(ids(deckForSelection(m, keepOf([1, 2])))).toEqual(['N1', 'N4']);
    expect(ids(deckForSelection(m, keepOf([1, 2, 3])))).toEqual(['N1', 'N4', 'N5']);
  });

  it('接着上次看：先按记下的编号找；找不到而且张数变了就从头', () => {
    const deck = [at('N1'), at('N2'), at('N6')];
    expect(resumeAt(deck, index.nodes.id, { size: 3, at: 2, id: 'N2' })).toBe(1);
    expect(resumeAt(deck, index.nodes.id, { size: 3, at: 2, id: 'N99' })).toBe(2);
    expect(resumeAt(deck, index.nodes.id, { size: 5, at: 4, id: 'N99' })).toBe(0);
    expect(resumeAt(deck, index.nodes.id, null)).toBe(0);
  });
});
