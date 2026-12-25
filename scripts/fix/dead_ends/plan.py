"""按代理逐条判断生成补丁，只用 Python 标准库。同一份脚本用在两个目录：
  scripts/fix/hub_links/  硬接清理：N012、N349、N069、N2098 的前提促进入线逐条复核
  scripts/fix/dead_ends/  死路清理：没有任何出线的节点补去路、删去或暂留

    python3 scripts/fix/<目录>/plan.py        # 在清理前的 data/graph/ 上生成 patch.jsonl 和 changes.jsonl
    python3 scripts/fix/patch.py scripts/fix/<目录>/patch.jsonl   # 落补丁

输入 decisions.jsonl（代理逐条判断，字段见 README）：
  hub_edge  keep 保留 / retarget 改接到更具体的节点 / delete 删除 / change_relation 改关系（促进 ↔ 抑制）
  dead_end  add 补一条去路 / delete_node 删去节点（连同它的线） / none 暂不处理
  add_edge  别的改动之后要补的线（rationale 写为什么）
落补丁前核对（任何一条不满足就不生成补丁）：新线不颠倒（维持线除外）、不重复、前提促进不成环（维持线不算）；
改接的目标能沿前提促进线走到终局；删线、改接、改关系、删节点以后，涉及的起点仍能沿前提促进线走到终局；不产生新的死路。
"""
import collections
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
from patch import Graph, diff, natural_key, read_jsonl, summary, write_jsonl  # noqa: E402

TODAY = '2026-12-25'
TAG = {'hub_links': '硬接清理', 'dead_ends': '死路清理'}[os.path.basename(HERE)]
UNREVIEWED = '未经独立复核'
HUBS = ('N012', 'N349', 'N069', 'N2098')
PUSH = ('前提', '促进')


def main():
    base = Graph()
    g = base.copy()
    nodes, edges, tombstones = g.nodes, g.edges, g.tombstones
    terminal = {t for d in g.endings for t in d['nodes']}
    decisions = read_jsonl(os.path.join(HERE, 'decisions.jsonl'))
    next_edge = [g.next_id('E')]
    log = []

    def persistent(k):
        return (nodes[k].get('note') or '').lstrip().startswith('持续型')

    def maintenance(e):
        return e['relation'] in ('促进', '抑制') and persistent(e['to']) and nodes[e['from']]['year'] > nodes[e['to']]['year']

    def append_log(rec, text):
        old = rec.get('change_log') or ''
        rec['change_log'] = f'{old}；{text}' if old else text

    def exists(a, rel, b):
        return any(x['from'] == a and x['to'] == b and x['relation'] == rel for x in edges.values())

    def check_new(a, b, rel, what):
        if b not in nodes:
            sys.exit(f'{what}：目标 {b} 不存在')
        if rel not in ('前提', '促进', '抑制'):
            sys.exit(f'{what}：关系 {rel} 不对')
        if nodes[b]['year'] < nodes[a]['year'] and not (rel in ('促进', '抑制') and persistent(b)):
            sys.exit(f'{what}：{a}（{nodes[a]["year"]}）→ {b}（{nodes[b]["year"]}）会颠倒')

    def new_edge(a, b, rel, reason, purpose, change_log, agent, refined_from=None, allow_dup=False):
        if exists(a, rel, b):
            if allow_dup:
                return None
            sys.exit(f'{a} {rel} {b} 已经有了，不能重复加')
        eid = f'E{next_edge[0]}'
        next_edge[0] += 1
        ne = {'id': eid, 'from': a, 'relation': rel, 'to': b, 'reason': reason, 'basis': '待补', 'basis_type': '无依据',
              'counterexample': '待补', 'note': '依据待补', 'group': nodes[a]['group'], 'change_log': change_log,
              'purpose': purpose, 'evidence_strength': '逐条看', 'agent_reason': agent}
        if refined_from:
            ne['refined_from'] = refined_from
        edges[eid] = ne
        return ne

    def tomb(e, why):
        tombstones.append({'kind': '连线', 'id': e['id'], 'content': f"{e['from']} {e['relation']} {e['to']}", 'action': '删除',
                           'change_log': f'{TAG}（{TODAY}）：{why}', 'source': TAG})

    seen = set()
    retargets = []
    brake_only = {base.edges[d['edge']]['from'] if d['kind'] == 'hub_edge' else d['node']
                  for d in decisions if d.get('brake_only') and (d['kind'] != 'hub_edge' or d['edge'] in base.edges)}
    added = collections.defaultdict(list)   # 死路补接：节点 → 新加的线
    for d in decisions:
        if d['kind'] == 'hub_edge':
            eid = d['edge']
            if eid in seen:
                sys.exit(f'{eid} 有两个决定')
            seen.add(eid)
            e = edges.get(eid)
            if e is None or e['to'] not in HUBS or e['relation'] not in PUSH:
                sys.exit(f'{eid} 不是枢纽节点的前提促进入线（是不是已经落过补丁？）')
            k = d['decision']
            rat = d.get('rationale', '')
            if k == 'keep':
                log.append({'edge': eid, 'action': '保留', 'hub': e['to'], 'why': rat})
            elif k == 'delete':
                del edges[eid]
                tomb(e, f"{e['to']} 是多个终局共用或宽泛的终点节点，这条线不直接影响它的达成标准；代理判断：{rat}；{UNREVIEWED}")
                log.append({'edge': eid, 'action': '删除', 'hub': e['to'], 'why': rat})
            elif k == 'retarget':
                rel = d.get('new_relation') or e['relation']
                b = d['new_target']
                if b in HUBS:
                    sys.exit(f'{eid}：改接目标 {b} 仍是枢纽节点')
                check_new(e['from'], b, rel, eid)
                fa = nodes[e['from']].get('threshold')
                old_purpose = e.get('purpose') or '跨接'
                # 同一阶梯的相邻级用“阶梯”；原来是“阶梯”但改接到别的阶梯，改成“跨接”
                purpose = '阶梯' if fa and fa == nodes[b].get('threshold') else ('跨接' if old_purpose == '阶梯' else old_purpose)
                retargets.append(b)
                ne = new_edge(e['from'], b, rel, d['new_reason'], purpose,
                              f'{TAG}新增（{TODAY}，细化自 {eid}；{UNREVIEWED}）', f'代理（{TAG}）：{rat}', eid, allow_dup=True)
                del edges[eid]
                if ne is None:
                    tomb(e, f"改接到 {b} 时发现已有同样的线，只删旧线；代理判断：{rat}；{UNREVIEWED}")
                    log.append({'edge': eid, 'action': '删除（改接目标已有同样的线）', 'hub': e['to'], 'to': b, 'why': rat})
                else:
                    tomb(e, f"{e['to']} 是宽泛的终点节点，改接为 {ne['id']}（{e['from']} {rel} {b}）；代理判断：{rat}；{UNREVIEWED}")
                    log.append({'edge': eid, 'action': '改接', 'hub': e['to'], 'new_edge': ne['id'], 'to': b, 'why': rat})
            elif k == 'change_relation':
                rel = d['new_relation']
                if rel == e['relation'] or rel not in ('前提', '促进', '抑制'):
                    sys.exit(f'{eid}：新关系 {rel} 不对')
                if exists(e['from'], rel, e['to']):
                    sys.exit(f'{eid}：改成 {rel} 会和已有的线重复')
                append_log(e, f"{TAG}（{TODAY}）：关系由“{e['relation']}”改为“{rel}”，理由原为“{e.get('reason', '')}”；代理判断：{rat}；{UNREVIEWED}")
                e['relation'] = rel
                e['reason'] = d['new_reason']
                log.append({'edge': eid, 'action': '改关系', 'hub': e['to'], 'relation': rel, 'why': rat})
            else:
                sys.exit(f'{eid}：不认识的决定 {k}')
        elif d['kind'] in ('dead_end', 'add_edge'):
            # dead_end：原来没有任何出线的节点；add_edge：别的改动之后要补的线（rationale 写为什么）
            a = d['node']
            if d['kind'] == 'dead_end':
                if a in seen:
                    sys.exit(f'{a} 有两个决定')
                seen.add(a)
            if d['decision'] not in ('add', 'none', 'delete_node') or (d['kind'] == 'add_edge' and d['decision'] != 'add'):
                sys.exit(f'{a}：不认识的决定 {d["decision"]}（add_edge 只能是 add）')
            if d['decision'] == 'add' and not d.get('edges'):
                sys.exit(f'{a}：add 却没有给线')
            if d['kind'] == 'dead_end' and any(x['from'] == a and x['relation'] != '互斥' for x in edges.values()):
                sys.exit(f'{a} 已经有出线，不是死路了（是不是已经落过补丁？）')
            if d['decision'] == 'none':
                log.append({'node': a, 'action': '死路不补', 'why': d.get('rationale', '')})
                continue
            if d['decision'] == 'delete_node':
                if a in terminal or any(v.get('threshold') == a for v in nodes.values()):
                    sys.exit(f'{a} 是终点节点或别的节点的所属门槛，不能删')
                rat = d.get('rationale', '')
                for x in sorted([x for x in edges.values() if a in (x['from'], x['to'])], key=lambda x: natural_key(x['id'])):
                    del edges[x['id']]
                    tomb(x, f'删去死路节点 {a} 时一并删去；代理判断：{rat}；{UNREVIEWED}')
                v = nodes.pop(a)
                tombstones.append({'kind': '节点', 'id': a, 'content': v['name'], 'action': '删除',
                                   'change_log': f'{TAG}（{TODAY}）：没有去路，在 2026–2055 年对图里的节点都起不了作用；代理判断：{rat}；{UNREVIEWED}',
                                   'source': TAG})
                log.append({'node': a, 'action': '删节点', 'why': rat})
                continue
            why = f'{a} 原来没有去路' if d['kind'] == 'dead_end' else d.get('rationale', '')
            for x in d.get('edges', []):
                check_new(a, x['to'], x['relation'], a)
                ne = new_edge(a, x['to'], x['relation'], x['reason'], '跨接', f'{TAG}补接（{TODAY}；{UNREVIEWED}）：{why}',
                              f'代理（{TAG}补接，把握{x.get("confidence", "中")}）：{d.get("rationale") or x["reason"]}')
                if ne is not None:
                    added[a].append(ne)
                    log.append({'node': a, 'action': '补接', 'new_edge': ne['id'], 'to': x['to'], 'relation': x['relation'], 'why': x['reason']})
        else:
            sys.exit(f'不认识的记录：{d}')

    # 核对：起点仍能走到终局；没有新的前提促进环（维持线不算）
    out = collections.defaultdict(list)
    for e in edges.values():
        if e['relation'] in PUSH:
            out[e['from']].append(e)
    base_out = collections.defaultdict(list)
    for e in base.edges.values():
        if e['relation'] in PUSH:
            base_out[e['from']].append(e)

    def reaches(k, adj=out):
        st, sn = [k], {k}
        while st:
            v = st.pop()
            if v in terminal:
                return True
            for e in adj[v]:
                if e['to'] not in sn:
                    sn.add(e['to'])
                    st.append(e['to'])
        return False
    # 原来能走到终局、改完走不到的起点；brake_only 标明有意留作阻力节点
    starts = {base.edges[x['edge']]['from'] for x in log if x.get('action', '').startswith(('删除', '改接', '改关系'))}
    starts |= {x['from'] for d in log if d.get('action') == '删节点' for x in base.edges.values() if x['to'] == d['node']}
    lost = sorted({k for k in starts if k in nodes and k not in brake_only and reaches(k, base_out) and not reaches(k)}, key=natural_key)
    if lost:
        sys.exit(f'删线、改接、改关系或删节点以后，这些起点沿前提促进线走不到终局了：{lost}')
    for k in sorted(brake_only, key=natural_key):
        # 阻力节点：沿前提促进线走不到终局（出线是抑制线，或者推动的也是阻力节点）
        if reaches(k):
            sys.exit(f'{k} 标为阻力节点（brake_only），却能沿前提促进线走到终局')
    for k, es in added.items():
        if k not in brake_only and not reaches(k):
            sys.exit(f'死路 {k} 补的线（{[x["id"] for x in es]}）没有给它一条走到终局的前提促进路；有意留作阻力节点的要标 brake_only')
    bad_targets = sorted({b for b in retargets if not reaches(b)}, key=natural_key)
    if bad_targets:
        sys.exit(f'改接的目标沿前提促进线走不到终局：{bad_targets}')
    color, cyc = {}, []
    def dfs(s):
        st = [(s, iter([e['to'] for e in out[s] if not maintenance(e)]))]
        color[s] = 1
        while st:
            v, it = st[-1]
            nxt = next(it, None)
            if nxt is None:
                color[v] = 2
                st.pop()
            elif color.get(nxt, 0) == 0:
                color[nxt] = 1
                st.append((nxt, iter([e['to'] for e in out[nxt] if not maintenance(e)])))
            elif color.get(nxt) == 1:
                cyc.append((v, nxt))
    for k in sorted(nodes, key=natural_key):
        if color.get(k, 0) == 0:
            dfs(k)
    if cyc:
        sys.exit(f'出现前提促进环：{cyc[:5]}')

    def dead(gr):
        outs = {x['from'] for x in gr.edges.values() if x['relation'] != '互斥'}
        return {k for k in gr.nodes if k not in terminal and k not in outs}
    newly_dead = sorted(dead(g) - dead(base), key=natural_key)
    if newly_dead:
        sys.exit(f'这些节点因为删线或删节点成了死路：{newly_dead}')

    ops = diff(base, g)
    write_jsonl(os.path.join(HERE, 'patch.jsonl'), ops)
    write_jsonl(os.path.join(HERE, 'changes.jsonl'), log)
    c = collections.Counter((x.get('hub', '死路'), x['action']) for x in log)
    for k in sorted(c):
        print(k, c[k])
    print('补丁：', summary(ops))


if __name__ == '__main__':
    main()
