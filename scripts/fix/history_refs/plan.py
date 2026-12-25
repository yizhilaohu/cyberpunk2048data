"""历史关联：把 2018–2026 历史年表导入文献库，按节点“现状的依据”和代理挑选（经另一个代理复核）补引用。只用 Python 标准库。

    python3 scripts/fix/history_refs/plan.py              # 写 data/refs/sources.jsonl 和 citations.jsonl
    python3 scripts/fix/history_refs/plan.py --dry-run    # 只打印要加、要改、要删多少
    python3 scripts/fix/history_refs/plan.py --refresh    # 另外按年表（和下面的更正）刷新已有的年表文献

文献：年表里的每个事件一条，类型“时间线事件”，题名 = 事件标题，作者或机构 = 主体，年份，链接 = 第一条原始出处
（是 doi.org 链接的同时填 DOI），年表事件 = 事件编号，备注写日期、类别和原始出处的条数。首次导入时按事件日期编号（S0001 起），
以后新增的事件接着往后编。TITLE_FIXES 里是对年表原文的更正（只改文献库里的记录，不改 sources/timeline/）。
引用（用途都是“现状证据”，核实状态都是“待核实”）：
  1. 节点的“现状的依据”里写了年表编号（EV 开头）的，每个编号一条，定位写“现状的依据里写明的年表编号”；
  2. links.jsonl 里代理为“已达成”“已起步”节点挑出、另一个代理复核为相符的年表事件，定位写代理给的一句话。
不收的：links_low.jsonl 里的（代理自己把握低的，和复核判为不相符的），reject.jsonl 里人工登记不收的（每行 {"node", "event", "why"}）。
要删一条引用，在 reject.jsonl 登记或把代理挑选移到 links_low.jsonl，再重跑：重跑会删去由本脚本加的、现在不收的引用，
只在 citations.jsonl 里删行的话重跑会加回来。已有的、本来就要收的引用不动，所以可以重跑。
"""
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..', '..'))
REFS = os.path.join(ROOT, 'data', 'refs')
GRAPH = os.path.join(ROOT, 'data', 'graph')
EV = re.compile(r'EV[0-9A-F]{10}')
DOI = re.compile(r'^https?://(?:dx\.)?doi\.org/(10\..+)$', re.I)
TRACK = {'research_technology': '研究与技术', 'government_society': '政府与社会治理', 'corporate_governance': '企业治理'}
USE = '现状证据'
STATUS_OK = ('已达成', '已起步')
CONF_OK = ('高', '中')
MARK = '未经独立复核'
BY_BASIS = f'Claude（按“现状的依据”里写明的年表编号生成；{MARK}）'
# 年表原文的更正：事件编号 → (题名和备注里要换的原文, 换成, 说明)
TITLE_FIXES = {
    'EV30629B30CE': ('1.04 万亿卢比', '1037 亿卢比', '年表原文金额大了十倍：批准额 10,371.92 千万卢比（crore），约合 1037 亿卢比'),
}


def read_jsonl(path):
    if not os.path.exists(path):
        return []
    with open(path, encoding='utf-8') as f:
        return [json.loads(line) for line in f if line.strip()]


def write_jsonl(path, rows):
    with open(path, 'w', encoding='utf-8') as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False, separators=(',', ':')) + '\n')


def by_agent(conf):
    return f'Claude 代理（按名称、达成标准和现状的依据挑选，把握{conf}；另一个代理逐条复核为相符；{MARK}）'


def source_record(e, sid):
    src = e.get('sources') or []
    rec = {'id': sid, 'type': '时间线事件', 'title': e['title']}
    if e.get('actor'):
        rec['author'] = e['actor']
    rec['year'] = int(str(e['date'])[:4])
    url = src[0].get('url') if src else None
    if url:
        rec['url'] = url
        m = DOI.match(url)
        if m:
            rec['doi'] = m.group(1)
    rec['event'] = e['id']
    first = f"；原始出处 {len(src)} 条，第一条：{src[0].get('title')}" if src else ''
    rec['note'] = f"历史年表 {e['date']}｜{TRACK.get(e.get('track'), e.get('track') or '')}{first}"
    fix = TITLE_FIXES.get(e['id'])
    if fix:
        old, new, why = fix
        if old not in rec['title']:
            sys.exit(f'{e["id"]} 的更正对不上题名：{rec["title"]}')
        rec['title'] = rec['title'].replace(old, new)
        rec['note'] = rec['note'].replace(old, new) + f'；题名和出处题名的金额已更正（{why}）'
    return rec


def main(argv):
    with open(os.path.join(ROOT, 'sources', 'timeline', 'facts.json'), encoding='utf-8') as f:
        facts = json.load(f)
    by_ev = {e['id']: e for e in facts}
    sources = read_jsonl(os.path.join(REFS, 'sources.jsonl'))
    citations = read_jsonl(os.path.join(REFS, 'citations.jsonl'))
    nodes = {}
    for name in sorted(os.listdir(os.path.join(GRAPH, 'nodes'))):
        if name.endswith('.jsonl'):
            for n in read_jsonl(os.path.join(GRAPH, 'nodes', name)):
                nodes[n['id']] = n

    # 代理挑选：先核对 links.jsonl
    links = read_jsonl(os.path.join(HERE, 'links.jsonl'))
    low = {(r['node'], x['event']) for r in read_jsonl(os.path.join(HERE, 'links_low.jsonl')) for x in r.get('events', [])}
    reject = {(r['node'], r['event']) for r in read_jsonl(os.path.join(HERE, 'reject.jsonl'))}
    picked = set()
    for r in links:
        k = r['node']
        if k not in nodes:
            sys.exit(f'links.jsonl 里的节点不存在：{k}')
        if nodes[k].get('status') not in STATUS_OK:
            sys.exit(f'links.jsonl 里的 {k} 现状是“{nodes[k].get("status")}”，只给已达成、已起步的节点挑')
        for x in r.get('events', []):
            if x['event'] not in by_ev:
                sys.exit(f'links.jsonl 里的年表编号不存在：{x["event"]}')
            if x.get('confidence') not in CONF_OK:
                sys.exit(f'links.jsonl 里 {k} {x["event"]} 的把握是 {x.get("confidence")!r}，只收高、中')
            if (k, x['event']) in picked:
                sys.exit(f'links.jsonl 里 {k} {x["event"]} 出现两次')
            if (k, x['event']) in low:
                sys.exit(f'{k} {x["event"]} 同时在 links.jsonl 和 links_low.jsonl 里')
            picked.add((k, x['event']))

    # 文献
    ev2src = {s['event']: s['id'] for s in sources if s.get('event')}
    nxt = max([int(s['id'][1:]) for s in sources if re.fullmatch(r'S\d+', s['id'])] + [0]) + 1
    added_s = refreshed = 0
    if '--refresh' in argv:
        for i, s in enumerate(sources):
            if s.get('type') == '时间线事件' and s.get('event') in by_ev:
                rec = source_record(by_ev[s['event']], s['id'])
                if rec != s:
                    sources[i] = rec
                    refreshed += 1
    for e in sorted(facts, key=lambda x: (str(x['date']), x['id'])):
        if e['id'] in ev2src:
            continue
        rec = source_record(e, f'S{nxt:04d}')
        sources.append(rec)
        ev2src[e['id']] = rec['id']
        nxt += 1
        added_s += 1
    src2ev = {v: k for k, v in ev2src.items()}

    # 引用：先删由本脚本加的、现在不收的
    def refused(node, ev):
        return (node, ev) in reject or (node, ev) in low
    before = len(citations)
    citations = [c for c in citations
                 if not (str(c.get('added_by', '')).startswith('Claude') and c['source'] in src2ev and refused(c['target'], src2ev[c['source']]))]
    removed = before - len(citations)
    have = {(c['source'], c['target'], c['use']) for c in citations}
    nc = max([int(c['id'][3:]) for c in citations if re.fullmatch(r'CIT\d+', c['id'])] + [0]) + 1
    added = {'现状的依据': 0, '代理': 0}
    unknown = set()

    def add(ev, node, locator, added_by, kind):
        nonlocal nc
        s = ev2src.get(ev)
        if s is None:
            unknown.add(ev)
            return
        if refused(node, ev):
            return
        key = (s, node, USE)
        if key in have:
            return
        citations.append({'id': f'CIT{nc:04d}', 'source': s, 'target': node, 'use': USE, 'locator': locator,
                          'status': '待核实', 'added_by': added_by})
        have.add(key)
        nc += 1
        added[kind] += 1

    for k in sorted(nodes, key=lambda x: int(x[1:])):
        for ev in dict.fromkeys(EV.findall(nodes[k].get('status_basis') or '')):
            add(ev, k, '现状的依据里写明的年表编号', BY_BASIS, '现状的依据')
    for r in links:
        for x in r.get('events', []):
            add(x['event'], r['node'], x['locator'], by_agent(x['confidence']), '代理')

    if unknown:
        sys.exit(f'现状的依据里写了年表里没有的编号：{sorted(unknown)}')
    print(f'新增文献 {added_s} 条，刷新 {refreshed} 条；新增引用 {sum(added.values())} 条'
          f'（按现状的依据 {added["现状的依据"]}，代理挑选 {added["代理"]}），删去不再收的 {removed} 条')
    if '--dry-run' in argv:
        return
    write_jsonl(os.path.join(REFS, 'sources.jsonl'), sources)
    write_jsonl(os.path.join(REFS, 'citations.jsonl'), citations)
    print('已写 data/refs/；请跑 pnpm cli fmt')


if __name__ == '__main__':
    main(sys.argv)
