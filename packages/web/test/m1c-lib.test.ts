// @vitest-environment happy-dom
/**
 * 第三部分的纯函数：为什么相关、按方向分组和分段、五年一段、关联小图挑哪几条、互斥线怎么处理、浏览全图的看法、概览的分布。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { edgeFlags, resistNodes } from '../src/lib/derive.ts';
import { DEFAULT_VIEW, lastView, NAV, rememberView, viewOfPath } from '../src/lib/explore.ts';
import { linkGroups, traceBack } from '../src/lib/graph.ts';
import { fiveYearSegments, groupByDirection, parseYearRange, sectionGroups } from '../src/lib/mine.ts';
import { MINI_PER_SIDE, miniGraph, pickSide } from '../src/lib/mini.ts';
import { buildModel, type GraphModel } from '../src/lib/model.ts';
import { reachableEndings, shortestPath } from '../src/lib/paths.ts';
import { computeRelevance, type RelevanceGraph } from '../src/lib/relevance.ts';
import { relationKey, relationText } from '../src/lib/vocab.ts';
import { whyRelevant, whyText, type WhyGraph } from '../src/lib/why.ts';
import { distribution } from '../src/pages/OverviewPage.tsx';
import { EDGES, fixtureBundle, NODES, PATH_GRAPH, type N } from './fixtures.ts';

function setup(over: Parameters<typeof fixtureBundle>[0] = {}) {
  const { index } = fixtureBundle(over);
  const m = buildModel(index);
  const at = (id: string) => m.indexOf.get(id)!;
  const ids = (list: readonly number[]) => list.map((i) => index.nodes.id[i]);
  const g: RelevanceGraph & WhyGraph = {
    direction: index.nodes.direction,
    secondary: index.nodes.secondary,
    skills: index.nodes.skills,
    edgeFrom: index.edges.from,
    edgeTo: index.edges.to,
    edgeRel: index.edges.relation,
    inEdges: m.inEdges,
    outEdges: m.outEdges,
  };
  return { index, m, at, ids, g };
}

const sel = (directions: string[], skills: string[] = []) => ({ directions: new Set(directions), skills: new Set(skills) });

function names(m: GraphModel) {
  return {
    direction: (id: string) => m.directionById.get(id)?.title ?? id,
    skill: (id: string) => m.skillById.get(id)?.title ?? id,
    node: (i: number) => m.bundle.nodes.name[i]!,
  };
}

/** 小图加两条线：N6 和 N12 互斥（不分方向），N12 → N4 一条认不出的关系。 */
const MUTEX_EDGES: N[] = [
  ...EDGES,
  { id: 'E90', from: 'N6', relation: '互斥', to: 'N12', reason: '语音普及和孤立节点不能同时成立', group: '1 经济与分配' },
  { id: 'E91', from: 'N12', relation: '奇怪的关系', to: 'N4', reason: '数据里新出现的关系', group: '1 经济与分配' },
];

describe('为什么相关', () => {
  it('直接：列出命中的主方向、副方向、技能', () => {
    const { m, at, g, index } = setup();
    const s = sel(['D4'], ['K3']);
    const r = computeRelevance(g, index.affinity, s);
    // N5 的副方向是 D4；N6 的主方向是 D4、技能 K3。
    const w5 = whyRelevant(g, index.affinity, s, r.tier, at('N5'));
    expect(w5).toEqual({ tier: 1, hits: [{ kind: 'secondary', id: 'D4' }] });
    expect(whyText(w5, names(m))).toBe('直接：它的副方向「语音」是你选的。');
    const w6 = whyRelevant(g, index.affinity, s, r.tier, at('N6'));
    expect(whyText(w6, names(m))).toBe('直接：它的主方向「语音」是你选的；它的技能「劳动经济」是你选的。');
  });

  it('关联：写出主方向和所选技能在历史年表里一起出现的次数，并说明可能不准', () => {
    const { m, at, g, index } = setup();
    const s = sel([], ['K1']);
    const r = computeRelevance(g, index.affinity, s);
    const w = whyRelevant(g, index.affinity, s, r.tier, at('N9'));
    expect(w).toEqual({ tier: 2, direction: 'D3', links: [{ skill: 'K1', count: 5, curated: false }] });
    expect(whyText(w, names(m))).toBe('关联：它的主方向「世界模型」在历史年表里和你选的「强化学习」一起出现过 5 次。它自己没带这个技能，这是推出来的，可能不准。');
  });

  it('上下游：它是哪个相关节点的来路或去路；不相关的节点没有原因', () => {
    const { m, at, g, index } = setup();
    const s = sel(['D3']);
    const r = computeRelevance(g, index.affinity, s);
    // N6 → N5（N5 直接相关）：N6 是 N5 的来路；N5 → N11：N11 是 N5 的去路。
    expect(whyText(whyRelevant(g, index.affinity, s, r.tier, at('N6')), names(m))).toBe('上下游：它是「世界模型可交互」的来路。');
    expect(whyText(whyRelevant(g, index.affinity, s, r.tier, at('N11')), names(m))).toBe('上下游：它是「世界模型可交互」的去路。');
    expect(whyRelevant(g, index.affinity, s, r.tier, at('N12'))).toBeNull();
  });

  it('互斥线不带出上下游，也不算上下游的原因', () => {
    const { at, g, index } = setup({ edges: MUTEX_EDGES });
    const s = sel(['D4']);
    const r = computeRelevance(g, index.affinity, s);
    // N12 只和 N6（直接相关）互斥：不算上下游。
    expect(r.tier[at('N6')]).toBe(1);
    expect(r.tier[at('N12')]).toBe(1); // N12 的主方向也是 D4
    const s2 = sel(['D3']);
    const r2 = computeRelevance(g, index.affinity, s2);
    expect(r2.tier[at('N6')]).toBe(3);
    expect(r2.tier[at('N12')]).toBe(0);
  });
});

describe('我的方向：按方向分组', () => {
  it('年份段：2026–2030 一段，之后五年一段；坏值返回 null', () => {
    expect(fiveYearSegments(2026, 2055)).toEqual([
      [2026, 2030],
      [2031, 2035],
      [2036, 2040],
      [2041, 2045],
      [2046, 2050],
      [2051, 2055],
    ]);
    expect(fiveYearSegments(2026, 2033).at(-1)).toEqual([2031, 2033]);
    expect(parseYearRange('2031-2035')).toEqual([2031, 2035]);
    expect(parseYearRange('2035-2031')).toBeNull();
    expect(parseYearRange('abc')).toBeNull();
    expect(parseYearRange(null)).toBeNull();
  });

  it('按主方向分组：门槛和挂在门槛下的节点归到门槛；不挂在门槛下的单独成卡；按年份排', () => {
    const { m, ids, g, index } = setup();
    const r = computeRelevance(g, index.affinity, sel(['D3']));
    const tierOf = (i: number) => r.tier[i] ?? 0;
    const groups = groupByDirection(m, (i) => tierOf(i) === 1, tierOf);
    expect(groups.map((x) => x.direction)).toEqual(['D3']);
    const d3 = groups[0]!;
    expect(ids(d3.nodes)).toEqual(['N5', 'N9', 'N10']);
    expect(d3.counts).toEqual({ 1: 3, 2: 0, 3: 0 });
    expect(d3.span).toEqual([2026, 2033]);
    expect(ids(d3.thresholds)).toEqual(['N5']);
    // N9、N10 挂在方向编号 D3 下（方向时间线），不挂在门槛下。
    expect(ids(d3.loose)).toEqual(['N9', 'N10']);
    expect(ids(d3.cards)).toEqual(['N9', 'N10', 'N5']);
    expect(d3.timeline).toBe(m.timelineByKey.get('D3'));
  });

  it('台阶和挂接事件不单独成卡，归到所属门槛；一个门槛可以出现在几个方向里', () => {
    const { m, ids, g, index } = setup();
    // 选 D2 和 D4：N3（台阶，D2）、N4（挂接事件，D4）都属门槛 N1。
    const r = computeRelevance(g, index.affinity, sel(['D2', 'D4']));
    const tierOf = (i: number) => r.tier[i] ?? 0;
    const groups = groupByDirection(m, (i) => tierOf(i) === 1, tierOf);
    const by = new Map(groups.map((x) => [x.direction, x]));
    expect(ids(by.get('D2')!.cards)).toEqual(['N1']);
    expect(by.get('D2')!.loose).toEqual([]);
    expect(ids(by.get('D4')!.thresholds)).toEqual(['N1', 'N11']);
    // 按主方向分组：N5 的副方向是 D4，但它归在自己的主方向 D3 下。
    expect(ids(by.get('D3')!.nodes)).toEqual(['N5']);
    // 方向卡片按相关节点数从多到少排。
    expect(groups[0]!.direction).toBe('D4');
  });

  it('只看某几年：段外的节点不算；档位开关决定算哪些节点', () => {
    const { m, ids, g, index } = setup();
    const r = computeRelevance(g, index.affinity, sel(['D3']));
    const tierOf = (i: number) => r.tier[i] ?? 0;
    const only = groupByDirection(m, (i) => tierOf(i) === 1, tierOf, [2031, 2035]);
    expect(only.flatMap((x) => ids(x.nodes))).toEqual(['N5']);
    const withAdjacent = groupByDirection(m, (i) => tierOf(i) === 1 || tierOf(i) === 3, tierOf);
    expect(withAdjacent.map((x) => x.direction).sort()).toEqual(['D3', 'D4']);
    expect(withAdjacent.find((x) => x.direction === 'D4')!.counts).toEqual({ 1: 0, 2: 0, 3: 2 });
  });

  it('方向多时按产业主线或议题大类分段（按分类表的先后），少时只有一段；认不出的编号放「其它」', () => {
    const { m, g, index } = setup();
    const r = computeRelevance(g, index.affinity, sel(['D1', 'D2', 'D3', 'D4', 'ZA1', 'Q99', 'Z01']));
    const tierOf = (i: number) => r.tier[i] ?? 0;
    const groups = groupByDirection(m, (i) => tierOf(i) === 1, tierOf);
    expect(sectionGroups(m, groups).length).toBe(1);
    expect(sectionGroups(m, groups)[0]!.title).toBe('');
    const secs = sectionGroups(m, groups, 2);
    expect(secs.map((x) => x.title)).toEqual(['机器人', '模型', '经济与分配', '其它']);
    // 旧编号 Z01 按它并入的 ZA1 算进「经济与分配」；Q99 认不出。
    expect(secs[2]!.groups.map((x) => x.direction).sort()).toEqual(['Z01']);
    expect(secs[3]!.groups.map((x) => x.direction)).toEqual(['Q99']);
    // 每个方向只出现一次。
    expect(secs.flatMap((x) => x.groups).length).toBe(groups.length);
  });
});

describe('关联小图', () => {
  it('每边最多 3 条：先前提、再促进、再抑制，认不出的排最后；同关系按年份；其余只给个数', () => {
    const { m, at, ids } = setup();
    const links = [
      { edge: 0, node: at('N12'), relation: '促进' },
      { edge: 1, node: at('N2'), relation: '抑制' },
      { edge: 2, node: at('N9'), relation: '促进' },
      { edge: 3, node: at('N11'), relation: '前提' },
      { edge: 4, node: at('N3'), relation: '奇怪' },
    ];
    const side = pickSide(m, links);
    expect(MINI_PER_SIDE).toBe(3);
    expect(ids(side.shown.map((l) => l.node))).toEqual(['N11', 'N9', 'N12']);
    expect(side.total).toBe(5);
    expect(side.hidden).toBe(2);
    expect(ids(side.all.map((l) => l.node))).toEqual(['N11', 'N9', 'N12', 'N2', 'N3']);
  });

  it('来路、去路不含互斥；互斥另成一组，两头都算', () => {
    const { m, at, ids } = setup({ edges: MUTEX_EDGES });
    const g6 = miniGraph(m, at('N6'));
    expect(ids(g6.ins.shown.map((l) => l.node))).toEqual(['N8']);
    expect(ids(g6.outs.shown.map((l) => l.node))).toEqual(['N5']);
    expect(ids(g6.mutex.shown.map((l) => l.node))).toEqual(['N12']);
    const g12 = miniGraph(m, at('N12'));
    expect(ids(g12.mutex.shown.map((l) => l.node))).toEqual(['N6']);
    expect(g12.ins.total).toBe(0);
    // 认不出的关系照常是一条去路。
    expect(g12.outs.shown.map((l) => l.relation)).toEqual(['奇怪的关系']);
  });
});

describe('互斥和认不出的关系', () => {
  it('词表：互斥有自己的样式；认不出的关系写「其它关系」，不报错', () => {
    expect(relationKey('互斥')).toBe('mut');
    expect(relationKey('奇怪的关系')).toBe('other');
    expect(relationText('奇怪的关系')).toBe('其它关系');
    expect(relationText('前提')).toBe('前提');
    expect(relationText('互斥')).toBe('互斥');
  });

  it('邻居分三组：来路、去路、互斥', () => {
    const { m, at, ids } = setup({ edges: MUTEX_EDGES });
    const g = linkGroups(m, at('N12'));
    expect(ids(g.mutex.map((l) => l.node))).toEqual(['N6']);
    expect(g.ins).toEqual([]);
    expect(ids(g.outs.map((l) => l.node))).toEqual(['N4']);
  });

  it('阻力节点不看互斥线；互斥线不标年份倒挂、不算骨架', () => {
    const edges = { from: [0, 0, 1, 2], to: [1, 2, 0, 0], relation: ['抑制', '互斥', '互斥', '促进'] };
    // 0：去路是一条抑制加一条互斥 → 仍是阻力节点；1：只有互斥 → 不是；2：促进 → 不是。
    expect(resistNodes(3, edges)).toEqual([0]);
    const flags = edgeFlags({ ...edges, year: [2040, 2030, 2050], type: ['门槛', '门槛', '门槛'], purpose: ['', '', '', ''] });
    expect(flags[1]).toBe(0);
    expect(flags[2]).toBe(0);
    expect(flags[0]).not.toBe(0);
  });

  it('路径追踪、往回找都不沿互斥线走', () => {
    // 在路径小图上加一条 N10 互斥 N6（终点一）：N10 仍然走不到任何终局。
    const edges = [...PATH_GRAPH.edges, { id: 'E99', from: 'N10', relation: '互斥', to: 'N6', reason: '不能同时', group: '1 经济与分配' }];
    const { m, at } = setup({ ...PATH_GRAPH, edges });
    expect(reachableEndings(m, at('N10'))).toEqual([]);
    expect(shortestPath(m, at('N10'), 0)).toBeNull();
    expect(traceBack(m, [at('N6')], { through: () => true }).has(at('N10'))).toBe(false);
  });
});

describe('浏览全图', () => {
  afterEach(() => localStorage.clear());

  it('地址的第一段属于哪种看法（子页面也算）', () => {
    expect(viewOfPath('endings')).toBe('endings');
    expect(viewOfPath('ending')).toBe('endings');
    expect(viewOfPath('direction')).toBe('browse');
    expect(viewOfPath('skill')).toBe('browse');
    expect(viewOfPath('year')).toBe('years');
    expect(viewOfPath('map')).toBe('map');
    expect(viewOfPath('node')).toBeNull();
    expect(viewOfPath('')).toBeNull();
  });

  it('上次看的那种记在本机；没记过或记了坏值时是终局', () => {
    expect(lastView()).toBe(DEFAULT_VIEW);
    rememberView('map');
    expect(lastView()).toBe('map');
    localStorage.setItem('qidian.explore.v1', 'nope');
    expect(lastView()).toBe('endings');
  });

  it('顶栏四个标签（接入 AI 助手放在最后）；每个页面最多归一个标签', () => {
    expect(NAV.map((x) => x.label)).toEqual(['我的方向', '浏览全图', '概览', '接入 AI 助手']);
    expect(NAV.at(-1)).toMatchObject({ path: 'agent', owns: ['agent'] });
    const owned = NAV.flatMap((x) => x.owns);
    expect(new Set(owned).size).toBe(owned.length);
  });
});

describe('概览的分布', () => {
  it('按词表的顺序数，词表外的值排在后面，空值不算', () => {
    expect(distribution(['b', 'a', '', 'x', 'b', 'y', 'y'], ['a', 'b', 'c'])).toEqual([
      { value: 'a', count: 1 },
      { value: 'b', count: 2 },
      { value: 'y', count: 2 },
      { value: 'x', count: 1 },
    ]);
  });

  it('小图的类型分布和节点数一致', () => {
    const { index } = setup();
    const d = distribution(index.nodes.type, index.vocab.node_type?.values);
    expect(d.reduce((a, x) => a + x.count, 0)).toBe(NODES.length);
  });
});
