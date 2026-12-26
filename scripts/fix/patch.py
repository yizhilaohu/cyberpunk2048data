"""图数据修正的补丁：在内存里对比改前改后生成补丁，或把补丁落到 data/graph/ 上。只用 Python 标准库。

    python3 scripts/fix/patch.py scripts/fix/time_order/patch.jsonl            # 落盘
    python3 scripts/fix/patch.py scripts/fix/time_order/patch.jsonl --dry-run  # 只核对、打印要做什么

补丁每行一条操作，按顺序执行：
  {"op": "add_node" | "add_edge", "record": {整条记录}}
  {"op": "delete_node" | "delete_edge", "id": "E123", "before": {整条记录}}
  {"op": "update_node" | "update_edge", "id": "N1", "before": {改动字段的旧值}, "after": {改动字段的新值}}
      值为 null 表示字段原来没有 / 改后删去
  {"op": "append_tombstone", "record": {整条墓碑记录}}
  {"op": "update_ending", "id": "A1", "before": {改动栏的旧值}, "after": {改动栏的新值}}（只在 diff(..., endings=True) 时生成）

落盘前逐条核对：要删、要改的记录必须和 before 一致，要加的编号必须还没用过（墓碑里也没有）。
有一条对不上就整份拒绝，什么都不写——说明数据已经不是生成补丁时的样子（比如补丁已经落过）。
写回按记录的所属组分文件（组名开头的数字补足两位，和 packages/graph-core/src/store.ts 一致），
落盘后请跑 pnpm cli fmt 排成规范格式。
"""
import copy
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
GRAPH = os.path.join(ROOT, 'data', 'graph')


def natural_key(s):
    return [int(t) if t.isdigit() else t for t in re.split(r'(\d+)', s)]


def read_jsonl(path):
    with open(path, encoding='utf-8') as f:
        return [json.loads(line) for line in f if line.strip()]


def write_jsonl(path, rows):
    with open(path, 'w', encoding='utf-8') as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False, separators=(',', ':')) + '\n')


def partition_key(group):
    """和 store.ts 的 partitionKey 一致：组名开头的数字补足两位，没有数字时是 00。"""
    m = re.match(r'^(\d+)', group or '')
    return m.group(1).zfill(2) if m else '00'


def drop_empty(rec):
    """和 store.ts 一样不写空字符串、空列表。"""
    return {k: v for k, v in rec.items() if v not in ('', [], None)}


class Graph:
    """data/graph/ 的内存副本：nodes、edges 按编号存，endings、tombstones 按原顺序。"""

    def __init__(self, graph_dir=GRAPH):
        self.dir = graph_dir
        self.nodes, self.edges = {}, {}
        for sub, store in (('nodes', self.nodes), ('edges', self.edges)):
            d = os.path.join(graph_dir, sub)
            for name in sorted(os.listdir(d)):
                if name.endswith('.jsonl'):
                    for r in read_jsonl(os.path.join(d, name)):
                        store[r['id']] = r
        self.endings = read_jsonl(os.path.join(graph_dir, 'endings.jsonl'))
        p = os.path.join(graph_dir, 'tombstones.jsonl')
        self.tombstones = read_jsonl(p) if os.path.exists(p) else []

    def copy(self):
        return copy.deepcopy(self)

    def used_ids(self, prefix):
        live = self.nodes if prefix == 'N' else self.edges
        kind = '节点' if prefix == 'N' else '连线'
        ids = {k for k in live}
        ids |= {t['id'] for t in self.tombstones if t.get('kind') == kind}
        return ids

    def next_id(self, prefix):
        nums = [int(k[1:]) for k in self.used_ids(prefix) if re.fullmatch(prefix + r'\d+', k)]
        return max(nums, default=0) + 1

    def save(self):
        # 先把要写的内容全部算好，再动文件：中途出错不会留下写了一半的目录
        plan = []
        for sub, store in (('nodes', self.nodes), ('edges', self.edges)):
            d = os.path.join(self.dir, sub)
            parts = {}
            for k in sorted(store, key=natural_key):
                parts.setdefault(partition_key(store[k].get('group')), []).append(drop_empty(store[k]))
            old = {n for n in os.listdir(d) if n.endswith('.jsonl')}
            plan.append((d, parts, old - {f'{k}.jsonl' for k in parts}))
        for d, parts, stale in plan:
            for key, rows in parts.items():
                write_jsonl(os.path.join(d, f'{key}.jsonl'), rows)
            for name in stale:
                os.remove(os.path.join(d, name))
        write_jsonl(os.path.join(self.dir, 'tombstones.jsonl'), self.tombstones)
        write_jsonl(os.path.join(self.dir, 'endings.jsonl'), self.endings)


def _changed_fields(a, b):
    keys = sorted(set(a) | set(b))
    before = {k: a.get(k) for k in keys if a.get(k) != b.get(k)}
    after = {k: b.get(k) for k in keys if a.get(k) != b.get(k)}
    return before, after


def diff(old, new, endings=False):
    """old、new 是两个 Graph（new 由 old.copy() 改出来），返回补丁操作列表。
    终局默认不在补丁范围内（改了会报错，防止误改）；endings=True 时可以改已有终局的栏（update_ending），不支持增删终局。"""
    ops = []
    if old.endings != new.endings and not endings:
        raise ValueError('这个补丁改了终局；确实要改终局，调用 diff(..., endings=True)')
    if old.endings != new.endings:
        a = {d['id']: d for d in old.endings}
        b = {d['id']: d for d in new.endings}
        if list(a) != list(b):
            raise ValueError('这个补丁格式不含终局的增删或换序')
        for k in a:
            if a[k] != b[k]:
                bf, af = _changed_fields(a[k], b[k])
                ops.append({'op': 'update_ending', 'id': k, 'before': bf, 'after': af})
    for kind, a, b in (('node', old.nodes, new.nodes), ('edge', old.edges, new.edges)):
        for k in sorted(set(a) - set(b), key=natural_key):
            ops.append({'op': f'delete_{kind}', 'id': k, 'before': a[k]})
        for k in sorted(set(a) & set(b), key=natural_key):
            if a[k] != b[k]:
                bf, af = _changed_fields(a[k], b[k])
                ops.append({'op': f'update_{kind}', 'id': k, 'before': bf, 'after': af})
        for k in sorted(set(b) - set(a), key=natural_key):
            ops.append({'op': f'add_{kind}', 'record': b[k]})
    n = len(old.tombstones)
    if new.tombstones[:n] != old.tombstones:
        raise ValueError('墓碑只能追加')
    ops += [{'op': 'append_tombstone', 'record': t} for t in new.tombstones[n:]]
    return ops


def apply(g, ops):
    """把补丁落到内存里的 Graph 上；任何一条对不上就抛 ValueError，g 可能已部分改动（调用方应丢弃）。"""
    used = {'N': g.used_ids('N'), 'E': g.used_ids('E')}
    for i, op in enumerate(ops, 1):
        kind = op['op'].split('_', 1)[1]
        store = {'node': g.nodes, 'edge': g.edges}.get(kind)
        if op['op'] == 'update_ending':
            cur = next((d for d in g.endings if d['id'] == op['id']), None)
            if cur is None:
                raise ValueError(f'第 {i} 条：终局 {op["id"]} 不存在')
            for f, v in op['before'].items():
                if cur.get(f) != v:
                    raise ValueError(f'第 {i} 条：终局 {op["id"]} 的 {f} 和补丁里记的原值不一致')
            for f, v in op['after'].items():
                if v is None:
                    cur.pop(f, None)
                else:
                    cur[f] = v
        elif op['op'].startswith('add_'):
            r = op['record']
            if r['id'] in used[r['id'][0]]:
                raise ValueError(f'第 {i} 条：编号 {r["id"]} 已经用过')
            store[r['id']] = copy.deepcopy(r)
            used[r['id'][0]].add(r['id'])
        elif op['op'].startswith('delete_'):
            k = op['id']
            if store.get(k) != op['before']:
                raise ValueError(f'第 {i} 条：{k} 和补丁里记的原样不一致（或已经不存在）')
            del store[k]
        elif op['op'].startswith('update_'):
            k = op['id']
            cur = store.get(k)
            if cur is None:
                raise ValueError(f'第 {i} 条：{k} 不存在')
            for f, v in op['before'].items():
                if cur.get(f) != v:
                    raise ValueError(f'第 {i} 条：{k} 的 {f} 和补丁里记的原值不一致')
            for f, v in op['after'].items():
                if v is None:
                    cur.pop(f, None)
                else:
                    cur[f] = v
        elif op['op'] == 'append_tombstone':
            if op['record'] in g.tombstones:
                raise ValueError(f'第 {i} 条：同样的墓碑记录已经有了（{op["record"].get("id")}）')
            g.tombstones.append(copy.deepcopy(op['record']))
        else:
            raise ValueError(f'第 {i} 条：不认识的操作 {op["op"]}')
    return g


def summary(ops):
    c = {}
    for op in ops:
        c[op['op']] = c.get(op['op'], 0) + 1
    return '，'.join(f'{k} {v}' for k, v in sorted(c.items()))


def main(argv):
    if len(argv) < 2:
        sys.exit(__doc__)
    ops = read_jsonl(argv[1])
    g = Graph()
    try:
        apply(g, ops)
    except ValueError as e:
        sys.exit(f'补丁没有落：{e}')
    print('补丁：', summary(ops))
    if '--dry-run' in argv:
        print('（--dry-run：核对通过，没有写文件）')
        return
    g.save()
    print('已写回 data/graph/；请跑 pnpm cli fmt')


if __name__ == '__main__':
    main(sys.argv)
