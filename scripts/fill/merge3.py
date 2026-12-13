"""数据补全第三轮：给新门槛补的台阶和后果反弹事件，草稿合并成暂存提议，发临时编号，并入复核、修订和重判。

    python3 scripts/fill/merge3.py               # 写 scripts/fill/proposals/r3/
    python3 scripts/fill/merge3.py --out <目录>   # 写到别处（给子代理自查草稿用）

读 reports/数据补全/第三轮/ 下的（都不进 git）：
- 草稿/D3-NN.jsonl：起草子代理的草稿。每行一条记录，kind 为
  node（新台阶或新事件，_id 是草稿编号）、edge（新线，端点可以是草稿编号或已有的 N 编号）、
  skip（某个门槛不补台阶或不补事件，写原因）、existing（对已有节点或已有线的改法，只提议不落盘）。
- 核实补查/*.jsonl：按草稿编号覆盖现状、现状的依据、核实记录（_verify）。
- 复核/*.jsonl、重判/*.jsonl：按临时编号（T…）对应。
- 修订/*.jsonl：node_patch / edge_patch 按草稿编号覆盖字段（null 删键，_drop 删线并保留编号空位），edge 是修订时新加的线。

临时编号接着第二轮往下编：节点从第二轮最大的 T 编号之后起，线从第二轮最大的 TE 编号之后起（含第二轮修订删掉、保留空位的编号）。
按批次（D3-01、D3-02……）和草稿里的先后发号，修订新加的线排在所有批次之后；只要草稿不变，编号就不变。

进不进图：项目负责人 2026-12-13 定“就目前的样子就 ok 了”，第三轮停止复核、不做修订和重判，现在的暂存直接进图
（已复核 9 批、未复核 7 批都进）；主会话点名不进的，在修订目录 Z1_主会话口径.jsonl 里写 _decision（见 decide）。
只用 Python 标准库，结果确定。
"""
import json
import os
import re
import sys
from collections import OrderedDict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import lib  # noqa: E402
from merge import apply_patch, fix_basis, merge_advice, ordered, read  # noqa: E402

BASE = os.path.join(lib.ROOT, "reports", "数据补全", "第三轮")
DIRS = {k: os.path.join(BASE, k) for k in ("草稿", "核实补查", "复核", "修订", "重判")}
VERIFY_KEYS = ("status", "status_basis", "_verify")
NODE_EXTRA = ["_source", "_batch", "_local", "_verify", "_review", "_rev", "_rejudge", "_advice", "_decision"]
EDGE_EXTRA = ["_source", "_batch", "_local", "_review", "_rev", "_advice"]
RE_T = re.compile(r"^T(\d{4})$")
RE_TE = re.compile(r"^TE(\d{4})$")


def read_dir(d, key):
    out = {}
    if os.path.isdir(d):
        for fn in sorted(os.listdir(d)):
            if fn.endswith(".jsonl"):
                for r in read(os.path.join(d, fn)):
                    out[r[key]] = r
    return out


def compact(r):
    if not r:
        return None
    out = OrderedDict()
    for k in ("结论", "意见"):
        if k in r:
            out[k] = r[k]
    for k, v in r.items():
        if k not in out and not k.startswith("_"):
            out[k] = v
    return out


def decide(n, npt):
    """项目负责人 2026-12-13（经主会话）：第三轮不再复核、修订和重判，现在的暂存直接进图；
    只有修订目录里写了 _decision 的（主会话点名不进的）不进。复核结论留在 _review 里，落盘时写进改动记录。"""
    if npt and npt.get("_decision"):
        return npt["_decision"]
    return "进图"


def round2_max():
    """第二轮用到的最大临时编号（节点、线），第三轮接着往下编。"""
    mt = mte = 0
    for n in lib.read_jsonl_opt(os.path.join(lib.PROP, "nodes.jsonl")):
        m = RE_T.match(n["id"])
        mt = max(mt, int(m.group(1))) if m else mt
    for f in ("edges.jsonl", "dropped.jsonl"):
        for e in lib.read_jsonl_opt(os.path.join(lib.PROP, f)):
            m = RE_TE.match(str(e.get("id", "")))
            mte = max(mte, int(m.group(1))) if m else mte
    # 第二轮的 T、TE 编号也可能只出现在 id_map 里
    idm = lib.load_json(os.path.join(lib.PROP, "id_map.json"))
    for k in idm["nodes"]:
        mt = max(mt, int(k[1:]))
    for k in list(idm["edges"]) + list(idm["not_applied"]["edges"]):
        mte = max(mte, int(k[2:]))
    return mt, mte


def main(out_dir=None):
    out_dir = out_dir or lib.PROP3
    if not os.path.isdir(DIRS["草稿"]):
        print("没有第三轮草稿目录，跳过")
        return
    schema = lib.Schema()
    nkeys = ["id"] + [k for k in schema.stored_keys("node") if k != "id"]
    ekeys = ["id"] + [k for k in schema.stored_keys("edge") if k != "id"]
    reviews = read_dir(DIRS["复核"], "_id")
    rejudge = read_dir(DIRS["重判"], "_id")
    patches = {}
    if os.path.isdir(DIRS["核实补查"]):
        for fn in sorted(os.listdir(DIRS["核实补查"])):
            if fn.endswith(".jsonl"):
                for r in read(os.path.join(DIRS["核实补查"], fn)):
                    patches.setdefault(r["_local"], {}).update(r)
    npatch, epatch, rv_edges = {}, {}, []
    if os.path.isdir(DIRS["修订"]):
        for fn in sorted(os.listdir(DIRS["修订"])):
            if fn.endswith(".jsonl"):
                for r in read(os.path.join(DIRS["修订"], fn)):
                    kind = r.get("kind")
                    if kind in ("node_patch", "edge_patch"):
                        tgt = npatch if kind == "node_patch" else epatch
                        pt = tgt.setdefault(r["_local"], {"_rev": []})
                        if r.get("_rev"):
                            pt["_rev"].append(r["_rev"])
                        pt.update({kk: vv for kk, vv in r.items() if kk not in ("kind", "_local", "_rev")})
                    elif kind == "edge":
                        rv_edges.append(dict(r, _rvfile=fn[:-6]))
    batches = sorted(fn[:-6] for fn in os.listdir(DIRS["草稿"]) if re.fullmatch(r"D3-\d\d\.jsonl", fn))
    recs = {b: read(os.path.join(DIRS["草稿"], b + ".jsonl")) for b in batches}
    t0, te0 = round2_max()
    tid, k = {}, t0
    for b in batches:
        for r in recs[b]:
            if r.get("kind") == "node":
                k += 1
                tid[r["_id"]] = f"T{k:04d}"

    def ref(x):
        return tid.get(x, x)

    nodes, edges, skips, existing, dropped = [], [], [], [], []
    seen = set()
    ke = te0
    for b in batches:
        for r in recs[b]:
            kind = r.get("kind")
            if kind == "node":
                n = dict(r)
                n.pop("kind", None)
                n.pop("_id", None)
                pt = patches.get(r["_id"])
                if pt:
                    for kk in VERIFY_KEYS:
                        if kk in pt:
                            n[kk] = pt[kk]
                npt = npatch.get(r["_id"])
                if npt:
                    apply_patch(n, npt)
                n["id"] = tid[r["_id"]]
                n["direction_original"] = n.get("direction", "")
                n["_batch"], n["_local"] = b, r["_id"]
                rv = reviews.get(n["id"])
                if rv:
                    n["_review"] = compact(rv)
                    n["_advice"] = merge_advice(n.get("_advice", "进"), rv)
                if npt and "_advice" in npt:
                    n["_advice"] = npt["_advice"]
                rj = rejudge.get(n["id"])
                if rj:
                    n["_rejudge"] = compact(rj)
                n["_decision"] = decide(n, npt)
                nodes.append(ordered(n, nkeys, NODE_EXTRA))
            elif kind == "edge":
                e = dict(r)
                e.pop("kind", None)
                ept = epatch.get(r.get("_id"))
                if ept and ept.get("_drop"):
                    ke += 1
                    dropped.append(OrderedDict([("_batch", b), ("_local", r["_id"]), ("id", f"TE{ke:04d}"), ("from", ref(r["from"])),
                                                ("to", ref(r["to"])), ("_reason", "按复核意见删去：" + ept["_drop"])]))
                    continue
                if ept:
                    apply_patch(e, ept)
                e["from"], e["to"] = ref(e["from"]), ref(e["to"])
                fix_basis(e, e["to"])
                if (e["from"], e["to"]) in seen:
                    continue
                seen.add((e["from"], e["to"]))
                ke += 1
                e["id"] = f"TE{ke:04d}"
                e["_local"] = e.pop("_id", "")
                e["_batch"] = b
                rv = reviews.get(e["id"])
                if rv:
                    e["_review"] = compact(rv)
                    e["_advice"] = merge_advice(e.get("_advice", "进"), rv)
                edges.append(ordered(e, ekeys, EDGE_EXTRA))
            elif kind == "skip":
                s = OrderedDict([("threshold", r.get("threshold")), ("what", r.get("what")), ("_reason", r.get("_reason", "")),
                                 ("_existing", r.get("_existing", [])), ("_note", r.get("_note", "")), ("_batch", b)])
                skips.append(OrderedDict((kk, vv) for kk, vv in s.items() if vv not in (None, "", [])))
            elif kind == "existing":
                x = OrderedDict((kk, ref(vv) if kk in ("target",) else vv) for kk, vv in r.items() if kk != "kind")
                x["_batch"] = b
                existing.append(x)
    for r in rv_edges:
        e = dict(r)
        e.pop("kind", None)
        e["from"], e["to"] = ref(e["from"]), ref(e["to"])
        fix_basis(e, e["to"])
        if (e["from"], e["to"]) in seen:
            continue
        seen.add((e["from"], e["to"]))
        ke += 1
        e["id"] = f"TE{ke:04d}"
        e["_local"] = e.pop("_id", "")
        e["_batch"] = "修订" + e.pop("_rvfile")
        if r.get("_rev"):
            e["_rev"] = [r["_rev"]]
        edges.append(ordered(e, ekeys, EDGE_EXTRA))
    # 改法提议发 TA 编号（D3-00 是我整理的上一轮提过的几处，其余是各批起草时发现的）
    for i, x in enumerate(existing, 1):
        x_id = OrderedDict([("id", f"TA{i:04d}")])
        x_id.update(x)
        existing[i - 1] = x_id
    os.makedirs(out_dir, exist_ok=True)
    lib.write_jsonl(os.path.join(out_dir, "nodes.jsonl"), nodes)
    lib.write_jsonl(os.path.join(out_dir, "edges.jsonl"), edges)
    lib.write_jsonl(os.path.join(out_dir, "skips.jsonl"), skips)
    lib.write_jsonl(os.path.join(out_dir, "existing_changes.jsonl"), existing)
    lib.write_jsonl(os.path.join(out_dir, "dropped.jsonl"), dropped)
    print(f"第三轮 {len(batches)} 批：新节点 {len(nodes)}（{t0 + 1}–{k}），新线 {len(edges)}，不补的记录 {len(skips)}，"
          f"改法提议 {len(existing)}，删去 {len(dropped)}，并入复核 {sum(1 for n in nodes if n.get('_review'))}")


if __name__ == "__main__":
    main(sys.argv[sys.argv.index("--out") + 1] if "--out" in sys.argv else None)
