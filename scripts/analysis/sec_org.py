"""二、节点类型和关系的实际组织方式：类型 × 来源做法、阶梯的两套表示、事件挂门槛、关系和用途的实际用法。"""
from collections import Counter, defaultdict

from common import RELATIONS, TYPES, median, natural_key, pct


def run(d, out):
    nodes = d.nodes
    origins = d.vocab["origin"]["values"]
    cats = d.vocab["category"]["values"]

    # 类型 × 来源做法 / 类别 / 现状 / 所属门槛 / 阶梯序号
    rows = []
    for o in origins:
        c = Counter(n["node_type"] for n in nodes if n.get("origin") == o)
        rows.append([o] + [c[t] for t in TYPES] + [sum(c.values())])
    out.table("组织_类型x来源做法", ["来源做法"] + TYPES + ["合计"], rows)
    rows = []
    for cat in cats:
        c = Counter(n["node_type"] for n in nodes if n["category"] == cat)
        rows.append([cat] + [c[t] for t in TYPES])
    out.table("组织_类型x类别", ["类别"] + TYPES, rows)
    out.table("组织_类型x事件类型", ["事件类型", "事件数"],
              Counter(n.get("event_type", "（空）") for n in nodes if n["node_type"] == "事件").most_common())
    out.num("组织.非事件填了事件类型", sum(1 for n in nodes if n["node_type"] != "事件" and n.get("event_type")))

    def thr_kind(n):
        t = n.get("threshold")
        if not t:
            return "无"
        if t in d.node:
            return "门槛节点" if d.node[t]["node_type"] == "门槛" else "非门槛节点"
        if t in d.directions or t in d.legacy:
            return "方向编号"
        return "认不出"

    c = Counter((n["node_type"], thr_kind(n), "有序号" if isinstance(n.get("step"), int) else "无序号") for n in nodes)
    out.table("组织_类型x所属门槛x阶梯序号", ["类型", "所属门槛指向", "阶梯序号", "节点数"],
              [[k[0], k[1], k[2], v] for k, v in sorted(c.items(), key=lambda kv: (TYPES.index(kv[0][0]), -kv[1]))])
    for k, v in c.items():
        out.num(f"组织.挂接.{k[0]}.{k[1]}.{k[2]}", v)
    out.num("组织.有所属门槛无序号", sum(1 for n in nodes if n.get("threshold") and not isinstance(n.get("step"), int)))

    # 阶梯
    ladders = defaultdict(list)
    for n in nodes:
        if n.get("threshold") and isinstance(n.get("step"), int):
            ladders[n["threshold"]].append(n)
    pairs = {(e["from"], e["to"]): e for e in d.edges}
    lrows = []
    stat = Counter()
    for k in sorted(ladders, key=natural_key):
        ns = sorted(ladders[k], key=lambda n: (n["step"], natural_key(n["id"])))
        steps = [n["step"] for n in ns]
        contiguous = bool(steps) and steps[0] in (0, 1) and steps == list(range(steps[0], steps[0] + len(steps)))
        linked = 0
        missing = []
        for a, b in zip(ns, ns[1:]):
            if (a["id"], b["id"]) in pairs:
                linked += 1
            else:
                missing.append(f"{a['id']}→{b['id']}")
        kind = "门槛节点" if k in d.node else "方向编号"
        top = ""
        if k in d.node:
            top = "有" if (ns[-1]["id"], k) in pairs else "无"
        # 阶梯线的关系
        rels = Counter()
        for a, b in zip(ns, ns[1:]):
            e = pairs.get((a["id"], b["id"]))
            if e:
                rels[e["relation"]] += 1
        if k in d.node:
            e = pairs.get((ns[-1]["id"], k))
            if e:
                rels[e["relation"]] += 1
        years_ok = all(a["year"] <= b["year"] for a, b in zip(ns, ns[1:]))
        types = Counter(n["node_type"] for n in ns)
        stat[kind] += 1
        lrows.append([k, d.name(k) if k in d.node else d.direction_title(k), kind, len(ns), "是" if contiguous else "否",
                      len(ns) - 1, linked, "、".join(missing[:6]), top, rels["前提"], rels["促进"], rels["抑制"],
                      "是" if years_ok else "否", types["里程碑"], types["事件"],
                      d.node[k]["year"] if k in d.node else "", ns[0]["year"], ns[-1]["year"]])
    out.table("组织_阶梯", ["所属门槛或方向", "名字", "挂在", "台阶数", "序号连续", "相邻台阶对", "相邻台阶有连线", "缺连线的相邻对（前6）",
                         "末级台阶→门槛有线", "阶梯线里前提", "阶梯线里促进", "阶梯线里抑制", "年份不倒挂", "台阶里里程碑", "台阶里事件",
                         "门槛年份", "首级年份", "末级年份"], lrows)
    out.num("组织.阶梯数", len(ladders))
    out.num("组织.阶梯x挂在", dict(stat))
    out.num("组织.阶梯台阶数中位", median([r[3] for r in lrows]))
    out.num("组织.阶梯台阶数最大", max(r[3] for r in lrows))
    out.num("组织.阶梯台阶数分布", dict(sorted(Counter(r[3] for r in lrows).items())))
    out.num("组织.相邻台阶对", sum(r[5] for r in lrows))
    out.num("组织.相邻台阶有连线", sum(r[6] for r in lrows))
    for kind in ("门槛节点", "方向编号"):
        rs = [r for r in lrows if r[2] == kind]
        out.num(f"组织.{kind}阶梯.相邻台阶对", sum(r[5] for r in rs))
        out.num(f"组织.{kind}阶梯.相邻台阶有连线", sum(r[6] for r in rs))
    out.num("组织.末级台阶到门槛有线", sum(1 for r in lrows if r[8] == "有"))
    out.num("组织.末级台阶到门槛无线", sum(1 for r in lrows if r[8] == "无"))
    out.num("组织.阶梯线关系", {"前提": sum(r[9] for r in lrows), "促进": sum(r[10] for r in lrows), "抑制": sum(r[11] for r in lrows)})
    nend = getattr(d, "_n_end_pp", {})
    dir_l = [k for k in ladders if k not in d.node]
    tops = [max(ladders[k], key=lambda n: (n["step"], natural_key(n["id"]))) for k in dir_l]
    out.num("组织.方向阶梯末级台阶到不了终局", sum(1 for n in tops if nend.get(n["id"], 0) == 0))
    out.num("组织.方向阶梯台阶到不了终局", sum(1 for k in dir_l for n in ladders[k] if nend.get(n["id"], 0) == 0))
    out.num("组织.方向阶梯台阶总数", sum(len(ladders[k]) for k in dir_l))
    out.num("组织.方向阶梯末级台阶出线全是抑制或无", sum(1 for n in tops if all(e["relation"] == "抑制" for e in d.out_edges[n["id"]])))
    out.num("组织.序号不连续的阶梯", sum(1 for r in lrows if r[4] == "否"))
    out.num("组织.阶梯内年份倒挂", sum(1 for r in lrows if r[12] == "否"))

    # 缺连线的相邻台阶：是不是隔级连了？
    skip = 0
    nolink = 0
    for k, ns in ladders.items():
        ns = sorted(ns, key=lambda n: (n["step"], natural_key(n["id"])))
        idx = {n["id"]: i for i, n in enumerate(ns)}
        for a, b in zip(ns, ns[1:]):
            if (a["id"], b["id"]) in pairs:
                continue
            # a 有没有连到同阶梯更高的台阶，或 b 有没有来自同阶梯更低台阶的线
            if any(e["to"] in idx and idx[e["to"]] > idx[a["id"]] for e in d.out_edges[a["id"]]) or \
               any(e["from"] in idx and idx[e["from"]] < idx[b["id"]] for e in d.in_edges[b["id"]]):
                skip += 1
            else:
                nolink += 1
    out.num("组织.缺连线相邻对.有隔级或分叉连线", skip)
    out.num("组织.缺连线相邻对.同阶梯内没有替代连线", nolink)

    # 门槛的阶梯情况
    thr = [n for n in nodes if n["node_type"] == "门槛"]
    events_on = Counter(n["threshold"] for n in nodes if n["node_type"] == "事件" and n.get("threshold"))
    trows = []
    for n in thr:
        L = ladders.get(n["id"], [])
        trows.append([n["id"], n["name"], n["year"], n.get("origin", ""), n["category"], n["status"], n["group"], n["direction"],
                      "是" if n["id"] in d.terminal_of else "", len(L), events_on.get(n["id"], 0),
                      len(d.in_edges[n["id"]]), len(d.out_edges[n["id"]])])
    out.table("组织_门槛的阶梯情况", ["编号", "名字", "年份", "来源做法", "类别", "现状", "组", "主方向", "终点节点", "台阶数", "挂的事件数", "入线", "出线"], trows)
    noladder = [r for r in trows if r[9] == 0]
    out.num("组织.门槛数", len(thr))
    out.num("组织.没有阶梯的门槛", len(noladder))
    out.num("组织.没有阶梯的门槛x现状", dict(Counter(r[5] for r in noladder)))
    out.num("组织.没有阶梯的门槛x来源做法", dict(Counter(r[3] for r in noladder)))
    out.num("组织.没有阶梯的门槛x终点", sum(1 for r in noladder if r[8]))
    out.num("组织.没有阶梯的门槛x2030前", sum(1 for r in noladder if r[2] <= 2030))
    from sec_time import BINS, bin5
    out.num("组织.门槛x五年段.全部", {b: sum(1 for r in trows if bin5(r[2]) == b) for b in BINS})
    out.num("组织.门槛x五年段.有阶梯", {b: sum(1 for r in trows if bin5(r[2]) == b and r[9] > 0) for b in BINS})
    out.num("组织.门槛x五年段.原有或回推", {b: sum(1 for r in trows if bin5(r[2]) == b and r[3] in ("原有", "回推")) for b in BINS})
    out.num("组织.没有阶梯也没挂事件的门槛", sum(1 for r in noladder if r[10] == 0))
    out.num("组织.没有阶梯且尚无迹象且2031后", sum(1 for r in noladder if r[5] == "尚无迹象" and r[2] >= 2031))

    # 事件与所属门槛之间的连线
    c = Counter()
    for n in nodes:
        if n["node_type"] != "事件" or not n.get("threshold"):
            continue
        t = n["threshold"]
        if t not in d.node:
            c[(n.get("origin", ""), "挂在方向编号")] += 1
            continue
        rel = [e["relation"] + "：门槛→事件" for e in d.in_edges[n["id"]] if e["from"] == t] + \
              [e["relation"] + "：事件→门槛" for e in d.out_edges[n["id"]] if e["to"] == t]
        c[(n.get("origin", ""), "、".join(sorted(rel)) or "两者之间没有连线")] += 1
    out.table("组织_事件与所属门槛的连线", ["来源做法", "事件与所属门槛之间的连线", "事件数"],
              [[k[0], k[1], v] for k, v in sorted(c.items(), key=lambda kv: (kv[0][0], -kv[1]))])
    out.num("组织.事件与门槛无连线", sum(v for k, v in c.items() if k[1] == "两者之间没有连线"))

    # 连线：端点类型 × 关系
    c = Counter((d.node[e["from"]]["node_type"], d.node[e["to"]]["node_type"], e["relation"]) for e in d.edges)
    out.table("组织_连线端点类型x关系", ["起点类型", "终点类型", "关系", "条数", "占全部%"],
              [[k[0], k[1], k[2], v, pct(v, len(d.edges))] for k, v in c.most_common()])
    for k, v in c.most_common(6):
        out.num(f"组织.端点.{k[0]}→{k[1]}.{k[2]}", v)
    out.num("组织.关系分布", dict(Counter(e["relation"] for e in d.edges)))
    # 用途 × 关系 × 端点
    c = Counter((e.get("purpose", "（空）"), e["relation"]) for e in d.edges)
    out.table("组织_用途x关系", ["用途", "关系", "条数"], [[k[0], k[1], v] for k, v in sorted(c.items(), key=lambda kv: -kv[1])])
    c = Counter((e.get("purpose", "（空）"), d.node[e["from"]]["node_type"], d.node[e["to"]]["node_type"]) for e in d.edges)
    out.table("组织_用途x端点类型", ["用途", "起点类型", "终点类型", "条数"],
              [[k[0], k[1], k[2], v] for k, v in sorted(c.items(), key=lambda kv: (kv[0][0], -kv[1]))])
    # 用途 × 两端是否同一阶梯 / 是否连到终点节点 / 起点来源做法
    def same_ladder(e):
        a, b = d.node[e["from"]], d.node[e["to"]]
        ta, tb = a.get("threshold"), b.get("threshold")
        if ta and ta == tb:
            return "同一阶梯或同一门槛下"
        if ta == b["id"] or tb == a["id"]:
            return "台阶或事件与它的门槛"
        return "不同阶梯"
    c = Counter((e.get("purpose", "（空）"), same_ladder(e)) for e in d.edges)
    out.table("组织_用途x是否同阶梯", ["用途", "两端关系", "条数"], [[k[0], k[1], v] for k, v in sorted(c.items(), key=lambda kv: (kv[0][0], -kv[1]))])
    c = Counter((e.get("purpose", "（空）"), "连到终点节点" if e["to"] in d.terminal_of else "") for e in d.edges)
    out.num("组织.用途x连到终点节点", {f"{k[0]}{('·' + k[1]) if k[1] else ''}": v for k, v in sorted(c.items())})
    c = Counter((e.get("purpose", "（空）"), d.node[e["from"]].get("origin", ""), d.node[e["to"]].get("origin", "")) for e in d.edges)
    out.table("组织_用途x两端来源做法", ["用途", "起点来源做法", "终点来源做法", "条数"],
              [[k[0], k[1], k[2], v] for k, v in sorted(c.items(), key=lambda kv: (kv[0][0], -kv[1]))])
    out.num("组织.用途为空的线全是旧线", all(int(e["id"][1:]) < 10001 for e in d.edges if not e.get("purpose")))
    out.num("组织.旧线数", sum(1 for e in d.edges if int(e["id"][1:]) < 10001))
    out.num("组织.用途为空", sum(1 for e in d.edges if not e.get("purpose")))

    # 前提线构成
    pre = [e for e in d.edges if e["relation"] == "前提"]
    c = Counter(same_ladder(e) for e in pre)
    out.num("组织.前提线x是否同阶梯", dict(c))
    out.num("组织.前提线x用途", dict(Counter(e.get("purpose", "（空）") for e in pre)))
    nonladder_pre = [e for e in pre if e.get("purpose") != "阶梯"]
    out.num("组织.非阶梯前提线", len(nonladder_pre))
    out.table("组织_非阶梯的前提线", ["连线", "起点", "起点名字", "终点", "终点名字", "用途", "理由"],
              [[e["id"], e["from"], d.name(e["from"]), e["to"], d.name(e["to"]), e.get("purpose", ""), e.get("reason", "")] for e in nonladder_pre])
    # 门槛之间的前提线
    out.num("组织.门槛到门槛的前提线", sum(1 for e in pre if d.node[e["from"]]["node_type"] == "门槛" and d.node[e["to"]]["node_type"] == "门槛"))
    # 门槛的前提来路
    thr_ids = {n["id"] for n in thr}
    out.num("组织.有前提来路的门槛", len({e["to"] for e in pre if e["to"] in thr_ids}))

    # 抑制线两端
    inh = [e for e in d.edges if e["relation"] == "抑制"]
    c = Counter((d.node[e["from"]]["node_type"], d.node[e["to"]]["node_type"]) for e in inh)
    out.num("组织.抑制线端点", {f"{k[0]}→{k[1]}": v for k, v in c.most_common()})
    c = Counter((d.node[e["from"]].get("origin", ""), d.node[e["from"]]["category"]) for e in inh)
    out.table("组织_抑制线起点来源做法x类别", ["起点来源做法", "起点类别", "条数"], [[k[0], k[1], v] for k, v in c.most_common()])
    # 只发抑制线的节点
    only_inh = [n for n in nodes if d.out_edges[n["id"]] and all(e["relation"] == "抑制" for e in d.out_edges[n["id"]])]
    out.num("组织.出线全是抑制的节点", len(only_inh))
    out.num("组织.出线全是抑制的节点x来源做法", dict(Counter(n.get("origin", "") for n in only_inh).most_common()))
    out.num("组织.出线全是抑制的节点x类型", dict(Counter(n["node_type"] for n in only_inh).most_common()))

    # 促进线：理由里的机制词，粗看促进是否被当成“有关系”
    import re
    mech = {
        "提供能力或条件": r"使|让|提供|降低.*门槛|具备|有了|打下|基础|条件|能力",
        "需求或压力": r"需求|压力|倒逼|迫使|催生|推动",
        "示范或扩散": r"示范|先例|效仿|跟进|扩散|带动|复制",
        "资源或资金": r"资金|投资|成本|收入|利润|预算|钱",
        "法规或制度": r"立法|法规|监管|法律|规则|制度|政策",
        "因果后果": r"导致|引发|造成|后果|结果|反弹",
        "信号或证据": r"信号|迹象|证据|表明|说明|标志",
    }
    pro = [e for e in d.edges if e["relation"] == "促进"]
    c = Counter()
    nmech = Counter()
    for e in pro:
        hits = [k for k, p in mech.items() if re.search(p, e.get("reason", ""))]
        nmech[len(hits)] += 1
        for k in hits:
            c[k] += 1
    out.table("组织_促进线理由的机制词", ["机制词类别", "命中条数", "占促进线%"], [[k, v, pct(v, len(pro))] for k, v in c.most_common()],
              "正则粗分，一条线可命中多类；只用于看促进线的含义有多杂")
    out.num("组织.促进线理由命中机制词类别数", dict(sorted(nmech.items())))
    out.num("组织.促进线理由长度中位", median([len(e.get("reason", "")) for e in pro]))
