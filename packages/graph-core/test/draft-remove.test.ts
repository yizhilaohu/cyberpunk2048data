import { describe, expect, it } from 'vitest';
import { applyDraft, getId, removeFromDraft, type DraftOp, type RemoveResult } from '../src/index.ts';
import { cleanDataset, edge, node, realSchema } from './helpers.ts';

const schema = realSchema();
const base = () => {
  const ds = cleanDataset(); // N1 → N2 → N3（E1、E2），终局 D1 的终点是 N3
  ds.nodes.push(node('N4', { name: '第四个' }), node('N5', { name: '第五个' }));
  ds.edges.push(edge('E3', 'N4', 'N2'), edge('E4', 'N4', 'N5'));
  return ds;
};
const addNode = (id: string, extra = {}): DraftOp => ({ op: 'add', kind: 'node', id, record: node(id, { name: `新${id}`, ...extra }) });
const addEdge = (id: string, from: string, to: string): DraftOp => ({ op: 'add', kind: 'edge', id, record: edge(id, from, to) });
const set = (kind: 'node' | 'edge', id: string, key: string, before: unknown, after: unknown): DraftOp => ({ op: 'set', kind, id, fields: { [key]: { before, after } } });
const ok = (r: RemoveResult) => {
  if (!r.ok) throw new Error(`${r.message} ${JSON.stringify(r.steps)}`);
  return r;
};

describe('从草稿里拿掉一处', () => {
  it('拿掉新节点：连着它的新线、对它和这些线的修改一起去掉；别的步骤还在，后面的新记录编号往前挪也不认错', () => {
    const ops: DraftOp[] = [
      addNode('+N1'),
      set('node', 'N1', 'note', null, '改过'),
      addEdge('+E1', '+N1', 'N3'),
      addNode('+N2'),
      set('node', '+N1', 'note', null, '补一句'),
      addEdge('+E2', 'N1', '+N2'),
      set('node', 'N7', 'note', null, '按暂定编号改的 +N2'), // +N2 暂定 N7
      addEdge('+E3', '+N1', '+N2'),
    ];
    expect(applyDraft(base(), ops, schema).ids).toMatchObject({ '+N1': 'N6', '+N2': 'N7' });
    const r = ok(removeFromDraft(base(), ops, [{ kind: 'node', id: 'N6' }], schema));
    expect(r.removed).toEqual([0, 2, 4, 7]);
    expect(r.ops.map((o) => `${o.op} ${o.id}`)).toEqual(['set N1', 'add +N2', 'add +E2', 'set +N2']);
    const a = applyDraft(base(), r.ops, schema);
    expect(a.conflicts).toEqual([]);
    expect(a.ds.nodes.find((n) => getId(n) === a.ids['+N2'])!.note).toBe('按暂定编号改的 +N2');
    expect(a.ds.tombstones).toEqual(base().tombstones);
  });

  it('先加后删的：两步一起去掉，不留墓碑', () => {
    const ops: DraftOp[] = [addNode('+N1'), addEdge('+E1', '+N1', 'N3'), { op: 'delete', kind: 'node', id: '+N1', reason: '不要了' }];
    expect(applyDraft(base(), ops, schema).ds.tombstones).toHaveLength(base().tombstones.length + 2);
    expect(ok(removeFromDraft(base(), ops, [{ kind: 'node', id: '+N1' }], schema)).ops).toEqual([]);
  });

  it('只拿掉一条新线，或一处字段修改（改了几次的都算）', () => {
    const ops: DraftOp[] = [addNode('+N1'), addEdge('+E1', '+N1', 'N3'), addEdge('+E2', 'N1', '+N1'), set('node', 'N2', 'year', 2035, 2036), set('node', 'N2', 'year', 2036, 2038)];
    expect(ok(removeFromDraft(base(), ops, [{ kind: 'edge', id: '+E1' }], schema)).ops.map((o) => o.id)).toEqual(['+N1', '+E2', 'N2', 'N2']);
    expect(ok(removeFromDraft(base(), ops, [{ kind: 'node', id: 'N2' }], schema)).removed).toEqual([3, 4]);
  });

  it('一张卡里的几条一起：删旧线换新线', () => {
    const ops: DraftOp[] = [{ op: 'delete', kind: 'edge', id: 'E2', reason: '换掉' }, addEdge('+E1', 'N1', 'N3')];
    const targets = [
      { kind: 'edge' as const, id: 'E2' },
      { kind: 'edge' as const, id: '+E1' },
    ];
    expect(ok(removeFromDraft(base(), ops, targets, schema)).ops).toEqual([]);
    expect(ok(removeFromDraft(base(), ops, targets.slice(0, 1), schema)).ops.map((o) => o.id)).toEqual(['+E1']);
  });

  it('别的步骤依赖它：说明是哪几步，不硬删', () => {
    const ops: DraftOp[] = [addNode('+N1'), set('edge', 'E3', 'from', 'N4', '+N1'), { op: 'merge', kind: 'node', id: 'N5', into: '+N1', reason: '一回事' }, set('node', 'N2', 'note', null, '无关')];
    const r = removeFromDraft(base(), ops, [{ kind: 'node', id: '+N1' }], schema);
    expect(r).toMatchObject({ ok: false, why: 'depends' });
    expect(!r.ok && r.steps.map((s) => s.index)).toEqual([1, 2]);
    // 合并以后又改了被改连的线：拿掉合并，那一步就对不上了
    const merged: DraftOp[] = [{ op: 'merge', kind: 'node', id: 'N4', into: 'N1', reason: '一回事' }, set('edge', 'E4', 'from', 'N1', 'N3')];
    const m = removeFromDraft(base(), merged, [{ kind: 'node', id: 'N4' }], schema);
    expect(!m.ok && [m.why, m.steps.map((s) => s.index)]).toEqual(['depends', [1]]);
  });

  it('别的步骤连带的：指出是哪一步；草稿里没有的：说没有', () => {
    const ops: DraftOp[] = [set('node', 'N1', 'note', null, 'x'), { op: 'delete', kind: 'node', id: 'N3', reason: '不要了' }];
    const e = removeFromDraft(base(), ops, [{ kind: 'edge', id: 'E2' }], schema);
    expect(!e.ok && [e.why, e.steps]).toEqual(['cascade', [{ index: 1, message: '删节点 N3 时连带的' }]]);
    const d = removeFromDraft(base(), ops, [{ kind: 'ending', id: 'D1' }], schema);
    expect(!d.ok && d.why).toBe('cascade');
    const n = removeFromDraft(base(), ops, [{ kind: 'node', id: 'N2' }], schema);
    expect(!n.ok && n.why).toBe('none');
  });
});
