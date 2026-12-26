"""终局之间的连线：复核一个终局的终点节点推动另一个终局的终点节点的线，给删线以后走不到所属终局的节点找归属。生成补丁，只用 Python 标准库。

    python3 scripts/fix/ending_links/plan.py        # 生成 patch.jsonl 和 changes.jsonl
    python3 scripts/fix/patch.py scripts/fix/ending_links/patch.jsonl
    pnpm cli fmt

输入 decisions.jsonl（代理逐条判断，另一个代理复核后写入）：
  {"kind": "edge", "edge", "decision": keep / delete / change_relation, "new_relation", "new_reason", "confidence", "rationale"}
  {"kind": "orphan", "node", "decision": add / rehome / none, "edges": [{"to", "relation", "reason", "confidence"}], "home_ending", "rationale"}
落补丁前核对（任何一条不满足就不生成补丁）：每条线、每个节点只有一个决定；删改的线是推动线；新线不颠倒（维持线除外）、不重复、不成环；
补线的节点沿前提促进线走得到自己的所属终局；改所属终局的节点沿前提促进线走得到新的终局；改完以后原来走得到终局的节点仍走得到，不产生新的死路。
另外列出删线以后走不到自己所属终局的节点（不阻止生成补丁，写进 changes.jsonl，README 里交代）。
"""
import collections
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
from patch import Graph, diff, natural_key, read_jsonl, summary, write_jsonl  # noqa: E402

TODAY = '2026-12-25'
TAG = '终局连线'
UNREVIEWED = '未经独立复核'
PUSH = ('前提', '促进')


def main():
    base = Graph()
    g = base.copy()
    nodes, edges, tombstones = g.nodes, g.edges, g.tombstones
    endings = {d['id']: d for d in g.endings}
    terminal = {t for d in g.endings for t in d['nodes']}
    decisions = read_jsonl(os.path.join(HERE, 'decisions.jsonl'))
    nxt = [g.next_id('E')]
    log, errors, seen = [], [], set()

    def err(msg):
        errors.append(msg)

    def append_log(rec, text):
        old = rec.get('change_log') or ''
        rec['change_log'] = f'{old}；{text}' if old else text

    def persistent(k):
        return (nodes[k].get('note') or '').lstrip().startswith('持续型')

    def maintenance(e):
        return e['relation'] in ('促进', '抑制') and persistent(e['to']) and nodes[e['from']]['year'] > nodes[e['to']]['year']

    def push_out(store):
        out = collections.defaultdict(list)
        for e in store.values():
            if e['relation'] in PUSH:
                out[e['from']].append(e['to'])
        return out

    def reach_endings(k, out):
        st, sn, got = [k], {k}, set()
        while st:
            v = st.pop()
            for d in g.endings:
                if v in d['nodes']:
                    got.add(d['id'])
            for w in out[v]:
                if w not in sn:
                    sn.add(w)
                    st.append(w)
        return got

    for d in decisions:
        key = (d['kind'], d.get('edge') or d.get('node'))
        if key in seen:
            err(f'{key[1]} 有两个决定')
            continue
        seen.add(key)
        rat = d.get('rationale', '')
        if d['kind'] == 'edge':
            eid = d['edge']
            e = edges.get(eid)
            if e is None or e['relation'] not in PUSH:
                err(f'{eid} 不存在或不是推动线（是不是已经落过补丁？）')
                continue
            k = d['decision']
            if k == 'keep':
                log.append({'edge': eid, 'action': '保留', 'why': rat})
            elif k == 'delete':
                del edges[eid]
                src = (f'一个终局的终点节点推动另一个终局的终点节点' if e['from'] in terminal
                       else f'原来的终点节点 {e["from"]}（终局走向那一步已移出终点）推动另一个终局的终点节点')
                tombstones.append({'kind': '连线', 'id': eid, 'content': f"{e['from']} {e['relation']} {e['to']}", 'action': '删除',
                                   'change_log': f'{TAG}（{TODAY}）：{src}，会把起点的整个上游都算作后者的上游；'
                                                 f'代理判断：{rat}；{UNREVIEWED}', 'source': TAG})
                log.append({'edge': eid, 'action': '删除', 'why': rat})
            elif k == 'change_relation':
                rel = d.get('new_relation')
                if rel not in ('前提', '促进', '抑制') or rel == e['relation']:
                    err(f'{eid}：新关系 {rel} 不对')
                    continue
                if any(x['from'] == e['from'] and x['to'] == e['to'] and x['relation'] == rel for x in edges.values()):
                    err(f'{eid}：改成 {rel} 会和已有的线重复')
                    continue
                append_log(e, f'{TAG}（{TODAY}）：关系由“{e["relation"]}”改为“{rel}”，理由原为“{e.get("reason", "")}”；代理判断：{rat}；{UNREVIEWED}')
                e['relation'] = rel
                e['reason'] = d['new_reason']
                log.append({'edge': eid, 'action': '改关系', 'relation': rel, 'why': rat})
            else:
                err(f'{eid}：不认识的决定 {k}')
        elif d['kind'] == 'orphan':
            k = d['node']
            if k not in nodes:
                err(f'{k} 不存在')
                continue
            dec = d['decision']
            if dec == 'none':
                log.append({'node': k, 'action': '不处理', 'why': rat})
            elif dec == 'rehome':
                he = d.get('home_ending')
                if he not in endings or he == nodes[k].get('home_ending'):
                    err(f'{k}：新的所属终局 {he} 不对')
                    continue
                append_log(nodes[k], f'{TAG}（{TODAY}）：所属终局由 {nodes[k].get("home_ending")} 改为 {he}；代理判断：{rat}；{UNREVIEWED}')
                nodes[k]['home_ending'] = he
                log.append({'node': k, 'action': '改所属终局', 'home_ending': he, 'why': rat})
            elif dec == 'add':
                if not d.get('edges'):
                    err(f'{k}：add 却没有给线')
                    continue
                for x in d['edges']:
                    b, rel = x['to'], x['relation']
                    if b not in nodes or rel not in ('前提', '促进', '抑制'):
                        err(f'{k} → {b}：目标或关系不对')
                        continue
                    if any(y['from'] == k and y['to'] == b and y['relation'] == rel for y in edges.values()):
                        err(f'{k} {rel} {b} 已经有了')
                        continue
                    eid = f'E{nxt[0]}'
                    nxt[0] += 1
                    edges[eid] = {'id': eid, 'from': k, 'relation': rel, 'to': b, 'reason': x['reason'], 'basis': '待补', 'basis_type': '无依据',
                                  'counterexample': '待补', 'note': '依据待补', 'group': nodes[k]['group'], 'purpose': '跨接', 'evidence_strength': '逐条看',
                                  'change_log': f'{TAG}补接（{TODAY}；{UNREVIEWED}）：删线以后 {k} 走不到所属终局 {nodes[k].get("home_ending")}',
                                  'agent_reason': f'代理（{TAG}，把握{x.get("confidence", "中")}）：{rat}'}
                    log.append({'node': k, 'action': '补接', 'new_edge': eid, 'to': b, 'relation': rel, 'why': x['reason']})
            else:
                err(f'{k}：不认识的决定 {dec}')
        else:
            err(f'不认识的记录：{d}')

    # 核对
    out0, out1 = push_out(base.edges), push_out(edges)
    for d in decisions:
        if d['kind'] == 'orphan' and d['decision'] == 'add' and nodes[d['node']].get('home_ending') not in reach_endings(d['node'], out1):
            err(f'{d["node"]} 补线以后沿前提促进线仍走不到所属终局 {nodes[d["node"]].get("home_ending")}')
        if d['kind'] == 'orphan' and d['decision'] == 'rehome' and d.get('home_ending') not in reach_endings(d['node'], out1):
            err(f'{d["node"]} 沿前提促进线走不到新的所属终局 {d.get("home_ending")}')
    starts = {base.edges[d['edge']]['from'] for d in decisions if d['kind'] == 'edge' and d['decision'] != 'keep' and d['edge'] in base.edges}
    for k in sorted(starts, key=natural_key):
        if k not in terminal and reach_endings(k, out0) and not reach_endings(k, out1):
            err(f'{k} 删改以后沿前提促进线走不到任何终局了')
    def dead(store):
        outs = {x['from'] for x in store.values() if x['relation'] != '互斥'}
        return {k for k in nodes if k not in terminal and k not in outs}
    for k in sorted(dead(edges) - dead(base.edges), key=natural_key):
        err(f'{k} 成了死路')
    for e in edges.values():
        if e['relation'] in PUSH + ('抑制',) and nodes[e['to']]['year'] < nodes[e['from']]['year'] and not maintenance(e):
            err(f'{e["id"]} {e["from"]}（{nodes[e["from"]]["year"]}）→ {e["to"]}（{nodes[e["to"]]["year"]}）年份颠倒')
    adj = collections.defaultdict(list)
    for e in edges.values():
        if e['relation'] in PUSH and not maintenance(e):
            adj[e['from']].append(e['to'])
    color = {}
    for s in sorted(nodes, key=natural_key):
        if s in color:
            continue
        color[s] = 1
        stack = [(s, iter(adj[s]))]
        while stack:
            v, it = stack[-1]
            w = next(it, None)
            if w is None:
                color[v] = 2
                stack.pop()
            elif w not in color:
                color[w] = 1
                stack.append((w, iter(adj[w])))
            elif color[w] == 1:
                err(f'前提促进成环：{v} → {w}')
    # 删线以后走不到自己所属终局的节点（原来走得到）：只列出，不阻止
    homes = {k: v.get('home_ending') for k, v in nodes.items() if v.get('home_ending') in endings}
    reach0, reach1 = {}, {}
    for k in homes:
        reach0[k] = homes[k] in reach_endings(k, out0) if base.nodes.get(k, {}).get('home_ending') == homes[k] else False
        reach1[k] = homes[k] in reach_endings(k, out1)
    for k in sorted(homes, key=natural_key):
        if reach0[k] and not reach1[k]:
            log.append({'node': k, 'action': '走不到所属终局', 'home_ending': homes[k]})
    if errors:
        print('\n'.join(errors))
        sys.exit(f'共 {len(errors)} 个问题，没有生成补丁')
    ops = diff(base, g)
    write_jsonl(os.path.join(HERE, 'patch.jsonl'), ops)
    write_jsonl(os.path.join(HERE, 'changes.jsonl'), log)
    for k, v in sorted(collections.Counter(x['action'] for x in log).items()):
        print(k, v)
    print('补丁：', summary(ops))


if __name__ == '__main__':
    main()
