import { describe, expect, it } from 'vitest';
import { loadRuleLevels, RULES, renderConsole, renderMarkdown, similarPairs, validate, type Dataset, type ValidateOptions } from '../src/index.ts';
import { fixed } from '../src/validate/metrics.ts';
import { cleanDataset, edge, node, realSchema, tinyTaxonomy } from './helpers.ts';

const schema = realSchema();

function run(mutate: (ds: Dataset) => void = () => {}, opts: ValidateOptions = {}) {
  const ds = cleanDataset();
  mutate(ds);
  return validate(ds, schema, { taxonomy: tinyTaxonomy(), ...opts });
}

function hits(mutate: (ds: Dataset) => void, rule: string, opts: ValidateOptions = {}) {
  return run(mutate, opts).issues.filter((i) => i.rule === rule);
}

function metric(r: ReturnType<typeof run>, item: string): string | undefined {
  return r.metrics.find((m) => m.item.trim() === item)?.value;
}

describe('基准样例', () => {
  it('干净的小图：没有任何错误、警告、提示', () => {
    const r = run();
    expect(r.issues).toEqual([]);
    expect(r.ok).toBe(true);
  });
  it('每条规则都有中文名和说明，编号不重复', () => {
    expect(new Set(RULES.map((x) => x.id)).size).toBe(RULES.length);
    for (const x of RULES) {
      expect(x.title).toMatch(/[一-鿿]/);
      expect(x.description.length).toBeGreaterThan(4);
    }
  });
});

describe('字段与写法', () => {
  it('编号格式', () => {
    expect(hits((ds) => (ds.nodes[0]!.id = 'X1'), 'id.format')).toHaveLength(1);
    expect(hits((ds) => (ds.endings[0]!.id = 'd1'), 'id.format')).toHaveLength(1);
    expect(hits((ds) => ds.tombstones.push({ kind: '连线', id: 'N5', action: '删除' }), 'id.format')).toHaveLength(1);
  });
  it('编号重复（墓碑记录不查）', () => {
    expect(hits((ds) => ds.nodes.push(node('N1')), 'id.duplicate')).toHaveLength(1);
    expect(hits((ds) => ds.tombstones.push({ kind: '连线', id: 'E9', action: '删除' }, { kind: '连线', id: 'E9', action: '删除' }), 'id.duplicate')).toHaveLength(0);
  });
  it('必填栏为空', () => {
    const h = hits((ds) => delete ds.nodes[0]!.name, 'field.required');
    expect(h).toHaveLength(1);
    expect(h[0]!.message).toContain('名字');
  });
  it('应为整数', () => {
    expect(hits((ds) => (ds.nodes[0]!.year = '2030年'), 'field.integer')).toHaveLength(1);
  });
  it('不在词表里', () => {
    const h = hits((ds) => (ds.nodes[0]!.category = '瞎写'), 'field.enum');
    expect(h).toHaveLength(1);
    expect(h[0]!.message).toContain('能力、落地');
  });
  it('字段表不认识的键', () => {
    expect(hits((ds) => (ds.edges[0]!.weight = 3), 'field.unknown')).toHaveLength(1);
    expect(hits((ds) => (ds.edges[0]!.extra = { 新栏: 'x' }), 'field.unknown')).toHaveLength(0);
  });
  it('列表超过上限', () => {
    expect(hits((ds) => (ds.nodes[0]!.skills = ['K01', 'K01', 'K01', 'K01', 'K01']), 'field.list_too_long')).toHaveLength(1);
    expect(hits((ds) => (ds.nodes[0]!.directions_secondary = ['A01', 'C10', 'ZA1', 'A01']), 'field.list_too_long')).toHaveLength(1);
  });
  it('方向编号：不存在的报错；旧编号 Z01–Z12 标为待重新归类', () => {
    expect(hits((ds) => (ds.nodes[0]!.direction = 'Q99'), 'direction.unknown')).toHaveLength(1);
    const legacy = run((ds) => (ds.nodes[0]!.direction = 'Z01'));
    expect(legacy.issues.filter((i) => i.rule === 'direction.legacy')).toHaveLength(1);
    expect(legacy.issues.filter((i) => i.rule === 'direction.unknown')).toHaveLength(0);
    expect(legacy.ok).toBe(true);
  });
  it('原技术方向是旧编号不提示；副方向不许用旧编号', () => {
    expect(hits((ds) => (ds.nodes[0]!.direction_original = 'Z01'), 'direction.legacy')).toHaveLength(0);
    expect(hits((ds) => (ds.nodes[0]!.directions_secondary = ['Z01']), 'direction.unknown')).toHaveLength(1);
  });
  it('技能编号不存在', () => {
    expect(hits((ds) => (ds.nodes[0]!.skills = ['K99']), 'skill.unknown')).toHaveLength(1);
  });
  it('引用的编号不存在：连线端点、终局的终点节点、引用的文献和挂靠对象', () => {
    expect(hits((ds) => (ds.edges[0]!.to = 'N99'), 'ref.dangling')).toHaveLength(1);
    expect(hits((ds) => (ds.endings[0]!.nodes = ['N3', 'N98']), 'ref.dangling')).toHaveLength(1);
    const cit = hits((ds) => {
      ds.sources = [{ id: 'S001', type: '报告', title: '某报告' }];
      ds.citations = [
        { id: 'CIT0001', source: 'S001', target: 'N1', use: '设想出处', status: '待核实' },
        { id: 'CIT0002', source: 'S002', target: 'E404', use: '因果依据', status: '待核实' },
      ];
    }, 'ref.dangling');
    expect(cit.map((i) => i.id)).toEqual(['CIT0002', 'CIT0002']);
  });
  it('数据文件写法不规范（由读磁盘的一方传入）', () => {
    const r = run(() => {}, { fileProblems: [{ path: 'graph/nodes/01.jsonl', problem: 'differs' }] });
    expect(r.issues.filter((i) => i.rule === 'format.canonical')).toHaveLength(1);
    expect(r.ok).toBe(false);
  });
});

describe('节点', () => {
  it('年份在范围之外', () => {
    expect(hits((ds) => (ds.nodes[2]!.year = 2060), 'node.year_range')).toHaveLength(1);
  });
  it('年份区间不对', () => {
    expect(hits((ds) => (ds.nodes[1]!.year_min = 2030), 'node.year_bounds')[0]!.message).toContain('只填了一个');
    expect(hits((ds) => Object.assign(ds.nodes[1]!, { year_min: 2036, year_max: 2039 }), 'node.year_bounds')[0]!.message).toContain('不在');
    expect(hits((ds) => Object.assign(ds.nodes[1]!, { year_min: 2033, year_max: 2037 }), 'node.year_bounds')).toHaveLength(0);
  });
  it('事件类型与节点类型不符', () => {
    expect(hits((ds) => (ds.nodes[1]!.node_type = '事件'), 'node.event_type')).toHaveLength(1);
    expect(hits((ds) => (ds.nodes[0]!.event_type = '事故'), 'node.event_type')).toHaveLength(1);
    expect(hits((ds) => Object.assign(ds.nodes[1]!, { node_type: '事件', event_type: '事故' }), 'node.event_type')).toHaveLength(0);
  });
  it('所属门槛只能是门槛节点或方向编号', () => {
    expect(hits((ds) => (ds.nodes[1]!.threshold = 'C10'), 'node.threshold')).toHaveLength(0);
    expect(hits((ds) => (ds.nodes[1]!.threshold = 'QQ1'), 'node.threshold')).toHaveLength(1);
    expect(hits((ds) => ds.nodes.push(node('N5', { node_type: '事件', event_type: '事故', threshold: 'N2' })), 'node.threshold')[0]!.message).toContain('不是门槛');
  });
  it('阶梯栏与节点类型不符', () => {
    expect(hits((ds) => delete ds.nodes[1]!.step, 'node.ladder_fields')).toHaveLength(1);
    expect(hits((ds) => (ds.nodes[0]!.threshold = 'N3'), 'node.ladder_fields')).toHaveLength(1);
  });
  it('所属终局不是已知终局', () => {
    expect(hits((ds) => (ds.nodes[0]!.home_ending = 'GRP2'), 'node.home_ending')).toHaveLength(1);
    expect(hits((ds) => (ds.nodes[0]!.home_ending = 'D1'), 'node.home_ending')).toHaveLength(0);
  });
});

describe('连线', () => {
  it('自环', () => {
    expect(hits((ds) => ds.edges.push(edge('E3', 'N2', 'N2')), 'edge.self_loop')).toHaveLength(1);
  });
  it('重复连线', () => {
    expect(hits((ds) => ds.edges.push(edge('E3', 'N1', 'N2', { relation: '抑制' })), 'edge.duplicate')).toHaveLength(1);
  });
  it('“按定义”只用于前提线和互斥线', () => {
    // cleanDataset 里 E1 是促进线，E2 是写了“按定义”的前提线。
    expect(hits(() => {}, 'edge.by_definition')).toEqual([]);
    expect(hits((ds) => (ds.edges[0]!.basis_type = '按定义'), 'edge.by_definition')).toHaveLength(1);
    expect(hits((ds) => ds.edges.push(edge('E3', 'N1', 'N3', { relation: '抑制', basis_type: '按定义' })), 'edge.by_definition')).toHaveLength(1);
    expect(hits((ds) => ds.edges.push(edge('E3', 'N1', 'N3', { relation: '互斥', purpose: '分岔', basis_type: '按定义' })), 'edge.by_definition')).toEqual([]);
  });
  it('年份颠倒的线：标出；注意栏没写“年份颠倒”再报一条警告', () => {
    const add = (note?: string) => (ds: Dataset) => ds.edges.push(edge('E3', 'N3', 'N1', note ? { note } : {}));
    expect(hits(add(), 'edge.reversed')).toHaveLength(1);
    expect(hits(add(), 'edge.reversed_unmarked')).toHaveLength(1);
    expect(hits(add('年份颠倒，保留'), 'edge.reversed_unmarked')).toHaveLength(0);
  });
  it('标了年份颠倒但并不颠倒', () => {
    expect(hits((ds) => (ds.edges[0]!.note = '年份颠倒'), 'edge.reversed_marker_stale')).toHaveLength(1);
  });
  it('连向持续型节点的维持线不算颠倒；前提线、非持续型节点照查', () => {
    // N3（2040，终点节点）；N4（2045）的线指回 N3
    const later = (note: string | undefined, relation = '促进', edgeNote?: string) => (ds: Dataset) => {
      if (note !== undefined) ds.nodes[2]!.note = note;
      ds.nodes.push(node('N4', { year: 2045 }));
      ds.edges.push(edge('E3', 'N4', 'N3', { relation, ...(edgeNote ? { note: edgeNote } : {}) }));
    };
    expect(hits(later('持续型（须保持到 2055 年底）'), 'edge.reversed')).toHaveLength(0);
    expect(hits(later('持续型（须保持到 2055 年底）', '抑制'), 'edge.reversed')).toHaveLength(0);
    expect(hits(later('持续型（须保持到 2055 年底）', '前提'), 'edge.reversed')).toHaveLength(1);
    expect(hits(later(undefined), 'edge.reversed')).toHaveLength(1);
    // 只认注意栏开头的“持续型”
    expect(hits(later('累计量只增不减，不标持续型'), 'edge.reversed')).toHaveLength(1);
    // 维持线上留着“年份颠倒”：提示可以去掉
    const stale = hits(later('持续型', '促进', '年份颠倒'), 'edge.reversed_marker_stale');
    expect(stale).toHaveLength(1);
    expect(stale[0]!.message).toContain('持续型节点');
    const r = run(later('持续型'));
    expect(metric(r, '年份颠倒的线')).toBe('1');
    expect(metric(r, '年份颠倒的线（不含维持线）')).toBe('0');
    expect(metric(r, '连向持续型节点的维持线')).toBe('1');
  });
});

describe('终局与墓碑记录', () => {
  it('家族字母与编号不一致', () => {
    expect(hits((ds) => (ds.endings[0]!.family = 'X'), 'ending.family')).toHaveLength(1);
  });
  it('终局没有终点节点', () => {
    expect(hits((ds) => ds.endings.push({ id: 'D2', name: '空的', family: 'D', nodes: [] }), 'ending.no_terminal')).toHaveLength(1);
  });
  it('并入编号：合并要写、要能沿合并链找到现存记录；删除不写', () => {
    const t = (...recs: Record<string, unknown>[]) => (ds: Dataset) => ds.tombstones.push(...recs);
    expect(hits(t({ kind: '节点', id: 'N8', action: '合并' }), 'tombstone.merge_target')).toHaveLength(1);
    expect(hits(t({ kind: '节点', id: 'N8', action: '合并', merged_into: 'N77' }), 'tombstone.merge_target')).toHaveLength(1);
    expect(hits(t({ kind: '节点', id: 'N8', action: '删除', merged_into: 'N1' }), 'tombstone.merge_target')).toHaveLength(1);
    // N8 并入 N7，N7 又并入 N1：链的尽头是现存节点，没问题。
    expect(hits(t({ kind: '节点', id: 'N8', action: '合并', merged_into: 'N7' }, { kind: '节点', id: 'N7', action: '合并', merged_into: 'N1' }), 'tombstone.merge_target')).toHaveLength(0);
    // 合并链成环。
    expect(hits(t({ kind: '节点', id: 'N8', action: '合并', merged_into: 'N7' }, { kind: '节点', id: 'N7', action: '合并', merged_into: 'N8' }), 'tombstone.merge_target').length).toBeGreaterThan(0);
  });
  it('旧编号被重新使用', () => {
    expect(hits((ds) => ds.tombstones.push({ kind: '节点', id: 'N2', action: '删除' }), 'tombstone.reused')).toHaveLength(1);
  });
});

describe('图结构', () => {
  it('前提线成环（只看前提线）', () => {
    expect(hits((ds) => ds.edges.push(edge('E3', 'N3', 'N2', { relation: '前提', basis_type: '按定义' })), 'graph.prerequisite_cycle')).toHaveLength(1);
    expect(hits((ds) => ds.edges.push(edge('E3', 'N3', 'N2')), 'graph.prerequisite_cycle')).toHaveLength(0);
  });
  it('孤立节点', () => {
    expect(hits((ds) => ds.nodes.push(node('N4')), 'graph.isolated')).toHaveLength(1);
  });
  it('死路：没有去路的非终点节点', () => {
    const h = hits((ds) => {
      ds.nodes.push(node('N4'));
      ds.edges.push(edge('E3', 'N1', 'N4'));
    }, 'graph.dead_end');
    expect(h.map((i) => i.id)).toEqual(['N4']);
  });
  it('走不到终点节点', () => {
    const h = hits((ds) => {
      ds.nodes.push(node('N4'), node('N5'));
      ds.edges.push(edge('E3', 'N4', 'N5'), edge('E4', 'N5', 'N4', { relation: '抑制' }));
    }, 'graph.unreachable_terminal');
    expect(h.map((i) => i.id)).toEqual(['N4', 'N5']);
  });
  it('阶梯序号重复、台阶年份倒序、台阶晚于门槛', () => {
    const add = (extra: Record<string, unknown>) => (ds: Dataset) => {
      ds.nodes.push(node('N4', { node_type: '里程碑', threshold: 'N3', ...extra }));
      ds.edges.push(edge('E3', 'N4', 'N3'), edge('E4', 'N1', 'N4'));
    };
    expect(hits(add({ step: 1, year: 2036 }), 'ladder.step_collision')).toHaveLength(1);
    expect(hits(add({ step: 2, year: 2030 }), 'ladder.year_order')).toHaveLength(1);
    expect(hits(add({ step: 2, year: 2045 }), 'ladder.after_threshold')).toHaveLength(1);
    expect(hits(add({ step: 2, year: 2038 }), 'ladder.after_threshold')).toHaveLength(0);
  });
  it('没有阶梯序号、挂在门槛下的事件可以晚于门槛', () => {
    const h = hits((ds) => {
      ds.nodes.push(node('N4', { node_type: '事件', event_type: '事故', threshold: 'N3', year: 2050 }));
      ds.edges.push(edge('E3', 'N3', 'N4'));
      ds.endings[0]!.nodes = ['N3', 'N4'];
    }, 'ladder.after_threshold');
    expect(h).toHaveLength(0);
  });
  it('阶梯线颠倒', () => {
    const h = hits((ds) => (ds.nodes[1]!.year = 2045), 'ladder.reversed_edge');
    expect(h.map((i) => i.id)).toEqual(['E2']);
  });
});

describe('只沿前提线和促进线的结构', () => {
  it('前提线和促进线成环：一条促进线把前提链接回起点', () => {
    const h = hits((ds) => ds.edges.push(edge('E3', 'N3', 'N1')), 'graph.push_cycle');
    expect(h).toHaveLength(1);
    expect(h[0]!.message).toContain('N1（2026）、N2（2035）、N3（2040）');
    // 抑制线不算路，不成环
    expect(hits((ds) => ds.edges.push(edge('E3', 'N3', 'N1', { relation: '抑制' })), 'graph.push_cycle')).toHaveLength(0);
  });
  it('维持线不算进前提促进环，但仍算走向终点的路', () => {
    // N3（2040，终点节点）→ N4（2045）→ 回到 N3：N3 是持续型时，N4 → N3 是维持线
    const loop = (persistent: boolean) => (ds: Dataset) => {
      if (persistent) ds.nodes[2]!.note = '持续型（须保持到 2055 年底）';
      ds.nodes.push(node('N4', { year: 2045 }));
      ds.edges.push(edge('E3', 'N3', 'N4'), edge('E4', 'N4', 'N3'));
    };
    expect(hits(loop(true), 'graph.push_cycle')).toHaveLength(0);
    expect(hits(loop(false), 'graph.push_cycle')).toHaveLength(1);
    // N5（2050）只有一条维持线连向 N3，仍算走得到终点
    expect(hits((ds) => {
      ds.nodes[2]!.note = '持续型';
      ds.nodes.push(node('N5', { year: 2050 }));
      ds.edges.push(edge('E3', 'N5', 'N3'));
    }, 'graph.unreachable_push')).toHaveLength(0);
  });
  it('沿前提或促进线走不到终点节点：只靠抑制线连上的也列出', () => {
    const h = hits((ds) => {
      ds.nodes.push(node('N4', { year: 2030 }));
      ds.edges.push(edge('E3', 'N4', 'N2', { relation: '抑制' }));
    }, 'graph.unreachable_push');
    expect(h.map((i) => i.id)).toEqual(['N4']);
    expect(h[0]!.message).toContain('只有抑制出线');
    // 沿任何线的老口径认为它连得上
    expect(hits((ds) => {
      ds.nodes.push(node('N4', { year: 2030 }));
      ds.edges.push(edge('E3', 'N4', 'N2', { relation: '抑制' }));
    }, 'graph.unreachable_terminal')).toHaveLength(0);
  });
  it('终点节点早于 2040 年（下限可设）', () => {
    expect(hits((ds) => (ds.nodes[2]!.year = 2036), 'ending.early_terminal').map((i) => i.id)).toEqual(['N3']);
    expect(hits(() => {}, 'ending.early_terminal', { terminalMinYear: 2041 })).toHaveLength(1);
    expect(hits(() => {}, 'ending.early_terminal')).toHaveLength(0);
  });
  it('两个终局的上游完全相同', () => {
    const h = hits((ds) => ds.endings.push({ id: 'D2', name: '另一个', family: 'D', nodes: ['N3'] }), 'ending.same_upstream');
    expect(h).toHaveLength(1);
    expect(h[0]!.message).toContain('共用终点节点 N3');
    expect(hits((ds) => {
      ds.nodes.push(node('N4', { year: 2045 }));
      ds.edges.push(edge('E3', 'N3', 'N4'));
      ds.endings.push({ id: 'D2', name: '另一个', family: 'D', nodes: ['N4'] });
    }, 'ending.same_upstream')).toHaveLength(0);
  });
  it('已达成却晚于现在', () => {
    expect(hits((ds) => (ds.nodes[0]!.year = 2030), 'node.achieved_after_now').map((i) => i.id)).toEqual(['N1']);
  });
  it('历史依据：节点引用了年表事件的比例、终局上游里有年表依据的节点', () => {
    // 没有年表文献时不出这几项（有别的引用也不出）
    expect(metric(run(), '年表事件文献：被节点引用的 / 总数')).toBeUndefined();
    expect(metric(run((ds) => {
      ds.sources.push({ id: 'S003', type: '报告', title: '某报告' });
      ds.citations.push({ id: 'CIT0002', source: 'S003', target: 'N2', use: '因果依据', status: '待核实' });
    }), '年表事件文献：被节点引用的 / 总数')).toBeUndefined();
    // 有年表文献、还没有节点引用：0 / n
    const r0 = run((ds) => {
      ds.sources.push({ id: 'S001', type: '时间线事件', title: '某国立法设立分享机制', event: 'EV0000000001' });
    });
    expect(metric(r0, '年表事件文献：被节点引用的 / 总数')).toBe('0 / 1');
    expect(metric(r0, '引用了年表事件的已达成节点（有引用 / 总数）')).toBe('0 / 1（0%）');
    expect(metric(r0, '终局上游的已达成、已起步节点里引用了年表事件的比例：最少 / 中位 / 最多')).toBe('0%（D1）/ 0% / 0%（D1）');
    const r = run((ds) => {
      ds.nodes[1]!.status = '已起步';
      ds.sources.push({ id: 'S001', type: '时间线事件', title: '某国立法设立分享机制', event: 'EV0000000001' });
      ds.sources.push({ id: 'S002', type: '时间线事件', title: '另一件事', event: 'EV0000000002' });
      ds.sources.push({ id: 'S003', type: '报告', title: '某报告' });
      ds.citations.push({ id: 'CIT0001', source: 'S001', target: 'N1', use: '现状证据', status: '待核实' });
      ds.citations.push({ id: 'CIT0002', source: 'S003', target: 'N2', use: '因果依据', status: '待核实' });
      // 反例、引到连线或终局上的都不算
      ds.citations.push({ id: 'CIT0003', source: 'S002', target: 'N2', use: '反例', status: '待核实' });
      ds.citations.push({ id: 'CIT0004', source: 'S002', target: 'E1', use: '现状证据', status: '待核实' });
      ds.citations.push({ id: 'CIT0005', source: 'S002', target: 'D1', use: '现状证据', status: '待核实' });
    });
    expect(metric(r, '年表事件文献：被节点引用的 / 总数')).toBe('1 / 2');
    expect(metric(r, '引用了年表事件的已达成节点（有引用 / 总数）')).toBe('1 / 1（100%）');
    expect(metric(r, '引用了年表事件的已起步节点（有引用 / 总数）')).toBe('0 / 1（0%）');
    expect(metric(r, '终局上游的已达成、已起步节点里引用了年表事件的比例：最少 / 中位 / 最多')).toBe('50%（D1）/ 50% / 50%（D1）');
    // 已起步节点也引用了，比例升到 100%
    const r2 = run((ds) => {
      ds.nodes[1]!.status = '已起步';
      ds.sources.push({ id: 'S001', type: '时间线事件', title: '某国立法设立分享机制', event: 'EV0000000001' });
      ds.citations.push({ id: 'CIT0001', source: 'S001', target: 'N1', use: '现状证据', status: '待核实' });
      ds.citations.push({ id: 'CIT0002', source: 'S001', target: 'N2', use: '现状证据', status: '待核实' });
    });
    expect(metric(r2, '引用了年表事件的已起步节点（有引用 / 总数）')).toBe('1 / 1（100%）');
    expect(metric(r2, '终局上游的已达成、已起步节点里引用了年表事件的比例：最少 / 中位 / 最多')).toBe('100%（D1）/ 100% / 100%（D1）');
  });
  it('结构指标：有效节点、终局区分度、入线最多的节点', () => {
    const r = run();
    expect(metric(r, '有效节点数（收缩串联节点后）')).toBe('2（67%）');
    expect(metric(r, '前提线和促进线成环')).toBe('0');
    expect(metric(r, '沿前提或促进线走不到终点节点的节点')).toBe('0（0%）');
    expect(metric(r, '终点节点早于 2040 年的个数')).toBe('0 / 1');
    expect(metric(r, '前提促进入线最多的节点')).toBe('N2（1）、N3（1）、N1（0）');
    expect(metric(r, '已达成却晚于现在的节点')).toBe('0');
    // 早期（2027–2032）没有节点：唯一的终局没有区分信号
    expect(metric(r, '终局区分度：早期没有区分信号的终局数')).toBe('1 / 1');
    const r2 = run((ds) => (ds.nodes[1]!.year = 2030));
    expect(metric(r2, '终局区分度：早期没有区分信号的终局数')).toBe('0 / 1');
  });
});

describe('结构检查的边界情况', () => {
  it('两个环各报一次，并列出环里不向后走的线', () => {
    const h = hits((ds) => {
      ds.nodes.push(node('N4', { year: 2030 }), node('N5', { year: 2031 }));
      ds.edges.push(edge('E3', 'N3', 'N1'), edge('E4', 'N4', 'N5'), edge('E5', 'N5', 'N4'), edge('E6', 'N5', 'N3'));
    }, 'graph.push_cycle');
    expect(h).toHaveLength(2);
    expect(h[0]!.message).toContain('E3（N3 → N1）');
    expect(h[1]!.message).toContain('E5（N5 → N4）');
  });
  it('互斥线不是路：不成环，也不算走得到', () => {
    const h = hits((ds) => {
      ds.nodes.push(node('N4', { year: 2030 }));
      ds.edges.push(edge('E3', 'N3', 'N4', { relation: '互斥', purpose: '分岔', basis_type: '无依据' }));
    }, 'graph.unreachable_push');
    expect(h.map((i) => i.id)).toEqual(['N4']);
  });
  it('串联节点不含连着抑制线的节点', () => {
    const r = run((ds) => {
      ds.nodes.push(node('N4', { year: 2030 }));
      ds.edges.push(edge('E3', 'N2', 'N4', { relation: '抑制' }), edge('E4', 'N4', 'N3'));
    });
    // N2 连着一条抑制线，N4 有一条抑制进线：都不算串联节点
    expect(metric(r, '有效节点数（收缩串联节点后）')).toBe('4（100%）');
  });
  it('逢五逢十年份与相邻两年平均之比', () => {
    const r = run((ds) => {
      for (const [i, y] of [[4, 2029], [5, 2029], [6, 2031], [7, 2031], [8, 2030]] as const) {
        ds.nodes.push(node(`N${i}`, { year: y }));
        ds.edges.push(edge(`E${i}`, `N${i}`, 'N3'));
      }
    });
    expect(metric(r, '逢五逢十年份与相邻两年平均之比：按粗略年份 / 按区间摊开')).toBe('0.50–0.50 / 0.50–0.50');
  });
  it('早期区间含两端：2032 年算早期，2033 年不算', () => {
    expect(metric(run((ds) => (ds.nodes[1]!.year = 2032)), '终局区分度：早期没有区分信号的终局数')).toBe('0 / 1');
    expect(metric(run((ds) => (ds.nodes[1]!.year = 2033)), '终局区分度：早期没有区分信号的终局数')).toBe('1 / 1');
    expect(() => run(() => {}, { earlyWindow: [2032, 2027] })).toThrow(/写反/);
  });
  it('一方的上游被另一方完全包含；不越过别的终局的终点节点往上走', () => {
    const r = run((ds) => {
      ds.nodes.push(node('N4', { year: 2045 }), node('N5', { year: 2030 }));
      ds.edges.push(edge('E3', 'N3', 'N4'), edge('E4', 'N5', 'N4'));
      ds.endings.push({ id: 'D2', name: '另一个', family: 'D', nodes: ['N4'] });
    });
    // 全路径：D2 上游 {N4,N3,N5,N2,N1} 包含 D1 的 {N1,N2,N3}；直接指向：D2 走到 N3（D1 的终点节点）就停，{N4,N3,N5} 与 D1 只共 N3
    const ov = r.metrics.find((m) => m.item === '终局上游重合：完全相同的对数 / 一方被另一方完全包含的对数 / 重合度中位数')!;
    expect(ov.value).toBe('0 / 1 / 0.60');
    expect(ov.note).toContain('只看直接指向时为 0 / 0 / 0.20');
    expect(metric(r, '终点节点又通向别的终局的个数')).toBe('1 / 2');
  });
});

describe('体检的项目设置', () => {
  it('按规则编号改级别：年份颠倒提成错误后体检不通过', () => {
    const mutate = (ds: Dataset) => ds.edges.push(edge('E3', 'N3', 'N1', { relation: '抑制' }));
    const plain = run(mutate);
    expect(plain.issues.filter((i) => i.rule === 'edge.reversed').map((i) => i.level)).toEqual(['info']);
    expect(plain.ok).toBe(true);
    const strict = run(mutate, { ruleLevels: { 'edge.reversed': 'error' } });
    expect(strict.issues.filter((i) => i.rule === 'edge.reversed').map((i) => i.level)).toEqual(['error']);
    expect(strict.ok).toBe(false);
    expect(strict.rules.find((x) => x.id === 'edge.reversed')!.level).toBe('error');
    expect(RULES.find((x) => x.id === 'edge.reversed')!.level).toBe('info');
  });
  it('不认识的规则或级别直接报错', () => {
    expect(() => run(() => {}, { ruleLevels: { 'no.such.rule': 'error' } })).toThrow(/不认识的规则/);
    expect(() => loadRuleLevels({ version: 1, rule_levels: { 'edge.reversed': 'fatal' } })).toThrow(/级别不对/);
    expect(() => loadRuleLevels({ version: 2, rule_levels: {} })).toThrow(/版本/);
    expect(loadRuleLevels({ version: 1, rule_levels: { 'graph.push_cycle': 'error' } })).toEqual({ 'graph.push_cycle': 'error' });
    expect(loadRuleLevels({ version: 1 })).toEqual({});
  });
  it('设置写错要说清出处；错误级的规则不能降级', () => {
    expect(() => loadRuleLevels({ version: 1, rule_level: {} })).toThrow(/schema\/validate.json：不认识的键 rule_level/);
    expect(() => loadRuleLevels({ version: 1, rule_levels: null })).toThrow(/rule_levels 应是一个对象/);
    expect(() => loadRuleLevels({ version: 1, rule_levels: { 'id.duplicate': 'info' } })).toThrow(/不能降级/);
    expect(() => run(() => {}, { ruleLevels: { 'id.duplicate': 'warning' } })).toThrow(/不能降级/);
    expect(loadRuleLevels({ version: 1, rule_levels: { 'old.rule': 'error', 'edge.reversed': 'error' } }, '提交 x', { ignoreUnknown: true })).toEqual({ 'edge.reversed': 'error' });
  });
  it('报告里写明哪些级别来自项目设置', () => {
    const r = run((ds) => ds.edges.push(edge('E3', 'N3', 'N1', { relation: '抑制' })), { ruleLevels: { 'edge.reversed': 'warning' } });
    expect(renderMarkdown(r)).toContain('警告（项目设置；默认提示）');
  });
});

describe('只标出、不拦', () => {
  it('尚无迹象却没有来路：只有抑制线进来的也算', () => {
    const r = run((ds) => {
      ds.nodes[0]!.status = '尚无迹象';
      ds.nodes.push(node('N4', { year: 2030 }));
      ds.edges.push(edge('E3', 'N4', 'N1', { relation: '抑制' }));
    });
    expect(r.issues.filter((i) => i.rule === 'node.unstarted_no_incoming').map((i) => i.id)).toEqual(['N1', 'N4']);
    expect(r.issues.find((i) => i.id === 'N4' && i.rule === 'node.unstarted_no_incoming')!.message).toContain('只有抑制出线');
    expect(metric(r, '尚无迹象却没有来路的节点')).toBe('2');
  });
  it('已起步或已达成、但年份晚于 2028；没有任何来路的另报警告', () => {
    const r = run((ds) => (ds.nodes[0]!.year = 2030));
    expect(r.issues.filter((i) => i.rule === 'node.started_late').map((i) => i.id)).toEqual(['N1']);
    expect(r.issues.filter((i) => i.rule === 'node.started_late_no_incoming').map((i) => i.id)).toEqual(['N1']);
    const withInhibit = run((ds) => {
      ds.nodes[1]!.status = '已起步';
      ds.edges.push(edge('E3', 'N3', 'N2', { relation: '抑制' }));
      ds.edges = ds.edges.filter((e) => e.id !== 'E1');
      ds.edges.push(edge('E4', 'N1', 'N3'));
    });
    // N2 只有一条抑制线进来：算“没有前提或促进来路”，但不算“没有任何来路”。
    expect(withInhibit.issues.filter((i) => i.rule === 'node.started_late_no_incoming')).toHaveLength(0);
    expect(withInhibit.issues.find((i) => i.rule === 'node.started_late' && i.id === 'N2')!.message).toContain('没有前提或促进来路');
  });
  it('2040 年以后却判为已起步（含 2040）', () => {
    expect(hits((ds) => Object.assign(ds.nodes[2]!, { status: '已起步' }), 'node.started_after_strict')).toHaveLength(1);
    expect(hits((ds) => Object.assign(ds.nodes[2]!, { status: '已起步', year: 2039 }), 'node.started_after_strict')).toHaveLength(0);
  });
  it('疑似重复：名字相近的标出，同一阶梯上的、已相连的不标', () => {
    const r = run((ds) => {
      ds.nodes.push(node('N4', { name: '富国建成分享渠道网络', year: 2030 }));
      ds.edges.push(edge('E3', 'N4', 'N3'));
    });
    const d = r.issues.filter((i) => i.rule === 'node.duplicate_candidate');
    expect(d).toHaveLength(1);
    expect(d[0]!.message).toMatch(/N1 .*↔ N4/);
    const connected = run((ds) => {
      ds.nodes.push(node('N4', { name: '富国建成分享渠道网络', year: 2030 }));
      ds.edges.push(edge('E3', 'N4', 'N3'), edge('E4', 'N1', 'N4'));
    });
    expect(connected.issues.filter((i) => i.rule === 'node.duplicate_candidate')).toHaveLength(0);
    expect(run(() => {}, { duplicates: false }).metrics.find((m) => m.item === '疑似重复的节点对')!.value).toBe('（未计算）');
  });
});

describe('检查总览的算法', () => {
  it('保留小数时恰在正中取偶数，和团队的 Python 脚本一致', () => {
    expect(fixed(186.25, 1)).toBe('186.2');
    expect(fixed(186.35, 1)).toBe('186.3'); // 186.35 在二进制里略小于正中
    expect(fixed(0.5, 0)).toBe('0');
    expect(fixed(1.5, 0)).toBe('2');
    expect(fixed(154.9666, 1)).toBe('155.0');
    expect(fixed(4.2955, 1)).toBe('4.3');
    expect(fixed(0.0049, 2)).toBe('0.00');
    expect(fixed(-2.5, 0)).toBe('-2');
    expect(fixed(9.96, 1)).toBe('10.0');
  });
  it('长线、可插的阶段成就：⌊(跨度−1)/3⌋，只算前提和促进线', () => {
    const r = run((ds) => {
      ds.nodes.push(node('N4', { year: 2055 }));
      ds.edges.push(edge('E3', 'N1', 'N4'), edge('E4', 'N1', 'N3', { relation: '抑制' }));
      ds.endings[0]!.nodes = ['N3', 'N4'];
    });
    // 跨度：E1 9，E2 5，E3 29，E4 14（抑制）。长线 4 条，其中前提和促进 3 条；可插 ⌊8/3⌋+⌊4/3⌋+⌊28/3⌋ = 2+1+9。
    expect(metric(r, '长线（跨度 ≥ 5 年）')).toBe('4（100%）');
    expect(r.metrics.find((m) => m.item.startsWith('长线（'))!.note).toContain('前提线和促进线 3 条');
    expect(metric(r, '长线中间可插的阶段成就（粗估）')).toBe('12');
    // 平均 57/4 = 14.25 恰在正中，取偶数得 14.2（与 Python 一致）。
    expect(metric(r, '连线跨度：中位 / 平均')).toBe('11.5 / 14.2 年');
  });
  it('全部节点的阶段成就上限：每个节点 ⌊(年份−2026−1)/3⌋，不足一年为 0', () => {
    // 年份 2026、2035、2040 → 0 + 2 + 4
    expect(metric(run(), '全部节点从现在到达成年份、每 3 年补一个阶段成就的上限')).toBe('6');
  });
  it('终局与终点节点', () => {
    const r = run((ds) => ds.endings.push({ id: 'D2', name: '空的', family: 'D', nodes: [] }));
    expect(metric(r, '有终点节点的终局数')).toBe('1 / 2');
    expect(metric(r, '终点节点数')).toBe('1');
  });
  it('有存档的“检查总览”时，附上原表的数值', () => {
    const r = run((ds) => {
      ds.archive = [{ name: '检查总览', rows: [['项目', '数值', '说明'], ['节点数', '3', null], ['　节点类型：门槛', '9', '旧']] }];
    });
    expect(r.metrics.find((m) => m.item === '节点数')!.reference).toBe('3');
    expect(r.metrics.find((m) => m.item === '　节点类型：门槛')!.reference).toBe('9');
  });
});

describe('疑似重复的相似度计算', () => {
  it('与两两暴力比较的结果一致', () => {
    const texts = ['富国建成分享渠道', '富国建成分享渠道网', '机器人进入家庭', '机器人进入千家万户', '全民基本收入', '全民基本收入立法', '', '甲'];
    const bigrams = (s: string) => new Set(Array.from(s).slice(0, -1).map((c, i) => c + Array.from(s)[i + 1]));
    for (const t of [0.3, 0.5, 0.6, 0.8]) {
      const brute: string[] = [];
      for (let i = 0; i < texts.length; i++) {
        for (let j = i + 1; j < texts.length; j++) {
          const a = bigrams(texts[i]!);
          const b = bigrams(texts[j]!);
          const inter = [...a].filter((x) => b.has(x)).length;
          const union = a.size + b.size - inter;
          if (union > 0 && inter / union >= t) brute.push(`${i}-${j}`);
        }
      }
      const fast = similarPairs(texts, t).map((p) => `${p.a}-${p.b}`).sort();
      expect(fast, `阈值 ${t}`).toEqual(brute.sort());
    }
  });
});

describe('报告', () => {
  it('Markdown 报告有结论、检查总览、规则一览和问题清单', () => {
    const r = run((ds) => (ds.nodes[0]!.category = '瞎写'));
    const md = renderMarkdown(r, { preface: ['- 数据：测试'] });
    expect(md).toContain('# 体检报告');
    expect(md).toContain('不通过：错误 1 项');
    expect(md).toContain('## 一、检查总览');
    expect(md).toContain('不在词表里（`field.enum`） | 1 |');
    expect(md).toContain('瞎写');
    expect(renderConsole(r)).toContain('体检不通过');
  });
});
