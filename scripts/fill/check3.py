"""数据补全第三轮：台阶和后果反弹事件的校验，以及补前补后对照。

    python3 scripts/fill/check3.py              # 校验 scripts/fill/proposals/r3/，写 reports/数据补全/第三轮/校验结果.{md,json}
    python3 scripts/fill/check3.py --quiet      # 只打印摘要
    python3 scripts/fill/check3.py --prop <目录> # 校验别处的暂存（给子代理自查草稿用，不写报告，只打印错误）
    python3 scripts/fill/check3.py --graph      # 进图之后：按 r3/id_map.json 对 data/graph/ 里第三轮的记录检查

沿用 check.py 的逐条校验（编号、词表、必填、年份、方向技能、年份颠倒、重复、疑似重复……），另查第三轮的规矩：
- 台阶：来源“门槛阶梯”、类型里程碑、所属门槛是已有门槛；同一门槛下序号从 1 起连续、年份逐级递增并早于门槛；
  阶梯线（台阶 1 → 台阶 2 → … → 门槛）齐全，关系前提、用途阶梯；2028 年以前的台阶要有核实记录。
- 事件：来源“后果反弹”、类型事件、带事件类型；有从所属门槛来的线（用途后果）；达成标准写“<门槛> 达成后”的，
  那条线应是前提、依据种类按定义；年份不早于所属门槛。
- 不补的记录（skip）：门槛存在、原因属于四类之一。改法提议：对象存在。
- 覆盖：新门槛（第二轮进图的门槛）里，既没起草台阶、也没写不补原因的，列出来。
只读，不改 data/ 和暂存。只用 Python 标准库，结果确定。有错误时退出码为 1。
"""
import json
import os
import re
import sys
from collections import Counter, defaultdict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import lib  # noqa: E402
from lib import Graph, Schema, natural_key  # noqa: E402
from check import Issues, check_records  # noqa: E402

OUT_DIR = os.path.join(lib.ROOT, "reports", "数据补全", "第三轮")
SKIP_REASONS = ("年份早", "已达成", "没有自然递进", "已有节点充当", "已有事件")
VERIFY_BEFORE = 2028


def r2_thresholds(nodes):
    """第二轮进图的门槛（第三轮的对象）。"""
    idm = lib.load_json(os.path.join(lib.PROP, "id_map.json"))
    new = set(idm["nodes"].values())
    return [n for n in nodes if n["id"] in new and n.get("node_type") == "门槛"]


def check_r3(before, nodes, edges, skips, existing, schema, iss, draft_mode=False):
    after = check_records(before, nodes, edges, [], schema, iss, id_node=re.compile(r"^(T\d{4}|N\d+)$"),
                          id_edge=re.compile(r"^(TE\d{4}|E\d+)$"), draft_mode=draft_mode)
    newid = {n["id"] for n in nodes}
    # check_records 的几条按第三轮的规矩调整：
    # - 台阶 1 没有来路只作警告（现有阶梯的台阶 1 也常没有来路）；
    # - 事件只有抑制去路时沿前提促进线到不了终局，只作提示（现有后果反弹事件里这种很常见）；
    # - 事件没有去路作警告（任务书允许找不到就只连所属门槛）；
    # - “来源做法应空着”“现状依据”两条是第一轮的，不适用。
    kept = []
    for r in iss.rows:
        lvl, rule, obj, msg = r
        n = after.node.get(obj, {})
        if obj in newid and rule == "没有来路" and n.get("node_type") == "里程碑":
            r = ("警告", rule, obj, msg)
        elif obj in newid and rule == "到不了终局" and n.get("node_type") == "事件" and after.out[obj]:
            r = ("提示", "只有抑制去路", obj, "沿前提和促进线到不了终局（去路都是抑制线）")
        elif obj in newid and rule == "没有去路" and n.get("node_type") == "事件":
            r = ("警告", "事件只连所属门槛", obj, "没有去路")
        elif obj in newid and rule == "到不了终局" and n.get("node_type") == "事件" and not after.out[obj]:
            continue
        elif rule in ("来源做法应空着", "现状依据"):
            continue
        elif obj in newid and rule == "疑似重复":
            m = re.match(r"与 (\S+) ", msg)
            o = after.node.get(m.group(1), {}) if m else {}
            thr = n.get("threshold")
            # 同一阶梯上下档、事件与所属门槛相似是预期的（体检的疑似重复同样排除同一阶梯）
            if thr and (o.get("id") == thr or o.get("threshold") == thr):
                continue
        kept.append(r)
    iss.rows[:] = kept

    allnode = after.node
    for n in nodes:
        nid, t, src, thr = n["id"], n.get("node_type"), n.get("_source"), n.get("threshold")
        if src not in ("门槛阶梯", "后果反弹"):
            iss.err("来源", nid, f"_source 应为门槛阶梯或后果反弹，现为 {src}")
        if src == "门槛阶梯" and t != "里程碑":
            iss.err("门槛阶梯只补里程碑", nid, str(t))
        if src == "后果反弹" and t != "事件":
            iss.err("后果反弹只补事件", nid, str(t))
        if thr in newid:
            iss.err("所属门槛是新节点", nid, thr)
        ty = allnode.get(thr, {}).get("year")
        y = n.get("year")
        if t == "事件" and isinstance(y, int) and isinstance(ty, int) and y < ty:
            iss.err("事件早于所属门槛", nid, f"{y} < {thr} 的 {ty}")
        if t == "里程碑" and isinstance(y, int) and y < VERIFY_BEFORE and not n.get("_verify"):
            iss.err("早年台阶没有核实记录", nid, f"{y} 年的台阶现状要联网核实")
        if t == "事件":
            own = [e for e in after.inn[nid] if e["from"] == thr]
            if not own:
                iss.err("事件没有从所属门槛来的线", nid, thr)
            for e in own:
                if e.get("purpose") != "后果":
                    iss.warn("后果线用途", e["id"], f"所属门槛 → 事件的线用途应为“后果”，现为 {e.get('purpose')}")
                by_def = str(n.get("criteria", "")).startswith(f"{thr} 达成后")
                if by_def and (e["relation"] != "前提" or e.get("basis_type") != "按定义"):
                    iss.err("后果线应为按定义的前提", e["id"], f"{nid} 的达成标准写“{thr} 达成后”")
                if not by_def and e["relation"] == "前提" and e.get("basis_type") == "按定义":
                    iss.warn("按定义但达成标准没写达成后", e["id"], nid)
            if any(re.search(r"\bT\d{4}\b", str(n.get(k, ""))) for k in ("criteria", "name")):
                iss.err("达成标准引用了临时编号", nid, "台阶、事件只能引用已有节点")

    # 阶梯：按门槛归组
    lad = defaultdict(list)
    for n in nodes:
        if n.get("node_type") == "里程碑" and n.get("threshold"):
            lad[n["threshold"]].append(n)
    old_steps = defaultdict(list)
    for n in before.nodes:
        if n.get("threshold") and isinstance(n.get("step"), int):
            old_steps[n["threshold"]].append(n["id"])
    epair = {(e["from"], e["to"]): e for e in after.edges if e["relation"] != "互斥"}
    for thr, ms in sorted(lad.items(), key=lambda kv: natural_key(kv[0])):
        ms = sorted(ms, key=lambda m: (m.get("step") or 0))
        steps = [m.get("step") for m in ms]
        if old_steps.get(thr):
            iss.err("门槛已有阶梯", thr, f"已有台阶 {'、'.join(old_steps[thr])}，新台阶 {'、'.join(m['id'] for m in ms)}")
        if steps != list(range(1, len(ms) + 1)):
            iss.err("台阶序号不连续", thr, f"{steps}")
        if not 2 <= len(ms) <= 4:
            iss.warn("台阶级数", thr, f"{len(ms)} 级（任务书要求 2–4 级）")
        ty = allnode.get(thr, {}).get("year")
        ys = [m.get("year") for m in ms]
        if any(not isinstance(v, int) for v in ys) or any(b <= a for a, b in zip(ys, ys[1:])):
            iss.err("台阶年份没有逐级递增", thr, f"{ys}")
        if isinstance(ty, int) and ys and isinstance(ys[-1], int) and ys[-1] >= ty:
            iss.err("台阶不早于门槛", thr, f"最高一级 {ys[-1]}，门槛 {ty}")
        chain = [m["id"] for m in ms] + [thr]
        for a, b in zip(chain, chain[1:]):
            e = epair.get((a, b))
            if not e:
                iss.err("阶梯线缺失", thr, f"{a} → {b}")
            elif e["relation"] != "前提" or e.get("purpose") != "阶梯":
                iss.err("阶梯线写法", e["id"], f"{a} → {b} 应为前提、用途阶梯，现为 {e['relation']}、{e.get('purpose')}")
        for m in ms:
            for k in ("direction", "group", "category"):
                if m.get(k) != allnode.get(thr, {}).get(k):
                    iss.info("台阶与门槛字段不同", m["id"], f"{k}：台阶 {m.get(k)}，门槛 {allnode.get(thr, {}).get(k)}")

    # 不补的记录、改法提议
    for s in skips:
        if s.get("threshold") not in before.node:
            iss.err("不补记录的门槛不存在", str(s.get("threshold")), "")
        if s.get("what") not in ("台阶", "事件"):
            iss.err("不补记录的种类", str(s.get("threshold")), str(s.get("what")))
        if not str(s.get("_reason", "")).startswith(SKIP_REASONS):
            iss.err("不补的原因", str(s.get("threshold")), f"应以 {'、'.join(SKIP_REASONS)} 之一开头：{s.get('_reason')}")
        for x in s.get("_existing", []) or []:
            if x not in before.node:
                iss.err("充当中间档的节点不存在", str(s.get("threshold")), x)
    for x in existing:
        for k in ("target",):
            v = x.get(k)
            if v and v not in before.node and v not in {e["id"] for e in before.edges}:
                iss.err("改法对象不存在", x.get("id", ""), str(v))
    return after


def coverage(before_nodes, all_nodes, prop, skips):
    thr = r2_thresholds(all_nodes)
    ids = {t["id"] for t in thr}
    ms = defaultdict(int)
    ev = defaultdict(int)
    for n in all_nodes:
        if n.get("threshold") in ids:
            if n.get("node_type") == "里程碑":
                ms[n["threshold"]] += 1
            elif n.get("node_type") == "事件":
                ev[n["threshold"]] += 1
    ms0, ev0 = defaultdict(int), defaultdict(int)
    for n in before_nodes:
        if n.get("threshold") in ids:
            if n.get("node_type") == "里程碑":
                ms0[n["threshold"]] += 1
            elif n.get("node_type") == "事件":
                ev0[n["threshold"]] += 1
    sk = defaultdict(dict)
    for s in skips:
        sk[s.get("threshold")][s.get("what")] = s.get("_reason", "")
    lad_target = [t for t in thr if not ms0[t["id"]]]
    for t in lad_target:  # 年份早、已达成的不在起草对象里（任务书规定不补），没有记录时按规定补上原因
        if not ms[t["id"]] and "台阶" not in sk[t["id"]]:
            if t.get("year", 9999) < 2031:
                sk[t["id"]]["台阶"] = "年份早（2030 年以前）"
            elif t.get("status") == "已达成":
                sk[t["id"]]["台阶"] = "已达成"
    no_lad = [t["id"] for t in lad_target if not ms[t["id"]] and "台阶" not in sk[t["id"]]]
    ev_target = [t for t in thr if not ev0[t["id"]]]
    no_ev = [t["id"] for t in ev_target if not ev[t["id"]] and "事件" not in sk[t["id"]]]
    reasons = Counter(str(sk[t["id"]].get("台阶", "")).split("：")[0].split(":")[0].split("（")[0] for t in lad_target
                      if not ms[t["id"]] and "台阶" in sk[t["id"]])
    ev_reasons = Counter(str(sk[t["id"]].get("事件", "")).split("：")[0].split(":")[0] for t in ev_target
                         if not ev[t["id"]] and "事件" in sk[t["id"]])
    return {
        "新门槛": len(thr),
        "有台阶的新门槛：前": sum(1 for t in thr if ms0[t["id"]]),
        "有台阶的新门槛：后": sum(1 for t in thr if ms[t["id"]]),
        "有事件的新门槛：前": sum(1 for t in thr if ev0[t["id"]]),
        "有事件的新门槛：后": sum(1 for t in thr if ev[t["id"]]),
        "没补台阶x原因": dict(sorted(reasons.items())),
        "没补事件x原因": dict(sorted(ev_reasons.items())),
        "既没补台阶也没写原因": no_lad,
        "没事件也没写原因": no_ev,
    }


def summarize(prop, iss, before, after, skips, existing):
    cov = coverage(before.nodes, after.nodes, prop, skips)
    return {
        "新节点": len(prop["nodes"]),
        "新节点x来源": dict(sorted(Counter(n.get("_source", "") for n in prop["nodes"]).items())),
        "新节点x事件类型": dict(sorted(Counter(n.get("event_type", "") for n in prop["nodes"] if n.get("node_type") == "事件").items())),
        "新节点x进图": dict(sorted(Counter(str(n.get("_decision", ""))[:3] for n in prop["nodes"]).items())),
        "新线": len(prop["edges"]),
        "新线x用途": dict(sorted(Counter(f"{e.get('relation')}·{e.get('purpose')}" for e in prop["edges"]).items())),
        "不补的记录": len(skips),
        "改法提议": len(existing),
        "错误": iss.count("错误"), "警告": iss.count("警告"), "提示": iss.count("提示"),
        "问题x规则": dict(sorted(Counter(f"{r[0]}：{r[1]}" for r in iss.rows).items())),
        "覆盖": cov,
        "全图": {"里程碑": [sum(1 for n in before.nodes if n.get("node_type") == "里程碑"),
                          sum(1 for n in after.nodes if n.get("node_type") == "里程碑")],
                 "事件": [sum(1 for n in before.nodes if n.get("node_type") == "事件"),
                        sum(1 for n in after.nodes if n.get("node_type") == "事件")],
                 "连线": [len(before.edges), len(after.edges)]},
    }


def render(result, title):
    s = result["摘要"]
    L = [f"# 数据补全第三轮 · {title}", "", "## 摘要", ""]
    for k, v in s.items():
        L.append(f"- {k}：{json.dumps(v, ensure_ascii=False) if isinstance(v, (dict, list)) else v}")
    L += ["", "## 问题", ""]
    for r in result["问题"]:
        L.append(f"- 【{r[0]}】{r[1]} · {r[2]}：{r[3]}")
    L.append("")
    return "\n".join(L)


def write(result, name, title):
    os.makedirs(OUT_DIR, exist_ok=True)
    with open(os.path.join(OUT_DIR, name + ".json"), "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=1)
        f.write("\n")
    with open(os.path.join(OUT_DIR, name + ".md"), "w", encoding="utf-8") as f:
        f.write(render(result, title))


def sort_rows(iss):
    return [list(r) for r in sorted(iss.rows, key=lambda r: (["错误", "警告", "提示"].index(r[0]), r[1], natural_key(str(r[2]))))]


def run(prop_dir=None, quiet=False, do_write=True, draft_mode=False):
    prop_dir = prop_dir or lib.PROP3
    schema = Schema()
    nodes, edges, endings = lib.load_base(lib.PROP3)
    before = Graph(nodes, edges, endings)
    prop = lib.load_proposals(prop_dir)
    skips = lib.read_jsonl_opt(os.path.join(prop_dir, "skips.jsonl"))
    existing = lib.read_jsonl_opt(os.path.join(prop_dir, "existing_changes.jsonl"))
    iss = Issues()
    after = check_r3(before, prop["nodes"], prop["edges"], skips, existing, schema, iss, draft_mode=draft_mode)
    result = {"摘要": summarize(prop, iss, before, after, skips, existing), "问题": sort_rows(iss)}
    if do_write:
        write(result, "校验结果", "校验结果")
    if quiet:
        print(json.dumps(result["摘要"], ensure_ascii=False, indent=1))
    return result, iss


def run_graph(quiet=False):
    """进图之后：data/graph/ 里第三轮的记录（按 r3/id_map.json 认），底图是去掉它们的图。"""
    idp = os.path.join(lib.PROP3, "id_map.json")
    if not os.path.exists(idp):
        print("没有 r3/id_map.json：第三轮还没有落盘")
        return None, Issues()
    idm = lib.load_json(idp)
    schema = Schema()
    nodes, edges, endings = lib.load_graph()
    new_n, new_e = set(idm["nodes"].values()), set(idm["edges"].values())
    before = Graph([n for n in nodes if n["id"] not in new_n], [e for e in edges if e["id"] not in new_e], endings)
    inv = {v: k for k, v in idm["nodes"].items()}
    prop3 = {n["id"]: n for n in lib.load_proposals(lib.PROP3)["nodes"]}
    nn = []
    for n in nodes:
        if n["id"] in new_n:
            src = {"门槛阶梯": "门槛阶梯", "后果反弹": "后果反弹"}.get(n.get("origin", ""), "")
            nn.append(dict(n, _source=src, _verify=prop3.get(inv[n["id"]], {}).get("_verify")))
    ne = [e for e in edges if e["id"] in new_e]
    iss = Issues()
    skips = lib.read_jsonl_opt(os.path.join(lib.PROP3, "skips.jsonl"))
    after = check_r3(before, nn, ne, skips, [], schema, iss)
    for n in nn:
        if n.get("origin") not in ("门槛阶梯", "后果反弹"):
            iss.err("来源做法", n["id"], str(n.get("origin")))
    for kind, rows in (("节点", nodes), ("连线", edges)):
        for k, v in Counter(r["id"] for r in rows).items():
            if v > 1:
                iss.err("编号重复", k, f"{kind}编号出现 {v} 次")
    prop = {"nodes": nn, "edges": ne}
    result = {"摘要": summarize(prop, iss, before, after, skips, []), "问题": sort_rows(iss)}
    write(result, "进图校验", "进图校验")
    if quiet:
        print(json.dumps(result["摘要"], ensure_ascii=False, indent=1))
    return result, iss


if __name__ == "__main__":
    q = "--quiet" in sys.argv
    if "--graph" in sys.argv:
        _, iss = run_graph(quiet=q)
    elif "--prop" in sys.argv:
        d = sys.argv[sys.argv.index("--prop") + 1]
        res, iss = run(prop_dir=d, quiet=False, do_write=False, draft_mode=True)
        for r in iss.rows:
            if r[0] in ("错误", "警告"):
                print(f"【{r[0]}】{r[1]} · {r[2]}：{r[3]}")
        print(f"错误 {iss.count('错误')}，警告 {iss.count('警告')}")
    else:
        _, iss = run(quiet=q)
        if not q:
            print(f"错误 {iss.count('错误')}，警告 {iss.count('警告')}，提示 {iss.count('提示')}（详见 reports/数据补全/第三轮/校验结果.md）")
    sys.exit(1 if iss.count("错误") else 0)
