"""数据补全第三轮：把暂存里要进图的台阶、事件和连线写进 data/graph/，发正式编号。

    python3 scripts/fill/apply3.py            # 落盘
    python3 scripts/fill/apply3.py --dry-run  # 只打印要做什么

读 scripts/fill/proposals/r3/（nodes、edges）和 data/graph/，写 data/graph/ 的节点、连线文件和
scripts/fill/proposals/r3/id_map.json（临时编号 → 正式编号，以及没进图的和原因）。

进图的范围（项目负责人 2026-12-13 定：第三轮不再复核、修订，现在的暂存直接进图；主会话点名的几个不进）：
- 节点：_decision 为“进图”的。改动记录写明是否经过独立复核和复核结论，没复核的写“未经独立复核”，以后可据此找出来补看。同一条阶梯的台阶要么都进、要么都不进：有一级没进，整条阶梯不进（序号和阶梯线会断）。
- 连线：_advice 以“进”开头、两端都进图（或是已有节点）的。
不动终局表、不加互斥线、不改已有节点和已有线（对已有节点的改法只在暂存和待审表里提议）。

正式编号：节点接在 N7702 之后、连线接在 E19435 之后，按临时编号的顺序发；文字里的 T 编号一并换成正式编号。
可重跑：先按 id_map.json 删去上一次落盘的记录，再重新落盘；同样的暂存跑两次，data/graph/ 逐字节相同。
落盘后请跑 pnpm cli fmt（应当无改动）。只用 Python 标准库。
"""
import json
import os
import re
import sys
from collections import OrderedDict, defaultdict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import lib  # noqa: E402
from lib import natural_key  # noqa: E402
from apply import group_file, ordered  # noqa: E402

NODE_START, EDGE_START = 7702, 19435
ID_MAP = os.path.join(lib.PROP3, "id_map.json")
ORIGIN = {"门槛阶梯": "门槛阶梯", "后果反弹": "后果反弹"}
MARK = "数据补全第三轮"
RE_T = re.compile(r"\bT\d{4}\b")


def read_dir(sub):
    out = OrderedDict()
    d = os.path.join(lib.GRAPH, sub)
    for fn in sorted(os.listdir(d)):
        out[fn] = lib.read_jsonl(os.path.join(d, fn))
    return out


def main(dry_run=False):
    schema = lib.Schema()
    nkeys = list(schema.stored_keys("node"))
    ekeys = list(schema.stored_keys("edge"))
    prop = lib.load_proposals(lib.PROP3)
    nodes, edges = read_dir("nodes"), read_dir("edges")
    prev = lib.load_json(ID_MAP) if os.path.exists(ID_MAP) else {}
    if prev:
        dn, de = set(prev["nodes"].values()), set(prev["edges"].values())
        for fn in nodes:
            nodes[fn] = [n for n in nodes[fn] if n["id"] not in dn]
        for fn in edges:
            edges[fn] = [e for e in edges[fn] if e["id"] not in de]
    node_by = {n["id"]: n for fn in nodes for n in nodes[fn]}

    # ---------- 节点 ----------
    skipped = OrderedDict()
    for n in prop["nodes"]:
        if n.get("_decision") != "进图":
            skipped[n["id"]] = n.get("_decision", "")
    ladders = defaultdict(list)
    for n in prop["nodes"]:
        if n.get("node_type") == "里程碑":
            ladders[n["threshold"]].append(n["id"])
    for thr, ids in ladders.items():
        bad = [x for x in ids if x in skipped]
        if bad:
            for x in ids:
                if x not in skipped:
                    skipped[x] = f"不进：同一阶梯（{thr}）的台阶 {'、'.join(bad)} 没有进图，整条阶梯不进"
    enter = [n for n in prop["nodes"] if n["id"] not in skipped]
    nmap = OrderedDict((n["id"], f"N{NODE_START + i + 1}") for i, n in enumerate(enter))

    def ok_end(x):
        return x in nmap or (x in node_by and not RE_T.fullmatch(x))

    e_enter, skipped_e = [], OrderedDict()
    for e in prop["edges"]:
        adv = str(e.get("_advice", "进"))
        if not adv.startswith("进"):
            skipped_e[e["id"]] = "建议不是“进”：" + adv
        elif not ok_end(e["from"]) or not ok_end(e["to"]):
            bad = [x for x in (e["from"], e["to"]) if not ok_end(x)]
            skipped_e[e["id"]] = "端点没有进图：" + "、".join(bad)
        else:
            e_enter.append(e)
    emap = OrderedDict((e["id"], f"E{EDGE_START + i + 1}") for i, e in enumerate(e_enter))

    def sub_text(s):
        return RE_T.sub(lambda mm: nmap.get(mm.group(0), mm.group(0)), s) if isinstance(s, str) else s

    year = {x: n.get("year") for x, n in node_by.items()}
    for n in enter:
        year[nmap[n["id"]]] = n.get("year")

    for n in enter:
        r = {k: sub_text(v) for k, v in n.items() if not k.startswith("_")}
        r["id"] = nmap[n["id"]]
        r["origin"] = ORIGIN.get(n.get("_source", ""), "")
        rv = (n.get("_review") or {}).get("结论", "")
        if rv:
            how = f"经独立复核：{rv}"
            if n.get("_rev"):
                how += "；" + "；".join(n["_rev"])
        else:
            how = "未经独立复核，项目负责人 2026-12-13 同意先进图"
        r["change_log"] = f"{MARK}新增（{n.get('_source', '')}；暂存 {n['id']}，草稿 {n.get('_local', '')}；{how}）"
        r["direction_original"] = r.get("direction", "")
        nodes.setdefault(group_file(r["group"]), []).append(ordered(r, nkeys))

    for e in e_enter:
        r = {k: sub_text(v) for k, v in e.items() if not k.startswith("_")}
        r["id"] = emap[e["id"]]
        r["from"], r["to"] = nmap.get(e["from"], e["from"]), nmap.get(e["to"], e["to"])
        r["change_log"] = f"{MARK}新增（暂存 {e['id']}，草稿 {e.get('_local', '')}）"
        ya, yb = year.get(r["from"]), year.get(r["to"])
        if isinstance(ya, int) and isinstance(yb, int):
            parts = [x for x in (r.get("note") or "").split("；") if x]
            if yb < ya and "年份颠倒" not in parts:
                r["note"] = "；".join(["年份颠倒"] + parts)
            elif yb >= ya and "年份颠倒" in parts:  # 起草时标了、实际不颠倒的，去掉标记
                r["note"] = "；".join(x for x in parts if x != "年份颠倒")
        edges.setdefault(group_file(r["group"]), []).append(ordered(r, ekeys))

    idmap = OrderedDict([
        ("说明", "数据补全第三轮落盘的对照表：临时编号 → 正式编号；not_applied 是没进图的和原因"),
        ("nodes", nmap), ("edges", emap),
        ("not_applied", OrderedDict([("nodes", skipped), ("edges", skipped_e)])),
    ])
    print(f"节点进图 {len(nmap)}，不进 {len(skipped)}；连线进图 {len(emap)}，不进 {len(skipped_e)}")
    if dry_run:
        return idmap
    for fn, rows in nodes.items():
        rows.sort(key=lambda r: natural_key(r["id"]))
        lib.write_jsonl(os.path.join(lib.GRAPH, "nodes", fn), rows)
    for fn, rows in edges.items():
        rows.sort(key=lambda r: natural_key(r["id"]))
        lib.write_jsonl(os.path.join(lib.GRAPH, "edges", fn), rows)
    with open(ID_MAP, "w", encoding="utf-8", newline="\n") as f:
        json.dump(idmap, f, ensure_ascii=False, indent=1)
        f.write("\n")
    return idmap


if __name__ == "__main__":
    main(dry_run="--dry-run" in sys.argv)
