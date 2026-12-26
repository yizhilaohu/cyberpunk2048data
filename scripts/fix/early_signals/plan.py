"""早期区分信号：把代理起草、复核通过的 2027–2032 年节点和连线写成补丁。只用 Python 标准库。

    python3 scripts/fix/early_signals/plan.py        # 生成 patch.jsonl、id_map.json
    python3 scripts/fix/patch.py scripts/fix/early_signals/patch.jsonl

输入（本目录）：
  proposals.json  {"nodes": [...], "edges": [...]}：代理按终局起草的节点（tmp 临时编号）和连线，已按复核意见改过、删去不进的
落补丁前核对：词表、方向和技能编号、年份和区间（2041–2055，区间 5–10 年）、每个新节点有来路和去路、
门槛沿前提促进线 3 步内走到所属终局、事件挂着已有或新加的门槛、所有线从早到晚（连向持续型终点的维持线除外）、
现状为“已起步”的要在现状的依据里写明年表事件编号、
不重复、不把之前删掉的线（墓碑）原样加回来、前提促进不成环（维持线不算）、名字和达成标准不点名公司或产品、
带单位的数字阈值注明草稿取值、和已有节点不疑似重复。任何一条不满足就不生成补丁。
"""
import collections
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..', '..'))
sys.path.insert(0, os.path.dirname(HERE))
from patch import Graph, diff, natural_key, summary, write_jsonl  # noqa: E402

TODAY = '2026-12-25'
TAG = '早期区分信号'
UNREVIEWED = '未经独立复核'
PUSH = ('前提', '促进')
RE_NUM = re.compile(r'\d+(\.\d+)?\s*(%|倍|个|家|万|亿|年|小时|天|周|美元|吨|瓦|千瓦|兆瓦|吉瓦|太瓦)')
RE_NAMED = re.compile(r'OpenAI|Anthropic|Google|谷歌|DeepMind|Meta|微软|Microsoft|英伟达|NVIDIA|特斯拉|Tesla|SpaceX|苹果公司|华为|台积电|'
                      r'马斯克|ChatGPT|Claude|Gemini|Neuralink|星链|Starlink|蓝色起源|Blue Origin')
NODE_KEYS = ['name', 'criteria', 'category', 'scope', 'status', 'examples', 'year', 'status_basis', 'direction', 'group', 'home_ending',
             'node_type', 'year_min', 'year_max', 'threshold', 'event_type', 'granularity', 'credibility', 'directions_secondary',
             'skills', 'direction_original', 'origin', 'note']


def bigrams(t):
    t = re.sub(r'\s+', '', t or '')
    return {t[i:i + 2] for i in range(len(t) - 1)}


def jac(a, b):
    return len(a & b) / len(a | b) if a and b else 0.0


def main():
    vocab = json.load(open(os.path.join(ROOT, 'schema', 'vocab.json'), encoding='utf-8'))['vocabularies']
    tax = json.load(open(os.path.join(ROOT, 'data', 'taxonomy', 'taxonomy.json'), encoding='utf-8'))
    directions = {d['id'] for d in tax['directions']}
    skills = {s['id'] for s in tax['skills']}
    prop = json.load(open(os.path.join(HERE, 'proposals.json'), encoding='utf-8'))
    base = Graph()
    g = base.copy()
    nodes, edges = g.nodes, g.edges
    endings = {d['id']: d for d in g.endings}
    terminal = {t for d in g.endings for t in d['nodes']}
    errors = []

    def err(msg):
        errors.append(msg)

    # 编号
    nn, ne = g.next_id('N'), g.next_id('E')
    idmap = {}
    for p in prop['nodes']:
        if p['tmp'] in idmap:
            err(f"临时编号重复：{p['tmp']}")
        idmap[p['tmp']] = f'N{nn}'
        nn += 1
    ref = lambda x: idmap.get(x, x)
    tmp_re = re.compile('|'.join(sorted(map(re.escape, idmap), key=len, reverse=True))) if idmap else None

    def untmp(text):
        return tmp_re.sub(lambda m: idmap[m.group(0)], text) if tmp_re and text else text

    for p in prop['nodes']:
        k = idmap[p['tmp']]
        rec = {'id': k}
        for key in NODE_KEYS:
            if p.get(key) not in (None, '', []):
                rec[key] = ref(p[key]) if key == 'threshold' else p[key]
        if p.get('agent_reason'):
            rec['agent_reason'] = p['agent_reason']
        for key in ('criteria', 'note', 'examples', 'agent_reason'):   # 文字里提到的临时编号换成正式编号
            if key in rec:
                rec[key] = untmp(rec[key])
        rec['change_log'] = f'{TAG}新增（{TODAY}，代理起草、复核后进图，临时编号 {p["tmp"]}；{UNREVIEWED}）'
        rec['evidence_strength'] = '逐条看'
        nodes[k] = rec
        # 字段核对
        for key, voc in (('category', 'category'), ('status', 'status'), ('node_type', 'node_type'), ('group', 'group'),
                         ('origin', 'origin'), ('granularity', 'granularity'), ('credibility', 'credibility')):
            if rec.get(key) not in vocab[voc]['values']:
                err(f'{k}（{p["tmp"]}）：{key}={rec.get(key)!r} 不在词表里')
        if rec.get('node_type') == '事件' and rec.get('event_type') not in vocab['event_type']['values']:
            err(f'{k}：事件类型 {rec.get("event_type")!r} 不对')
        for key in ('direction', 'direction_original'):
            if rec.get(key) not in directions:
                err(f'{k}：{key} {rec.get(key)!r} 不在分类表里')
        for d in rec.get('directions_secondary', []):
            if d not in directions or d == rec.get('direction'):
                err(f'{k}：副方向 {d} 不对')
        if not (1 <= len(rec.get('skills', [])) <= 4) or any(s not in skills for s in rec.get('skills', [])):
            err(f'{k}：技能 {rec.get("skills")} 不对')
        y, lo, hi = rec.get('year'), rec.get('year_min'), rec.get('year_max')
        if not all(isinstance(x, int) for x in (y, lo, hi)) or not (2027 <= lo <= y <= hi <= 2034) or not (3 <= hi - lo <= 6) or y > 2032:
            err(f'{k}：年份和区间 {lo}/{y}/{hi} 不对（早期信号年份 2027–2032，区间 3–6 年、在 2027–2034 以内）')
        if rec.get('status') == '已起步' and not re.search(r'EV[0-9A-F]{10}', rec.get('status_basis') or ''):
            err(f'{k}：现状是“已起步”，现状的依据里没有写年表事件编号')
        if rec.get('status') != '已起步' and (rec.get('status_basis') or '') != '待补':
            err(f'{k}：现状不是“已起步”，现状的依据应为“待补”')
        if rec.get('home_ending') not in endings:
            err(f'{k}：所属终局 {rec.get("home_ending")} 不存在')
        if RE_NAMED.search(rec['name'] + rec.get('criteria', '')):
            err(f'{k}：点名了公司或产品')
        # 和 scripts/fill/check.py 同一口径：去掉日期和节点编号后，带单位的数字阈值要注明草稿取值
        crit = re.sub(r'(19|20)\d\d\s*年(\d+\s*月(\d+\s*日)?)?', '', rec.get('criteria', ''))
        crit = re.sub(r'\b[NE]\d+\b', '', crit)
        if RE_NUM.search(crit) and '草稿取值' not in rec.get('criteria', '') + rec.get('note', ''):
            err(f'{k}：达成标准里有数字阈值，没注明草稿取值')
    for k in idmap.values():
        rec = nodes[k]
        if rec.get('node_type') == '事件':
            t = rec.get('threshold')
            if t not in nodes or nodes[t].get('node_type') != '门槛':
                err(f'{k}：事件的所属门槛 {t} 不是门槛')
        elif rec.get('threshold'):
            err(f'{k}：门槛不应有所属门槛')

    def persistent(k):
        return (nodes[k].get('note') or '').lstrip().startswith('持续型')

    def maintenance(e):
        return e['relation'] in ('促进', '抑制') and persistent(e['to']) and nodes[e['from']]['year'] > nodes[e['to']]['year']

    pairs = {(e['from'], e['relation'], e['to']) for e in edges.values()}
    # 清理时删掉的线（墓碑）不能原样加回来
    buried = {t['content'] for t in g.tombstones if t.get('kind') == '连线' and t.get('action') == '删除'}
    for x in prop['edges']:
        a, b, rel = ref(x['from']), ref(x['to']), x['relation']
        if a not in nodes or b not in nodes:
            err(f'线的端点不存在：{x["from"]} → {x["to"]}')
            continue
        if rel not in PUSH + ('抑制',):
            err(f'{a} → {b}：关系 {rel} 不对')
            continue
        if (a, rel, b) in pairs:
            err(f'{a} {rel} {b} 重复')
            continue
        if f'{a} {rel} {b}' in buried:
            err(f'{a} {rel} {b} 是之前删掉的线（有墓碑），不能原样加回来')
            continue
        eid = f'E{ne}'
        ne += 1
        purpose = '后果' if nodes[b].get('threshold') == a or nodes[a].get('threshold') == b else '跨接'
        e = {'id': eid, 'from': a, 'relation': rel, 'to': b, 'reason': untmp(x['reason']), 'basis': '待补', 'basis_type': '无依据',
             'counterexample': '待补', 'note': '依据待补', 'group': nodes[a]['group'],
             'change_log': f'{TAG}新增（{TODAY}，代理起草、复核后进图；{UNREVIEWED}）', 'purpose': purpose, 'evidence_strength': '逐条看'}
        edges[eid] = e
        pairs.add((a, rel, b))
        if nodes[b]['year'] < nodes[a]['year'] and not maintenance(e):
            err(f'{eid} {a}（{nodes[a]["year"]}）→ {b}（{nodes[b]["year"]}）年份颠倒')

    out, inn = collections.defaultdict(list), collections.defaultdict(list)
    for e in edges.values():
        if e['relation'] != '互斥':
            out[e['from']].append(e)
            inn[e['to']].append(e)
    for k in idmap.values():
        if not inn[k]:
            err(f'{k} {nodes[k]["name"]}：没有来路')
        if not out[k]:
            err(f'{k} {nodes[k]["name"]}：没有去路')
        if nodes[k].get('node_type') == '门槛':
            own = set(endings[nodes[k]['home_ending']]['nodes'])
            frontier, seen, ok = {k}, {k}, False
            for _ in range(3):
                nxt = set()
                for v in frontier:
                    for e in out[v]:
                        if e['relation'] in PUSH and e['to'] not in seen:
                            seen.add(e['to'])
                            nxt.add(e['to'])
                if nxt & own:
                    ok = True
                    break
                frontier = nxt
            if not ok:
                err(f'{k} {nodes[k]["name"]}：沿前提促进线 3 步内走不到所属终局 {nodes[k]["home_ending"]}')
    # 前提促进环（维持线不算）
    color = {}
    for s in sorted(nodes, key=natural_key):
        if s in color:
            continue
        stack = [(s, iter([e['to'] for e in out[s] if e['relation'] in PUSH and not maintenance(e)]))]
        color[s] = 1
        while stack:
            v, it = stack[-1]
            w = next(it, None)
            if w is None:
                color[v] = 2
                stack.pop()
            elif color.get(w) is None:
                color[w] = 1
                stack.append((w, iter([e['to'] for e in out[w] if e['relation'] in PUSH and not maintenance(e)])))
            elif color[w] == 1:
                err(f'前提促进成环：{v} → {w}')
    # 和已有节点、彼此之间疑似重复（名字 ≥0.6，或达成标准 ≥0.7，或都 ≥0.5）
    pool = [(k, bigrams(v['name']), bigrams(v.get('criteria', ''))) for k, v in base.nodes.items()]
    newpool = []
    for k in idmap.values():
        nb, cb = bigrams(nodes[k]['name']), bigrams(nodes[k].get('criteria', ''))
        for pid, pn, pc in pool + newpool:
            sn, sc = jac(nb, pn), jac(cb, pc)
            if sn >= 0.6 or sc >= 0.7 or (sn >= 0.5 and sc >= 0.5):
                err(f'{k} {nodes[k]["name"]}：和 {pid} {nodes[pid]["name"]} 疑似重复（名字 {sn:.2f}，达成标准 {sc:.2f}）')
        newpool.append((k, nb, cb))
    if errors:
        print('\n'.join(errors))
        sys.exit(f'共 {len(errors)} 个问题，没有生成补丁')
    ops = diff(base, g)
    write_jsonl(os.path.join(HERE, 'patch.jsonl'), ops)
    with open(os.path.join(HERE, 'id_map.json'), 'w', encoding='utf-8') as f:
        json.dump(idmap, f, ensure_ascii=False, indent=1)
    by = collections.Counter((nodes[k]['home_ending'], nodes[k]['node_type']) for k in idmap.values())
    print('新节点：', len(idmap), '新线：', sum(1 for o in ops if o['op'] == 'add_edge'))
    print('按年份：', dict(sorted(collections.Counter(nodes[k]['year'] for k in idmap.values()).items())))
    print('补丁：', summary(ops))


if __name__ == '__main__':
    main()
