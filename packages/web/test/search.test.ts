import { describe, expect, it } from 'vitest';
import {
  EMPTY_FILTER,
  buildSearchIndex,
  filterFromParams,
  filterPredicate,
  filterToParams,
  isEmptyFilter,
  normalize,
  search,
  snippet,
  terms,
} from '../src/lib/search.ts';
import { fixtureBundle } from './fixtures.ts';

describe('搜索', () => {
  const ids = ['N1', 'N2', 'N3', 'N10', 'N100'];
  const names = ['机器人进入家庭', '家庭机器人普及', '工业机械臂', '人形机器人量产', '电网改造'];
  const criteria = ['多数家庭拥有一台', '销量过半', '机器人密度翻倍', '年产百万台', '机器人巡检覆盖全部变电站'];

  it('统一全角半角和大小写', () => {
    expect(normalize('ＡＩ　机器人  N12')).toBe('ai 机器人 n12');
    expect(terms('  机器人   家庭 机器人 ')).toEqual(['机器人', '家庭']);
    expect(terms('   ')).toEqual([]);
  });

  it('编号精确命中排第一，名字命中排在达成标准命中前面', () => {
    const idx = buildSearchIndex(ids, names, criteria);
    const hits = search(idx, '机器人');
    // 名字命中：名字以搜索词开头的在前，然后名字短的在前；达成标准命中在最后。
    expect(hits.map((h) => ids[h.node])).toEqual(['N1', 'N2', 'N10', 'N3', 'N100']);
    expect(hits.map((h) => h.where)).toEqual(['name', 'name', 'name', 'criteria', 'criteria']);
    expect(search(idx, 'n10').map((h) => ids[h.node])).toEqual(['N10', 'N100']);
    expect(search(idx, 'n10')[0]!.rank).toBe(0);
  });

  it('多个词要都命中，可以分别落在名字和达成标准里', () => {
    const idx = buildSearchIndex(ids, names, criteria);
    expect(search(idx, '机器人 一台').map((h) => ids[h.node])).toEqual(['N1']);
    expect(search(idx, '机器人 不存在的词')).toEqual([]);
  });

  it('达成标准还没取到时只搜名字和编号', () => {
    const idx = buildSearchIndex(ids, names, null);
    expect(search(idx, '巡检')).toEqual([]);
    expect(search(idx, '电网').map((h) => ids[h.node])).toEqual(['N100']);
  });

  it('可以先按范围收窄', () => {
    const idx = buildSearchIndex(ids, names, criteria);
    expect(search(idx, '机器人', (i) => i % 2 === 0).map((h) => ids[h.node])).toEqual(['N1', 'N3', 'N100']);
  });

  it('全量 4,649 条规模下 100 毫秒内出结果', () => {
    const n = 5000;
    const big = buildSearchIndex(
      Array.from({ length: n }, (_, i) => `N${i}`),
      Array.from({ length: n }, (_, i) => `第${i}个节点：机器人与能源的某种进展`),
      Array.from({ length: n }, (_, i) => `达成标准说明文字很长很长，包含数字 ${i} 和若干限定条件，`.repeat(4)),
    );
    const t0 = performance.now();
    search(big, '能源 限定');
    search(big, '不会命中的词');
    expect(performance.now() - t0).toBeLessThan(100);
  });

  it('片段带上下文', () => {
    expect(snippet('一二三四五机器人六七八九十', '机器人', 2)).toEqual({ before: '…四五', hit: '机器人', after: '六七…' });
    expect(snippet('没有', '机器人')).toBeNull();
  });
});

describe('筛选', () => {
  const { index } = fixtureBundle();
  const pick = (f: Partial<typeof EMPTY_FILTER>) => {
    const p = filterPredicate(index.nodes, { ...EMPTY_FILTER, ...f });
    return index.nodes.id.filter((_, i) => p(i));
  };

  it('各条件之间是且，同一条件的多个值是或', () => {
    expect(pick({ types: ['门槛'] })).toEqual(['N1', 'N5', 'N7', 'N11']);
    expect(pick({ types: ['门槛'], groups: ['2 科学与技术'] })).toEqual(['N7']);
    expect(pick({ types: ['门槛', '事件'], yearFrom: 2031, yearTo: 2040 })).toEqual(['N1', 'N4', 'N5', 'N7']);
  });

  it('方向筛选同时看主方向和副方向', () => {
    expect(pick({ directions: ['D4'] })).toEqual(['N4', 'N5', 'N6', 'N11', 'N12']);
  });

  it('筛选条件和链接参数来回转换不变', () => {
    const f = { ...EMPTY_FILTER, types: ['门槛'], directions: ['D4', 'ZA1'], yearFrom: 2030, yearTo: null };
    const p = new URLSearchParams();
    filterToParams(f, p);
    expect(filterFromParams(p)).toEqual(f);
    expect(isEmptyFilter(filterFromParams(new URLSearchParams('from=abc')))).toBe(true);
  });
});
