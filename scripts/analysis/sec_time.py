"""一、时间：每年、每五年的节点数，按各种维度拆；年份区间；逢 0 逢 5；连线的年份跨度和倒挂。"""
from collections import Counter, defaultdict

from common import RELATIONS, TYPES, YEAR_MAX, YEAR_MIN, median, pct, quantile


def bin5(y):
    if y <= 2030:
        return "2026–2030"
    lo = ((y - 2031) // 5) * 5 + 2031
    return f"{lo}–{lo + 4}"


BINS = ["2026–2030", "2031–2035", "2036–2040", "2041–2045", "2046–2050", "2051–2055"]


def run(d, out):
    years = list(range(YEAR_MIN, YEAR_MAX + 1))
    nodes = d.nodes

    # 每年 × 类型 / 现状 / 类别
    cats = d.vocab["category"]["values"]
    statuses = d.vocab["status"]["values"]
    rows = []
    for y in years:
        ns = [n for n in nodes if n["year"] == y]
        t = Counter(n["node_type"] for n in ns)
        s = Counter(n["status"] for n in ns)
        c = Counter(n["category"] for n in ns)
        new = [n for n in ns if n.get("origin") != "原有"]
        rows.append([y, len(ns)] + [t[x] for x in TYPES] + [s[x] for x in statuses] + [c[x] for x in cats]
                    + [len(ns) - len(new), len(new), "是" if y % 5 == 0 else ""])
    out.table("时间_每年x类型", ["年份", "节点数"] + TYPES + statuses + cats + ["原有节点", "新增节点", "逢0逢5"], rows,
              "按粗略年份；新增节点 = 来源做法不是“原有”")

    # 每五年 × 类型
    rows = []
    for b in BINS:
        ns = [n for n in nodes if bin5(n["year"]) == b]
        t = Counter(n["node_type"] for n in ns)
        rows.append([b, len(ns)] + [t[x] for x in TYPES] + [round(len(ns) / 5, 1)])
    out.table("时间_每五年x类型", ["五年段", "节点数"] + TYPES + ["年均"], rows)
    for r in rows:
        out.num(f"时间.五年.{r[0]}.全部", r[1])
        for i, t in enumerate(TYPES):
            out.num(f"时间.五年.{r[0]}.{t}", r[2 + i])

    # 每五年 × 维度（组、主线、来源做法、类别）
    def cross(name, keyf, keys_title=None, note=""):
        c = defaultdict(Counter)
        for n in nodes:
            c[keyf(n)][bin5(n["year"])] += 1
        keys = sorted(c, key=lambda k: (-sum(c[k].values()), str(k)))
        rows = []
        for k in keys:
            vals = [c[k][b] for b in BINS]
            first, last = vals[0] + vals[1], vals[4] + vals[5]
            rows.append([keys_title(k) if keys_title else k, sum(vals)] + vals + [round(last / first, 2) if first else ""])
        out.table(name, ["分组", "合计"] + BINS + ["后十年÷前十年"], rows, note)
        return rows

    cross("时间_每五年x组", lambda n: n["group"])
    cross("时间_每五年x产业主线", lambda n: d.sector_of(n["direction"]), d.sector_title, "按主方向所属的产业主线或议题大类")
    cross("时间_每五年x来源做法", lambda n: n.get("origin", "（空）"))
    cross("时间_每五年x类别", lambda n: n["category"])
    cross("时间_每五年x现状", lambda n: n["status"])

    # 年份 × 来源做法（看逢 0 逢 5）
    origins = d.vocab["origin"]["values"]
    rows = []
    for y in years:
        c = Counter(n.get("origin", "（空）") for n in nodes if n["year"] == y)
        rows.append([y] + [c[o] for o in origins])
    out.table("时间_每年x来源做法", ["年份"] + origins, rows)

    # 逢 0 逢 5
    round_nodes = [n for n in nodes if n["year"] % 5 == 0]
    old = [n for n in nodes if n.get("origin") == "原有"]
    old_round = [n for n in old if n["year"] % 5 == 0]
    new = [n for n in nodes if n.get("origin") != "原有"]
    new_round = [n for n in new if n["year"] % 5 == 0]
    out.num("时间.逢05.节点数", len(round_nodes))
    out.num("时间.逢05.其中原有", sum(1 for n in round_nodes if n.get("origin") == "原有"))
    out.num("时间.原有节点数", len(old))
    out.num("时间.原有节点逢05", len(old_round))
    out.num("时间.原有节点逢05占比", pct(len(old_round), len(old)))
    out.num("时间.新增节点数", len(new))
    out.num("时间.新增节点逢05", len(new_round))
    out.num("时间.新增节点逢05占比", pct(len(new_round), len(new)))
    # 平滑后的年份序列：把逢 0 逢 5 年份与前后一年合并看三年均值
    rows = []
    for y in years:
        win = [yy for yy in (y - 1, y, y + 1) if YEAR_MIN <= yy <= YEAR_MAX]
        cnt = sum(1 for n in nodes if n["year"] in win)
        rows.append([y, sum(1 for n in nodes if n["year"] == y), round(cnt / len(win), 1)])
    out.table("时间_三年滑动平均", ["年份", "节点数", "三年滑动平均"], rows, "抹掉逢 0 逢 5 的锯齿后看趋势")
    # 原有节点的年份分布（团队“年份不凑整”规矩只约束新增节点）
    c = Counter(n["year"] for n in old)
    out.table("时间_原有节点每年", ["年份", "原有节点数", "其中门槛"],
              [[y, c[y], sum(1 for n in old if n["year"] == y and n["node_type"] == "门槛")] for y in years])

    # 年份区间
    rows = []
    width_all = []
    for t in TYPES:
        ns = [n for n in nodes if n["node_type"] == t]
        has = [n for n in ns if isinstance(n.get("year_min"), int) and isinstance(n.get("year_max"), int)]
        w = [n["year_max"] - n["year_min"] for n in has]
        width_all += w
        outside = sum(1 for n in has if not (n["year_min"] <= n["year"] <= n["year_max"]))
        rows.append([t, len(ns), len(has), pct(len(has), len(ns)), median(w), quantile(w, 0.9), max(w) if w else "",
                     sum(1 for x in w if x == 0), outside])
    out.table("时间_年份区间", ["类型", "节点数", "填了上下限", "填写率%", "宽度中位", "宽度P90", "最宽", "宽度为0", "粗略年份不在区间内"], rows,
              "宽度 = 年份上限 − 年份下限")
    has_all = [n for n in nodes if isinstance(n.get("year_min"), int) and isinstance(n.get("year_max"), int)]
    out.num("时间.年份区间.填写数", len(has_all))
    out.num("时间.年份区间.宽度中位", median(width_all))
    # 宽度随年份变化
    rows = []
    for b in BINS:
        w = [n["year_max"] - n["year_min"] for n in has_all if bin5(n["year"]) == b]
        rows.append([b, len(w), median(w), round(sum(w) / len(w), 2) if w else ""])
    out.table("时间_年份区间宽度x五年段", ["五年段", "填了区间的节点", "宽度中位", "宽度平均"], rows,
              "后期节点的不确定性是否表现在区间更宽上")
    for r in rows:
        out.num(f"时间.区间宽度中位.{r[0]}", r[2])
        out.num(f"时间.区间宽度平均.{r[0]}", r[3])

    # 连线年份跨度和倒挂
    rows = []
    spans_all = []
    for rel in RELATIONS + ["全部"]:
        es = [e for e in d.edges if rel == "全部" or e["relation"] == rel]
        spans = []
        inv = 0
        for e in es:
            a, b = d.node.get(e["from"]), d.node.get(e["to"])
            if not a or not b:
                continue
            s = b["year"] - a["year"]
            spans.append(s)
            if s < 0:
                inv += 1
        if rel == "全部":
            spans_all = spans
        rows.append([rel, len(es), median(spans), round(sum(spans) / len(spans), 2), inv, pct(inv, len(es)),
                     sum(1 for s in spans if s >= 5), sum(1 for s in spans if s >= 10), sum(1 for s in spans if s == 0)])
    out.table("时间_连线跨度x关系", ["关系", "连线数", "跨度中位", "跨度平均", "倒挂（终点早于起点）", "倒挂%", "跨度≥5年", "跨度≥10年", "同年"], rows)
    out.num("时间.连线倒挂", rows[-1][4])
    out.num("时间.连线跨度≥5", rows[-1][6])
    out.num("时间.连线跨度≥10", rows[-1][7])
    out.num("时间.抑制线倒挂", rows[2][4])
    # 倒挂按用途
    c = Counter()
    for e in d.edges:
        a, b = d.node[e["from"]], d.node[e["to"]]
        if b["year"] < a["year"]:
            c[(e["relation"], e.get("purpose", "（空）"))] += 1
    out.table("时间_倒挂x关系x用途", ["关系", "用途", "条数"], [[k[0], k[1], v] for k, v in sorted(c.items(), key=lambda kv: -kv[1])])

    # 历史年表每年事件数（对照）
    c = Counter(f["date"][:4] for f in d.facts)
    out.table("时间_历史年表每年", ["年份", "事件数"], sorted(c.items()))
    hist4 = sum(c[str(y)] for y in range(2023, 2027)) / 4
    out.num("时间.历史年表最近四年年均", hist4)
