import { describe, expect, it } from 'vitest';
import { byYear, incoming, outgoing, sortLinks, traceBack } from '../src/lib/graph.ts';
import { buildModel, directionInfo, thresholdTitle, yearText } from '../src/lib/model.ts';
import { RELATIONS } from '../src/lib/vocab.ts';
import { fixtureBundle } from './fixtures.ts';

const m = buildModel(fixtureBundle().index);
const at = (id: string) => m.indexOf.get(id)!;
const ids = (list: Iterable<number>) => [...list].map((i) => m.bundle.nodes.id[i]);

describe('来路和去路', () => {
  it('按关系、年份排', () => {
    const inn = sortLinks(m, incoming(m, at('N11')), RELATIONS);
    expect(inn.map((l) => [m.bundle.nodes.id[l.node], l.relation])).toEqual([
      ['N5', '前提'],
      ['N1', '促进'],
      ['N7', '抑制'],
    ]);
    expect(outgoing(m, at('N11'))).toEqual([]);
    expect(ids(outgoing(m, at('N1')).map((l) => l.node))).toEqual(['N11']);
  });
});

describe('从终局往回找门槛', () => {
  it('只沿前提和促进线、只经过门槛：抑制线和台阶不进骨架', () => {
    const dist = traceBack(m, m.bundle.endings[0]!.nodes);
    expect(new Map([...dist].map(([k, v]) => [m.bundle.nodes.id[k], v]))).toEqual(
      new Map([
        ['N11', 0],
        ['N1', 1],
        ['N5', 1],
      ]),
    );
  });

  it('放开经过的节点类型时走得更远，步数按最短的算', () => {
    const dist = traceBack(m, [at('N11')], { through: () => true });
    expect(dist.get(at('N3'))).toBe(2);
    expect(dist.get(at('N2'))).toBe(3);
    expect(dist.get(at('N8'))).toBe(3);
    expect(dist.has(at('N7'))).toBe(false);
  });

  it('按年份排', () => {
    expect(ids(byYear(m, [at('N11'), at('N2'), at('N5')]))).toEqual(['N2', 'N5', 'N11']);
  });
});

describe('显示用的查找', () => {
  it('旧编号和分类表里没有的编号能显示', () => {
    expect(directionInfo(m, 'D3')).toMatchObject({ title: '世界模型', known: true });
    expect(directionInfo(m, 'Z01')).toMatchObject({ known: false, legacy: { id: 'Z01', to: ['ZA1'] } });
    expect(directionInfo(m, 'Q99')).toMatchObject({ known: false, legacy: undefined });
  });

  it('所属门槛显示门槛名或方向名，年份可带上下限', () => {
    expect(thresholdTitle(m, 'N1')).toBe('门槛甲');
    expect(thresholdTitle(m, 'D3')).toBe('世界模型（方向时间线）');
    expect(yearText(m, at('N1'), true)).toBe('2035');
  });

  it('节点知道自己是哪个终局的终点', () => {
    expect(m.endingsOf[at('N11')]).toEqual([0]);
    expect(m.endingsOf[at('N1')]).toEqual([]);
  });
});
