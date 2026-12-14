/**
 * 「逐段看」的段：门槛段的成员和截断、时间线三个阶段的切法和空阶段、段编号、相邻门槛、两种队列。
 * 小图和真实数据各测一遍；真实数据只查性质，不写死随数据变的计数。
 */
import { describe, expect, it } from 'vitest';
import { buildBundle, versionFrom } from '../scripts/bundle.ts';
import { readInputs } from '../scripts/repo.ts';
import { buildModel } from '../src/lib/model.ts';
import {
  isSegmentId,
  linkBetween,
  neighborThresholds,
  phaseOfYear,
  PHASES,
  segmentById,
  segmentLinks,
  segmentOf,
  segmentsForEnding,
  segmentsForSelection,
  shownMembers,
  thresholdSegment,
  timelineSegments,
  phaseNodes,
  TIMELINE_MIN,
  SEGMENT_EVENTS_SHOWN,
  TIMELINE_SHOWN,
} from '../src/lib/segments.ts';
import { THRESHOLD_TYPE } from '../src/lib/vocab.ts';
import { fixtureBundle, node, NODES, repoRoot, type N } from './fixtures.ts';

const m = buildModel(fixtureBundle().index);
const ix = (id: string) => m.indexOf.get(id)!;
const ids = (list: readonly number[]) => list.map((i) => m.bundle.nodes.id[i]);

describe('段：小图', () => {
  it('门槛段：台阶按序号、门槛、引出的事件按年份；编号 T:门槛编号', () => {
    const s = thresholdSegment(m, ix('N1'))!;
    expect(s.id).toBe('T:N1');
    expect(s.kind).toBe('threshold');
    expect(s.kindLabel).toBe('门槛阶梯');
    expect(s.title).toBe('门槛甲');
    expect(ids(s.steps)).toEqual(['N2', 'N3']);
    expect(ids(s.events)).toEqual(['N4']);
    expect(ids(s.nodes)).toEqual(['N2', 'N3', 'N1', 'N4']);
    expect(s.years).toEqual([2027, 2035]);
  });

  it('只有门槛自己（没有台阶也没有事件）不成段；不是门槛也不成段', () => {
    expect(thresholdSegment(m, ix('N5'))).toBeNull();
    expect(thresholdSegment(m, ix('N11'))).toBeNull();
    expect(thresholdSegment(m, ix('N6'))).toBeNull();
  });

  it('方向时间线按 2026–2030、2031–2040、2041–2055 切，空的阶段不出现；编号 L:方向:阶段', () => {
    const segs = timelineSegments(m, m.timelineByKey.get('D3')!);
    expect(segs.map((s) => s.id)).toEqual(['L:D3:near']);
    expect(segs[0]).toMatchObject({ kind: 'timeline', kindLabel: '方向时间线 · 近期', title: '世界模型 · 2026–2030', direction: 'D3', phase: 'near' });
    expect(ids(segs[0]!.nodes)).toEqual(['N9', 'N10']);
    expect([2026, 2030, 2031, 2040, 2041, 2055].map(phaseOfYear)).toEqual(['near', 'near', 'mid', 'mid', 'far', 'far']);
    expect(PHASES.map((p) => `${p.from}-${p.to}`)).toEqual(['2026-2030', '2031-2040', '2041-2055']);
  });

  it('按编号找段；格式不对或数据里没有时为 null', () => {
    expect(segmentById(m, 'T:N1')!.nodes).toEqual(thresholdSegment(m, ix('N1'))!.nodes);
    expect(segmentById(m, 'L:D3:near')!.id).toBe('L:D3:near');
    expect(segmentById(m, 'L:D3:mid')).toBeNull();
    // 只有 1 个节点的阶段不成段：队列、方向页、按编号找都没有它，节点也不归到它
    const one = buildModel(fixtureBundle({ nodes: [...NODES, node('TL1', '时间线远期唯一', 2045, { threshold: 'D3', step: 5, direction: 'D3' })] }).index);
    const ti = one.timelineByKey.get('D3')!;
    expect(phaseNodes(one, ti, 'far').map((i) => one.bundle.nodes.id[i])).toEqual(['TL1']);
    expect(timelineSegments(one, ti).map((s) => s.id)).toEqual(['L:D3:near']);
    expect(segmentById(one, 'L:D3:far')).toBeNull();
    expect(segmentOf(one, one.indexOf.get('TL1')!)).toBeNull();
    expect(segmentById(m, 'T:N404')).toBeNull();
    expect(segmentById(m, 'T:N5')).toBeNull();
    for (const ok of ['T:N013', 'L:D08:near', 'L:ZA1:far']) expect(isSegmentId(ok), ok).toBe(true);
    for (const bad of ['N013', 'T:', 'L:D08', 'L:D08:soon', 'T:N1,N2', 'group:N1']) expect(isSegmentId(bad), bad).toBe(false);
  });

  it('节点所在的段：台阶、门槛、挂接事件归门槛段；时间线上的节点归它那个阶段；都不是时为 null', () => {
    expect(segmentOf(m, ix('N2'))!.id).toBe('T:N1');
    expect(segmentOf(m, ix('N1'))!.id).toBe('T:N1');
    expect(segmentOf(m, ix('N4'))!.id).toBe('T:N1');
    expect(segmentOf(m, ix('N10'))!.id).toBe('L:D3:near');
    expect(segmentOf(m, ix('N12'))).toBeNull();
  });

  it('段里的线、相邻的门槛（只算前提和促进，前提优先）', () => {
    const s = segmentById(m, 'T:N1')!;
    const links = segmentLinks(m, s);
    expect(links.map((l) => `${m.bundle.edges.id[l.edge]}:${l.relation}`).sort()).toEqual(['E1:促进', 'E2:前提', 'E9:促进']);
    expect(linkBetween(links, ix('N3'), ix('N1'))!.relation).toBe('前提');
    expect(linkBetween(links, ix('N1'), ix('N3'))!.relation).toBe('前提'); // 反过来也找得到
    expect(linkBetween(links, ix('N2'), ix('N4'))).toBeNull();
    const nb = neighborThresholds(m, s);
    expect(nb.up).toEqual([]);
    expect(nb.down.map((x) => [m.bundle.nodes.id[x.node], x.relation])).toEqual([['N11', '促进']]);
  });

  it('成员超过 9 个时事件先放年份最早的 5 个；时间线一段超过 8 个时先放 8 个', () => {
    const extra: N[] = [
      node('B1', '大门槛', 2040, { node_type: '门槛', direction: 'D2' }),
      ...[1, 2, 3].map((k) => node(`BS${k}`, `台阶${k}`, 2030 + k, { threshold: 'B1', step: k, direction: 'D2' })),
      ...[1, 2, 3, 4, 5, 6, 7, 8].map((k) => node(`BE${k}`, `事件${k}`, 2050 - k, { threshold: 'B1', node_type: '事件', direction: 'D2' })),
      ...Array.from({ length: 10 }, (_, k) => node(`TL${k}`, `时间线${k}`, 2026 + (k % 5), { threshold: 'D4', step: k, direction: 'D4' })),
    ];
    const big = buildModel(fixtureBundle({ nodes: [...NODES, ...extra] }).index);
    const s = segmentById(big, 'T:B1')!;
    expect(s.nodes).toHaveLength(12);
    const shown = shownMembers(s);
    expect(shown.hidden).toBe(8 - SEGMENT_EVENTS_SHOWN);
    expect(shown.nodes.map((i) => big.bundle.nodes.id[i])).toEqual(['BS1', 'BS2', 'BS3', 'B1', 'BE8', 'BE7', 'BE6', 'BE5', 'BE4']);
    expect(shownMembers(s, true).nodes).toHaveLength(12);
    const tl = segmentById(big, 'L:D4:near')!;
    expect(tl.nodes).toHaveLength(10);
    expect(shownMembers(tl)).toMatchObject({ hidden: 10 - TIMELINE_SHOWN });
    expect(shownMembers(tl).nodes).toHaveLength(TIMELINE_SHOWN);
  });

  it('按专业方向的段队列：成员算进来的门槛段加选的方向的时间线段，按年份排；按终局：队列里的门槛各自的段', () => {
    const keepD2 = (i: number) => m.bundle.nodes.direction[i] === 'D2'; // 只有台阶二（N3）
    expect(segmentsForSelection(m, keepD2, ['D3']).map((s) => s.id)).toEqual(['L:D3:near', 'T:N1']);
    expect(segmentsForSelection(m, () => false, []).map((s) => s.id)).toEqual([]);
    expect(segmentsForEnding(m, [ix('N11'), ix('N1'), ix('N2'), ix('N1')]).map((s) => s.id)).toEqual(['T:N1']);
  });
});

describe('段：真实数据', () => {
  const real = buildModel(buildBundle({ ...readInputs(repoRoot), version: versionFrom(undefined, undefined) }).index);
  const b = real.bundle.nodes;
  const thresholds = [...Array(real.n).keys()].filter((i) => b.type[i] === THRESHOLD_TYPE);
  const tSegs = thresholds.map((i) => thresholdSegment(real, i)).filter((s) => s !== null);
  const lSegs = real.bundle.derived.timelines.flatMap((_, ti) => timelineSegments(real, ti));

  it('门槛段：编号唯一、成员不重复、门槛在台阶之后事件之前；台阶按序号，事件按年份；按编号找得回来', () => {
    expect(tSegs.length).toBeGreaterThan(100);
    expect(new Set(tSegs.map((s) => s.id)).size).toBe(tSegs.length);
    for (const s of tSegs) {
      expect(new Set(s.nodes).size, s.id).toBe(s.nodes.length);
      expect(s.nodes.indexOf(s.threshold), s.id).toBe(s.steps.length);
      const steps = s.steps.map((i) => b.step[i]!);
      expect(steps, s.id).toEqual([...steps].sort((x, y) => x - y));
      const ys = s.events.map((i) => b.year[i] ?? 9999);
      expect(ys, s.id).toEqual([...ys].sort((x, y) => x - y));
      expect(isSegmentId(s.id), s.id).toBe(true);
      expect(segmentById(real, s.id)!.nodes).toEqual(s.nodes);
    }
    // 只有门槛自己的不成段
    const lone = thresholds.filter((i) => !thresholdSegment(real, i));
    for (const i of lone) expect((real.attached.get(b.id[i]!) ?? []).length).toBe(0);
    expect(lone.length).toBeGreaterThan(0);
  });

  it('时间线段：每个成员都在阶段的年份里，至少 2 个节点；成段的阶段加上不到 2 个节点的阶段，就是时间线上有年份的节点', () => {
    let lone = 0;
    real.bundle.derived.timelines.forEach((t, ti) => {
      const segs = timelineSegments(real, ti);
      expect(segs.every((s) => s.nodes.length >= TIMELINE_MIN)).toBe(true);
      for (const s of segs) {
        const p = PHASES.find((x) => x.key === s.phase)!;
        for (const i of s.nodes) expect(phaseOfYear(b.year[i]!)).toBe(p.key);
        expect(segmentById(real, s.id)!.nodes).toEqual(s.nodes);
      }
      const small = PHASES.map((p) => phaseNodes(real, ti, p.key)).filter((n) => n.length > 0 && n.length < TIMELINE_MIN);
      lone += small.length;
      const withYear = t.nodes.filter((i) => b.year[i] !== null && b.year[i] !== undefined);
      expect([...segs.flatMap((s) => s.nodes), ...small.flat()].sort((x, y) => x - y)).toEqual([...withYear].sort((x, y) => x - y));
    });
    expect(lSegs.length).toBeGreaterThan(real.bundle.derived.timelines.length);
    expect(lone).toBeGreaterThan(0); // 真实数据里确实有只有 1 个节点的阶段，它们不成段
  });

  it('门槛段的每个成员都能找到一个段；相邻门槛都在段外、都是门槛，每头最多 3 个', () => {
    for (const s of tSegs.slice(0, 300)) {
      for (const i of s.nodes) expect(segmentOf(real, i), b.id[i]).not.toBeNull();
      const nb = neighborThresholds(real, s);
      for (const x of [...nb.up, ...nb.down]) {
        expect(s.nodes.includes(x.node)).toBe(false);
        expect(b.type[x.node]).toBe(THRESHOLD_TYPE);
      }
      expect(nb.up.length).toBeLessThanOrEqual(3);
      expect(nb.down.length).toBeLessThanOrEqual(3);
    }
  });
});
