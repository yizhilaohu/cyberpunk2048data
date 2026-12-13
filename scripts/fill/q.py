"""起草和复核时查图用的小工具（只读）。

    python3 scripts/fill/q.py find <正则> [-t 门槛|里程碑|事件] [-d 方向] [-y 起始年] [-Y 截止年] [-n 条数]
        在名字和达成标准里找节点；每行：编号 类型 年份 现状 可达终局数 名字
    python3 scripts/fill/q.py show <编号> [...]
        节点全部字段、进来和出去的线（带两端名字）、沿前提促进线能到的终局、所在阶梯
    python3 scripts/fill/q.py ending <终局编号>
        终点节点、终点上游 3 跳内的门槛（标出 2041 年以后的）、2 跳内的上游节点
    python3 scripts/fill/q.py ladder <门槛编号或方向编号>
        一条阶梯的全部台阶及相邻台阶之间的线
    python3 scripts/fill/q.py sim "<名字>" ["<达成标准>"]
        与已有节点最像的 8 个（名字、达成标准的二字片段相似度）
    python3 scripts/fill/q.py prop <批次>
        列出一个批次的暂存新节点（T 编号）、它们的全部连线和能到的终局（复核用）
    python3 scripts/fill/q.py review <批次>
        第三轮复核用：按所属门槛列出本批的新台阶、新事件和它们的连线；不显示起草者的说明（_advice、note）
    python3 scripts/fill/q.py draftcheck <草稿.jsonl>
        校验一个草稿文件（格式见起草任务书），打印问题；草稿里的节点和线与已有的图合起来算可达性

查询时用的是已有的图加上 scripts/fill/proposals/ 里的暂存提议。只用 Python 标准库。
"""
import json
import re
import sys
from collections import defaultdict

import os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import lib  # noqa: E402
from lib import Graph, natural_key  # noqa: E402


def g():
    """已有的图加上 scripts/fill/proposals/ 里的暂存提议（T、TE 编号）。暂存为空时就是已有的图。"""
    return lib.merged_graph()[1]


def cmd_prop(args):
    """列出一个批次的暂存新节点及其连线（复核用）。"""
    G = g()
    reach = G.reach_pp()
    batch = args[0]
    prop = lib.load_proposals(lib.CUR)
    ids = [n["id"] for n in prop["nodes"] if n.get("_batch") == batch]
    for nid in ids:
        n = G.node[nid]
        print("=" * 60)
        for k, v in n.items():
            if k not in ("_review",):
                print(f"{k}: {v}")
        ends = [f"{e}（{reach[e][nid]} 跳）" for e in sorted(reach, key=natural_key) if nid in reach[e]]
        print(f"→ 沿前提促进线能到的终局：{'、'.join(ends) or '无'}")
        print("进来的线：")
        for e in G.inn[nid]:
            print(f"  {e['id']} {e['from']} {G.name(e['from'])}（{G.node[e['from']]['year']}）—{e['relation']}→ 本节点：{e['reason']}")
        print("出去的线：")
        for e in G.out[nid]:
            print(f"  {e['id']} 本节点 —{e['relation']}→ {e['to']} {G.name(e['to'])}（{G.node[e['to']]['year']}）：{e['reason']}")
    edges = [e for e in prop["edges"] if e.get("_batch") == batch and e["from"] not in ids and e["to"] not in ids]
    if edges:
        print("=" * 60 + "\n本批不连新节点的线：")
        for e in edges:
            print(f"  {e['id']} {e['from']} {G.name(e['from'])}（{G.node[e['from']]['year']}）—{e['relation']}→ "
                  f"{e['to']} {G.name(e['to'])}（{G.node[e['to']]['year']}）：{e['reason']}")
    ch = [c for c in prop["edge_changes"] if c.get("_batch") == batch]
    for c in ch:
        print(f"  改法 {c['id']}：{json.dumps(c, ensure_ascii=False)}")
    print(f"\n本批新节点 {len(ids)} 个")


def line(G, n, nend=None):
    ne = nend[n["id"]] if nend is not None else len(G.endings_of(n["id"]))
    return f"{n['id']:7} {n['node_type']:3} {n['year']} {n['status']:4} 终局{ne:2} {n['name']}"


def cmd_find(args):
    pat = re.compile(args[0])
    opts = dict(zip(args[1::2], args[2::2]))
    G = g()
    nend = G.n_end()
    k = 0
    lim = int(opts.get("-n", 60))
    for n in G.nodes:
        if not pat.search(n["name"] + " " + n.get("criteria", "")):
            continue
        if "-t" in opts and n["node_type"] != opts["-t"]:
            continue
        if "-d" in opts and n["direction"] != opts["-d"] and opts["-d"] not in n.get("directions_secondary", []):
            continue
        if "-y" in opts and n["year"] < int(opts["-y"]):
            continue
        if "-Y" in opts and n["year"] > int(opts["-Y"]):
            continue
        print(line(G, n, nend))
        k += 1
        if k >= lim:
            print(f"……（只列前 {lim} 条，用 -n 加大）")
            break
    if k == 0:
        print("没有找到")


def cmd_show(args):
    G = g()
    reach = G.reach_pp()
    for nid in args:
        n = G.node.get(nid)
        if not n:
            print(f"{nid}：不存在")
            continue
        print("=" * 60)
        r3 = str(n.get("_batch", "")).startswith("D3-")  # 第三轮复核者不看起草者的建议
        for k, v in n.items():
            if k in ("agent_reason",) or (r3 and k in ("_advice", "_decision")):
                continue
            print(f"{k}: {v}")
        ends = [f"{e}（{reach[e][nid]} 跳）" for e in sorted(reach, key=natural_key) if nid in reach[e]]
        print(f"→ 沿前提促进线能到的终局：{'、'.join(ends) or '无'}")
        if G.terminal_of.get(nid):
            print(f"→ 本身是终点节点：{'、'.join(G.terminal_of[nid])}")
        print("进来的线：")
        for e in G.inn[nid]:
            print(f"  {e['id']} {e['from']} {G.name(e['from'])}（{G.node[e['from']]['year']}）—{e['relation']}→ 本节点：{e['reason'][:60]}")
        print("出去的线：")
        for e in G.out[nid]:
            print(f"  {e['id']} 本节点 —{e['relation']}→ {e['to']} {G.name(e['to'])}（{G.node[e['to']]['year']}）：{e['reason'][:60]}")
        if n["node_type"] == "门槛":
            hang = [m for m in G.nodes if m.get("threshold") == nid]
            if hang:
                print("挂在本门槛下的节点：")
                for m in sorted(hang, key=lambda m: (m.get("step", 99), natural_key(m["id"]))):
                    print(f"  {m['id']} {m['node_type']} 序号{m.get('step', '-')} {m['year']} {m['name']}")


def cmd_ending(args):
    G = g()
    eid = args[0]
    en = next((e for e in G.endings if e["id"] == eid), None)
    if not en:
        print("没有这个终局")
        return
    r = G.reach_pp()[eid]
    print(f"{eid} {en['name']}：终点节点 {'、'.join(en['nodes'])}")
    for t in en["nodes"]:
        print("  " + line(G, G.node[t]) + f"  （共用：{'、'.join(G.terminal_of[t])}）")
    print("3 跳内的门槛（* 为 2041 年以后）：")
    for k, v in sorted(r.items(), key=lambda kv: (kv[1], natural_key(kv[0]))):
        if 1 <= v <= 3 and G.node[k]["node_type"] == "门槛":
            star = "*" if G.node[k]["year"] >= lib.LATE else " "
            print(f" {star}{v}跳 " + line(G, G.node[k]))
    print("2 跳内的上游节点：")
    for k, v in sorted(r.items(), key=lambda kv: (kv[1], natural_key(kv[0]))):
        if 1 <= v <= 2:
            print(f"  {v}跳 " + line(G, G.node[k]))


def cmd_ladder(args):
    G = g()
    k = args[0]
    ns = sorted([n for n in G.nodes if n.get("threshold") == k and isinstance(n.get("step"), int)],
                key=lambda n: (n["step"], natural_key(n["id"])))
    pairs = {(e["from"], e["to"]): e for e in G.edges}
    if k in G.node:
        print("门槛：" + line(G, G.node[k]))
    for i, n in enumerate(ns):
        print(f"  序号{n['step']:2} " + line(G, n))
        if i + 1 < len(ns):
            e = pairs.get((n["id"], ns[i + 1]["id"]))
            print(f"        {'↓ ' + e['relation'] if e else '（与下一级没有直接的线）'}")
    if k in G.node and ns:
        e = pairs.get((ns[-1]["id"], k))
        print(f"  末级 → 门槛：{e['relation'] if e else '没有线'}")
    events = [n for n in G.nodes if n.get("threshold") == k and n["node_type"] == "事件" and not isinstance(n.get("step"), int)]
    if events:
        print("挂着的事件：")
        for n in events:
            print("  " + line(G, n))


def cmd_sim(args):
    G = g()
    name = args[0]
    crit = args[1] if len(args) > 1 else ""
    for nid, a, b in lib.similar(name, crit, lib.pool_of(G.nodes), top=8):
        print(f"{nid:7} 名字{a:.2f} 标准{b:.2f} {G.node[nid]['node_type']} {G.node[nid]['year']} {G.name(nid)}")


def cmd_draftcheck(args):
    import check
    path = args[0]
    nodes, edges, changes = [], [], []
    with open(path, encoding="utf-8") as f:
        for i, l in enumerate(f, 1):
            l = l.strip()
            if not l:
                continue
            try:
                r = json.loads(l)
            except json.JSONDecodeError as ex:
                print(f"第 {i} 行不是合法 JSON：{ex}")
                continue
            kind = r.get("kind")
            if kind == "node":
                r = dict(r)
                r["id"] = r.pop("_id", None)
                r.setdefault("direction_original", r.get("direction"))
                r.pop("kind", None)
                nodes.append(r)
            elif kind == "edge":
                r = dict(r)
                r["id"] = r.pop("_id", None)
                r.pop("kind", None)
                edges.append(r)
            elif kind == "change":
                r = dict(r)
                r.pop("kind", None)
                changes.append(r)
    nodes_e, edges_e, endings = lib.load_base(lib.CUR)
    before = Graph(nodes_e, edges_e, endings)
    iss = check.Issues()
    after = check.check_records(before, nodes, edges, changes, lib.Schema(), iss, draft_mode=True)
    reach = after.reach_pp()
    for n in nodes:
        ends = [f"{e}（{reach[e][n['id']]}跳）" for e in sorted(reach, key=natural_key) if n["id"] in reach[e]]
        print(f"{n['id']} {n.get('node_type')} {n.get('year')} 能到终局：{'、'.join(ends) or '无'} ｜ {n.get('name')}")
    print(f"\n错误 {iss.count('错误')}，警告 {iss.count('警告')}，提示 {iss.count('提示')}")
    for r in sorted(iss.rows, key=lambda r: (["错误", "警告", "提示"].index(r[0]), str(r[2]))):
        print(f"【{r[0]}】{r[1]} · {r[2]}：{r[3]}")


HIDE = ("_advice", "_rev", "_review", "_rejudge", "_decision", "note", "_batch", "_local")


def cmd_review(args):
    """第三轮复核：按所属门槛看本批的新台阶和新事件（复核者只看节点本身、所属门槛和相邻节点）。"""
    G = g()
    batch = args[0]
    prop = lib.load_proposals(lib.CUR)
    mine = [n for n in prop["nodes"] if n.get("_batch") == batch]
    by_thr = defaultdict(list)
    for n in mine:
        by_thr[n["threshold"]].append(n)

    def edge_line(e, nid):
        if e["from"] == nid:
            return f"  {e['id']} 本节点 —{e['relation']}·{e.get('purpose', '')}→ {e['to']} {G.name(e['to'])}（{G.node[e['to']]['year']}）：{e['reason']}"
        return f"  {e['id']} {e['from']} {G.name(e['from'])}（{G.node[e['from']]['year']}）—{e['relation']}·{e.get('purpose', '')}→ 本节点：{e['reason']}"

    for thr in sorted(by_thr, key=natural_key):
        t = G.node[thr]
        print("#" * 70)
        print(f"所属门槛 {thr} {t['name']}（{t['year']}，{t.get('status')}）\n  达成标准：{t.get('criteria')}")
        olds = [x for x in G.nodes if x.get("threshold") == thr and x["id"] not in {n["id"] for n in mine}]
        if olds:
            print("  已有挂在它下面的：" + "；".join(f"{x['id']} {x['node_type']} {x['year']} {x['name']}" for x in olds))
        for n in sorted(by_thr[thr], key=lambda x: (x.get("node_type") != "里程碑", x.get("step") or 0, natural_key(x["id"]))):
            print("=" * 60)
            for k, v in n.items():
                if k not in HIDE:
                    print(f"{k}: {v}")
            for e in G.inn[n["id"]] + G.out[n["id"]]:
                print(edge_line(e, n["id"]))
    skips = [s for s in lib.read_jsonl_opt(os.path.join(lib.CUR, "skips.jsonl")) if s.get("_batch") == batch]
    if skips:
        print("#" * 70 + "\n本批写明不补的：")
        for s in skips:
            print(f"  {s['threshold']} {G.name(s['threshold'])}：不补{s.get('what')}，{s.get('_reason')} {'、'.join(s.get('_existing', []))}")


CMDS = {"review": cmd_review, "prop": cmd_prop, "find": cmd_find, "show": cmd_show, "ending": cmd_ending, "ladder": cmd_ladder, "sim": cmd_sim,
        "draftcheck": cmd_draftcheck}

if __name__ == "__main__":
    if len(sys.argv) < 3 or sys.argv[1] not in CMDS:
        print(__doc__)
        sys.exit(1)
    CMDS[sys.argv[1]](sys.argv[2:])
