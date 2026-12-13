import { describe, expect, it } from 'vitest';
import { attachedNodes, deriveLadders, ladderPositions, ladderSequence } from '../src/lib/ladder.ts';
import { isMissingBasis, parsePerspective } from '../src/lib/text.ts';
import { fixtureBundle } from './fixtures.ts';

describe('阶梯推导', () => {
  it('门槛阶梯：台阶按序号排，门槛节点在最后；所属门槛写方向编号的不进阶梯，进方向时间线', () => {
    const { index } = fixtureBundle();
    const ids = (list: number[]) => list.map((i) => index.nodes.id[i]);
    expect(index.ladders.map((l) => [l.key, ids(ladderSequence(l))])).toEqual([['N1', ['N2', 'N3', 'N1']]]);
    expect(index.derived.timelines.map((t) => [t.key, ids(t.nodes)])).toEqual([['D3', ['N9', 'N10']]]);
  });

  it('序号有空缺、重复，或门槛节点不存在时照样成梯，不丢台阶', () => {
    const ladders = deriveLadders({
      id: ['A', 'B', 'C', 'D', 'E', 'T'],
      threshold: ['T', 'T', 'T', 'X9', 'X9', null],
      step: [5, 1, 1, 2, null, null],
    });
    expect(ladders).toEqual([
      { key: 'T', threshold: 5, steps: [1, 2, 0] },
      { key: 'X9', threshold: -1, steps: [3] },
    ]);
  });

  it('门槛节点自己也写了阶梯序号时，不把它同时当台阶', () => {
    const ladders = deriveLadders({ id: ['T', 'A'], threshold: ['T', 'T'], step: [3, 1] });
    expect(ladders).toEqual([{ key: 'T', threshold: 0, steps: [1] }]);
  });

  it('每个节点在哪条阶梯的哪一级；门槛的位置在全部台阶之后', () => {
    const { index } = fixtureBundle();
    const pos = ladderPositions(index.ladders, index.nodes.id.length);
    const at = (id: string) => pos[index.nodes.id.indexOf(id)];
    expect(at('N2')).toEqual({ ladder: 0, pos: 0 });
    expect(at('N3')).toEqual({ ladder: 0, pos: 1 });
    expect(at('N1')).toEqual({ ladder: 0, pos: 2 });
    expect(at('N10')).toBeNull();
    expect(at('N4')).toBeNull();
  });

  it('有所属门槛、没有阶梯序号的节点是挂接的，不算台阶', () => {
    const { index } = fixtureBundle();
    const att = attachedNodes(index.nodes);
    expect([...att.entries()].map(([k, v]) => [k, v.map((i) => index.nodes.id[i])])).toEqual([['N1', ['N4']]]);
  });
});

describe('小规则', () => {
  it('现状的依据为空或只写了占位词，算缺依据', () => {
    expect(isMissingBasis(undefined)).toBe(true);
    expect(isMissingBasis('')).toBe(true);
    expect(isMissingBasis(' 待补 ')).toBe(true);
    expect(isMissingBasis('待补。')).toBe(true);
    expect(isMissingBasis('同 N280 的依据')).toBe(false);
    expect(isMissingBasis('某机构 2025 年报告')).toBe(false);
  });

  it('思想视角取开头的编号和名称', () => {
    expect(parsePerspective('7 社会形态的分叉：两种走向')).toEqual({ num: 7, title: '社会形态的分叉' });
    expect(parsePerspective('11 知识增长的乐观主义: x')).toEqual({ num: 11, title: '知识增长的乐观主义' });
    expect(parsePerspective('没有编号：x')).toBeNull();
    expect(parsePerspective('')).toBeNull();
  });

  it('同一个视角编号有几种写法时，取用得最多的名称', () => {
    const { index } = fixtureBundle();
    expect(index.stats.perspectives).toEqual([
      { num: 7, title: '社会形态的分叉', count: 9 },
      { num: 8, title: '推到极致会怎样', count: 3 },
    ]);
  });
});
