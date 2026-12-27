import { describe, expect, it } from 'vitest';
import {
  applyDraft,
  buildChangeList,
  canonical,
  diffSides,
  diffTokens,
  edgeOrder,
  hashText,
  parseChangeList,
  parseChangeLog,
  parseCheckHints,
  safeUrl,
  textDiff,
  ChangeListError,
  FINGERPRINT,
  type ChangeList,
  type ChangeSource,
  type Dataset,
  type DraftOp,
  type Rec,
} from '../src/index.ts';
import { cleanDataset, edge, node, realSchema } from './helpers.ts';

const schema = realSchema();
const SRC: ChangeSource = { kind: 'file', ref: 't', title: '测试', before: { label: '甲' }, after: { label: '乙' } };
const clone = (ds: Dataset): Dataset => JSON.parse(JSON.stringify(ds)) as Dataset;

/** 改前：在 cleanDataset 上加几个节点和线，好让每种卡、每条规则提示都出现一次。 */
function before(): Dataset {
  const ds = cleanDataset();
  ds.nodes.push(
    node('N4', { name: '某国开始试点', year: 2030 }),
    node('N5', { name: '试点扩大到全国', year: 2033 }),
    node('N6', { name: '要整个删掉的节点', year: 2036 }),
    node('N7', { name: '要并进 N1 的节点', year: 2037 }),
    node('N8', { name: '要挪年份的节点', year: 2040 }),
  );
  ds.edges.push(
    edge('E3', 'N4', 'N5', { basis_type: '文献', basis: '某篇报告' }),
    edge('E4', 'N5', 'N3'),
    edge('E5', 'N6', 'N3', { relation: '抑制' }),
    edge('E6', 'N7', 'N2', { relation: '抑制' }),
    edge('E7', 'N2', 'N8', { change_log: '导入' }),
  );
  ds.endings[0]!.nodes = ['N3', 'N8'];
  ds.tombstones = [{ kind: '节点', id: 'N0', content: '早就删了', action: '删除', change_log: '很早以前', source: '主表' }];
  ds.sources = [{ id: 'S1', type: '时间线事件', title: '旧文献', year: 2020 }];
  return ds;
}

/** 改后：每种改动各来一处。 */
function after(): Dataset {
  const ds = clone(before());
  const drop = (list: Rec[], id: string) => list.splice(list.findIndex((r) => r.id === id), 1);
  // 删线 E3（团队给过依据、没换新线、两头再也走不通；N4 断了去路、N5 断了来路）。
  drop(ds.edges, 'E3');
  // 删节点 N6（连带删 E5），把 N7 并进 N1（E6 改连到 N1）。
  drop(ds.nodes, 'N6');
  drop(ds.edges, 'E5');
  drop(ds.nodes, 'N7');
  ds.edges.find((e) => e.id === 'E6')!.from = 'N1';
  // N8 推后 4 年；E7 改了关系，改动记录里接了一段「请负责人确认」。
  ds.nodes.find((n) => n.id === 'N8')!.year = 2044;
  Object.assign(ds.edges.find((e) => e.id === 'E7')!, { relation: '抑制', change_log: '导入；复查（2026-12-25）：改成抑制，请负责人确认' });
  // 新节点 N9（现状已起步），带两条新线；旧节点之间一条细化来的新线；E2 换成 E11。
  ds.nodes.push(node('N9', { name: '新加的节点', year: 2038, status: '已起步', agent_reason: '这条把握低，先放着', change_log: '后期加密（2026-12-20）：补节点；未经独立复核' }));
  ds.edges.push(edge('E8', 'N9', 'N3', { relation: '前提' }), edge('E9', 'N2', 'N9'), edge('E10', 'N1', 'N8', { refined_from: 'E1' }));
  drop(ds.edges, 'E2');
  ds.edges.push(edge('E11', 'N2', 'N3', { refined_from: 'E2' }));
  ds.endings[0]!.nodes = ['N3'];
  ds.tombstones.push(
    { kind: '节点', id: 'N6', content: '要整个删掉的节点', action: '删除', change_log: '死路清理（2026-12-22）：删掉；代理判断：没有后果', source: '死路清理' },
    { kind: '连线', id: 'E5', content: 'N6 抑制 N3', action: '删除', change_log: '端点删除（N6）', source: '死路清理' },
    { kind: '节点', id: 'N7', content: '要并进 N1 的节点', action: '合并', merged_into: 'N1', change_log: '和 N1 是一回事', source: '死路清理' },
    { kind: '连线', id: 'E3', content: 'N4 促进 N5', action: '删除', change_log: '时间顺序修正（2026-12-21）：删掉；把握低', source: '时间顺序修正' },
    { kind: '连线', id: 'E2', content: 'N2 前提 N3', action: '删除', change_log: '换成 E11', source: '硬接清理' },
    { kind: '连线', id: 'E99', content: 'N1 促进 N9', action: '删除', change_log: '中间加过又删了', source: '终局连线' },
  );
  ds.sources = [
    { id: 'S1', type: '时间线事件', title: '旧文献（改了题目）', year: 2020 },
    { id: 'S2', type: '时间线事件', title: '新节点引的文献', year: 2024, url: 'https://example.org/a' },
    { id: 'S3', type: '时间线事件', title: '旧节点引的文献', year: 2023 },
    { id: 'S4', type: '时间线事件', title: '没人引的文献', year: 2020, url: 'javascript:alert(1)' },
  ];
  ds.citations = [
    { id: 'CIT1', source: 'S3', target: 'N2', use: '现状证据', status: '待核实' },
    { id: 'CIT2', source: 'S2', target: 'N9', use: '现状证据', status: '待核实' },
  ];
  return ds;
}

const build = (a: Dataset, b: Dataset, extra: Partial<Parameters<typeof buildChangeList>[0]> = {}) => buildChangeList({ before: a, after: b, schema, source: SRC, generatedAt: '2026-12-26T00:00:00Z', ...extra });
const card = (l: ChangeList, key: string) => l.cards.find((c) => c.key === key)!;
const codes = (l: ChangeList, key: string) => card(l, key).hints.map((h) => h.code).sort();

describe('修改清单：分卡', () => {
  const l = build(before(), after());

  it('增删改的个数', () => {
    expect(l.counts.nodes).toEqual({ before: 8, after: 7, added: 1, modified: 1, removed: 2 });
    expect(l.counts.edges).toEqual({ before: 7, after: 8, added: 4, modified: 2, removed: 3 });
    expect(l.counts.endings.modified).toBe(1);
    expect(l.counts.tombstones).toEqual({ before: 1, after: 7, added: 6, removed: 0 });
    expect(l.counts.sources).toMatchObject({ added: 3, modified: 1 });
    expect(l.counts.citations).toMatchObject({ added: 2 });
  });

  it('每条改动过的记录至少有一张卡盖到（节点、连线、终局、墓碑、文献、引用）', () => {
    const seen = new Set(l.cards.flatMap((c) => c.records.map((r) => (r.kind === 'tombstone' ? `tombstone:${r.n}` : `${r.kind}:${r.id}`))));
    const all = [
      ...['N6', 'N7', 'N8', 'N9'].map((x) => `node:${x}`),
      ...['E2', 'E3', 'E5', 'E6', 'E7', 'E8', 'E9', 'E10', 'E11'].map((x) => `edge:${x}`),
      'ending:D1',
      ...['S1', 'S2', 'S3', 'S4'].map((x) => `source:${x}`),
      'citation:CIT1',
      'citation:CIT2',
      ...[0, 1, 2, 3, 4, 5].map((n) => `tombstone:${n}`),
    ];
    expect(all.filter((k) => !seen.has(k))).toEqual([]);
    expect(l.changed).toBe(all.length);
  });

  it('卡的种类和内容', () => {
    const t = Object.fromEntries(l.cards.map((c) => [c.key, c.type]));
    expect(t).toEqual({
      N9: 'node-added',
      N6: 'node-removed',
      N7: 'node-removed',
      N8: 'node-year',
      E3: 'edge-removed',
      E2: 'edge-removed',
      E7: 'edge-modified',
      E10: 'edge-added',
      'ending:D1': 'ending',
      'refs:N2': 'refs',
      'sources:时间线事件:2020': 'sources',
      'tomb:+5': 'tombstone',
    });
    // 新节点：连着它的新线、挂在它上面的引用和文献
    expect(card(l, 'N9').records.map((r) => r.id)).toEqual(['N9', 'E9', 'E8', 'CIT2', 'S2']);
    expect(card(l, 'N9').links).toEqual({ in: ['E9'], out: ['E8'] });
    // 删掉的节点：连带删的线和墓碑；并掉的：并进了谁、改连的线
    expect(card(l, 'N6').records.map((r) => r.id)).toEqual(['N6', 'E5', 'N6', 'E5']);
    expect(card(l, 'N6').summary).toBe('整个删掉，连带删了 1 条线');
    expect(card(l, 'N7')).toMatchObject({ mergedInto: 'N1', summary: '并进 N1，1 条线改连到 N1' });
    expect(card(l, 'N7').records.map((r) => `${r.kind}:${r.id}`)).toContain('edge:E6');
    // 删线：换成了谁、删后还通不通
    expect(card(l, 'E2')).toMatchObject({ replaced: ['E11'], summary: '换成 E11' });
    expect(card(l, 'E3').path).toBeNull();
    expect(card(l, 'E3').summary).toBe('直接删掉');
    expect(card(l, 'E10')).toMatchObject({ refined: 'E1', summary: '由 E1 细化而来，原线保留' });
    expect(card(l, 'ending:D1').terminals).toEqual({ before: ['N3', 'N8'], after: ['N3'] });
    expect(card(l, 'refs:N2').records.map((r) => r.id)).toEqual(['CIT1', 'S3']);
    // 「为什么这样改」从墓碑的改动记录、改动记录新接上的那一段里取
    expect(card(l, 'N6').why).toEqual({ stage: '死路清理', text: '删掉', ai: '没有后果' });
    expect(card(l, 'E7').why).toEqual({ stage: '复查', text: '改成抑制，请负责人确认' });
    expect(card(l, 'N9').why).toMatchObject({ stage: '后期加密', text: '补节点', ai: '这条把握低，先放着' });
    // 卡片自带相连节点的名字、年份
    expect(l.nodes.N4).toMatchObject({ name: '某国开始试点', year: 2030, st: 0 });
    expect(l.nodes.N8).toMatchObject({ y0: 2040, year: 2044, st: 2 });
    expect(l.edges.E3).toMatchObject({ from: 'N4', rel: '促进', to: 'N5', st: 3, basis_type: '文献' });
  });

  it('总览：每组每年的节点数、连带影响、未经独立复核的总数', () => {
    expect(l.years.groups).toEqual(['1 经济与分配']);
    const sum = (g: number[][]) => g.flat().reduce((a, b) => a + b, 0);
    expect([sum(l.years.before), sum(l.years.after), sum(l.years.added), sum(l.years.modified)]).toEqual([8, 7, 1, 1]);
    expect(l.unreviewed).toBe(1);
    expect(l.alerts).toEqual([]);
  });
});

describe('修改清单：规则提示（第 3 节那张表）', () => {
  const l = build(before(), after(), { hints: [{ record: 'E8', grade: 'invalid', reason: '前提说不通', issue: '方向反了' }], mainTouched: new Set(['edge:E7']) });
  it('每条规则提示落在对的卡上，写明是谁说的', () => {
    expect(codes(l, 'ending:D1')).toEqual(['ending-terminal']);
    expect(card(l, 'ending:D1').hints[0]!.text).toBe('终局 D1 的终点节点少了 N8');
    expect(codes(l, 'E3')).toEqual(['evidence-cut', 'lost-in', 'lost-out', 'low-confidence']);
    expect(card(l, 'E3').hints.find((h) => h.code === 'lost-out')).toMatchObject({ by: 'rule', about: 'N4' });
    expect(card(l, 'E3').hints.find((h) => h.code === 'low-confidence')).toMatchObject({ by: 'drafter' });
    expect(codes(l, 'N6')).toEqual(['node-removed']);
    expect(codes(l, 'N7')).toEqual([]); // 并掉的不算「整个删掉」
    expect(codes(l, 'N8')).toEqual(['year-shift']);
    expect(card(l, 'N8').hints[0]!.text).toBe('年份推后了 4 年（2040 → 2044）');
    expect(codes(l, 'E7')).toEqual(['ask-owner', 'main-moved', 'relation-changed']);
    expect(card(l, 'E7').hints.find((h) => h.code === 'ask-owner')!.by).toBe('ask');
    expect(codes(l, 'N9')).toEqual(['check-invalid', 'low-confidence', 'status-started']);
    // 抽查意见点名了卡片里的一条线：带上 ref（界面给「同意，只把 E8 标成有问题」）
    expect(card(l, 'N9').hints.find((h) => h.code === 'check-invalid')).toMatchObject({ by: 'check', grade: 'invalid', ref: 'E8', text: 'E8 抽查判为不成立（方向反了）：前提说不通' });
    // 没被点名的卡没有提示
    expect(codes(l, 'E10')).toEqual([]);
  });

  it('抽查意见带指纹时只认那一处改动：内容改过就不再挂', () => {
    const fp = card(l, 'N9').records.find((r) => r.id === 'E8')!.fp;
    const b2 = after();
    b2.edges.find((e) => e.id === 'E8')!.reason = '改过的理由';
    const l2 = build(before(), b2, { hints: [{ record: 'E8', grade: 'weak', reason: '偏弱', fp }] });
    expect(codes(l2, 'N9')).not.toContain('check-weak');
    const l3 = build(before(), after(), { hints: [{ record: 'E8', grade: 'weak', reason: '偏弱', fp }] });
    expect(codes(l3, 'N9')).toContain('check-weak');
  });

  it('编号重复、墓碑变少在最上面报红；字段表改了写明', () => {
    const b = after();
    b.nodes.push(node('N9', { name: '重复的 N9' }));
    b.tombstones.shift();
    const x = build(before(), b, { schemaChanged: ['schema/vocab.json'] });
    expect(x.alerts.map((a) => [a.level, a.code])).toEqual([
      ['error', 'duplicate-id'],
      ['error', 'tombstones-shrank'],
      ['info', 'schema-changed'],
    ]);
    expect(x.cards.find((c) => c.key === 'tomb:-0')).toBeTruthy();
  });

  it('体检：只列改后新带来的问题', () => {
    const issue = (id: string) => ({ rule: 'edge.reversed', level: 'warning' as const, id, message: `${id} 年份颠倒` });
    const x = build(before(), after(), { issues: { before: [issue('E1')], after: [issue('E1'), issue('E9')] } });
    expect(x.checked).toBe(true);
    expect(x.issues.map((i) => i.id)).toEqual(['E9']);
    expect(x.issuesTotal).toBe(1);
  });
});

describe('修改清单：指纹', () => {
  const ops: DraftOp[] = [
    { op: 'add', kind: 'node', id: '+N1', record: node('+N1', { name: '草稿里的新节点', threshold: '+N2' }) },
    { op: 'add', kind: 'node', id: '+N2', record: node('+N2', { name: '它的门槛（也是新的）' }) },
    { op: 'add', kind: 'edge', id: '+E1', record: edge('+E1', '+N1', 'N3', { relation: '前提' }) },
    { op: 'set', kind: 'node', id: 'N2', fields: { year: { before: 2035, after: 2036 } } },
    { op: 'delete', kind: 'edge', id: 'E1', reason: '不成立' },
  ];
  const fpsOf = (l: ChangeList) => l.cards.map((c) => [c.type, c.fp, c.records.map((r) => r.fp).join(',')]).sort();

  it('同一处改动，在草稿里和发布以后（编号变了）指纹一样', () => {
    const base = cleanDataset();
    const draft = applyDraft(base, ops, schema);
    // 发布时 main 上多了一条墓碑占掉了号：新节点拿到的正式编号不一样。
    const main = clone(base);
    main.tombstones.push({ kind: '节点', id: 'N50', content: '别处删的', action: '删除' }, { kind: '连线', id: 'E50', content: '别处删的', action: '删除' });
    const published = applyDraft(main, ops, schema);
    expect(draft.ids['+N1']).toBe('N4');
    expect(published.ids['+N1']).toBe('N51');
    const a = build(base, draft.ds, { source: { ...SRC, kind: 'draft' }, temp: Object.fromEntries(Object.entries(draft.ids).map(([t, f]) => [f, t])) });
    const b = build(main, published.ds, { source: { ...SRC, kind: 'version' } });
    expect(fpsOf(a)).toEqual(fpsOf(b));
    expect(a.cards.find((c) => c.key === 'N4')!.records[0]!.temp).toBe('+N1');
    for (const c of a.cards) {
      expect(c.fp).toMatch(FINGERPRINT);
      for (const r of c.records) expect(r.fp).toMatch(FINGERPRINT);
    }
  });

  it('PR 里和并入以后一样；来源、时间、改动记录不进指纹（只改了改动记录的除外）', () => {
    const a = build(before(), after(), { source: { ...SRC, kind: 'pr' }, generatedAt: '2026-01-01T00:00:00Z' });
    const merged = after();
    for (const r of [...merged.nodes, ...merged.edges]) if (r.id === 'N9' || r.id === 'E7') r.change_log = `${String(r.change_log ?? '')}；合并前复查（2026-12-26）：看过`;
    for (const t of merged.tombstones.slice(1)) t.source = '别的来源';
    const b = build(before(), merged, { source: { ...SRC, kind: 'version' } });
    expect(fpsOf(a)).toEqual(fpsOf(b));
    // 只改了改动记录：指纹由改动记录算，两种改法不一样
    const onlyLog = (log: string) => {
      const x = before();
      x.edges.find((e) => e.id === 'E4')!.change_log = log;
      return build(before(), x).cards.find((c) => c.key === 'E4')!.fp;
    };
    expect(onlyLog('甲')).not.toBe(onlyLog('乙'));
  });

  it('内容变了指纹就变；新节点的一条线改了，它的卡就要重看', () => {
    const a = build(before(), after());
    const x = after();
    x.edges.find((e) => e.id === 'E8')!.reason = '换了一个理由';
    const b = build(before(), x);
    const cardA = a.cards.find((c) => c.key === 'N9')!;
    const cardB = b.cards.find((c) => c.key === 'N9')!;
    expect(cardB.fp).not.toBe(cardA.fp);
    expect(cardB.records[0]!.fp).toBe(cardA.records[0]!.fp); // 节点本身没变
    // 新节点自己改一个字：连着它的新线的指纹也变（线的一头用节点的指纹代替编号）
    const y = after();
    y.nodes.find((n) => n.id === 'N9')!.criteria = '改了一个字';
    const c = build(before(), y);
    const e8 = (l: ChangeList) => l.cards.find((k) => k.key === 'N9')!.records.find((r) => r.id === 'E8')!.fp;
    expect(e8(c)).not.toBe(e8(a));
    // 旧记录的改后值变了
    const z = after();
    z.nodes.find((n) => n.id === 'N8')!.year = 2045;
    expect(build(before(), z).cards.find((k) => k.key === 'N8')!.fp).not.toBe(a.cards.find((k) => k.key === 'N8')!.fp);
  });

  it('散列和规范写法是确定的', () => {
    expect(hashText('甲')).toBe(hashText('甲'));
    expect(hashText('甲')).not.toBe(hashText('乙'));
    expect(hashText('x')).toMatch(FINGERPRINT);
    expect(canonical({ b: 1, a: [2, 'x'], c: '', d: null })).toBe('{"a":[2,"x"],"b":1}');
  });
});

describe('逐字对比、改动记录', () => {
  it('还原得出改前改后；汉字不拆开；夹在两处改动之间的一两个字并进改动', () => {
    for (const [a, b] of [
      ['年份颠倒；持续型', '持续型'],
      ['', '新写的'],
      ['删光', ''],
      ['前沿 AI 的进步速度明显放缓', '前沿 AI 的综合能力增速明显放缓'],
      ['😀甲乙', '😀甲丙'],
    ]) {
      const d = textDiff(a!, b!);
      expect(diffSides(d)).toEqual({ before: a, after: b });
    }
    expect(textDiff('导入', '导入；后来接了一段')).toEqual([
      ['=', '导入'],
      ['+', '；后来接了一段'],
    ]);
    expect(textDiff('甲乙丙丁', '戊乙丙己')).toEqual([
      ['-', '甲乙丙丁'],
      ['+', '戊乙丙己'],
    ]);
  });

  it('编号、数字、英文单词各算一个整体，不从中间拆开', () => {
    expect(textDiff('（N180 只管未发布模型）', '（N3730 只管未发布模型）')).toEqual([
      ['=', '（'],
      ['-', 'N180'],
      ['+', 'N3730'],
      ['=', ' 只管未发布模型）'],
    ]);
    expect(textDiff('N180', 'N1805')).toEqual([
      ['-', 'N180'],
      ['+', 'N1805'],
    ]);
    expect(textDiff('漏损率降到 12.5%，之后保持', '漏损率降到 12.8%，之后保持')).toEqual([
      ['=', '漏损率降到 '],
      ['-', '12.5%'],
      ['+', '12.8%'],
      ['=', '，之后保持'],
    ]);
    expect(diffTokens('E431、C6 和 GPT-4.5（2025-05-15）要 1,000 亿，model 降 3％，+N1')).toEqual(['E431', '、', 'C6', ' ', '和', ' ', 'GPT-4.5', '（', '2025-05-15', '）', '要', ' ', '1,000', ' ', '亿', '，', 'model', ' ', '降', ' ', '3％', '，', '+N1']);
    // 真实数据里的那一句（E446 的注意栏）
    const d = textDiff('N180 只管“未发布模型的权重”，此处按闭源模型理解', '起点 N3730 是 N180 的第 3 级台阶。N3730 只管“未发布模型的权重”，此处按闭源模型理解');
    for (const [, t] of d) expect(t).not.toMatch(/^\d|N$/);
  });

  it('改动记录拆成阶段、做了什么、AI 的判断，去掉「未经独立复核」', () => {
    expect(parseChangeLog('终局连线（2026-12-25）：删掉这条；代理判断：两者无关；未经独立复核')).toEqual({ stage: '终局连线', text: '删掉这条', ai: '两者无关' });
    expect(parseChangeLog('只有一句话')).toEqual({ text: '只有一句话' });
  });
});

describe('年份先后：顺的、维持线、真的倒着分开', () => {
  it('持续型节点上晚来的促进、抑制线是维持线，前提线仍算倒；互斥线、缺年份的不比', () => {
    expect(edgeOrder('促进', 2030, 2035, false)).toBe('ok');
    expect(edgeOrder('促进', 2035, 2035, false)).toBe('ok');
    expect(edgeOrder('促进', 2040, 2035, false)).toBe('late');
    expect(edgeOrder('促进', 2040, 2035, true)).toBe('keeps');
    expect(edgeOrder('抑制', 2040, 2035, true)).toBe('keeps');
    expect(edgeOrder('前提', 2040, 2035, true)).toBe('late');
    expect(edgeOrder('互斥', 2040, 2035, false)).toBe('none');
    expect(edgeOrder('促进', undefined, 2035, false)).toBe('none');
  });

  /** N1 2030、N4 2040、N5 2035（持续型）、N6 2035。 */
  const base = () => {
    const ds = cleanDataset();
    ds.nodes.push(node('N4', { name: '晚来的事', year: 2040 }), node('N5', { name: '一直没改善', year: 2035, note: '持续型；要保持' }), node('N6', { name: '一次性的事', year: 2035 }), node('N7', { name: '写着不标的', year: 2035, note: '不标持续型' }));
    ds.edges.push(edge('E3', 'N4', 'N5', { relation: '抑制' }), edge('E4', 'N4', 'N5', { relation: '前提' }), edge('E5', 'N4', 'N6', { relation: '抑制' }), edge('E6', 'N4', 'N7'), edge('E7', 'N1', 'N6'), edge('E8', 'N4', 'N6', { relation: '互斥' }));
    return ds;
  };

  it('删之前倒着的线提示先挪年份、再换台阶；维持线、互斥线、顺的线不提示；按改前的年份和注意栏算', () => {
    const b = base();
    b.edges = b.edges.filter((e) => !['E3', 'E4', 'E5', 'E6', 'E7', 'E8'].includes(String(e.id)));
    // 改后把年份挪顺了、把持续型的标记去掉了：不影响按改前算。
    b.nodes.find((n) => n.id === 'N4')!.year = 2030;
    b.nodes.find((n) => n.id === 'N5')!.note = '要保持';
    const l = build(base(), b);
    const hit = l.cards.filter((c) => c.hints.some((h) => h.code === 'removed-for-order')).map((c) => c.key);
    expect(hit.sort()).toEqual(['E4', 'E5', 'E6']);
    expect(card(l, 'E5').hints.find((h) => h.code === 'removed-for-order')).toEqual({ by: 'rule', code: 'removed-for-order', text: '删之前它的年份是倒着的（2040 → 2035）。关系要是说得通，先看能不能挪年份或换个台阶，不必删。' });
    expect(l.nodes.N5).toMatchObject({ keep0: true });
    expect(l.nodes.N5!.keep).toBeUndefined();
  });

  it('删除理由说的是别的事的，不提示；没写理由、理由说的就是年份的，照样提示', () => {
    const hit = (log?: string) => {
      const b = base();
      b.edges = b.edges.filter((e) => e.id !== 'E5');
      if (log !== undefined) b.tombstones.push({ kind: '连线', id: 'E5', content: 'N4 抑制 N6', action: '删除', change_log: log, source: '逐条复核' });
      return codes(build(base(), b), 'E5').includes('removed-for-order');
    };
    expect(hit()).toBe(true);
    expect(hit('未经独立复核')).toBe(true);
    expect(hit('逐条复核（2026-12-26）：年份颠倒，删去；未经独立复核')).toBe(true);
    expect(hit('时间顺序修正（2026-12-25）：删掉；代理判断：说不通')).toBe(true);
    expect(hit('逐条复核（2026-12-26）：删去；代理判断：起点晚于终点')).toBe(true);
    expect(hit('逐条复核（2026-12-26）：和 E7 说的是同一件事；未经独立复核')).toBe(false);
    // 「原依据」后面抄的是原线的出处，里面的年份不算理由
    expect(hit('逐条复核（2026-12-26）：方向说不准；原依据（历史先例）：某报告称这一年份的数字早于预期')).toBe(false);
  });

  it('节点整个删掉、连带删的倒着的线：提示在节点卡上，写明是哪条', () => {
    const b = base();
    b.nodes = b.nodes.filter((n) => n.id !== 'N4');
    b.edges = b.edges.filter((e) => e.from !== 'N4');
    const h = card(build(base(), b), 'N4').hints.filter((x) => x.code === 'removed-for-order');
    expect(h.map((x) => x.ref)).toEqual(['E4', 'E5', 'E6']);
    expect(h[0]!.text).toMatch(/^E4 删之前它的年份是倒着的/);
  });

  it('换了起点或终点的线：记下原来的两头，标题写清楚；原来那头的卡上列出改接走的线', () => {
    const b = base();
    Object.assign(b.edges.find((e) => e.id === 'E5')!, { from: 'N1', relation: '促进' });
    b.nodes.find((n) => n.id === 'N4')!.year = 2041;
    const l = build(base(), b);
    expect(l.edges.E5).toMatchObject({ from: 'N1', from0: 'N4', rel: '促进', rel0: '抑制', to: 'N6' });
    expect(l.edges.E5!.to0).toBeUndefined();
    expect(card(l, 'E5').summary).toBe(`起点从〈晚来的事〉换成〈${l.nodes.N1!.name}〉，关系从「抑制」改成「促进」`);
    expect(l.nodes.N4).toMatchObject({ y0: 2040, year: 2041 });
    expect(card(l, 'N4').moved).toEqual(['E5']);
    const back = parseChangeList(JSON.stringify(l));
    expect(back.edges.E5).toEqual(l.edges.E5);
    expect(back.nodes.N5).toMatchObject({ keep: true });
    expect(back.cards.find((c) => c.key === 'N4')!.moved).toEqual(['E5']);
  });
});

describe('读外来的清单文件', () => {
  const l = build(before(), after());
  it('自己出的清单读得回来；链接只认 http、https', () => {
    const back = parseChangeList(JSON.stringify(l));
    expect(back.cards.length).toBe(l.cards.length);
    expect(back.counts).toEqual(l.counts);
    expect(back.sources.S2!.url).toBe('https://example.org/a');
    expect(back.sources.S4!.url).toBeUndefined();
    expect(l.sources.S4!.url).toBe('javascript:alert(1)'); // 生成器原样写；读的一方去掉
    expect(safeUrl('javascript:alert(1)')).toBe('');
    expect(safeUrl(' https://x.org/a b')).toBe('https://x.org/a%20b');
  });

  it('格式不对的明白报错', () => {
    const bad = (x: unknown) => () => parseChangeList(typeof x === 'string' ? x : JSON.stringify(x));
    expect(bad('{oops')).toThrow('不是 JSON');
    expect(bad({ format: 'x' })).toThrow('不是修改清单');
    expect(bad({ ...l, version: 99 })).toThrow('比这个网站认得的');
    expect(bad({ ...l, cards: [{ ...l.cards[0], fp: '<script>' }] })).toThrow(/第 1 张卡.*指纹格式不对/);
    expect(bad({ ...l, cards: [{ ...l.cards[0], type: 'evil' }] })).toThrow(ChangeListError);
    // 脚本文字当纯文字留着（显示时由界面转义），不会被执行，也不会让读取失败
    const x = parseChangeList(JSON.stringify({ ...l, source: { ...l.source, title: '<img src=x onerror=alert(1)>', url: 'data:text/html,hi' } }));
    expect(x.source.title).toBe('<img src=x onerror=alert(1)>');
    expect(x.source.url).toBeUndefined();
  });

  it('抽查意见文件：JSON 数组或 JSONL，格式不对的行报出是第几行', () => {
    expect(parseCheckHints('[{"record":"E1","grade":"不成立","reason":"说不通"}]')).toEqual([{ record: 'E1', grade: 'invalid', reason: '说不通' }]);
    expect(parseCheckHints('{"record":"E1","grade":"weak","reason":"弱"}\n\n{"record":"N2","grade":"偏弱","why":"也弱","issue":"年份"}')).toEqual([
      { record: 'E1', grade: 'weak', reason: '弱' },
      { record: 'N2', grade: 'weak', reason: '也弱', issue: '年份' },
    ]);
    expect(() => parseCheckHints('{"record":"E1","grade":"weak"}\n{oops')).toThrow('第 2 行');
    expect(() => parseCheckHints('[{"record":"E1","grade":"bad"}]')).toThrow('grade');
  });
});
