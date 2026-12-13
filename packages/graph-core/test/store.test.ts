import { describe, expect, it } from 'vitest';
import {
  checkCanonical,
  emptyDataset,
  parseRecords,
  partitionKey,
  readDataset,
  serializeRecord,
  serializeRecords,
  StoreError,
  writeDataset,
  type Dataset,
} from '../src/index.ts';
import { cleanDataset, edge, node, realSchema } from './helpers.ts';

const schema = realSchema();
const E = schema.entities;

describe('一行一条记录的写法', () => {
  it('键序按字段表，空值不写', () => {
    const line = serializeRecord(E.node, { year: 2030, id: 'N1', name: '甲', note: '', skills: [], examples: undefined });
    expect(line).toBe('{"id":"N1","name":"甲","year":2030}');
  });
  it('派生栏和投影栏不落盘', () => {
    const line = serializeRecord(E.node, { id: 'N1', leads_to: 'D1 共同繁荣', endings: ['D1'] });
    expect(line).toBe('{"id":"N1"}');
  });
  it('不认识的键不丢，按字符串顺序排在后面', () => {
    expect(serializeRecord(E.edge, { zz: 1, id: 'E1', aa: 'x' })).toBe('{"id":"E1","aa":"x","zz":1}');
  });
  it('extra 放最后，键序按布局登记的先后，数字样的栏名也不乱序', () => {
    const rec = { id: 'N1', extra: { 备注B: 'b', '2024': 'y', 备注A: 'a' } };
    expect(serializeRecord(E.node, rec, ['备注B', '2024', '备注A'])).toBe('{"id":"N1","extra":{"备注B":"b","2024":"y","备注A":"a"}}');
  });
  it('非 ASCII 字符原样写，换行写成 \\n，一条记录永远是一行', () => {
    const line = serializeRecord(E.node, { id: 'N1', name: '第一行\n第二行"引号"' });
    expect(line).toBe('{"id":"N1","name":"第一行\\n第二行\\"引号\\""}');
    expect(line).not.toContain('\n');
  });
  it('文件末尾有换行；零条记录时是空文件', () => {
    expect(serializeRecords(E.node, [{ id: 'N1' }, { id: 'N2' }])).toBe('{"id":"N1"}\n{"id":"N2"}\n');
    expect(serializeRecords(E.node, [])).toBe('');
  });
  it('读回来与写出去一致', () => {
    const recs = [{ id: 'N1', name: '甲', year: 2030, skills: ['K01'] }];
    expect(parseRecords(serializeRecords(E.node, recs))).toEqual(recs);
  });
  it('读到坏行时报出文件和行号', () => {
    expect(() => parseRecords('{"id":"N1"}\n{坏', 'graph/nodes/01.jsonl')).toThrow(/graph\/nodes\/01\.jsonl 第 2 行/);
  });
});

describe('数据集 ↔ 文件', () => {
  it('组名 → 文件编号', () => {
    expect(partitionKey('1 经济与分配')).toBe('01');
    expect(partitionKey('10 太空')).toBe('10');
    expect(partitionKey('无编号')).toBe('00');
    expect(partitionKey(undefined)).toBe('00');
  });

  function sample(): Dataset {
    const ds = cleanDataset();
    ds.nodes.push(node('N10', { group: '10 太空' }), node('N4', { group: '4 AI 能力与控制' }));
    ds.edges.push(edge('E10', 'N10', 'N3', { group: '10 太空' }));
    ds.tombstones = [
      { kind: '节点', id: 'N9', action: '合并', merged_into: 'N1' },
      { kind: '连线', id: 'E5', action: '删除' },
      { kind: '连线', id: 'E5', action: '删除', change_log: '编号被重用后又删了一次' },
    ];
    ds.layout.sheets = [
      { name: '节点', kind: 'node' },
      { name: '连线', kind: 'edge' },
      { name: '已删或已合并', kind: 'tombstone' },
      { name: '说明', kind: 'archive' },
    ];
    ds.archive = [{ name: '说明', freeze: { columns: 0, rows: 1 }, widths: [140], rows: [['说明'], ['第一段'], [], [null, '第二栏']] }];
    return ds;
  }

  it('节点、连线按所属组分文件，记录按编号排序', () => {
    const files = writeDataset(sample(), schema);
    expect([...files.keys()].filter((k) => k.startsWith('graph/nodes/'))).toEqual(['graph/nodes/01.jsonl', 'graph/nodes/04.jsonl', 'graph/nodes/10.jsonl']);
    expect(files.get('graph/nodes/01.jsonl')!.split('\n').filter(Boolean).map((l) => JSON.parse(l).id)).toEqual(['N1', 'N2', 'N3']);
    expect([...files.keys()].filter((k) => k.startsWith('graph/edges/'))).toEqual(['graph/edges/01.jsonl', 'graph/edges/10.jsonl']);
  });

  it('同样的数据写两次逐字节相同；打乱内存里的先后也一样', () => {
    const a = writeDataset(sample(), schema);
    const shuffled = sample();
    shuffled.nodes.reverse();
    shuffled.edges.reverse();
    shuffled.endings[0]!.nodes = ['N3'];
    const b = writeDataset(shuffled, schema);
    expect([...b]).toEqual([...a]);
  });

  it('读回来再写，逐字节相同（墓碑记录保持日志先后，重复编号也保留）', () => {
    const files = writeDataset(sample(), schema);
    const ds = readDataset(files, schema);
    expect(ds.tombstones.map((t) => t.id)).toEqual(['N9', 'E5', 'E5']);
    expect(ds.archive[0]!.rows).toEqual([['说明'], ['第一段'], [], [null, '第二栏']]);
    expect([...writeDataset(ds, schema)]).toEqual([...files]);
  });

  it('终局的终点节点写成排序去重的列表', () => {
    const ds = cleanDataset();
    ds.endings[0]!.nodes = ['N3', 'N10', 'N3', 'N2'];
    const text = writeDataset(ds, schema).get('graph/endings.jsonl')!;
    expect(JSON.parse(text.trim()).nodes).toEqual(['N2', 'N3', 'N10']);
  });

  it('只写指定的部分', () => {
    const files = writeDataset(sample(), schema, { parts: ['graph'] });
    expect([...files.keys()].some((k) => k.startsWith('refs/') || k.startsWith('archive/'))).toBe(false);
  });

  it('拒绝比程序新的格式版本', () => {
    const files = writeDataset(emptyDataset(), schema);
    files.set('graph/meta.json', '{"format":"cyberpunk2048data/graph","version":99}\n');
    expect(() => readDataset(files, schema)).toThrow(StoreError);
  });

  describe('规范写法检查', () => {
    const good = () => writeDataset(sample(), schema);
    it('规范的文件没有问题', () => {
      expect(checkCanonical(good(), schema)).toEqual([]);
    });
    it('查出键序不对', () => {
      const f = good();
      f.set('graph/nodes/04.jsonl', f.get('graph/nodes/04.jsonl')!.replace('{"id":"N4","name"', '{"name"').replace(',"criteria"', ',"id":"N4","criteria"'));
      expect(checkCanonical(f, schema)).toEqual([{ path: 'graph/nodes/04.jsonl', problem: 'differs' }]);
    });
    it('查出没排序、末尾少换行', () => {
      const f = good();
      const lines = f.get('graph/nodes/01.jsonl')!.trim().split('\n').reverse();
      f.set('graph/nodes/01.jsonl', lines.join('\n'));
      expect(checkCanonical(f, schema)).toEqual([{ path: 'graph/nodes/01.jsonl', problem: 'differs' }]);
    });
    it('查出放错文件的记录', () => {
      const f = good();
      const n4 = f.get('graph/nodes/04.jsonl')!;
      f.delete('graph/nodes/04.jsonl');
      f.set('graph/nodes/03.jsonl', n4);
      const problems = checkCanonical(f, schema);
      expect(problems).toContainEqual({ path: 'graph/nodes/03.jsonl', problem: 'unexpected' });
      expect(problems).toContainEqual({ path: 'graph/nodes/04.jsonl', problem: 'missing' });
    });
  });
});
