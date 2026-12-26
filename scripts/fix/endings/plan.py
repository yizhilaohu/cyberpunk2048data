"""终局走向：终点节点标持续型、移出早期的通用终点节点、补终点之间的互斥线。生成补丁，只用 Python 标准库。

    python3 scripts/fix/endings/plan.py        # 生成 patch.jsonl 和 changes.jsonl
    python3 scripts/fix/patch.py scripts/fix/endings/patch.jsonl
    pnpm cli fmt

输入（本目录，代理逐条判断，另一个代理复核后写入）：
  persist.jsonl          每个还不是持续型的终点节点一条：persist（终局要求它到 2055 年底仍成立）/ keep（一次性事件或只增不减的累计）/ unclear
  early_terminals.jsonl  早于 2040 年的终点节点：keep / remove（通用的早期里程碑，几乎所有走向里都会成立，不区分终局）
  exclusions.jsonl       新增的终点节点互斥对（同一时点、同一指标取相反区间）
落补丁前核对（任何一条不满足就不生成补丁）：标持续型的是终点节点、原来不是持续型；移出的终点节点仍沿前提促进线走得到这个终局余下的终点，
终局至少留两个终点；互斥对是不同终局的终点节点，之间没有前提促进线、没有已有的互斥线；改完以后全图没有颠倒的线（维持线除外）、
前提促进不成环（维持线不算）。
"""
import collections
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
from patch import Graph, diff, natural_key, read_jsonl, summary, write_jsonl  # noqa: E402

TODAY = '2026-12-25'
TAG = '终局走向'
UNREVIEWED = '未经独立复核'
PUSH = ('前提', '促进')
MARK = '持续型'


def main():
    base = Graph()
    g = base.copy()
    nodes, edges = g.nodes, g.edges
    endings = {d['id']: d for d in g.endings}
    log, errors = [], []

    def err(msg):
        errors.append(msg)

    def append_log(rec, text):
        old = rec.get('change_log') or ''
        rec['change_log'] = f'{old}；{text}' if old else text

    def persistent(k):
        return (nodes[k].get('note') or '').lstrip().startswith(MARK)

    def out_push():
        out = collections.defaultdict(list)
        for e in edges.values():
            if e['relation'] in PUSH:
                out[e['from']].append(e['to'])
        return out

    def reaches(k, targets, out):
        st, seen = [k], {k}
        while st:
            v = st.pop()
            if v in targets and v != k:
                return True
            for w in out[v]:
                if w not in seen:
                    seen.add(w)
                    st.append(w)
        return False

    # 1. 移出早期的通用终点节点
    removed = set()
    out = out_push()
    for d in read_jsonl(os.path.join(HERE, 'early_terminals.jsonl')):
        k, eid = d['node'], d['ending'].split()[0]
        if eid not in endings or k not in endings[eid]['nodes']:
            err(f'{k} 不是 {eid} 的终点节点（是不是已经落过补丁？）')
            continue
        if d['decision'] == 'keep':
            log.append({'node': k, 'ending': eid, 'action': '保留终点', 'why': d['reason']})
            continue
        if d['decision'] != 'remove':
            err(f'{k}：不认识的决定 {d["decision"]}')
            continue
        rest = [t for t in endings[eid]['nodes'] if t != k]
        if len(rest) < 2:
            err(f'{eid} 移出 {k} 以后只剩 {len(rest)} 个终点节点')
            continue
        if not reaches(k, set(rest), out):
            err(f'{k} 移出 {eid} 以后沿前提促进线走不到 {eid} 余下的终点')
            continue
        endings[eid]['nodes'] = rest
        removed.add(k)
        append_log(nodes[k], f'{TAG}（{TODAY}）：移出 {eid} 的终点节点，仍沿前提促进线通向 {eid}（{d["path_or_edge"]}）；'
                             f'代理判断：{d["reason"]}；{UNREVIEWED}')
        log.append({'node': k, 'ending': eid, 'action': '移出终点', 'why': d['reason']})
    terminal = {t for d in g.endings for t in d['nodes']}
    endof = collections.defaultdict(set)
    for d in g.endings:
        for t in d['nodes']:
            endof[t].add(d['id'])

    # 2. 终点节点标持续型
    for d in read_jsonl(os.path.join(HERE, 'persist.jsonl')):
        k = d['node']
        if d['decision'] != 'persist':
            log.append({'node': k, 'action': '不标持续型' if d['decision'] == 'keep' else '待定', 'why': d['reason']})
            continue
        if k in removed:
            log.append({'node': k, 'action': '已移出终点，不标持续型', 'why': d['reason']})
            continue
        if k not in terminal:
            err(f'{k} 不是终点节点')
            continue
        if persistent(k):
            err(f'{k} 已经是持续型（是不是已经落过补丁？）')
            continue
        window = d.get('window') or '2055 年底'
        sp = ' ' if window[:1].isdigit() else ''      # “到 2055 年底”数字前留空格，“到人类消失时”不留
        old = (nodes[k].get('note') or '').strip()
        nodes[k]['note'] = f'{MARK}（达成后须保持到{sp}{window}）' + (f'；{old}' if old else '')
        append_log(nodes[k], f'{TAG}（{TODAY}）：标为持续型，终局要求它到{sp}{window}仍成立；代理判断：{d["reason"]}；{UNREVIEWED}')
        log.append({'node': k, 'action': '标持续型', 'window': window, 'why': d['reason']})

    # 3. 终点节点之间的互斥线
    nxt = g.next_id('E')
    for d in read_jsonl(os.path.join(HERE, 'exclusions.jsonl')):
        a, b = sorted((d['a'], d['b']), key=natural_key)
        if a not in terminal or b not in terminal:
            err(f'{a}、{b} 不都是终点节点')
            continue
        if endof[a] & endof[b]:
            err(f'{a}、{b} 同属一个终局')
            continue
        if any({x['from'], x['to']} == {a, b} and x['relation'] in PUSH + ('互斥',) for x in edges.values()):
            err(f'{a}、{b} 之间已经有前提、促进或互斥线')
            continue
        eid = f'E{nxt}'
        nxt += 1
        edges[eid] = {'id': eid, 'from': a, 'relation': '互斥', 'to': b, 'reason': d['reason'], 'basis': f'按 {a} 与 {b} 的达成标准',
                      'basis_type': '按定义', 'group': nodes[a]['group'], 'purpose': '分岔',
                      'change_log': f'{TAG}新增互斥（{TODAY}，终局分岔：{"、".join(sorted(endof[a]))} 对 {"、".join(sorted(endof[b]))}；{UNREVIEWED}）'}
        log.append({'edge': eid, 'action': '新增互斥', 'from': a, 'to': b, 'why': d['reason']})

    # 核对：全图没有颠倒的线（维持线除外），前提促进不成环（维持线不算）
    def maintenance(e):
        return e['relation'] in ('促进', '抑制') and persistent(e['to']) and nodes[e['from']]['year'] > nodes[e['to']]['year']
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
    if errors:
        print('\n'.join(errors))
        sys.exit(f'共 {len(errors)} 个问题，没有生成补丁')
    ops = diff(base, g, endings=True)
    write_jsonl(os.path.join(HERE, 'patch.jsonl'), ops)
    write_jsonl(os.path.join(HERE, 'changes.jsonl'), log)
    for k, v in sorted(collections.Counter(x['action'] for x in log).items()):
        print(k, v)
    print('补丁：', summary(ops))


if __name__ == '__main__':
    main()
