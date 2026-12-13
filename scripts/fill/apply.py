"""数据补全第二轮：把暂存提议里要进图的内容写进 data/graph/，发正式编号。

    python3 scripts/fill/apply.py            # 落盘
    python3 scripts/fill/apply.py --dry-run  # 只打印要做什么
    python3 scripts/fill/apply.py --no-mutex # 不落互斥线（其余照落）

读 scripts/fill/proposals/（nodes、edges、edge_changes、exclusive_pairs）和 data/graph/，写 data/graph/ 和
scripts/fill/proposals/id_map.json（临时编号 → 正式编号的对照表，以及被改动的已有记录的原样，用于重跑）。

进图的范围（负责人 2026-12-13：按复核意见改过再进，复核仍不合格的不进）：
- 节点：_decision 为“进图”的。
- 新线和修补的线：_advice 以“进”开头、两端都进图（或是已有节点）的。
- 对已有线的改法：_advice 以“进”开头的。删除的线追加墓碑记录。
- 终局：A4 加 T0317，F5 加 T0330（原有的终点节点保留）。
- 互斥：exclusive_pairs 里 _advice 以“进”开头的。来源是已有抑制线、而那条线的理由本身就是互斥的，改那条线的关系并重排两端，
  保留原编号；其余新发编号。互斥线 from 取编号小的一端，用途写“分岔”。

正式编号：节点接在 N7352 之后、连线接在 E18364 之后，按临时编号的顺序发（先新线和修补线，后互斥线）。
文字里出现的 T 编号一并换成正式编号。

可重跑：先按 id_map.json 把上一次落盘的内容撤掉（删去新记录、把改过的已有记录恢复原样、撤去追加的墓碑），再重新落盘。
同样的暂存跑两次，data/graph/ 逐字节相同。只用 Python 标准库。落盘后请跑 pnpm cli fmt（应当无改动）。
"""
import json
import os
import re
import sys
from collections import OrderedDict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import lib  # noqa: E402
from lib import natural_key  # noqa: E402

NODE_START, EDGE_START = 7352, 18364
ID_MAP = os.path.join(lib.PROP, "id_map.json")
TERMINALS = {"A4": "T0317", "F5": "T0330"}
ORIGIN = {"主题补充": "主题补充", "后期回推": "后期回推", "终点近链": "回推"}
MARK = "数据补全第二轮"
TOMB_SOURCE = "数据补全"
RE_T = re.compile(r"\bT\d{4}\b")


def group_file(group):
    m = re.match(r"^(\d+)", group or "")
    return f"{int(m.group(1)):02d}.jsonl" if m else "00.jsonl"


def read_dir(sub):
    out = {}
    d = os.path.join(lib.GRAPH, sub)
    for fn in sorted(os.listdir(d)):
        out[fn] = lib.read_jsonl(os.path.join(d, fn))
    return out


def ordered(rec, keys):
    out = OrderedDict()
    for k in keys:
        if k in rec and rec[k] not in (None, "", []):
            out[k] = rec[k]
    for k in sorted(rec):  # 字段表不认识的键按字符串顺序排在后面（与 fmt 一致）
        if k not in out and not k.startswith("_") and rec[k] not in (None, "", []):
            out[k] = rec[k]
    return out


def adv(x, default="进"):
    return str(x.get("_advice", default) or default)


def load_state():
    nodes = read_dir("nodes")
    edges = read_dir("edges")
    endings = lib.read_jsonl(os.path.join(lib.GRAPH, "endings.jsonl"))
    tombs = lib.read_jsonl(os.path.join(lib.GRAPH, "tombstones.jsonl"))
    return nodes, edges, endings, tombs


def revert(nodes, edges, endings, tombs, prev):
    """撤掉上一次落盘的内容。"""
    new_ids = set(prev.get("nodes", {}).values()) | set(prev.get("edges", {}).values()) | set(prev.get("exclusive", {}).values())
    for fn in nodes:
        nodes[fn] = [n for n in nodes[fn] if n["id"] not in new_ids]
    originals = {r["id"]: r for r in prev.get("originals", {}).get("edges", [])}
    for fn in edges:
        edges[fn] = [e for e in edges[fn] if e["id"] not in new_ids and e["id"] not in originals]
    for eid, r in sorted(originals.items(), key=lambda kv: natural_key(kv[0])):
        edges.setdefault(group_file(r.get("group")), []).append(r)
    orig_end = {e["id"]: e for e in prev.get("originals", {}).get("endings", [])}
    endings[:] = [orig_end.get(e["id"], e) for e in endings]
    tombs[:] = [t for t in tombs if not (t.get("source") == TOMB_SOURCE and MARK in t.get("change_log", ""))]


def main(dry_run=False, mutex=True):
    schema = lib.Schema()
    nkeys = [k for k in schema.stored_keys("node")]
    ekeys = [k for k in schema.stored_keys("edge")]
    prop = lib.load_proposals()
    nodes, edges, endings, tombs = load_state()
    prev = lib.load_json(ID_MAP) if os.path.exists(ID_MAP) else {}
    if prev:
        revert(nodes, edges, endings, tombs, prev)
    node_by = {n["id"]: n for fn in nodes for n in nodes[fn]}
    edge_by = {e["id"]: (fn, e) for fn in edges for e in edges[fn]}

    # ---------- 发编号 ----------
    enter = [n for n in prop["nodes"] if n.get("_decision") == "进图"]
    skipped_nodes = {n["id"]: n.get("_decision", "") for n in prop["nodes"] if n.get("_decision") != "进图"}
    # 所属门槛是没进图的新节点的，连带不进（反复做到不再变）
    while True:
        ids = {n["id"] for n in enter}
        bad = [n for n in enter if RE_T.fullmatch(n.get("threshold", "") or "") and n["threshold"] not in ids]
        if not bad:
            break
        for n in bad:
            skipped_nodes[n["id"]] = f"不进：所属门槛 {n['threshold']} 没有进图"
        enter = [n for n in enter if n not in bad]
    nmap = OrderedDict((n["id"], f"N{NODE_START + i + 1}") for i, n in enumerate(enter))

    def ok_end(x):
        return x in nmap or (x in node_by and not RE_T.fullmatch(x))

    e_enter, skipped_edges = [], OrderedDict()
    for e in prop["edges"]:
        if not adv(e).startswith("进"):
            skipped_edges[e["id"]] = "建议不是“进”：" + adv(e)
        elif not ok_end(e["from"]) or not ok_end(e["to"]):
            bad = [x for x in (e["from"], e["to"]) if not ok_end(x)]
            skipped_edges[e["id"]] = "端点没有进图：" + "、".join(f"{x}（{skipped_nodes.get(x, '不存在')}）" for x in bad)
        else:
            e_enter.append(e)
    emap = OrderedDict((e["id"], f"E{EDGE_START + i + 1}") for i, e in enumerate(e_enter))

    def m(x):
        return nmap.get(x, x)

    def sub_text(s):
        return RE_T.sub(lambda mm: nmap.get(mm.group(0), mm.group(0)), s) if isinstance(s, str) else s

    originals_edges = {}

    def touch(eid):
        fn, e = edge_by[eid]
        if eid not in originals_edges:
            originals_edges[eid] = json.loads(json.dumps(e, ensure_ascii=False))
        return fn, e

    # ---------- 节点 ----------
    for n in enter:
        r = {k: sub_text(v) for k, v in n.items() if not k.startswith("_")}
        r["id"] = nmap[n["id"]]
        if r.get("threshold"):
            r["threshold"] = m(r["threshold"])
        r["origin"] = ORIGIN.get(n.get("_source", ""), "主题补充")
        src = f"暂存 {n['id']}，草稿 {n.get('_local', '')}"
        if n.get("_cands"):
            src += "，候选 " + "、".join(n["_cands"])
        how = "按复核意见修订、重判合格后进图" if n.get("_rejudge") else ("按复核意见修订后进图" if n.get("_rev") else "复核合格后进图")
        r["change_log"] = f"{MARK}新增（{n.get('_source', '')}；{src}；{how}）"
        r.pop("direction_original", None)
        r["direction_original"] = r.get("direction", "")
        nodes.setdefault(group_file(r["group"]), []).append(ordered(r, nkeys))

    def year_of(x):
        if x in node_by:
            return node_by[x].get("year")
        for n in enter:
            if nmap.get(n["id"]) == x:
                return n.get("year")
        return None

    # ---------- 新线和修补的线 ----------
    for e in e_enter:
        r = {k: sub_text(v) for k, v in e.items() if not k.startswith("_")}
        r["id"] = emap[e["id"]]
        r["from"], r["to"] = m(e["from"]), m(e["to"])
        r["change_log"] = f"{MARK}新增（{e.get('_source', '')}；暂存 {e['id']}，草稿 {e.get('_local', '')}）"
        # 团队规矩：年份颠倒的线只标出、不拦（前提和促进线在校验里不许颠倒，这里只会是抑制线）
        ya, yb = (year_of(r["from"]), year_of(r["to"]))
        if isinstance(ya, int) and isinstance(yb, int) and yb < ya and "年份颠倒" not in r.get("note", ""):
            r["note"] = ("年份颠倒；" + r["note"]) if r.get("note") else "年份颠倒"
        edges.setdefault(group_file(r["group"]), []).append(ordered(r, ekeys))

    # ---------- 对已有线的改法 ----------
    applied_changes, skipped_changes = [], OrderedDict()
    for c in prop["edge_changes"]:
        eid = c["id"]
        if not adv(c).startswith("进"):
            skipped_changes[c.get("_id", eid)] = "建议不是“进”：" + adv(c)
            continue
        if eid not in edge_by:
            skipped_changes[c.get("_id", eid)] = "线不存在"
            continue
        fn, e = touch(eid)
        log = f"{MARK}：{c.get('_change', '')}（暂存 {c.get('_id', '')}）：{c.get('_reason', '')}"
        if c.get("_change") == "删除":
            edges[fn] = [x for x in edges[fn] if x["id"] != eid]
            tombs.append(OrderedDict([("kind", "连线"), ("id", eid), ("content", f"{e['from']} {e['relation']} {e['to']}"),
                                      ("action", "删除"), ("change_log", log), ("source", TOMB_SOURCE)]))
        else:
            for k, v in c.items():
                if not k.startswith("_") and k != "id":
                    e[k] = m(v) if k in ("from", "to") else sub_text(v)
            e["change_log"] = (e["change_log"] + "；" + log) if e.get("change_log") else log
            # 改过两端后，注意栏的“年份颠倒”标记跟着实际年份走
            ya, yb = year_of(e["from"]), year_of(e["to"])
            if isinstance(ya, int) and isinstance(yb, int):
                parts = [x for x in (e.get("note") or "").split("；") if x]
                if yb >= ya and "年份颠倒" in parts:
                    e["note"] = "；".join(x for x in parts if x != "年份颠倒")
                elif yb < ya and "年份颠倒" not in (e.get("note") or ""):
                    e["note"] = "；".join(["年份颠倒"] + parts)
        applied_changes.append(c.get("_id", eid))

    # ---------- 互斥 ----------
    xmap, converted, skipped_pairs = OrderedDict(), OrderedDict(), OrderedDict()
    k = EDGE_START + len(emap)
    by_pair = {}
    for fn in edges:
        for e in edges[fn]:
            by_pair.setdefault(frozenset((e["from"], e["to"])), []).append(e["id"])
    for p in (prop["exclusive_pairs"] if mutex else []):
        if not adv(p, "").startswith("进"):
            skipped_pairs[p["id"]] = "建议不是“进”：" + adv(p, "")
            continue
        a, b = m(p["a"]), m(p["b"])
        if not ok_end(a) or not ok_end(b):
            skipped_pairs[p["id"]] = "端点没有进图"
            continue
        lo, hi = sorted([a, b], key=natural_key)
        # 定义上矛盾的（严格互斥：两端达成标准在定义上不能同时满足）写“按定义”，其余“无依据”
        btype = "按定义" if p.get("_strength") == "严格互斥" else "无依据"
        src_edge = None
        if p.get("_kind") == "理由写互斥的抑制线":
            for eid in by_pair.get(frozenset((a, b)), []):
                if eid in edge_by and edge_by[eid][1]["relation"] == "抑制":
                    src_edge = eid
        if src_edge:
            fn, e = touch(src_edge)
            e["relation"], e["from"], e["to"], e["purpose"], e["basis_type"] = "互斥", lo, hi, "分岔", btype
            log = f"{MARK}：关系原为“抑制”（{originals_edges[src_edge]['from']} → {originals_edges[src_edge]['to']}），理由本身写的是互斥，按主会话口径改为“互斥”并按编号大小重排两端（暂存 {p['id']}）"
            e["change_log"] = (e["change_log"] + "；" + log) if e.get("change_log") else log
            converted[p["id"]] = src_edge
            continue
        k += 1
        eid = f"E{k}"
        xmap[p["id"]] = eid
        group = (nodes_get(nodes, lo) or {}).get("group", "")
        r = {"id": eid, "from": lo, "relation": "互斥", "to": hi, "reason": sub_text(p.get("reason", "")),
             "basis": f"按 {lo} 与 {hi} 的达成标准" if btype == "按定义" else "待补", "basis_type": btype,
             "group": group, "purpose": "分岔",
             "change_log": f"{MARK}新增互斥（{p.get('_kind', '')}；暂存 {p['id']}；{p.get('_from', '')}）"}
        edges.setdefault(group_file(group), []).append(ordered(r, ekeys))

    # 动过的已有线按字段表重排键序（追加改动记录后，键的先后要与 fmt 一致）
    for eid in originals_edges:
        fn = edge_by[eid][0]
        edges[fn] = [ordered(x, ekeys) if x["id"] == eid else x for x in edges[fn]]

    # ---------- 终局 ----------
    orig_endings = []
    for en in endings:
        t = TERMINALS.get(en["id"])
        if t and t in nmap:
            orig_endings.append(json.loads(json.dumps(en, ensure_ascii=False)))
            en["nodes"] = sorted(set(en.get("nodes", [])) | {nmap[t]}, key=natural_key)

    # ---------- 写盘 ----------
    idmap = OrderedDict([
        ("说明", "数据补全第二轮落盘的对照表：临时编号 → 正式编号；originals 是落盘时改动过的已有记录的原样（重跑时先恢复它们）"),
        ("nodes", nmap), ("edges", emap), ("exclusive", xmap), ("exclusive_converted", converted),
        ("changes_applied", applied_changes),
        ("not_applied", OrderedDict([("nodes", skipped_nodes), ("edges", skipped_edges), ("changes", skipped_changes),
                                     ("exclusive", skipped_pairs)])),
        ("originals", OrderedDict([("edges", [originals_edges[x] for x in sorted(originals_edges, key=natural_key)]),
                                   ("endings", orig_endings)])),
    ])
    print(f"节点进图 {len(nmap)}，不进 {len(skipped_nodes)}；新线 {len(emap)}，不进 {len(skipped_edges)}；"
          f"改法 {len(applied_changes)}，不做 {len(skipped_changes)}；互斥新线 {len(xmap)}，改已有线为互斥 {len(converted)}，不进 {len(skipped_pairs)}")
    if dry_run:
        return idmap
    for fn, rows in nodes.items():
        rows.sort(key=lambda r: natural_key(r["id"]))
        lib.write_jsonl(os.path.join(lib.GRAPH, "nodes", fn), rows)
    for fn, rows in edges.items():
        rows.sort(key=lambda r: natural_key(r["id"]))
        lib.write_jsonl(os.path.join(lib.GRAPH, "edges", fn), rows)
    lib.write_jsonl(os.path.join(lib.GRAPH, "endings.jsonl"), endings)
    lib.write_jsonl(os.path.join(lib.GRAPH, "tombstones.jsonl"), tombs)
    with open(ID_MAP, "w", encoding="utf-8", newline="\n") as f:
        json.dump(idmap, f, ensure_ascii=False, indent=1)
        f.write("\n")
    return idmap


def nodes_get(nodes, nid):
    for fn in nodes:
        for n in nodes[fn]:
            if n["id"] == nid:
                return n
    return None


if __name__ == "__main__":
    # --no-mutex：只落新节点、新线和改法，不落互斥（分两次提交时用；互斥编号接在新线之后，先后落盘编号不变）
    main(dry_run="--dry-run" in sys.argv, mutex="--no-mutex" not in sys.argv)
