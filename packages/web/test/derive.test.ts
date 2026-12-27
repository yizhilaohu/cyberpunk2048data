import { describe, expect, it } from 'vitest';
import {
  attachRoles,
  backgroundConditions,
  deriveOrbits,
  deriveTimelines,
  EDGE_FLAG,
  edgeFlags,
  isBlankValue,
  isDraftCriteria,
  NODE_FLAG,
  nodeFlags,
  resistNodes,
} from '../src/lib/derive.ts';
import { clampView, fitView, layoutOrbits, zoomView, BAND_GAP, BAND_HEAD } from '../src/lib/orbit-layout.ts';
import { movingAverage, yearSeries } from '../src/lib/years.ts';
import { fixtureBundle } from './fixtures.ts';

describe('事件的挂接角色', () => {
  // 0 门槛 T；1–7 挂在 T 下的事件；8 是 T 的台阶；9 挂在方向编号下。
  const nodes = {
    id: ['T', 'e1', 'e2', 'e3', 'e4', 'e5', 'e6', 'e7', 's', 'd'],
    threshold: [null, 'T', 'T', 'T', 'T', 'T', 'T', 'T', 'T', 'R04'],
    step: [null, null, null, null, null, null, null, null, 1, null],
  };
  const E: [number, number, string][] = [
    [0, 1, '促进'], // e1 后果
    [2, 0, '前提'], // e2 信号
    [3, 0, '抑制'], // e3 反弹
    // e4 没有线：未连
    [0, 5, '促进'], // e5 两个方向都有：取后果
    [5, 0, '抑制'],
    [6, 0, '抑制'], // e6 信号和反弹都有：取信号
    [6, 0, '促进'],
    [0, 7, '抑制'], // e7 只有门槛 → 它的抑制：不在三种之内，算未连
    [8, 0, '前提'], // 台阶：不算挂接
  ];
  const edges = { from: E.map((e) => e[0]), to: E.map((e) => e[1]), relation: E.map((e) => e[2]) };

  it('按线的方向和关系分成后果、信号、反弹、未连；两个方向都有线时按这个先后取第一种', () => {
    expect(attachRoles(nodes, edges)).toEqual([0, 1, 2, 3, 4, 1, 2, 4, 0, 0]);
  });

  it('小图：挂接事件 N4 有线连到门槛 N1（促进），是信号', () => {
    const { index } = fixtureBundle();
    const at = (id: string) => index.derived.attachRole[index.nodes.id.indexOf(id)];
    expect(at('N4')).toBe(2);
    expect(at('N2')).toBe(0);
    expect(at('N9')).toBe(0);
  });
});

describe('方向时间线', () => {
  it('所属门槛不是节点编号的节点按编号分组，台阶和不带序号的事件都算，按年份、序号、节点序号排', () => {
    const tl = deriveTimelines({
      id: ['N1', 'a', 'b', 'c', 'd', 'e', 'f'],
      threshold: [null, 'R2', 'R2', 'R2', 'N1', 'R1', 'R2'],
      step: [null, 2, 1, null, 1, 0, 3],
      year: [2030, 2040, 2030, 2030, 2031, 2026, 2030],
    });
    expect(tl).toEqual([
      { key: 'R1', nodes: [5] },
      // 2030 年的三个：序号 1、3，没有序号的排在后面；2040 年的在最后。
      { key: 'R2', nodes: [2, 6, 3, 1] },
    ]);
  });
});

describe('背景条件', () => {
  it('同时是两个及以上终局的终点、而且现状已达成或已起步；同一终局里重复写的只算一次', () => {
    const endings = [{ nodes: [0, 1, 0] }, { nodes: [0, 2] }, { nodes: [1, 3] }, { nodes: [2] }];
    const status = ['已达成', '尚无迹象', '已起步', '已起步'];
    // 0：两个终局、已达成 → 是；1：两个终局但尚无迹象 → 不是；2：两个终局、已起步 → 是；3：只有一个终局 → 不是。
    expect(backgroundConditions(endings, status)).toEqual([
      { node: 0, endings: [0, 1] },
      { node: 2, endings: [1, 3] },
    ]);
  });
});

describe('阻力节点和连线标记', () => {
  it('有去路、去路全是抑制线的节点是阻力节点；没有去路的不是', () => {
    const edges = { from: [0, 0, 1, 1, 3], to: [1, 2, 2, 3, 0], relation: ['抑制', '抑制', '抑制', '促进', '抑制'] };
    expect(resistNodes(5, edges)).toEqual([0, 3]);
  });

  it('年份颠倒、骨架线、用途为空的骨架旧线', () => {
    const f = edgeFlags({
      from: [0, 1, 0, 2],
      to: [1, 0, 2, 0],
      relation: ['促进', '促进', '促进', '前提'],
      year: [2030, 2040, 2025],
      type: ['门槛', '门槛', '事件'],
      purpose: ['', '主干', '', ''],
    });
    expect(f[0]).toBe(EDGE_FLAG.skeleton | EDGE_FLAG.trunkLike);
    expect(f[1]).toBe(EDGE_FLAG.skeleton | EDGE_FLAG.inverted);
    expect(f[2]).toBe(EDGE_FLAG.inverted);
    expect(f[3]).toBe(0);
  });

  it('维持线：终点是持续型节点、起点更晚的促进线和抑制线；前提线、没给持续型时仍是年份颠倒', () => {
    const input = {
      from: [1, 1, 1, 2],
      to: [0, 0, 0, 0],
      relation: ['促进', '抑制', '前提', '促进'],
      year: [2040, 2050, 2035],
      type: ['门槛', '事件', '事件'],
      purpose: ['', '', '', ''],
    };
    const f = edgeFlags({ ...input, persistent: [true, false, false] });
    expect(f).toEqual([EDGE_FLAG.maintenance, EDGE_FLAG.maintenance, EDGE_FLAG.inverted, 0]);
    expect(edgeFlags(input)).toEqual([EDGE_FLAG.inverted, EDGE_FLAG.inverted, EDGE_FLAG.inverted, 0]);
  });

  it('节点标记合在一起', () => {
    const f = nodeFlags(3, [true, false, true], [1, 2], [{ node: 2, endings: [0, 1] }]);
    expect(f).toEqual([NODE_FLAG.draft, NODE_FLAG.resist, NODE_FLAG.draft | NODE_FLAG.resist | NODE_FLAG.background]);
  });

  it('只有竖线的字段值当作空值；草稿取值从达成标准里认', () => {
    for (const v of ['|', ' | ', '｜', '', '  ', null, undefined]) expect(isBlankValue(v)).toBe(true);
    expect(isBlankValue('a|b')).toBe(false);
    expect(isDraftCriteria('多数国家（三成为草稿取值）')).toBe(true);
    expect(isDraftCriteria('多数国家')).toBe(false);
  });

  it('打包时把只有竖线的字段当空值，不进详情分片', () => {
    const { details, index } = fixtureBundle({
      nodes: [
        { id: 'N1', name: '甲', node_type: '门槛', year: 2030, direction: 'D1', group: '1 经济与分配', note: '|', criteria: '多数（三成为草稿取值）' },
        { id: 'N2', name: '乙', node_type: '事件', year: 2031, direction: 'D1', group: '1 经济与分配', note: '真的注意' },
      ],
      edges: [],
      endings: [],
    });
    const all = Object.assign({}, ...details.map((d) => d.nodes)) as Record<string, Record<string, unknown>>;
    expect(all.N1!.note).toBeUndefined();
    expect(all.N2!.note).toBe('真的注意');
    expect(index.derived.nodeFlags[0]! & NODE_FLAG.draft).toBeTruthy();
    expect(index.derived.nodeFlags[1]! & NODE_FLAG.draft).toBe(0);
  });
});

describe('全景图的轨道和分带', () => {
  const input = {
    // 0 门槛（2030，组 2，方向 D1→S1，技能 K1→DISC1）；1、2 是它的台阶和挂接事件；
    // 3 门槛（2028，组 10，旧编号 Z01→ZA1→ZA，没有技能）；4 没有阶梯没有事件的门槛（组 2，方向不认识）；
    // 5、6、7 是方向 D3 的时间线（组 10 两个、组 2 一个；第一个有技能的是 7）。
    id: ['T1', 's1', 'e1', 'T2', 'T3', 'r1', 'r2', 'r3'],
    year: [2030, 2027, 2030, 2028, 2040, 2026, 2033, 2030],
    type: ['门槛', '里程碑', '事件', '门槛', '门槛', '里程碑', '事件', '里程碑'],
    group: ['2 科学', '2 科学', '2 科学', '10 太空', '2 科学', '10 太空', '10 太空', '2 科学'],
    direction: ['D1', 'D1', 'D1', 'Z01', 'Q9', 'D3', 'D3', 'D3'],
    skills: [['K1'], [], [], [], ['K9'], [], [], ['K2']],
    threshold: [null, 'T1', 'T1', null, null, 'D3', 'D3', 'D3'],
    step: [null, 1, null, null, null, 0, null, 1],
  };
  const tax = {
    sectorOfDirection: new Map([
      ['D1', 'S1'],
      ['D3', 'S2'],
      ['ZA1', 'ZA'],
    ]),
    legacyTarget: new Map([['Z01', 'ZA1']]),
    sectors: [
      { id: 'S1', title: '机器人' },
      { id: 'S2', title: '模型' },
      { id: 'ZA', title: '经济与分配' },
    ],
    disciplineOfSkill: new Map([
      ['K1', 'DISC1'],
      ['K2', 'DISC2'],
    ]),
    disciplines: [
      { id: 'DISC1', title: '人工智能' },
      { id: 'DISC2', title: '经济学' },
    ],
  };
  const timelines = deriveTimelines(input);
  const o = deriveOrbits(input, timelines, tax);
  const ids = (list: number[]) => list.map((i) => input.id[i]);

  it('每个门槛一行（门槛、台阶、挂接事件），每条时间线一行；每个节点恰好在一行里；行按起始年份排', () => {
    expect(o.rows.map((r) => [r.kind, ids(r.nodes)])).toEqual([
      ['tl', ['r1', 'r3', 'r2']], // 起始 2026
      ['th', ['T2']], // 2028
      ['th', ['s1', 'T1', 'e1']], // 2030
      ['th', ['T3']], // 2040
    ]);
    const all = o.rows.flatMap((r) => r.nodes).sort((a, b) => a - b);
    expect(all).toEqual(input.id.map((_, i) => i));
  });

  it('按组：组名按开头的数字排；时间线取最多的组', () => {
    const g = o.banding.find((b) => b.id === 'group')!;
    expect(g.bands.map((b) => b.title)).toEqual(['2 科学', '10 太空']);
    expect(o.rows.map((_, r) => g.bands[g.of[r]!]!.title)).toEqual(['10 太空', '10 太空', '2 科学', '2 科学']);
  });

  it('按产业主线：旧编号按它并入的方向算，认不出的放「未归类」；按学科：取第一个技能的学科', () => {
    const s = o.banding.find((b) => b.id === 'sector')!;
    expect(o.rows.map((_, r) => s.bands[s.of[r]!]!.title)).toEqual(['模型', '经济与分配', '机器人', '未归类']);
    expect(s.bands.map((b) => b.title)).toEqual(['机器人', '模型', '经济与分配', '未归类']);
    const d = o.banding.find((b) => b.id === 'discipline')!;
    expect(o.rows.map((_, r) => d.bands[d.of[r]!]!.title)).toEqual(['经济学', '未归类', '人工智能', '未归类']);
  });

  it('排版：同一行里同一年的节点分到不同的道；带头和带间距按常量；同样的输入排出来一样', () => {
    const g = o.banding.find((b) => b.id === 'group')!;
    const year = (i: number) => input.year[i]!;
    const L = layoutOrbits(o.rows, g, input.id.length, year);
    // 时间线三个节点年份各不相同 → 一道；行 2（s1 2027、T1 2030、e1 2030）→ 两道。
    expect(L.rowLanes).toEqual([1, 1, 2, 1]);
    // 带「2 科学」：行 2、行 3，共三道；带「10 太空」：行 0、行 1，共两道。
    expect(L.bands.map((b) => [b.title, b.top, b.bottom])).toEqual([
      ['2 科学', 0, BAND_HEAD + 3],
      ['10 太空', BAND_HEAD + 3 + BAND_GAP, BAND_HEAD + 3 + BAND_GAP + BAND_HEAD + 2],
    ]);
    const lane = (id: string) => L.nodeLane[input.id.indexOf(id)];
    expect(lane('T1')).toBe(BAND_HEAD + 0.5);
    expect(lane('e1')).toBe(BAND_HEAD + 1.5);
    expect(lane('s1')).toBe(BAND_HEAD + 0.5);
    expect(layoutOrbits(o.rows, g, input.id.length, year)).toEqual(L);
  });

  it('缩放以指针为中心：指针下的年份和道不变；不小于刚好放下全部的视图', () => {
    const g = o.banding[0]!;
    const L = layoutOrbits(o.rows, g, input.id.length, (i) => input.year[i]!);
    const fit = fitView(L, 900, 60);
    const v = zoomView(fit, 4, 450, 30, fit);
    expect(v.ky).toBeCloseTo(fit.ky * 4);
    expect(v.kx).toBeCloseTo(fit.kx * 2);
    expect(v.x0 + 450 / v.kx).toBeCloseTo(fit.x0 + 450 / fit.kx);
    expect(v.y0 + 30 / v.ky).toBeCloseTo(fit.y0 + 30 / fit.ky);
    expect(zoomView(fit, 0.1, 0, 0, fit)).toEqual(fit);
    // 放到最大以后不再放大。
    expect(zoomView(v, 1000, 0, 0, fit).ky).toBe(48);
    const far = clampView({ ...v, x0: 3000, y0: 999 }, L, 900, 60);
    expect(far.x0).toBeLessThan(2056);
    expect(far.y0).toBeLessThan(L.lanes);
  });
});

describe('年份密度', () => {
  it('三年滑动平均，两头只平均有的年份', () => {
    expect(movingAverage([9, 0, 0, 0, 9]).map((x) => +x.toFixed(2))).toEqual([4.5, 3, 0, 3, 4.5]);
    expect(movingAverage([])).toEqual([]);
  });

  it('缺的年份补 0', () => {
    expect(yearSeries({ 2026: 3, 2028: 1 }, 2026, 2029)).toEqual([3, 0, 1, 0]);
  });
});
