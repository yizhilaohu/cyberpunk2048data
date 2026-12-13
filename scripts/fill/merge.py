"""数据补全第一轮：把各批起草子代理的草稿合并成暂存提议，发临时编号，并入独立复核的结果。

    python3 scripts/fill/merge.py

读 reports/数据补全/草稿/*.jsonl（起草草稿；M1 是合并时补的跨批次连线）、reports/数据补全/核实补查/*.jsonl
（起草时搜索额度用完、由别的子代理补查的现状，覆盖现状、现状的依据、年份和核实记录）和
reports/数据补全/复核/*.jsonl（复核结果），这些都不进 git；
写 scripts/fill/proposals/ 下的 nodes.jsonl、edges.jsonl、edge_changes.jsonl、exclusive_pairs.jsonl、dropped.jsonl。
草稿目录不存在时什么也不做（暂存提议已经提交，下一轮直接读它们）。

- 新节点按批次（B01–B10、L1–L4）和草稿里的先后发 T0001 起的编号，新线按同样的先后发 TE0001 起的编号，
  对已有线的改法发 TC 编号，成与不成的节点对发 TX 编号。只要草稿不变，编号就不变。
- 跨批次重复的节点按 ALIAS 归并：被归并的节点不进暂存，指向它的线改指留下的节点（重复的线去掉）。
- 新节点的 direction_original 取 direction（导入时的默认做法）。
- 复核结果写进 _review；起草建议和复核结论不一致时 _advice 改为“存疑”，两边的意见都保留。
只用 Python 标准库，结果确定。
"""
import json
import os
import re
import sys
from collections import OrderedDict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import lib  # noqa: E402

DRAFT = os.path.join(lib.ROOT, "reports", "数据补全", "草稿")
REVIEW = os.path.join(lib.ROOT, "reports", "数据补全", "复核")
VERIFY = os.path.join(lib.ROOT, "reports", "数据补全", "核实补查")
# 第二轮：按复核意见的修订（覆盖文件）和重判结果
REVISE = os.path.join(lib.ROOT, "reports", "数据补全", "修订")
REJUDGE = os.path.join(lib.ROOT, "reports", "数据补全", "重判")
# 补查覆盖允许改的键：现状、现状的依据、年份、核实记录
VERIFY_KEYS = ("status", "status_basis", "year", "year_min", "year_max", "_verify", "_advice")

# 合并时去掉的草稿线（草稿编号 → 理由）。补查后起点改为已达成（年份 2026），来自更晚节点的来路会年份颠倒。
DROP_EDGES = {
    "B04-E67": "B04-28 经补查已达成（2026），来自 N4967（2029）的促进线年份颠倒；作为起点保留，去掉这条来路",
    "B09-E60": "B09-24 经补查已达成（2026），来自 N412（2035）的促进线年份颠倒；作为起点保留，去掉这条来路",
}
ORDER = [f"B{i:02d}" for i in range(1, 11)] + ["L1", "L2", "L3", "L4", "R1", "X1", "M1"]  # M1：合并时由我补的跨批次连线
NODE_EXTRA = ["_source", "_topic", "_ending", "_terminal_candidate", "_cands", "_batch", "_local", "_verify", "_review", "_rev",
              "_rejudge", "_advice", "_decision"]
EDGE_EXTRA = ["_source", "_batch", "_local", "_review", "_rev", "_advice"]

# 跨批次重复的节点：草稿编号 → 留下的草稿编号（合并后通读时定）。理由写在 ALIAS_WHY。
ALIAS = {
    "B02-03": "B01-09",
    "B03-34": "B02-27",
}
ALIAS_WHY = {
    "B02-03": "与 B01-09“能破解现行公钥密码的量子计算机被确认存在”同一指标同一档（两批各起草了一个）；保留 B01-09，"
              "B02-01 首台百逻辑比特容错量子计算机 → 它的前提线和它到 N2031 的线改接 B01-09",
    "B03-34": "与 B02-27“百万人规模的个人数据合作社与 AI 开发方签订有偿许可”同一指标同一档；保留已核实现状的 B02-27，"
              "B03-34 的去路改接 B02-27",
}


def read(path):
    out = []
    with open(path, encoding="utf-8") as f:
        for i, line in enumerate(f, 1):
            line = line.strip()
            if not line:
                continue
            try:
                out.append(json.loads(line))
            except json.JSONDecodeError as ex:
                raise SystemExit(f"{path} 第 {i} 行不是合法 JSON：{ex}")
    return out


def advice_word(a):
    a = str(a or "")
    for w in ("不进", "存疑", "进"):
        if a.startswith(w):
            return w
    return ""


RE_BASIS = re.compile(r"^按 \S+ 的达成标准$")


def fix_basis(rec, to):
    """“按 X 的达成标准”统一写终点：写明这个条件的是终点的达成标准（与图里已有的写法一致）。"""
    if RE_BASIS.match(rec.get("basis", "") or "") and to:
        rec["basis"] = f"按 {to} 的达成标准"


RE_UNVERIFIED = re.compile(r"(现状未核实|未能联网核实|现状需复核)[^；;。]*")


def refresh_advice(adv, concl):
    """补查以后，起草建议里“现状未核实”一类的话换成补查结论；若这是存疑的唯一理由，改回“进”。"""
    if not RE_UNVERIFIED.search(adv or ""):
        return adv
    w = advice_word(adv)
    body = adv[len(w):].lstrip("：:") if w else adv
    rest = [x for x in re.split(r"[；;]", RE_UNVERIFIED.sub("", body)) if x.strip(" ，,。")]
    tag = f"现状已补查（{concl}）"
    if w == "存疑" and not rest:
        return f"进：{tag}"
    return f"{w}：" + "；".join(rest + [tag]) if w else adv


def merge_advice(adv, rev):
    """起草建议与复核结论合起来。不一致时标存疑，两边的话都留下。"""
    w = advice_word(adv)
    if not rev:
        return adv
    concl = rev.get("结论", "")
    ok = concl.startswith("合格")
    note = f"复核{concl}：{rev.get('意见', '')}".rstrip("：")
    if w == "进" and not ok:
        return f"存疑：起草建议进，{note}（起草：{adv[2:].lstrip('：:')}）"
    if w == "不进" and ok:
        return f"存疑：起草建议不进，{note}（起草：{adv[3:].lstrip('：:')}）"
    return adv


def merge_pair_advice(adv, rev):
    """节点对的复核结论表示是否同意起草者（判据见复核任务书）：合格＝同意，不合格＝不同意，不同意时标存疑。"""
    if not rev or rev.get("结论", "").startswith("合格"):
        return adv
    w = advice_word(adv)
    return f"存疑：起草建议{w or '（未写）'}，复核不同意：{rev.get('意见', '')}（起草：{adv[len(w):].lstrip('：:')}）"


def apply_patch(rec, pt):
    for kk, vv in pt.items():
        if kk in ("_rev", "_drop", "_decision"):
            continue
        if vv is None:
            rec.pop(kk, None)
        else:
            rec[kk] = vv
    if pt.get("_rev"):
        rec["_rev"] = list(rec.get("_rev", [])) + list(pt["_rev"])


def decide(n, npt):
    """第二轮进不进图（负责人 2026-12-13：按复核意见改过再进；复核仍不合格的不进）。"""
    if npt and npt.get("_decision"):
        return npt["_decision"]
    rj = n.get("_rejudge")
    if rj:
        c = rj.get("结论", "")
        return "进图" if c.startswith("合格") else f"不进：重判{c}：{rj.get('意见', '')}"
    rv = (n.get("_review") or {}).get("结论", "")
    adv = str(n.get("_advice", ""))
    if rv.startswith("合格") and (adv.startswith("进") or "以候选终点节点被采纳为前提" in adv or n.get("_terminal_candidate")):
        return "进图"
    return "待重判"


def compact_review(r):
    if not r:
        return None
    out = OrderedDict()
    for k in ("结论", "意见", "可判定", "不重复", "类型和挂靠", "连线", "通向终局", "现状", "终局特有", "成立", "方向和关系", "互斥"):
        if k in r:
            out[k] = r[k]
    return out


def ordered(rec, keys, extra):
    out = OrderedDict()
    for k in keys:
        if k in rec and rec[k] not in (None, "", []):
            out[k] = rec[k]
    for k in extra:
        if k in rec and rec[k] not in (None, "", []):
            out[k] = rec[k]
    return out


def main(out_dir=None):
    out_dir = out_dir or lib.PROP
    if not os.path.isdir(DRAFT):
        print("没有草稿目录，跳过")
        return
    schema = lib.Schema()
    nkeys = ["id"] + [k for k in schema.stored_keys("node") if k != "id"]
    ekeys = ["id"] + [k for k in schema.stored_keys("edge") if k != "id"]
    reviews = {}
    if os.path.isdir(REVIEW):
        for fn in sorted(os.listdir(REVIEW)):
            if fn.endswith(".jsonl"):
                for r in read(os.path.join(REVIEW, fn)):
                    reviews[r["_id"]] = r
    patches = {}
    if os.path.isdir(VERIFY):
        for fn in sorted(os.listdir(VERIFY)):
            if fn.endswith(".jsonl"):
                for r in read(os.path.join(VERIFY, fn)):  # 按文件名先后逐键叠加，后面的覆盖前面的同名键
                    pt = patches.setdefault(r["_local"], {})
                    if r.get("_note") and pt.get("_note"):
                        r = dict(r, _note=pt["_note"] + "；" + r["_note"])
                    pt.update(r)
    old_to = {e["id"]: e["to"] for e in lib.load_base()[1]}
    # 修订：node_patch / edge_patch 按草稿编号覆盖字段（值为 null 表示删掉该键），edge 是修订时新加的线
    npatch, epatch, rv_edges = {}, {}, []
    if os.path.isdir(REVISE):
        for fn in sorted(os.listdir(REVISE)):
            if fn.endswith(".jsonl"):
                for r in read(os.path.join(REVISE, fn)):
                    kind = r.get("kind")
                    if kind in ("node_patch", "edge_patch"):
                        tgt = npatch if kind == "node_patch" else epatch
                        pt = tgt.setdefault(r["_local"], {"_rev": []})
                        if r.get("_rev"):
                            pt["_rev"].append(r["_rev"])
                        pt.update({kk: vv for kk, vv in r.items() if kk not in ("kind", "_local", "_rev")})
                    elif kind == "edge":
                        rv_edges.append(dict(r, _rvfile=fn[:-6]))
    rejudge = {}
    if os.path.isdir(REJUDGE):
        for fn in sorted(os.listdir(REJUDGE)):
            if fn.endswith(".jsonl"):
                for r in read(os.path.join(REJUDGE, fn)):
                    rejudge[r["_id"]] = r
    batches = [b for b in ORDER if os.path.exists(os.path.join(DRAFT, b + ".jsonl"))]
    recs = {b: read(os.path.join(DRAFT, b + ".jsonl")) for b in batches}
    # 发节点编号
    tid = {}
    k = 0
    for b in batches:
        for r in recs[b]:
            if r.get("kind") == "node" and r["_id"] not in ALIAS:
                k += 1
                tid[r["_id"]] = f"T{k:04d}"
    for a, keep in ALIAS.items():
        tid[a] = tid[keep]

    def ref(x):
        return tid.get(x, x)

    nodes, edges, changes, pairs, dropped = [], [], [], [], []
    seen_pairs = set()
    ke = kc = kx = 0
    for b in batches:
        for r in recs[b]:
            kind = r.get("kind")
            if kind == "node":
                if r["_id"] in ALIAS:
                    dropped.append(OrderedDict([("_cands", r.get("_cands", [])), ("_batch", b), ("_local", r["_id"]),
                                                ("name", r.get("name", "")), ("merged_into", tid[r["_id"]]),
                                                ("_reason", ALIAS_WHY.get(r["_id"], "与别批节点重复，已归并"))]))
                    continue
                n = dict(r)
                pt = patches.get(r["_id"])
                if pt:
                    for kk in VERIFY_KEYS:
                        if kk in pt:
                            n[kk] = pt[kk]
                    if pt.get("_note"):
                        n["note"] = (n.get("note", "") + "；" if n.get("note") else "") + "补查：" + pt["_note"]
                    if "_advice" not in pt and isinstance(pt.get("_verify"), dict):
                        n["_advice"] = refresh_advice(n.get("_advice", ""), pt["_verify"].get("结论", ""))
                npt = npatch.get(r["_id"])
                if npt:
                    apply_patch(n, npt)
                n["id"] = tid[r["_id"]]
                n["direction_original"] = n.get("direction", "")
                if n.get("threshold"):
                    n["threshold"] = ref(n["threshold"])
                n["_batch"] = b
                n["_local"] = r["_id"]
                rv = reviews.get(n["id"])
                if rv:
                    n["_review"] = compact_review(rv)
                    n["_advice"] = merge_advice(n.get("_advice", ""), rv)
                if npt and "_advice" in npt:
                    n["_advice"] = npt["_advice"]
                rj = rejudge.get(n["id"])
                if rj:
                    n["_rejudge"] = compact_review(rj)
                n["_decision"] = decide(n, npt)
                nodes.append(ordered(n, nkeys, NODE_EXTRA))
            elif kind == "edge":
                if r.get("_id") in DROP_EDGES:
                    dropped.append(OrderedDict([("_batch", b), ("_local", r["_id"]), ("from", r["from"]), ("to", r["to"]),
                                                ("_reason", DROP_EDGES[r["_id"]])]))
                    continue
                e = dict(r)
                ept = epatch.get(r.get("_id"))
                if ept and ept.get("_drop"):  # 修订删掉的线：保留编号空位，后面的编号不动
                    ke += 1
                    dropped.append(OrderedDict([("_batch", b), ("_local", r["_id"]), ("id", f"TE{ke:04d}"), ("from", ref(r["from"])),
                                                ("to", ref(r["to"])), ("_reason", "按复核意见删去：" + ept["_drop"])]))
                    continue
                if ept:
                    apply_patch(e, ept)
                e["from"], e["to"] = ref(e["from"]), ref(e["to"])
                fix_basis(e, e["to"])
                if (e["from"], e["to"]) in seen_pairs:
                    continue
                seen_pairs.add((e["from"], e["to"]))
                ke += 1
                e["id"] = f"TE{ke:04d}"
                e["_batch"] = b
                e["_local"] = r.get("_id", "")
                rv = reviews.get(e["id"])
                if rv:
                    e["_review"] = compact_review(rv)
                    e["_advice"] = merge_advice(e.get("_advice", "进"), rv)
                edges.append(ordered(e, ekeys, EDGE_EXTRA))
            elif kind == "change":
                c = dict(r)
                c.pop("kind", None)
                kc += 1
                c["_id"] = f"TC{kc:04d}"
                c["_batch"] = b
                for x in ("from", "to"):
                    if x in c:
                        c[x] = ref(c[x])
                fix_basis(c, c.get("to") or old_to.get(c["id"]))
                head = OrderedDict([("id", c.pop("id")), ("_change", c.pop("_change", ""))])
                head.update(sorted((kk, vv) for kk, vv in c.items() if not kk.startswith("_")))
                rv = reviews.get(c["_id"])
                if rv:
                    c["_review"] = compact_review(rv)
                    c["_advice"] = merge_pair_advice(c.get("_advice", "进"), rv)  # 改法的复核同样表示是否同意起草者
                for kk in ("_old", "_reason", "_source", "_id", "_batch", "_review", "_advice"):
                    if kk in c:
                        head[kk] = c[kk]
                changes.append(head)
            elif kind == "exclusive":
                p = dict(r)
                p.pop("kind", None)
                kx += 1
                p["a"], p["b"] = ref(p.get("a")), ref(p.get("b"))
                head = OrderedDict([("id", f"TX{kx:04d}")])
                rv = reviews.get(head["id"])
                if rv:
                    p["_review"] = compact_review(rv)
                    p["_advice"] = merge_pair_advice(p.get("_advice", ""), rv)
                for kk in ("a", "b", "reason", "endings_a", "endings_b", "_kind", "_strength", "_from", "_review", "_advice"):
                    if kk in p:
                        head[kk] = p[kk]
                pairs.append(head)
            elif kind == "drop":
                d = OrderedDict([("_cands", r.get("_cands", [])), ("_batch", b), ("_reason", r.get("_reason", ""))])
                dropped.append(d)
    # 修订时新加的线：排在所有批次之后，不影响前面的编号
    for r in rv_edges:
        e = dict(r)
        e.pop("kind", None)
        e["from"], e["to"] = ref(e["from"]), ref(e["to"])
        fix_basis(e, e["to"])
        if (e["from"], e["to"]) in seen_pairs:
            continue
        seen_pairs.add((e["from"], e["to"]))
        ke += 1
        e["id"] = f"TE{ke:04d}"
        e["_batch"] = "修订" + e.pop("_rvfile")
        e["_local"] = r.get("_id", "")
        if r.get("_rev"):
            e["_rev"] = [r["_rev"]]
        edges.append(ordered(e, ekeys, EDGE_EXTRA))
    # 去掉指向被归并节点后变成重复的线已在上面处理；指向不存在节点的线留给 check.py 报
    os.makedirs(out_dir, exist_ok=True)
    lib.write_jsonl(os.path.join(out_dir, "nodes.jsonl"), nodes)
    lib.write_jsonl(os.path.join(out_dir, "edges.jsonl"), edges)
    lib.write_jsonl(os.path.join(out_dir, "edge_changes.jsonl"), changes)
    lib.write_jsonl(os.path.join(out_dir, "exclusive_pairs.jsonl"), pairs)
    lib.write_jsonl(os.path.join(out_dir, "dropped.jsonl"), dropped)
    print(f"批次 {len(batches)}：新节点 {len(nodes)}，新线 {len(edges)}，改法 {len(changes)}，节点对 {len(pairs)}，"
          f"放弃或归并 {len(dropped)}，并入复核 {sum(1 for n in nodes if n.get('_review'))}")


if __name__ == "__main__":
    # --out <目录>：写到别处（给修订子代理自查用，不动 scripts/fill/proposals/）
    main(sys.argv[sys.argv.index("--out") + 1] if "--out" in sys.argv else None)
