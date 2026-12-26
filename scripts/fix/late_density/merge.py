"""把各组草稿（drafts/out_*.json）和复核意见（reviews/review_*.json）合成 proposals.json：去掉不进的节点和涉及它们的线，
按复核改字段、删线、加线。review_z.json 是合并时另外撤掉的跨终局线。只用 Python 标准库。

    python3 scripts/fix/late_density/merge.py
"""
import json, glob, os, sys, collections
W = os.path.dirname(os.path.abspath(__file__))
nodes, edges = [], []
for p in sorted(glob.glob(f'{W}/drafts/out_*.json'), key=lambda s: int(s.split('_')[-1].split('.')[0])):
    d = json.load(open(p, encoding='utf-8'))
    nodes += d['nodes']; edges += d['edges']
verdict, drop, add, extra = {}, set(), [], {}
for p in sorted(glob.glob(f'{W}/reviews/review_*.json')):
    r = json.load(open(p, encoding='utf-8'))
    verdict.update(r['nodes'])
    for t, ch in r.get('node_changes', {}).items():   # 合并时另改的字段：叠加在复核意见之上，不替换复核意见
        extra.setdefault(t, {}).update(ch)
    for x in r.get('edges_drop', []):
        drop.add((x['from'], x['to'], x['relation']))
    add += r.get('edges_add', [])
missing = [n['tmp'] for n in nodes if n['tmp'] not in verdict]
unknown = [t for t in extra if t not in {n['tmp'] for n in nodes}]
if unknown:
    sys.exit(f'node_changes 里的临时编号不存在：{unknown}')
if missing:
    sys.exit(f'没有复核意见的节点：{missing[:10]}（共 {len(missing)} 个）')
c = collections.Counter(verdict[n['tmp']]['verdict'] for n in nodes)
print('复核：', dict(c))
out_nodes = []
rejected = set()
for n in nodes:
    v = verdict[n['tmp']]
    if v['verdict'] == '不进':
        rejected.add(n['tmp']); continue
    n = dict(n)
    for k, val in (v.get('changes') or {}).items():
        n[k] = val
    if v['verdict'] == '改后进':
        n['agent_reason'] = f"代理（后期加密）起草，复核改后进：{v.get('reason', '')}"
    else:
        n['agent_reason'] = f"代理（后期加密）起草，复核通过：{v.get('reason', '')}"
    if n['tmp'] in extra:
        ch = dict(extra[n['tmp']])
        why = ch.pop('_why', '')
        for k, val in ch.items():
            n[k] = val
        n['agent_reason'] += f"；合并后按第二轮复核另改（{'、'.join(ch)}）：{why}"
    out_nodes.append(n)
keep_ids = {n['tmp'] for n in out_nodes}
def ok(x):
    return x['from'] not in rejected and x['to'] not in rejected and (x['from'], x['to'], x['relation']) not in drop
out_edges = [x for x in edges if ok(x)] + [x for x in add if ok(x)]
# 被拒节点的事件挂靠：挂在被拒门槛上的事件也拿掉
changed = True
while changed:
    changed = False
    for n in list(out_nodes):
        if n.get('node_type') == '事件' and n.get('threshold') in rejected:
            out_nodes.remove(n); rejected.add(n['tmp']); changed = True
    out_edges = [x for x in out_edges if ok(x)]
json.dump({'nodes': out_nodes, 'edges': out_edges}, open(f'{W}/proposals.json', 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
print('进图节点', len(out_nodes), '线', len(out_edges), '拒绝', len(rejected))
