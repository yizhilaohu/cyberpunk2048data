import { describe, expect, it } from 'vitest';
import { readTaxonomy } from '../scripts/bundle.ts';
import {
  EMPTY_SELECTION,
  buildTrees,
  clearTree,
  decodeSelection,
  encodeSelection,
  filterTree,
  groupState,
  makeSelection,
  toggleGroup,
  toggleLeaf,
} from '../src/lib/selection.ts';
import { TAXONOMY } from './fixtures.ts';

const trees = buildTrees(readTaxonomy(TAXONOMY));
const industry = trees[0]!;
const disciplines = trees[1]!;
const S1 = industry.groups[0]!;

describe('三棵树', () => {
  it('先后是产业线、学科线、社会议题线，内容全部来自分类表', () => {
    expect(trees.map((t) => [t.title, t.kind])).toEqual([
      ['产业线', 'direction'],
      ['学科线', 'skill'],
      ['社会议题线', 'direction'],
    ]);
    expect(industry.groups.map((g) => [g.id, g.leaves.map((l) => l.id)])).toEqual([
      ['S1', ['D1', 'D2']],
      ['S2', ['D3', 'D4']],
    ]);
    expect(disciplines.groups.map((g) => [g.id, g.leaves.map((l) => l.id)])).toEqual([
      ['DISC1', ['K1', 'K2']],
      ['DISC2', ['K3']],
    ]);
  });

  it('方向的大类在分类表里找不到时归到「其它」，不丢', () => {
    const t = readTaxonomy({ ...TAXONOMY, directions: [...TAXONOMY.directions, { id: 'D9', title: '新方向', sector: 'S9', line: 'industry' }] });
    const groups = buildTrees(t)[0]!.groups;
    expect(groups.at(-1)).toMatchObject({ title: '其它', leaves: [{ id: 'D9' }] });
  });
});

describe('父子勾选', () => {
  it('勾父项等于勾下面全部；去掉一个变成部分选中；再勾父项又全选；全选时再勾是全不选', () => {
    let sel = toggleGroup(EMPTY_SELECTION, 'direction', S1);
    expect(sel.directions).toEqual(['D1', 'D2']);
    expect(groupState(sel, 'direction', S1)).toBe('all');
    sel = toggleLeaf(sel, 'direction', 'D2');
    expect(groupState(sel, 'direction', S1)).toBe('some');
    sel = toggleGroup(sel, 'direction', S1);
    expect(groupState(sel, 'direction', S1)).toBe('all');
    sel = toggleGroup(sel, 'direction', S1);
    expect(groupState(sel, 'direction', S1)).toBe('none');
    expect(sel).toEqual(EMPTY_SELECTION);
  });

  it('方向和技能分开记，清空一棵树不影响另一棵', () => {
    let sel = toggleGroup(EMPTY_SELECTION, 'direction', S1);
    sel = toggleLeaf(sel, 'skill', 'K1');
    expect(sel).toEqual({ directions: ['D1', 'D2'], skills: ['K1'] });
    expect(clearTree(sel, industry)).toEqual({ directions: [], skills: ['K1'] });
  });

  it('搜索同时匹配中文名、英文名和编号；组名命中保留整组', () => {
    expect(filterTree(industry, 'world').groups.map((g) => g.leaves.map((l) => l.id))).toEqual([['D3']]);
    expect(filterTree(industry, 'd2').groups.map((g) => g.leaves.map((l) => l.id))).toEqual([['D2']]);
    expect(filterTree(industry, '机器人').groups.map((g) => g.leaves.map((l) => l.id))).toEqual([['D1', 'D2']]);
    expect(filterTree(industry, '没有这个').groups).toEqual([]);
  });
});

describe('选择的链接编码', () => {
  it('整组选中时只写父项编号', () => {
    const sel = makeSelection(['D1', 'D2', 'D3'], ['K1', 'K2', 'K3']);
    expect(encodeSelection(sel, trees)).toBe('d=S1,D3&k=DISC1,DISC2');
    expect(encodeSelection(EMPTY_SELECTION, trees)).toBe('');
    expect(encodeSelection(makeSelection([], ['K2']), trees)).toBe('k=K2');
  });

  it('读回来时父项展开成全部叶子，来回一次不变', () => {
    const sel = makeSelection(['D1', 'D2', 'D4', 'ZA1'], ['K1', 'K3']);
    const text = encodeSelection(sel, trees);
    expect(decodeSelection(new URLSearchParams(text), trees)).toEqual(sel);
  });

  it('认不出的编号忽略，写错参数位置的照认', () => {
    const p = new URLSearchParams('d=S1,NOPE,K1&k=%E4%B9%B1,ZA1');
    expect(decodeSelection(p, trees)).toEqual({ directions: ['D1', 'D2', 'ZA1'], skills: ['K1'] });
    expect(decodeSelection(new URLSearchParams('d=%E0%A4%A'), trees)).toEqual(EMPTY_SELECTION);
  });

  it('分类表给一组加了新方向后，旧链接里的父项会带上新方向', () => {
    const text = encodeSelection(makeSelection(['D1', 'D2'], []), trees);
    const grown = buildTrees(readTaxonomy({ ...TAXONOMY, directions: [...TAXONOMY.directions, { id: 'D5', title: '新', sector: 'S1', line: 'industry' }] }));
    expect(decodeSelection(new URLSearchParams(text), grown).directions).toEqual(['D1', 'D2', 'D5']);
  });
});
