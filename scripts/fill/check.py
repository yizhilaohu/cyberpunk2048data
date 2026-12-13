"""数据补全第一轮：暂存提议的校验，以及补之前和补之后的对比。

    python3 scripts/fill/check.py            # 校验 scripts/fill/proposals/ 并输出对比
    python3 scripts/fill/check.py --quiet    # 只打印摘要
    python3 scripts/fill/check.py --graph    # 进图之后：直接对 data/graph/ 检查新增的记录，并与补之前对比

把已有的图（data/graph/）和暂存提议（scripts/fill/proposals/*.jsonl）在内存里合起来，逐条查：
- 编号、词表、必填字段、年份区间、方向和技能编号；
- 前提线和促进线没有年份颠倒，前提线无环，没有重复的线；
- 每个新节点有来路（已达成、已起步的起点除外）、有去路、沿前提和促进线能到终局；
- 与已有节点、与其它新节点的相似度；
- 里程碑和事件都挂着门槛。
并输出补之前和补之后的对比。结果写到 reports/数据补全/（不进 git），控制台打印摘要。
只读 data/ 和 scripts/fill/proposals/，不改它们。只用 Python 标准库，结果确定。有错误时退出码为 1。
"""
import json
import os
import re
import sys
from collections import Counter, defaultdict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import lib  # noqa: E402
from lib import LATE, PP, Graph, Schema, bigrams, is_dup, jac, natural_key  # noqa: E402

OUT_DIR = os.path.join(lib.ROOT, "reports", "数据补全")
RE_NAMED = re.compile(r"OpenAI|Anthropic|Google|谷歌|DeepMind|Meta|微软|Microsoft|英伟达|NVIDIA|特斯拉|Tesla|SpaceX|苹果公司|华为|台积电|"
                      r"马斯克|ChatGPT|Claude|Gemini|Neuralink|星链|Starlink|蓝色起源|Blue Origin")
RE_NUM = re.compile(r"\d+(\.\d+)?\s*(%|倍|个|家|万|亿|年|小时|天|周|美元|吨|瓦|千瓦|兆瓦|吉瓦|太瓦)")
NODE_ENUMS = {"category": "category", "status": "status", "node_type": "node_type", "event_type": "event_type",
              "granularity": "granularity", "credibility": "credibility", "group": "group", "origin": "origin",
              "evidence_strength": "evidence_strength"}
EDGE_ENUMS = {"relation": "relation", "basis_type": "basis_type", "group": "group", "purpose": "edge_purpose",
              "evidence_strength": "evidence_strength"}
ADVICE = ("进", "不进", "存疑")


class Issues:
    def __init__(self):
        self.rows = []  # (级别, 规则, 对象, 说明)

    def add(self, level, rule, obj, msg):
        self.rows.append((level, rule, obj, msg))

    def err(self, rule, obj, msg):
        self.add("错误", rule, obj, msg)

    def warn(self, rule, obj, msg):
        self.add("警告", rule, obj, msg)

    def info(self, rule, obj, msg):
        self.add("提示", rule, obj, msg)

    def count(self, level=None):
        return sum(1 for r in self.rows if level is None or r[0] == level)


def check_records(before, new_nodes, new_edges, changes, schema, iss, id_node=lib.RE_TID, id_edge=lib.RE_TEID,
                  draft_mode=False):
    """逐条校验。before 是已有的图；new_nodes、new_edges 是暂存的新节点和新线；changes 是对已有线的改法。

    返回合并后的图。draft_mode=True 时编号不要求 T/TE 格式（给子代理自查草稿用）。
    """
    years = (2026, 2055)
    # ---------- 节点 ----------
    seen = Counter(n.get("id") for n in new_nodes)
    for nid, c in seen.items():
        if c > 1:
            iss.err("编号重复", nid, f"新节点编号出现 {c} 次")
        if nid in before.node:
            iss.err("编号重复", nid, "与已有节点编号相同")
    newid = {n.get("id") for n in new_nodes}
    all_node = dict(before.node)
    for n in new_nodes:
        all_node.setdefault(n.get("id"), n)
    req = [f["key"] for f in schema.fields["node"]["fields"] if f.get("required") and f.get("storage", "stored") == "stored"]
    known = set(schema.stored_keys("node"))
    for n in new_nodes:
        nid = n.get("id", "（无编号）")
        if not draft_mode and not id_node.match(str(nid)):
            iss.err("编号格式", nid, "新节点编号应为 T 加四位数字")
        for k in req:
            if n.get(k) in (None, "", []):
                iss.err("必填字段", nid, f"缺 {k}")
        for k in n:
            if not k.startswith("_") and k not in known and k not in ("id", "kind"):
                iss.err("字段表不认识的键", nid, k)
        for k, voc in NODE_ENUMS.items():
            v = n.get(k)
            if v not in (None, "") and v not in schema.values(voc):
                iss.err("不在词表里", nid, f"{k}={v}")
        if n.get("origin"):
            iss.warn("来源做法应空着", nid, f"origin={n['origin']}（下一轮词表加“主题补充”“后期回推”后再填）")
        for k in ("direction", "direction_original"):
            v = n.get(k)
            if v and v not in schema.directions:
                iss.err("方向编号", nid, f"{k}={v} 不在 taxonomy 的方向里（新节点不用旧编号）")
        sec = n.get("directions_secondary", []) or []
        if len(sec) > 3:
            iss.err("副方向过多", nid, f"{len(sec)} 个")
        for v in sec:
            if v not in schema.directions:
                iss.err("方向编号", nid, f"副方向 {v} 不存在")
            if v == n.get("direction"):
                iss.warn("副方向与主方向相同", nid, v)
        sk = n.get("skills", []) or []
        if len(sk) > 4:
            iss.err("技能过多", nid, f"{len(sk)} 个")
        for v in sk:
            if v not in schema.skills:
                iss.err("技能编号", nid, f"{v} 不存在")
        y, y0, y1 = n.get("year"), n.get("year_min"), n.get("year_max")
        if not all(isinstance(x, int) for x in (y, y0, y1)):
            iss.err("年份区间", nid, "粗略年份、年份下限、年份上限都要填整数")
        else:
            if not (years[0] <= y0 <= y <= y1 <= years[1]):
                iss.err("年份区间", nid, f"应满足 2026 ≤ 下限 ≤ 年份 ≤ 上限 ≤ 2055，现为 {y0}/{y}/{y1}")
            if y >= LATE and not (5 <= y1 - y0 <= 10) and y1 - y0 < 5:
                iss.warn("后期区间偏窄", nid, f"2041 年以后的新节点区间放宽到 5–10 年，现为 {y1 - y0} 年")
            if y1 - y0 > 10:
                iss.warn("区间过宽", nid, f"{y1 - y0} 年")
            if n.get("_source") == "后期回推" and y < LATE:
                iss.err("后期门槛年份", nid, f"后期回推的门槛年份应在 2041 年以后，现为 {y}")
        t = n.get("node_type")
        if n.get("_source") == "后期回推" and t != "门槛":
            iss.err("后期回推只补门槛", nid, f"类型为 {t}")
        if isinstance(y, int) and y >= 2027 and RE_NAMED.search(n.get("name", "") + n.get("criteria", "")):
            iss.err("点名了具体公司或产品", nid, RE_NAMED.search(n.get("name", "") + n.get("criteria", "")).group(0))
        crit_no_dates = re.sub(r"(19|20)\d\d 年(\d+ 月(\d+ 日)?)?", "", n.get("criteria", ""))  # 起算日、基准年不算阈值
        if RE_NUM.search(crit_no_dates) and "草稿取值" not in n.get("criteria", "") + n.get("note", ""):
            iss.warn("阈值未注草稿取值", nid, "达成标准里有数字阈值，但没有注明“为草稿取值”")
        st = n.get("status")
        sb = n.get("status_basis", "")
        if st in ("已达成", "已起步") and sb in ("", "待补"):
            iss.err("现状缺依据", nid, f"现状为{st}，现状的依据要写查到的事实")
        if st == "尚无迹象" and sb not in ("待补",) and not n.get("_verify") and not draft_mode:
            iss.info("现状依据", nid, "尚无迹象的节点现状依据写“待补”")
        if not draft_mode and not n.get("_verify") and n.get("_source") == "主题补充":
            iss.warn("没有核实记录", nid, "_verify 为空")
        # 类型与挂靠
        thr = n.get("threshold")
        if t == "门槛":
            if thr or n.get("step") is not None:
                iss.err("门槛不挂靠", nid, "门槛不应有所属门槛和阶梯序号")
            if n.get("event_type"):
                iss.err("门槛不带事件类型", nid, n["event_type"])
        elif t in ("里程碑", "事件"):
            if not thr:
                iss.err("没挂门槛", nid, f"{t}必须有所属门槛")
            elif thr not in all_node:
                iss.err("所属门槛不存在", nid, thr)
            elif all_node[thr].get("node_type") != "门槛":
                iss.err("所属门槛不是门槛", nid, f"{thr} 是{all_node[thr].get('node_type')}")
            if t == "里程碑" and not isinstance(n.get("step"), int):
                iss.err("里程碑缺阶梯序号", nid, "")
            if t == "事件" and not n.get("event_type"):
                iss.err("事件缺事件类型", nid, "")
            if t == "里程碑" and thr in all_node and isinstance(y, int) and isinstance(all_node[thr].get("year"), int) \
                    and y > all_node[thr]["year"]:
                iss.warn("台阶晚于门槛", nid, f"{y} > 门槛 {thr} 的 {all_node[thr]['year']}")
        for k in ("_advice",):
            a = n.get(k, "")
            if a and not any(str(a).startswith(x) for x in ADVICE):
                iss.warn("建议的写法", nid, "_advice 以“进”“不进”“存疑”开头")

    # 台阶序号冲突（同一门槛下）
    steps = defaultdict(list)
    for n in list(before.nodes) + list(new_nodes):
        if n.get("threshold") and isinstance(n.get("step"), int):
            steps[(n["threshold"], n["step"])].append(n["id"])
    for (thr, s), ids in sorted(steps.items(), key=lambda kv: (natural_key(kv[0][0]), kv[0][1])):
        if len(ids) > 1 and any(i in newid for i in ids):
            iss.warn("台阶序号重复", thr, f"序号 {s}：{'、'.join(ids)}")

    # ---------- 连线 ----------
    edges2 = lib.apply_changes(before.edges, changes)
    for c in changes:
        cid = c.get("id")
        if cid not in {e["id"] for e in before.edges}:
            iss.err("改法指向的线不存在", cid, "")
        if c.get("_change") not in ("改关系", "改方向", "删除", "改端点"):
            iss.err("改法种类", cid, str(c.get("_change")))
    seen = Counter(e.get("id") for e in new_edges)
    for eid, c in seen.items():
        if c > 1:
            iss.err("编号重复", eid, f"新线编号出现 {c} 次")
    ekeys = set(schema.stored_keys("edge"))
    ereq = [f["key"] for f in schema.fields["edge"]["fields"] if f.get("required") and f.get("storage", "stored") == "stored"]
    for e in new_edges:
        eid = e.get("id", "（无编号）")
        if not draft_mode and not id_edge.match(str(eid)):
            iss.err("编号格式", eid, "新线编号应为 TE 加四位数字")
        for k in ereq:
            if e.get(k) in (None, ""):
                iss.err("必填字段", eid, f"缺 {k}")
        for k in e:
            if not k.startswith("_") and k not in ekeys and k not in ("id", "kind"):
                iss.err("字段表不认识的键", eid, k)
        for k, voc in EDGE_ENUMS.items():
            v = e.get(k)
            if v not in (None, "") and v not in schema.values(voc):
                iss.err("不在词表里", eid, f"{k}={v}")
        a, b = e.get("from"), e.get("to")
        for x in (a, b):
            if x not in all_node:
                iss.err("端点不存在", eid, str(x))
        if a == b:
            iss.err("自环", eid, str(a))
        if a in all_node and e.get("group") and e.get("group") != all_node[a].get("group"):
            iss.warn("所属组与起点不同", eid, f"线 {e.get('group')}，起点 {all_node[a].get('group')}")
        if e.get("basis_type") == "按定义" and e.get("relation") not in ("前提", "互斥"):
            iss.warn("按定义只用于前提线", eid, e.get("relation"))
    allE = edges2 + list(new_edges)
    pairs = Counter((e["from"], e["to"]) for e in allE if e["relation"] != "互斥")
    upairs = defaultdict(list)  # 互斥线没有方向，按无序的两端比
    for e in allE:
        upairs[frozenset((e["from"], e["to"]))].append(e)
    newE = {e.get("id") for e in new_edges} | {c["id"] for c in changes}
    for e in allE:
        if e["id"] not in newE:
            continue
        if e["relation"] == "互斥":
            others = [x for x in upairs[frozenset((e["from"], e["to"]))] if x["id"] != e["id"]]
            if any(x["relation"] == "互斥" for x in others):
                iss.err("重复的线", e["id"], f"{e['from']}—{e['to']} 已有互斥线")
            elif others:
                # 负责人 2026-12-13 定：抑制线写机制、互斥线写不能同时成立，两者并存，只作提示
                iss.info("互斥线与已有线两端相同", e["id"], "、".join(f"{x['id']}（{x['relation']}）" for x in others))
            if natural_key(e["from"]) > natural_key(e["to"]):
                iss.err("互斥线两端顺序", e["id"], "from 应取编号小的一端")
        elif pairs[(e["from"], e["to"])] > 1:
            iss.err("重复的线", e["id"], f"{e['from']}→{e['to']} 已有线")
        a, b = all_node.get(e["from"]), all_node.get(e["to"])
        if e["id"] in newE and a and b and e["relation"] in PP and isinstance(a.get("year"), int) \
                and isinstance(b.get("year"), int) and b["year"] < a["year"]:
            iss.err("年份颠倒", e["id"], f"{e['from']}（{a['year']}）{e['relation']} {e['to']}（{b['year']}）")
    after = Graph(list(before.nodes) + list(new_nodes), allE, before.endings)
    # 前提线成环
    cyc = find_cycle([e for e in allE if e["relation"] == "前提"])
    if cyc:
        iss.err("前提线成环", "→".join(cyc), "")
    # 每个新节点：来路、去路、能到终局
    # 候选终点节点（_terminal_candidate 为真、_ending 写终局）：按“被采纳为该终局的终点节点”来算可达，
    # 只用于下面的逐条校验，不进补前补后的指标。
    cand = {n.get("id"): n.get("_ending") for n in new_nodes if n.get("_terminal_candidate")}
    if cand:
        endings_h = []
        for en in before.endings:
            extra = sorted([c for c, e in cand.items() if e == en["id"]], key=natural_key)
            endings_h.append(dict(en, nodes=list(en.get("nodes", [])) + extra) if extra else en)
        reach = Graph(after.nodes, allE, endings_h).reach_pp()
        for c, e in sorted(cand.items(), key=lambda kv: natural_key(str(kv[0]))):
            iss.info("候选终点节点", c, f"按被采纳为 {e} 的终点节点来算可达；需负责人决定")
    else:
        reach = after.reach_pp()
    terminals = {x for en in after.endings for x in en.get("nodes", [])}  # 已是终局终点节点的，不要求有去路
    for n in new_nodes:
        nid = n.get("id")
        ins = [e for e in after.inn[nid] if e["relation"] in PP]
        outs = after.out[nid]
        if not ins and n.get("status") not in ("已达成", "已起步"):
            iss.err("没有来路", nid, "没有前提或促进线进来")
        if not outs and nid not in cand and nid not in terminals:
            iss.err("没有去路", nid, "没有出线")
        if not any(nid in r for r in reach.values()):
            iss.err("到不了终局", nid, "沿前提和促进线到不了任何终局")
        if n.get("node_type") == "事件" and n.get("threshold"):
            thr = n["threshold"]
            if not any(e["from"] == thr for e in after.inn[nid]) and not any(e["to"] == thr for e in outs):
                iss.warn("事件与所属门槛没有线", nid, thr)
        if n.get("node_type") == "里程碑" and n.get("threshold"):
            thr = n["threshold"]
            linked = any(e["to"] == thr or (all_node.get(e["to"], {}).get("threshold") == thr) for e in outs) or \
                any(all_node.get(e["from"], {}).get("threshold") == thr for e in after.inn[nid])
            if not linked:
                iss.warn("台阶与阶梯没有线", nid, f"和门槛 {thr} 及其台阶都没有线")
        if n.get("_source") == "后期回推":
            if not any(all_node.get(e["to"], {}).get("node_type") == "门槛" and e["to"] not in newid for e in outs) and \
                    not any(all_node.get(e["from"], {}).get("node_type") == "门槛" and e["from"] not in newid for e in after.inn[nid]):
                iss.err("后期门槛没有连到已有门槛", nid, "")
            en = n.get("_ending")
            if en and en in reach and nid not in reach[en]:
                iss.err("后期门槛到不了所属终局", nid, en)
            elif en and en in reach and reach[en][nid] > 3:
                iss.err("后期门槛离所属终局超过 3 跳", nid, f"{en}：{reach[en][nid]} 跳")
    # 相似度
    pool_old = lib.pool_of(before.nodes)
    pool_new = lib.pool_of(new_nodes)
    for n in new_nodes:
        nb, cb = bigrams(n.get("name", "")), bigrams(n.get("criteria", ""))
        for pid, pn, pc in pool_old + pool_new:
            if pid == n.get("id") or (pid in newid and natural_key(pid) < natural_key(n.get("id", ""))):
                continue
            sn, sc = jac(nb, pn), jac(cb, pc)
            if is_dup(sn, sc):
                lvl = "警告"
                iss.add(lvl, "疑似重复", n.get("id"), f"与 {pid} {all_node[pid]['name']}（名字 {sn:.2f}，达成标准 {sc:.2f}）")
    return after


def find_cycle(edges):
    adj = defaultdict(list)
    for e in edges:
        adj[e["from"]].append(e["to"])
    for k in adj:
        adj[k].sort(key=natural_key)
    color = {}
    for s in sorted(adj, key=natural_key):
        if color.get(s):
            continue
        stack = [(s, iter(adj[s]))]
        path = [s]
        color[s] = 1
        while stack:
            u, it = stack[-1]
            v = next(it, None)
            if v is None:
                color[u] = 2
                stack.pop()
                path.pop()
                continue
            if color.get(v) == 1:
                return path[path.index(v):] + [v]
            if not color.get(v):
                color[v] = 1
                stack.append((v, iter(adj.get(v, []))))
                path.append(v)
    return None


def compare(before, after, label_after="补之后"):
    mb, ma = before.metrics(), after.metrics()
    rows = []
    rows.append(["节点数", mb["节点数"], ma["节点数"]])
    rows.append(["连线数", mb["连线数"], ma["连线数"]])
    rows.append(["门槛数", mb["门槛数"], ma["门槛数"]])
    for b in lib.BINS:
        rows.append([f"门槛：{b}", mb["各五年段门槛数"][b], ma["各五年段门槛数"][b]])
    rows.append(["到不了终局的节点（前提促进口径）", mb["到不了终局的节点"], ma["到不了终局的节点"]])
    rows.append(["门槛之间的前提线", mb["门槛之间的前提线"], ma["门槛之间的前提线"]])
    rows.append(["前提线", mb["前提线"], ma["前提线"]])
    erows = []
    for eid in mb["终局"]:
        a, b = mb["终局"][eid], ma["终局"][eid]
        erows.append([eid, a["名称"], a["3跳内2041后门槛"], b["3跳内2041后门槛"], a["2跳内上游"], b["2跳内上游"],
                      a["回溯节点"], b["回溯节点"]])
    return rows, erows


def run(prop=None, quiet=False, write=True):
    schema = Schema()
    nodes, edges, endings = lib.load_base(lib.PROP)  # 第一、二轮的暂存（第三轮见 check3.py）
    before = Graph(nodes, edges, endings)
    prop = prop if prop is not None else lib.load_proposals(lib.PROP)
    iss = Issues()
    after = check_records(before, prop["nodes"], prop["edges"], prop["edge_changes"], schema, iss)
    # 成与不成的节点对：两端存在
    for p in prop["exclusive_pairs"]:
        for k in ("a", "b"):
            if p.get(k) not in after.node:
                iss.err("节点对的端点不存在", p.get("id", ""), str(p.get(k)))
    rows, erows = compare(before, after)
    # 只算建议“进”的
    keep = {n["id"] for n in prop["nodes"] if str(n.get("_advice", "")).startswith("进")}
    kn = [n for n in prop["nodes"] if n["id"] in keep]
    ke = [e for e in prop["edges"] if str(e.get("_advice", "进")).startswith("进")
          and (e["from"] in keep or e["from"] in before.node) and (e["to"] in keep or e["to"] in before.node)]
    kc = [c for c in prop["edge_changes"] if str(c.get("_advice", "进")).startswith("进")]
    after_keep = Graph(nodes + kn, lib.apply_changes(edges, kc) + ke, endings)
    rows_k, erows_k = compare(before, after_keep)
    for r, rk in zip(rows, rows_k):
        r.append(rk[2])
    for r, rk in zip(erows, erows_k):
        r.extend([rk[3], rk[5]])
    # 建议进的门槛里，终局不达标的
    short = [r[0] for r in erows if r[0] in TARGET_ENDINGS and r[3] < 3]
    short_k = [r[0] for r in erows if r[0] in TARGET_ENDINGS and r[8] < 3]
    # 候选终点节点被采纳后（只算这几个终局，供负责人决定时参考）
    cand = [n for n in prop["nodes"] if n.get("_terminal_candidate")]
    adopt = {}
    if cand:
        endings_h = []
        for en in endings:
            extra = sorted([n["id"] for n in cand if n.get("_ending") == en["id"]], key=natural_key)
            endings_h.append(dict(en, nodes=list(en.get("nodes", [])) + extra) if extra else en)
        mh = Graph(after.nodes, after.edges, endings_h).metrics()["终局"]
        for eid in sorted({n.get("_ending") for n in cand}, key=natural_key):
            ids = [n["id"] for n in cand if n.get("_ending") == eid]
            adopt[eid] = {"候选终点节点": ids, "3跳内2041后门槛": mh[eid]["3跳内2041后门槛"], "2跳内上游": mh[eid]["2跳内上游"]}
    summary = {
        "新节点": len(prop["nodes"]),
        "新节点x来源": dict(sorted(Counter(n.get("_source", "") for n in prop["nodes"]).items())),
        "新节点x类型": dict(sorted(Counter(n.get("node_type", "") for n in prop["nodes"]).items())),
        "新节点x建议": dict(sorted(Counter(str(n.get("_advice", ""))[:2].rstrip("：:，, ") for n in prop["nodes"]).items())),
        "新线": len(prop["edges"]),
        "新线x来源": dict(sorted(Counter(e.get("_source", "") for e in prop["edges"]).items())),
        "对已有线的改法": len(prop["edge_changes"]),
        "成与不成的节点对": len(prop["exclusive_pairs"]),
        "错误": iss.count("错误"),
        "警告": iss.count("警告"),
        "提示": iss.count("提示"),
        "问题x规则": dict(sorted(Counter(f"{r[0]}：{r[1]}" for r in iss.rows).items())),
        "15个终局里3跳内2041后门槛仍不足3个（全部暂存）": short,
        "15个终局里3跳内2041后门槛仍不足3个（只算建议进的）": short_k,
        "候选终点节点全部被采纳后（全部暂存）": adopt,
    }
    result = {"摘要": summary, "对比": rows, "终局对比": erows,
              "问题": [list(r) for r in sorted(iss.rows, key=lambda r: (["错误", "警告", "提示"].index(r[0]), r[1], natural_key(str(r[2]))))]}
    if write:
        os.makedirs(OUT_DIR, exist_ok=True)
        with open(os.path.join(OUT_DIR, "校验结果.json"), "w", encoding="utf-8") as f:
            json.dump(result, f, ensure_ascii=False, indent=1)
            f.write("\n")
        with open(os.path.join(OUT_DIR, "校验结果.md"), "w", encoding="utf-8") as f:
            f.write(render_md(result))
    if not quiet:
        print(render_md(result, limit=40))
    else:
        print(json.dumps(summary, ensure_ascii=False, indent=1))
    return result, iss


def run_graph(quiet=False, write=True):
    """进图之后：直接对 data/graph/ 检查新增的记录（按 id_map.json 认），并与补之前对比。

    补之前的图 = 现在的图去掉新增的节点和线，再把落盘时改过的已有线、终局恢复原样（id_map.json 的 originals）。
    """
    idp = os.path.join(lib.PROP, "id_map.json")
    if not os.path.exists(idp):
        print("没有 id_map.json：还没有落盘")
        return None, Issues()
    idm = lib.load_json(idp)
    schema = Schema()
    nodes, edges, endings = lib.load_base(lib.PROP3)  # 第二轮落盘后的图（去掉之后各轮的记录）
    new_n = set(idm["nodes"].values())
    new_e = set(idm["edges"].values()) | set(idm["exclusive"].values())
    conv = set(idm.get("exclusive_converted", {}).values())
    orig_e = {e["id"]: e for e in idm["originals"]["edges"]}
    orig_end = {e["id"]: e for e in idm["originals"]["endings"]}
    # 检查用的底图：现在的图去掉新增记录（改过的已有线按现在的样子）
    base = Graph([n for n in nodes if n["id"] not in new_n], [e for e in edges if e["id"] not in new_e], endings)
    src = {"主题补充": "主题补充", "后期回推": "后期回推", "回推": "终点近链"}
    nn = []
    for n in nodes:
        if n["id"] in new_n:
            n2 = dict(n, _source=src.get(n.get("origin", ""), ""))
            if n.get("origin") == "后期回推" and n.get("home_ending"):
                n2["_ending"] = n["home_ending"]
            nn.append(n2)
    ne = [e for e in edges if e["id"] in new_e]
    iss = Issues()
    after = check_records(base, nn, ne, [], schema, iss, draft_mode=True)
    for n in nn:  # 进图后 origin 应已填
        if n.get("origin") not in ("主题补充", "后期回推", "回推"):
            iss.err("来源做法", n["id"], str(n.get("origin")))
    for r in iss.rows[:]:
        if r[1] == "来源做法应空着":
            iss.rows.remove(r)
    # 改成互斥的已有线也查一下两端顺序和重复
    for e in edges:
        if e["id"] in conv:
            if natural_key(e["from"]) > natural_key(e["to"]):
                iss.err("互斥线两端顺序", e["id"], "from 应取编号小的一端")
    # 编号重复（全图）
    for kind, rows in (("节点", nodes), ("连线", edges)):
        c = Counter(r["id"] for r in rows)
        for k, v in c.items():
            if v > 1:
                iss.err("编号重复", k, f"{kind}编号出现 {v} 次")
    before = Graph([n for n in nodes if n["id"] not in new_n],
                   [orig_e.get(e["id"], e) for e in edges if e["id"] not in new_e] +
                   [e for eid, e in orig_e.items() if eid not in {x["id"] for x in edges}],
                   [orig_end.get(e["id"], e) for e in endings])
    rows, erows = compare(before, Graph(nodes, edges, endings))
    summary = {
        "进图的新节点": len(new_n), "进图的新线": len(idm["edges"]), "新互斥线": len(idm["exclusive"]),
        "改为互斥的已有线": len(conv), "改过的已有线（含删除）": len(orig_e),
        "错误": iss.count("错误"), "警告": iss.count("警告"), "提示": iss.count("提示"),
        "问题x规则": dict(sorted(Counter(f"{r[0]}：{r[1]}" for r in iss.rows).items())),
        "15个终局里3跳内2041后门槛不足3个": [r[0] for r in erows if r[0] in TARGET_ENDINGS and r[3] < 3],
    }
    result = {"摘要": summary, "对比": [r + [""] for r in rows], "终局对比": [r + ["", ""] for r in erows],
              "问题": [list(r) for r in sorted(iss.rows, key=lambda r: (["错误", "警告", "提示"].index(r[0]), r[1], natural_key(str(r[2]))))]}
    if write:
        os.makedirs(OUT_DIR, exist_ok=True)
        with open(os.path.join(OUT_DIR, "进图校验.json"), "w", encoding="utf-8") as f:
            json.dump(result, f, ensure_ascii=False, indent=1)
            f.write("\n")
        with open(os.path.join(OUT_DIR, "进图校验.md"), "w", encoding="utf-8") as f:
            f.write(render_md(result).replace("校验结果", "进图校验"))
    print(json.dumps(summary, ensure_ascii=False, indent=1) if quiet else render_md(result, limit=60))
    return result, iss


TARGET_ENDINGS = ["A3", "A4", "C1", "C3", "C7", "E1", "E3", "F3", "F4", "F5", "G1", "G3", "H1", "H2", "H3"]
NEAR_ENDINGS = ["G1", "G3", "G5", "G6", "A4"]


def render_md(result, limit=None):
    s = result["摘要"]
    L = ["# 数据补全 · 校验结果", "", "由 `python3 scripts/fill/check.py` 生成。", "", "## 摘要", ""]
    for k, v in s.items():
        L.append(f"- {k}：{json.dumps(v, ensure_ascii=False) if isinstance(v, (dict, list)) else v}")
    L += ["", "## 补之前和补之后", "", "| 项 | 补之前 | 补之后（全部暂存） | 补之后（只算建议进的） |", "|---|---|---|---|"]
    for r in result["对比"]:
        L.append("| " + " | ".join(str(x) for x in r) + " |")
    L += ["", "## 各终局", "", "| 终局 | 名称 | 3跳内2041后门槛：前 | 后 | 2跳内上游：前 | 后 | 回溯：前 | 后 | 3跳门槛（只算进） | 2跳上游（只算进） |",
          "|---|---|---|---|---|---|---|---|---|---|"]
    for r in result["终局对比"]:
        L.append("| " + " | ".join(str(x) for x in r) + " |")
    L += ["", "## 问题", ""]
    rows = result["问题"]
    for r in rows[:limit] if limit else rows:
        L.append(f"- 【{r[0]}】{r[1]} · {r[2]}：{r[3]}")
    if limit and len(rows) > limit:
        L.append(f"- ……共 {len(rows)} 条，完整清单见 reports/数据补全/校验结果.md")
    L.append("")
    return "\n".join(L)


if __name__ == "__main__":
    if "--graph" in sys.argv:  # 进图之后：直接对 data/graph/ 检查
        _, iss = run_graph(quiet="--quiet" in sys.argv)
        sys.exit(1 if iss.count("错误") else 0)
    if "--prop" in sys.argv:  # 校验别处的暂存（不写报告）
        d = sys.argv[sys.argv.index("--prop") + 1]
        _, iss = run(prop=lib.load_proposals(d), quiet="--quiet" in sys.argv, write=False)
        for r in iss.rows:
            if r[0] == "错误":
                print(f"【错误】{r[1]} · {r[2]}：{r[3]}")
        sys.exit(1 if iss.count("错误") else 0)
    _, iss = run(quiet="--quiet" in sys.argv)
    sys.exit(1 if iss.count("错误") else 0)
