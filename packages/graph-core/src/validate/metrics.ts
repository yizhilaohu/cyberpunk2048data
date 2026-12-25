/**
 * 检查总览：按团队“检查总览”表的项目逐项计算，项目名和数值写法都照原表，方便逐项对照。
 * 每一项怎么算写在旁边的注释里；口径是按原表“说明”栏反推、再用数据验证过的。
 */
import { getId, getInt, getStr, type ArchivedSheet } from '../model.ts';
import { compareIds } from '../ids.ts';
import { isExclusion } from '../graph.ts';
import { INHIBIT, PUSH_RELATIONS, REVERSED_MARK, STARTED, UNSTARTED, type Ctx } from './context.ts';
import type { Metric, MetricComparison, TimelineEvent } from './types.ts';
import { structureMetrics, structureOf } from './structure.ts';
import { fixed, median, num, pct } from './format.ts';

export { fixed } from './format.ts';

export function computeMetrics(ctx: Ctx, opts: { inputLabel?: string | undefined; timeline?: TimelineEvent[] | undefined; duplicatePairs: number }): Metric[] {
  const { ds, index, opts: o } = ctx;
  const nodes = ds.nodes;
  const edges = ds.edges;
  const N = nodes.length;
  const m: Metric[] = [];
  const add = (item: string, value: string | number, note?: string) => m.push({ item, value: String(value), note });
  const [y0, y1] = o.yearRange;
  const years = y1 - y0 + 1;

  add('输入文件', opts.inputLabel ?? '（数据集）', '节点表“节点”，连线表“连线”');
  add('节点数', N);
  const bothEnds = edges.filter((e) => index.nodeById.has(getStr(e, 'from') ?? '') && index.nodeById.has(getStr(e, 'to') ?? '')).length;
  add('连线数', edges.length, `其中两端都在节点表里的 ${bothEnds} 条`);
  const typeCount = new Map<string, number>();
  for (const n of nodes) typeCount.set(ctx.nodeType(n), (typeCount.get(ctx.nodeType(n)) ?? 0) + 1);
  for (const t of ['里程碑', '事件', '门槛']) add(`　节点类型：${t}`, typeCount.get(t) ?? 0, '没填节点类型的旧节点按“门槛”算');

  // 每年节点数：按粗略年份，在年份范围内逐年计数。
  const perYear = new Map<number, number>();
  for (let y = y0; y <= y1; y++) perYear.set(y, 0);
  for (const n of nodes) {
    const y = getInt(n, 'year');
    if (y !== undefined && perYear.has(y)) perYear.set(y, perYear.get(y)! + 1);
  }
  const counts = [...perYear.values()];
  const total = counts.reduce((a, b) => a + b, 0);
  const avg = total / years;
  add('每年节点数：平均', fixed(avg, 1), `${y0}–${y1} 共 ${years} 年，按“粗略年份”计`);
  add('每年节点数：最少 / 中位 / 最多', `${Math.min(...counts)} / ${num(median(counts))} / ${Math.max(...counts)}`);
  add('达到每年目标的年份数', `${counts.filter((c) => c >= o.yearlyTarget).length} / ${years}`, `目标每年 ${o.yearlyTarget} 个`);
  const emptyYears = [...perYear].filter(([, c]) => c === 0).map(([y]) => y);
  add('一个节点都没有的年份', emptyYears.length === 0 ? '无' : emptyYears.join('、'));
  add('离目标还差的节点总数', counts.reduce((a, c) => a + Math.max(0, o.yearlyTarget - c), 0), '各年“还差”之和');

  const cat = new Map<string, number>();
  for (const n of nodes) {
    const c = getStr(n, 'category') ?? '';
    cat.set(c, (cat.get(c) ?? 0) + 1);
  }
  const capDeploy = (cat.get('能力') ?? 0) + (cat.get('落地') ?? 0);
  const rules = cat.get('规则') ?? 0;
  add('类别构成：能力＋落地 / 规则 / 其余四类', `${pct(capDeploy, N)} / ${pct(rules, N)} / ${pct(N - capDeploy - rules, N)}`, '按“类别”计');

  const round = (n: (typeof nodes)[number]) => {
    const y = getInt(n, 'year');
    return y !== undefined && y % 5 === 0;
  };
  add('粗略年份落在逢五逢十年份的比例', pct(nodes.filter(round).length, N), `${years} 年里逢五逢十的年份占 ${pct(counts.length === 0 ? 0 : [...perYear.keys()].filter((y) => y % 5 === 0).length, years)}；明显高于这个比例说明年份是凑整估的`);
  const added = nodes.filter((n) => (getStr(n, 'origin') ?? '原有') !== '原有');
  add('新增节点（来源做法不是“原有”）里逢五逢十的比例', pct(added.filter(round).length, added.length), `新增节点 ${added.length} 个，其中逢五逢十 ${added.filter(round).length} 个；建议不超过 25%`);
  add('没写年份或认不出年份的节点', nodes.filter((n) => getInt(n, 'year') === undefined).length);
  add('年份在范围之外的节点', nodes.filter((n) => {
    const y = getInt(n, 'year');
    return y !== undefined && (y < y0 || y > y1);
  }).length);

  const noDir = nodes.filter((n) => getStr(n, 'direction') === undefined).length;
  add('没挂技术方向的节点', `${noDir}（${pct(noDir, N)}）`, '主方向（“年表技术方向”栏）为空');
  const used = new Map<string, number>();
  for (const n of nodes) {
    const d = getStr(n, 'direction');
    if (d !== undefined) used.set(d, (used.get(d) ?? 0) + 1);
  }
  if (ctx.taxonomy) {
    const tax = ctx.taxonomy;
    const industry = [...tax.directions].filter(([, d]) => d.line === 'industry').map(([id]) => id);
    const legacyInUse = [...tax.legacy.keys()].filter((k) => used.has(k));
    const universe = [...industry, ...legacyInUse];
    const empty = universe.filter((d) => !used.has(d));
    const social = [...tax.directions].filter(([, d]) => d.line !== 'industry').map(([id]) => id);
    const socialEmpty = social.filter((d) => !used.has(d));
    add(
      '一个节点都没有的技术方向',
      `${empty.length} / ${universe.length}`,
      `按产业线 ${industry.length} 个技术方向加仍在用的旧编号 ${legacyInUse.length} 个统计（原表口径）${empty.length > 0 ? `；空的：${empty.join('、')}` : ''}；另有社会议题 ${social.length} 个，其中没挂节点的 ${socialEmpty.length} 个${legacyInUse.length > 0 ? '（Z 类尚未重新归类）' : ''}`,
    );
  } else {
    add('一个节点都没有的技术方向', '（未提供分类表）');
  }

  // 连线跨度 = 终点粗略年份 − 起点粗略年份。互斥线没有方向，跨度、长线、颠倒都不算它。
  const directed = edges.filter((e) => !isExclusion(e));
  const spans: number[] = [];
  let long = 0;
  let longPush = 0;
  let insertable = 0;
  let reversed = 0;
  let reversedUnmarked = 0;
  let maintenance = 0;
  for (const e of directed) {
    const s = ctx.span(e);
    if (s === undefined) continue;
    if (ctx.isMaintenance(e)) maintenance++;
    spans.push(s);
    const push = PUSH_RELATIONS.has(getStr(e, 'relation') ?? '');
    if (s >= o.longSpan) {
      long++;
      if (push) {
        longPush++;
        insertable += ctx.slots(s);
      }
    }
    if (s < 0) {
      reversed++;
      if (!(getStr(e, 'note') ?? '').includes(REVERSED_MARK)) reversedUnmarked++;
    }
  }
  const meanSpan = spans.length === 0 ? 0 : spans.reduce((a, b) => a + b, 0) / spans.length;
  add('连线跨度：中位 / 平均', `${num(median(spans))} / ${fixed(meanSpan, 1)} 年`, '终点粗略年份减起点粗略年份');
  add(`长线（跨度 ≥ ${o.longSpan} 年）`, `${long}（${pct(long, directed.length)}）`, `其中前提线和促进线 ${longPush} 条${directed.length < edges.length ? `；占比按 ${directed.length} 条有方向的线算，不含 ${edges.length - directed.length} 条互斥线` : ''}`);
  add('长线中间可插的阶段成就（粗估）', insertable, `只算前提线和促进线，每 ${o.stepInterval} 年一个（⌊(跨度−1)/${o.stepInterval}⌋）；通向同一终点的几条线会共用，实际约为这个数的一半`);
  const ladderReversed = ctx.issues.filter((i) => i.rule === 'ladder.reversed_edge').length;
  add('年份颠倒的线', reversed, `按原表口径（终点年份早于起点）；其中注意栏没标的 ${reversedUnmarked} 条；阶梯线颠倒 ${ladderReversed} 条；连向持续型节点的维持线 ${maintenance} 条`);
  add('年份颠倒的线（不含维持线）', reversed - maintenance, '体检的“年份颠倒的线”（edge.reversed）报的就是这些');
  add('连向持续型节点的维持线', maintenance, '终点是持续型节点（注意栏以“持续型”开头）、起点晚于终点开始成立年份的促进线和抑制线：作用在终点能否一直保持上，不算年份颠倒，也不算进前提促进环');

  let isolated = 0;
  let unstartedNoIn = 0;
  let unstartedOnlyInhibit = 0;
  let startedLateNoIn = 0;
  let deadEnds = 0;
  let startedLate = 0;
  let startedLateNoPush = 0;
  let startedLateSlots = 0;
  let allSlots = 0;
  let strict = 0;
  for (const n of nodes) {
    const id = getId(n);
    const ins = index.inEdges(id);
    const outs = index.outEdges(id);
    const pushIn = ins.some((e) => PUSH_RELATIONS.has(getStr(e, 'relation') ?? ''));
    const status = getStr(n, 'status');
    const y = getInt(n, 'year');
    if (ins.length === 0 && outs.length === 0) isolated++;
    if (outs.length === 0 && !index.isTerminal(id)) deadEnds++;
    if (status === UNSTARTED && !pushIn) {
      unstartedNoIn++;
      if (outs.length > 0 && outs.every((e) => getStr(e, 'relation') === INHIBIT)) unstartedOnlyInhibit++;
    }
    if (y !== undefined) {
      allSlots += ctx.slots(y - o.now);
      if (status !== undefined && STARTED.has(status) && y > o.startedCutoff) {
        startedLate++;
        startedLateSlots += ctx.slots(y - o.now);
        if (!pushIn) startedLateNoPush++;
        if (ins.length === 0) startedLateNoIn++;
      }
      if (status === '已起步' && y >= o.strictStartedYear) strict++;
    }
  }
  add('孤立节点（一条线都没有）', isolated);
  add('尚无迹象却没有来路的节点', unstartedNoIn, `“来路”指前提或促进线；其中只有抑制出线的阻力节点 ${unstartedOnlyInhibit} 个，按规矩可以不推`);
  add(`没有来路、年份晚于 ${o.startedCutoff} 的已起步或已达成节点`, startedLateNoIn, '这里“没有来路”指没有任何线指向它（不分关系）；这些是“停下条件”留下的空档，最需要补阶段成就');
  add('没有去路的非终点节点（死路）', deadEnds);
  const prereq = edges.filter((e) => getStr(e, 'relation') === '前提').length;
  add('前提线数', prereq);
  add('互斥线数', edges.length - directed.length, '两个节点不能在 2055 年前都达成；不算路，不参与可达、通向、成环和年份颠倒的计算');
  const cycles = ctx.issues.filter((i) => i.rule === 'graph.prerequisite_cycle').length;
  add('前提线成环', cycles, cycles === 0 ? '0 表示没有环' : '成环的强连通分量个数');
  add('自环（起点终点相同）', ctx.issues.filter((i) => i.rule === 'edge.self_loop' || i.rule === 'edge.exclusion_self_loop').length);
  add('疑似重复的节点对', opts.duplicatePairs < 0 ? '（未计算）' : opts.duplicatePairs, `名字两字片段 Jaccard ≥ ${o.duplicateNameThreshold}，或达成标准两字片段 Jaccard ≥ ${o.duplicateCriteriaThreshold}；排除同一阶梯上的、已经有线直接相连的；只是候选，要人工判断`);
  add(`　格式问题：${o.strictStartedYear} 年以后却判为已起步（规矩要求从严）`, strict, `粗略年份 ≥ ${o.strictStartedYear}`);
  const withTerminal = ds.endings.filter((d) => index.endingById.get(getId(d)) === d && Array.isArray(d.nodes) && d.nodes.some((x) => index.nodeById.has(String(x)))).length;
  add('有终点节点的终局数', `${withTerminal} / ${ds.endings.length}`, '终局记录里至少有一个现存的终点节点');
  add('终点节点数', nodes.filter((n) => index.isTerminal(getId(n))).length);
  add('沿任何线都走不到终点节点的节点', ctx.issues.filter((i) => i.rule === 'graph.unreachable_terminal').length, '这些节点和终局没有连通');
  add(`已起步或已达成、但年份晚于 ${o.startedCutoff} 的节点`, startedLate, `其中完全没有前提或促进来路的 ${startedLateNoPush} 个；按每 ${o.stepInterval} 年一个可补 ${startedLateSlots} 个阶段成就`);
  add(`全部节点从现在到达成年份、每 ${o.stepInterval} 年补一个阶段成就的上限`, allSlots, `每个节点 ⌊(粗略年份−${o.now}−1)/${o.stepInterval}⌋ 个；相近节点会共用，实际会少`);

  if (opts.timeline && opts.timeline.length > 0) addTimeline(add, opts.timeline, avg, used, ctx);
  addHistoryAnchors(add, ctx);
  m.push(...structureMetrics(ctx));
  return m;
}

/** 文献类型里表示历史年表事件的那一种。 */
const TIMELINE_SOURCE = '时间线事件';
/** 说明现状的引用用途；反例、设想出处等不算节点的历史依据。 */
const STATUS_EVIDENCE = '现状证据';

/**
 * 历史依据：节点有没有引用历史年表事件（文献类型“时间线事件”、用途“现状证据”）。
 * 已达成、已起步的节点该有现实依据；每个终局上游里的已达成、已起步节点有多少挂着年表事件，看终局的走向和 2018–2026 年的历史连得多紧。
 */
function addHistoryAnchors(add: (item: string, value: string | number, note?: string) => void, ctx: Ctx): void {
  const { ds, index } = ctx;
  const timelineSources = new Set(ds.sources.filter((s) => getStr(s, 'type') === TIMELINE_SOURCE).map((s) => getId(s)));
  if (timelineSources.size === 0) return;
  const anchored = new Set<string>();
  const citedEvents = new Set<string>();
  for (const c of ds.citations) {
    const src = getStr(c, 'source') ?? '';
    if (!timelineSources.has(src) || getStr(c, 'use') !== STATUS_EVIDENCE) continue;
    const t = getStr(c, 'target') ?? '';
    if (index.nodeById.has(t)) {
      anchored.add(t);
      citedEvents.add(src);
    }
  }
  add('年表事件文献：被节点引用的 / 总数', `${citedEvents.size} / ${timelineSources.size}`, `文献库里类型为“${TIMELINE_SOURCE}”的文献，至少被一个节点以“${STATUS_EVIDENCE}”引用的`);
  const byStatus = (status: string) => {
    const all = ds.nodes.filter((n) => getStr(n, 'status') === status);
    const have = all.filter((n) => anchored.has(getId(n))).length;
    return `${have} / ${all.length}（${pct(have, all.length)}）`;
  };
  const how = `只算用途为“${STATUS_EVIDENCE}”的引用（refs/citations），不算“现状的依据”里的文字`;
  add('引用了年表事件的已达成节点（有引用 / 总数）', byStatus('已达成'), how);
  add('引用了年表事件的已起步节点（有引用 / 总数）', byStatus('已起步'), how);
  const started = new Set(ds.nodes.filter((n) => STARTED.has(getStr(n, 'status') ?? '')).map((n) => getId(n)));
  const s = structureOf(ctx);
  const shares: { id: string; share: number }[] = [];
  let skipped = 0;
  for (const [eid, up] of s.upstream) {
    let have = 0;
    let all = 0;
    for (const n of up) {
      if (!started.has(n)) continue;
      all++;
      if (anchored.has(n)) have++;
    }
    if (all === 0) {
      skipped++;
      continue;
    }
    shares.push({ id: eid, share: have / all });
  }
  if (shares.length > 0) {
    const sorted = [...shares].sort((a, b) => a.share - b.share || compareIds(a.id, b.id));
    const lo = sorted[0]!;
    const hi = sorted[sorted.length - 1]!;
    const p = (x: number) => `${Math.round(x * 100)}%`;
    add('终局上游的已达成、已起步节点里引用了年表事件的比例：最少 / 中位 / 最多', `${p(lo.share)}（${lo.id}）/ ${p(median(sorted.map((x) => x.share)))} / ${p(hi.share)}（${hi.id}）`, `按全路径口径的上游${skipped > 0 ? `；上游里没有已达成、已起步节点的终局 ${skipped} 个不计` : ''}`);
  }
}

function addTimeline(add: (item: string, value: string | number, note?: string) => void, events: TimelineEvent[], avg: number, used: Map<string, number>, ctx: Ctx): void {
  const perYear = new Map<number, number>();
  for (const e of events) {
    const y = Number(String(e.date).slice(0, 4));
    if (Number.isFinite(y)) perYear.set(y, (perYear.get(y) ?? 0) + 1);
  }
  const ys = [...perYear.keys()].sort((a, b) => a - b);
  const total = events.length;
  const nYears = ys.length;
  add('历史年表：事件总数 / 年数', `${total} / ${nYears}`, `${ys[0]}–${ys[ys.length - 1]}，一行一个事件`);
  const histAvg = total / nYears;
  add('历史年表：每年平均', fixed(histAvg, 1));
  const last4 = ys.slice(-4);
  const last4Avg = last4.reduce((a, y) => a + perYear.get(y)!, 0) / last4.length;
  add('历史年表：最近四年每年平均', fixed(last4Avg, 1), `${last4[0]}–${last4[last4.length - 1]}`);
  let minY = ys[0]!;
  let maxY = ys[0]!;
  for (const y of ys) {
    if (perYear.get(y)! < perYear.get(minY)!) minY = y;
    if (perYear.get(y)! > perYear.get(maxY)!) maxY = y;
  }
  add('历史年表：最少 / 最多的年份', `${perYear.get(minY)}（${minY}）/ ${perYear.get(maxY)}（${maxY}）`);
  add('本图每年平均 ÷ 历史每年平均', fixed(avg / histAvg, 2), '1.00 表示密度一样');
  add('本图每年平均 ÷ 历史最近四年平均', fixed(avg / last4Avg, 2));
  // 方向 × 年份：分母是图里用到的方向数（含旧编号）乘年数，分子是事件挂到这些方向上的次数。
  const dirs = ctx.taxonomy?.directions;
  const cells = new Set<string>();
  let hits = 0;
  for (const e of events) {
    const y = String(e.date).slice(0, 4);
    for (const d of e.domains ?? []) {
      if (dirs ? dirs.has(d.id) : used.has(d.id)) {
        hits++;
        cells.add(`${d.id}\u0000${y}`);
      }
    }
  }
  const universe = used.size * nYears;
  add('历史年表：每个技术方向每年平均事件数', universe === 0 ? '0' : fixed(hits / universe, 2), `一个事件可挂 1–3 个方向；分母是图里用到的 ${used.size} 个方向 × ${nYears} 年`);
  add('历史年表：技术方向 × 年份的格子里没有事件的比例', universe === 0 ? '0%' : pct(universe - cells.size, universe));
}

/** 从存档的“检查总览”表取团队的数值，按项目名（去掉首尾空白）对上。 */
export function attachReference(metrics: Metric[], archive: readonly ArchivedSheet[]): MetricComparison[] {
  const sheet = archive.find((s) => s.name === '检查总览');
  const ref = new Map<string, { value: string; note?: string | undefined }>();
  if (sheet) {
    for (const row of sheet.rows.slice(1)) {
      const item = row[0];
      if (item == null) continue;
      ref.set(item.trim(), { value: row[1] ?? '', note: row[2] ?? undefined });
    }
  }
  return metrics.map((x) => {
    const r = ref.get(x.item.trim());
    return r ? { ...x, reference: r.value, referenceNote: r.note } : { ...x };
  });
}
