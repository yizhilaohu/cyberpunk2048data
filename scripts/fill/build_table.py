"""数据补全：生成给负责人看的待审表（第二轮起加“进图结果”一页）。

    python3 scripts/fill/build_table.py

读 data/graph/（落盘前的底图，见 lib.load_base）、scripts/fill/proposals/（含 id_map.json），先跑一遍 check.py 的校验，写 deliverables/数据补全_待审.xlsx（不进 git）。
只用 Python 标准库（沿用 scripts/analysis/build_xlsx.py 的写法），同样的输入写两次，文件逐字节相同。
"""
import os
import sys
from collections import Counter

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import lib  # noqa: E402
import check  # noqa: E402
from lib import natural_key  # noqa: E402
import build_xlsx  # noqa: E402  （scripts/analysis/build_xlsx.py，lib 已把目录加进 sys.path）

XLSX = os.path.join(lib.ROOT, "deliverables", "数据补全_待审.xlsx")
ADV_ORDER = {"进": 0, "存疑": 1, "不进": 2, "": 3}
PRE_MARK = "数据补全第一轮：关系原为“促进”"


def adv_word(a):
    a = str(a or "")
    for w in ("不进", "存疑", "进"):
        if a.startswith(w):
            return w
    return ""


def nm(G, nid):
    return f"{G.name(nid)}（{nid}）"


def rel_in(G, e):
    """来路：写成“某节点名（编号）促进它”。"""
    return f"{nm(G, e['from'])}{e['relation']}它"


def rel_out(G, e):
    return f"它{e['relation']}{nm(G, e['to'])}"


def review_text(r):
    if not r:
        return ""
    parts = [f"{r.get('结论', '')}：{r.get('意见', '')}".rstrip("：")]
    for k in ("可判定", "不重复", "类型和挂靠", "连线", "通向终局", "现状", "终局特有", "成立", "方向和关系", "互斥"):
        v = r.get(k)
        if isinstance(v, list) and v and v[0] not in ("不适用",):
            parts.append(f"{k}：{v[0]}" + (f"（{v[1]}）" if len(v) > 1 and v[1] and v[0] not in ("是", "对", "不重复", "都成立", "贴切", "一致") else ""))
    return "\n".join(parts)


def rev_text(v):
    if not v:
        return ""
    return "\n".join(v) if isinstance(v, list) else str(v)


def verify_text(v):
    if not v:
        return "", ""
    if isinstance(v, dict):
        return f"{v.get('结论', '')}：{v.get('说明', '')}".rstrip("："), "\n".join(v.get("网址", []) or [])
    return str(v), ""


def main():
    result, iss = check.run(quiet=True, write=True)
    prop = lib.load_proposals(lib.PROP)
    before, G = lib.merged_graph(prop, lib.PROP)
    reach = G.reach_pp()
    ename = {e["id"]: e["name"] for e in G.endings}
    newid = {n["id"] for n in prop["nodes"]}
    idp = os.path.join(lib.PROP, "id_map.json")
    idm = lib.load_json(idp) if os.path.exists(idp) else None
    off = {}
    if idm:
        for k in ("nodes", "edges", "exclusive", "exclusive_converted"):
            off.update(idm.get(k, {}))

    def official(tid):
        return off.get(tid, "")
    issues_by = {}
    for lvl, rule, obj, msg in iss.rows:
        if lvl in ("错误", "警告"):
            issues_by.setdefault(str(obj), []).append(f"{lvl}·{rule}：{msg}")

    # ---- 新节点 ----
    rows = []
    for n in prop["nodes"]:
        nid = n["id"]
        ins = [rel_in(G, e) for e in G.inn[nid]]
        outs = [rel_out(G, e) for e in G.out[nid]]
        ends = [f"{e} {ename[e]}（{reach[e][nid]} 跳）" for e in sorted(reach, key=natural_key) if nid in reach[e]]
        vt, vu = verify_text(n.get("_verify"))
        topic = n.get("_topic") or (f"{n.get('_ending', '')} {ename.get(n.get('_ending', ''), '')}".strip())
        thr = n.get("threshold")
        rows.append([
            nid, n.get("_source", ""), topic, n.get("node_type", ""), n.get("name", ""),
            f"{n.get('year')}（{n.get('year_min')}–{n.get('year_max')}）", n.get("criteria", ""),
            n.get("status", ""), n.get("status_basis", ""),
            (nm(G, thr) + (f"，序号 {n['step']}" if isinstance(n.get("step"), int) else "")) if thr else "",
            n.get("event_type", ""), f"{n.get('direction', '')} {lib.Schema().directions.get(n.get('direction', ''), {}).get('title', '')}",
            n.get("category", ""), n.get("credibility", ""),
            "\n".join(ins), "\n".join(outs), "\n".join(ends), vt, vu, review_text(n.get("_review")),
            rev_text(n.get("_rev")), review_text(n.get("_rejudge")), n.get("_decision", ""), official(nid),
            "\n".join(issues_by.get(nid, [])), n.get("_advice", ""), "",
            "、".join(n.get("_cands", []) or []), f"{n.get('_batch', '')} {n.get('_local', '')}",
        ])
    rows.sort(key=lambda r: (0 if r[22] == "进图" else 1, r[1], r[2], natural_key(r[0])))
    h_nodes = ["临时编号", "来源", "所属话题或终局", "类型", "名字", "年份（区间）", "达成标准", "现状", "现状的依据", "所属门槛",
               "事件类型", "主方向", "类别", "可信度", "来路", "去路", "通向哪些终局（沿前提促进线）", "核实结果", "核实网址",
               "复核意见", "按复核意见的修订", "重判意见", "进图与否", "正式编号", "校验提示", "建议", "负责人决定", "来自候选", "草稿批次和编号"]

    # ---- 新连线 ----
    def edge_rows(src_filter):
        out = []
        for e in prop["edges"]:
            if not src_filter(e):
                continue
            a, b = e["from"], e["to"]
            out.append([e["id"], e.get("_source", ""), nm(G, a), G.node[a].get("year", "") if a in G.node else "", e["relation"],
                        nm(G, b), G.node[b].get("year", "") if b in G.node else "", e.get("reason", ""),
                        "新" if a in newid else "已有", "新" if b in newid else "已有", e.get("purpose", ""),
                        review_text(e.get("_review")), rev_text(e.get("_rev")), official(e["id"]),
                        "\n".join(issues_by.get(e["id"], [])), e.get("_advice", ""), "",
                        f"{e.get('_batch', '')} {e.get('_local', '')}"])
        out.sort(key=lambda r: (ADV_ORDER[adv_word(r[15])], natural_key(r[0])))
        return out
    h_edges = ["临时编号", "来源", "起点", "起点年份", "关系", "终点", "终点年份", "一句理由", "起点是", "终点是", "用途", "复核意见",
               "按复核意见的修订", "正式编号", "校验提示", "建议", "负责人决定", "草稿批次和编号"]
    new_edges = edge_rows(lambda e: e.get("_source") != "修补")
    fix_edges = edge_rows(lambda e: e.get("_source") == "修补")

    # ---- 对已有线的改法 ----
    old = {e["id"]: e for e in before.edges}
    crows = []
    for c in prop["edge_changes"]:
        e = old.get(c["id"], {})
        new = {k: v for k, v in c.items() if not k.startswith("_") and k != "id"}
        after = dict(e)
        after.update(new)
        crows.append([c.get("_id", ""), c["id"], c.get("_change", ""),
                      f"{nm(G, e.get('from', ''))} {e.get('relation', '')} {nm(G, e.get('to', ''))}" if e else "（线不存在）",
                      "删除" if c.get("_change") == "删除" else f"{nm(G, after.get('from', ''))} {after.get('relation', '')} {nm(G, after.get('to', ''))}",
                      e.get("reason", ""), c.get("_reason", ""), review_text(c.get("_review")), c.get("_advice", ""), ""])
    crows.sort(key=lambda r: (ADV_ORDER[adv_word(r[8])], natural_key(r[0])))
    h_changes = ["改法编号", "连线", "改法", "原来", "改成", "原理由", "改的理由", "复核意见", "建议", "负责人决定"]

    # ---- 成与不成 ----
    xrows = []
    for p in prop["exclusive_pairs"]:
        a, b = p.get("a"), p.get("b")
        xrows.append([p["id"], p.get("_kind", ""), p.get("_strength", ""), nm(G, a), "、".join(p.get("endings_a", []) or []),
                      nm(G, b), "、".join(p.get("endings_b", []) or []), p.get("reason", ""), p.get("_from", ""),
                      review_text(p.get("_review")), p.get("_advice", ""), ""])
    xrows.sort(key=lambda r: (ADV_ORDER[adv_word(r[10])], r[1], natural_key(r[0])))
    h_pairs = ["编号", "来源", "互斥程度", "节点甲", "甲通向的终局", "节点乙", "乙通向的终局", "为什么不能同时成立", "出处", "复核意见",
               "建议", "负责人决定"]

    # ---- 已按规则改的线 ----
    prows = []
    for e in before.edges:
        if PRE_MARK in e.get("change_log", ""):
            prows.append([e["id"], nm(G, e["from"]), G.node[e["from"]]["year"], "前提（原为促进）", nm(G, e["to"]),
                          G.node[e["to"]]["year"], e.get("reason", ""), e.get("basis", ""), e.get("purpose", "")])
    h_pre = ["连线", "起点", "起点年份", "关系", "终点", "终点年份", "一句理由", "依据", "用途"]

    # ---- 放弃的候选 ----
    drows = [["、".join(d.get("_cands", []) or []) or d.get("_local", ""), d.get("_batch", ""),
              d.get("name", "") or (f"连线 {d['from']} → {d['to']}" if d.get("from") else ""), d.get("merged_into", ""), d.get("_reason", "")]
             for d in lib.read_jsonl_opt(os.path.join(lib.PROP, "dropped.jsonl"))]
    h_drop = ["候选或草稿编号", "批次", "名字", "并入", "理由"]

    # ---- 进图结果 ----
    rrows = []
    if idm:
        na = idm["not_applied"]
        for n in prop["nodes"]:
            nid = n["id"]
            if nid in idm["nodes"]:
                how = "按复核意见修订、重判合格后进图" if n.get("_rejudge") else ("按复核意见修订后进图" if n.get("_rev") else "复核合格后进图")
                rrows.append(["节点", nid, n.get("name", ""), idm["nodes"][nid], "进", how])
            else:
                rrows.append(["节点", nid, n.get("name", ""), "", "不进", na["nodes"].get(nid, n.get("_decision", ""))])
        for e in prop["edges"]:
            lab = f"{e['from']} {e['relation']} {e['to']}"
            if e["id"] in idm["edges"]:
                rrows.append(["连线", e["id"], lab, idm["edges"][e["id"]], "进", "修补的线" if e.get("_source") == "修补" else "新线"])
            else:
                rrows.append(["连线", e["id"], lab, "", "不进", na["edges"].get(e["id"], "")])
        for c in prop["edge_changes"]:
            cid = c.get("_id", c["id"])
            if cid in idm["changes_applied"]:
                rrows.append(["改已有线", cid, f"{c['id']}：{c.get('_change', '')}", c["id"], "进", c.get("_reason", "")])
            else:
                rrows.append(["改已有线", cid, f"{c['id']}：{c.get('_change', '')}", "", "不进", na["changes"].get(cid, "")])
        for p in prop["exclusive_pairs"]:
            lab = f"{p.get('a')} 与 {p.get('b')}"
            if p["id"] in idm["exclusive"]:
                rrows.append(["互斥", p["id"], lab, idm["exclusive"][p["id"]], "进", "新发编号的互斥线"])
            elif p["id"] in idm.get("exclusive_converted", {}):
                rrows.append(["互斥", p["id"], lab, idm["exclusive_converted"][p["id"]], "进", "已有抑制线改为互斥（编号不变）"])
            else:
                rrows.append(["互斥", p["id"], lab, "", "不进", na["exclusive"].get(p["id"], "本次未落互斥")])
        for d in lib.read_jsonl_opt(os.path.join(lib.PROP, "dropped.jsonl")):
            if d.get("from") and str(d.get("_reason", "")).startswith("按复核意见删去"):
                rrows.append(["连线", d.get("_local", ""), f"{d['from']} → {d['to']}", "", "不进", d["_reason"]])
    h_res = ["类别", "临时编号", "内容", "正式编号", "进没进", "说明或原因"]

    # ---- 对比 ----
    h_cmp = ["项", "补之前", "补之后（全部暂存）", "补之后（只算建议进的）"]
    h_end = ["终局", "名称", "3跳内2041后门槛：前", "后（全部）", "2跳内上游：前", "后（全部）", "回溯：前", "后（全部）",
             "3跳内2041后门槛（只算进）", "2跳内上游（只算进）"]
    # ---- 校验问题 ----
    h_iss = ["级别", "规则", "对象", "说明"]
    irows = [list(r) for r in result["问题"]]

    s = result["摘要"]
    intro = [
        ["这张表", "数据补全的提议和第二轮进图的结果。第二轮按负责人 2026-12-13 的规矩：复核合格或有保留的照复核意见改过后进图；"
                  "复核不合格或起草与复核不一致的，按复核意见改写，再由没参与起草和上次复核的子代理重判，合格或有保留的进图，仍不合格的不进。"],
        ["进图结果", (f"节点进 {len(idm['nodes'])}、不进 {len(idm['not_applied']['nodes'])}；新线和修补线进 {len(idm['edges'])}、不进 {len(idm['not_applied']['edges'])}；"
                      f"改已有线 {len(idm['changes_applied'])} 处；互斥新线 {len(idm['exclusive'])}、已有抑制线改为互斥 {len(idm.get('exclusive_converted', {}))}。"
                      "见“进图结果”一页，正式编号也写在新节点、新连线表里。") if idm else "还没有落盘"],
        ["怎么看", "新节点表的“按复核意见的修订”是修订者照复核意见改了什么，“重判意见”是重判的结论；“建议”一栏是起草者建议并入复核以后的结果。"],
        ["新节点", f"{s['新节点']} 个（{'、'.join(f'{k} {v}' for k, v in s['新节点x来源'].items())}）；建议：{'、'.join(f'{k} {v}' for k, v in s['新节点x建议'].items())}"],
        ["新连线", f"{s['新线']} 条（{'、'.join(f'{k} {v}' for k, v in s['新线x来源'].items())}）"],
        ["对已有线的改法", f"{s['对已有线的改法']} 条"],
        ["成与不成的节点对", f"{s['成与不成的节点对']} 对"],
        ["已按规则改的线", f"{len(prows)} 条（达成标准写“N… 达成后”的节点，被引用节点到它的促进线改为前提）"],
        ["校验", f"错误 {s['错误']}、警告 {s['警告']}、提示 {s['提示']}（python3 scripts/fill/check.py）"],
        ["A4、F5", "按负责人决定：A4 的终点节点加 T0317，F5 加 T0330（原有终点节点保留）；T0331 改为普通上游门槛。"],
        ["来路、去路", "写成“某节点（编号）促进它”“它促进某节点（编号）”，含暂存的新线。"],
        ["通向的终局", "沿前提和促进线能到的终局，括号里是离终点节点的跳数。"],
        ["生成方式", "python3 scripts/fill/build_table.py（读 data/graph/ 和 scripts/fill/proposals/，结果确定）"],
    ]
    sheets = [
        ("说明", ["项", "内容"], intro, ""),
        ("进图结果", h_res, rrows, ""),
        ("新节点", h_nodes, rows, ""),
        ("新连线", h_edges, new_edges, ""),
        ("修补的连线", h_edges, fix_edges, ""),
        ("对已有线的改法", h_changes, crows, ""),
        ("成与不成", h_pairs, xrows, ""),
        ("已按规则改的线", h_pre, prows, ""),
        ("补前补后对比", h_cmp, result["对比"], ""),
        ("各终局对比", h_end, result["终局对比"], ""),
        ("放弃的候选", h_drop, drows, ""),
        ("校验问题", h_iss, irows, ""),
    ]
    sheets += r3_sheets(nm, rel_in, rel_out, review_text, rev_text, verify_text)
    build_xlsx.write_workbook(sheets, XLSX)
    print(f"写出 {XLSX}：新节点 {len(rows)}、新连线 {len(new_edges)}、修补 {len(fix_edges)}、改法 {len(crows)}、节点对 {len(xrows)}、"
          f"已改的线 {len(prows)}")
    return Counter()


def r3_sheets(nm, rel_in, rel_out, review_text, rev_text, verify_text):
    """第三轮（台阶和后果反弹事件）的几页。暂存为空时不出。"""
    import check3
    prop = lib.load_proposals(lib.PROP3)
    if not prop["nodes"] and not os.path.exists(os.path.join(lib.PROP3, "existing_changes.jsonl")):
        return []
    result, iss = check3.run(quiet=True, do_write=True)
    before, G = lib.merged_graph(prop, lib.PROP3)
    idp = os.path.join(lib.PROP3, "id_map.json")
    idm = lib.load_json(idp) if os.path.exists(idp) else {"nodes": {}, "edges": {}, "not_applied": {"nodes": {}, "edges": {}}}
    issues_by = {}
    for lvl, rule, obj, msg in iss.rows:
        if lvl in ("错误", "警告"):
            issues_by.setdefault(str(obj), []).append(f"{lvl}·{rule}：{msg}")
    rows = []
    for n in prop["nodes"]:
        nid = n["id"]
        vt, vu = verify_text(n.get("_verify"))
        thr = n.get("threshold", "")
        rows.append([nid, idm["nodes"].get(nid, ""), n.get("_decision", ""), n.get("node_type", ""), nm(G, thr),
                     n.get("step", "") if n.get("node_type") == "里程碑" else n.get("event_type", ""), n.get("name", ""),
                     f"{n.get('year')}（{n.get('year_min')}–{n.get('year_max')}）", n.get("criteria", ""), n.get("status", ""),
                     n.get("status_basis", ""), vt, vu, "\n".join(rel_in(G, e) for e in G.inn[nid]),
                     "\n".join(rel_out(G, e) for e in G.out[nid]), review_text(n.get("_review")), rev_text(n.get("_rev")),
                     review_text(n.get("_rejudge")), "\n".join(issues_by.get(nid, [])), n.get("_advice", ""),
                     f"{n.get('_batch', '')} {n.get('_local', '')}"])
    rows.sort(key=lambda r: (natural_key(r[4].rsplit("（", 1)[-1].rstrip("）")), 0 if r[3] == "里程碑" else 1, str(r[5]), natural_key(r[0])))
    h_nodes = ["临时编号", "正式编号", "进图与否", "类型", "所属门槛", "序号或事件类型", "名字", "年份（区间）", "达成标准", "现状", "现状的依据",
               "核实结果", "核实网址", "来路", "去路", "复核意见", "按复核意见的修订", "重判意见", "校验提示", "起草建议", "草稿批次和编号"]
    erows = []
    for e in prop["edges"]:
        erows.append([e["id"], idm["edges"].get(e["id"], ""), idm["not_applied"]["edges"].get(e["id"], "") if e["id"] not in idm["edges"] else "进",
                      nm(G, e["from"]), e["relation"], nm(G, e["to"]), e.get("purpose", ""), e.get("reason", ""), e.get("basis", ""),
                      review_text(e.get("_review")), rev_text(e.get("_rev")), "\n".join(issues_by.get(e["id"], [])), e.get("_advice", ""),
                      f"{e.get('_batch', '')} {e.get('_local', '')}"])
    h_edges = ["临时编号", "正式编号", "进图与否", "起点", "关系", "终点", "用途", "一句理由", "依据", "复核意见", "按复核意见的修订", "校验提示",
               "起草建议", "草稿批次和编号"]
    srows = [[s.get("threshold", ""), G.name(s.get("threshold", "")), s.get("what", ""), s.get("_reason", ""),
              "、".join(nm(G, x) for x in s.get("_existing", []) or []), s.get("_batch", "")]
             for s in lib.read_jsonl_opt(os.path.join(lib.PROP3, "skips.jsonl"))]
    h_skips = ["门槛", "名字", "不补什么", "原因", "充当中间档的已有节点", "批次"]
    xrows = [[x.get("id", ""), x.get("target", ""), (G.name(x["target"]) if x.get("target") in G.node else ""), x.get("_change", ""),
              x.get("现状", ""), x.get("建议", ""), x.get("理由", ""), x.get("_from", "") or ("第三轮起草时发现（" + x.get("_batch", "") + "）"), ""]
             for x in lib.read_jsonl_opt(os.path.join(lib.PROP3, "existing_changes.jsonl"))]
    h_x = ["编号", "对象", "对象名字", "改法", "现状", "建议", "理由", "来源", "负责人决定"]
    s = result["摘要"]
    cov = s["覆盖"]
    intro = [
        ["这几页", "数据补全第三轮：给第二轮进图的新门槛补台阶（里程碑）和后果反弹事件。“第三轮改法提议”一页只提议，没有落盘。"],
        ["新节点", f"{s['新节点']} 个（{'、'.join(f'{k} {v}' for k, v in s['新节点x来源'].items())}）；进图与否：{'、'.join(f'{k} {v}' for k, v in s['新节点x进图'].items())}"],
        ["新连线", f"{s['新线']} 条（{'、'.join(f'{k} {v}' for k, v in s['新线x用途'].items())}）"],
        ["覆盖", f"新门槛 {cov['新门槛']} 个；有台阶的 {cov['有台阶的新门槛：前']} → {cov['有台阶的新门槛：后']}，有事件的 {cov['有事件的新门槛：前']} → {cov['有事件的新门槛：后']}（按全部暂存算）"],
        ["没补台阶的原因", "、".join(f"{k} {v}" for k, v in cov["没补台阶x原因"].items())],
        ["校验", f"错误 {s['错误']}、警告 {s['警告']}、提示 {s['提示']}（python3 scripts/fill/check3.py）"],
    ]
    irows = [list(r) for r in result["问题"]]
    return [
        ("第三轮说明", ["项", "内容"], intro, ""),
        ("第三轮新节点", h_nodes, rows, ""),
        ("第三轮新连线", h_edges, erows, ""),
        ("第三轮不补的门槛", h_skips, srows, ""),
        ("第三轮改法提议", h_x, xrows, ""),
        ("第三轮校验问题", ["级别", "规则", "对象", "说明"], irows, ""),
    ]


if __name__ == "__main__":
    main()
