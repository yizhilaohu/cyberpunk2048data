"""一、主题：产业主线、方向、社会议题、学科、技能、组、类别、思想视角、辖区、行业的分布和集中度，与历史年表对比。"""
import re
from collections import Counter, defaultdict

from common import counter_rows, gini, median, pct, top_share
from sec_time import BINS, bin5


def node_disciplines(d, n):
    return sorted({d.discipline_of_skill(k) for k in n.get("skills", [])})


def run(d, out):
    nodes = d.nodes
    N = len(nodes)

    # ---- 方向（主方向、副方向、合计）
    main = Counter(n["direction"] for n in nodes)
    sec = Counter(x for n in nodes for x in n.get("directions_secondary", []))
    anyd = Counter()
    for n in nodes:
        for x in {n["direction"], *n.get("directions_secondary", [])}:
            anyd[x] += 1
    # 历史年表：方向（direct 和 method_example 都算）
    fact_dir = Counter()
    fact_dir_direct = Counter()
    fact_skill = Counter()
    for f in d.facts:
        seen = set()
        for x in f["domains"]:
            if x["id"] in d.directions and x["id"] not in seen:
                fact_dir[x["id"]] += 1
                seen.add(x["id"])
                if x["level"] == "direct":
                    fact_dir_direct[x["id"]] += 1
            if x["id"] in d.skills and x["id"] not in seen:
                fact_skill[x["id"]] += 1
                seen.add(x["id"])
    F = len(d.facts)
    lv = Counter(x["level"] for f in d.facts for x in f["domains"] if x["id"] in d.skills)
    out.num("主题.年表技能标签级别", dict(lv.most_common()))
    late = Counter(n["direction"] for n in nodes if n["year"] >= 2041)
    rows = []
    for did in sorted(d.directions):
        dd = d.directions[did]
        ratio = ""
        if fact_dir[did]:
            ratio = round((anyd[did] / N) / (fact_dir[did] / F), 2)
        rows.append([did, dd["title"], d.sector_title(dd["sector"]), "社会议题" if dd["line"] == "society" else "产业",
                     main[did], sec[did], anyd[did], late[did], fact_dir[did], fact_dir_direct[did], ratio])
    out.table("主题_方向", ["方向", "名称", "主线或大类", "线", "主方向节点", "副方向节点", "主或副合计", "2041年后主方向节点",
                          "历史年表事件", "其中直接相关", "未来占比÷历史占比"], rows,
              "历史年表事件按 domains 里出现该方向计（直接相关和方法示例都算）；未来占比用“主或副合计”")
    vals = [main[did] for did in d.directions]
    out.num("主题.方向数", len(d.directions))
    out.num("主题.主方向节点数中位", median(vals))
    out.num("主题.主方向基尼", gini(vals))
    out.num("主题.主方向前10占比", top_share(vals, 10))
    out.num("主题.主方向少于10节点的方向数", sum(1 for v in vals if v < 10))
    out.num("主题.主方向少于5节点的方向数", sum(1 for v in vals if v < 5))
    out.num("主题.主方向为0的方向数", sum(1 for v in vals if v == 0))
    out.num("主题.主或副合计中位", median([anyd[x] for x in d.directions]))
    out.num("主题.主或副少于10的方向数", sum(1 for x in d.directions if anyd[x] < 10))
    top = main.most_common(5)
    out.num("主题.主方向最多", [[k, d.direction_title(k), v] for k, v in top])
    ind = [x for x in d.directions if d.directions[x]["line"] == "industry"]
    soc = [x for x in d.directions if d.directions[x]["line"] == "society"]
    out.num("主题.产业方向主方向节点中位", median([main[x] for x in ind]))
    out.num("主题.社会议题主方向节点中位", median([main[x] for x in soc]))
    out.num("主题.主方向为社会议题的节点", sum(main[x] for x in soc))
    out.num("主题.有副方向的节点", sum(1 for n in nodes if n.get("directions_secondary")))
    legacy_left = sum(1 for n in nodes if n["direction"] in d.legacy)
    out.num("主题.主方向仍为旧编号", legacy_left)

    # ---- 主线 / 大类
    sec_main = Counter(d.sector_of(n["direction"]) for n in nodes)
    sec_any = Counter()
    for n in nodes:
        for s in {d.sector_of(x) for x in [n["direction"], *n.get("directions_secondary", [])]}:
            sec_any[s] += 1
    fact_sec = Counter()
    for f in d.facts:
        for s in {d.directions[x["id"]]["sector"] for x in f["domains"] if x["id"] in d.directions}:
            fact_sec[s] += 1
    rows = []
    for sid in [s["id"] for s in d.tax["sectors"]]:
        ndirs = sum(1 for x in d.directions.values() if x["sector"] == sid)
        ratio = round((sec_any[sid] / N) / (fact_sec[sid] / F), 2) if fact_sec[sid] else ""
        rows.append([sid, d.sector_title(sid), ndirs, sec_main[sid], pct(sec_main[sid], N), sec_any[sid], fact_sec[sid],
                     pct(fact_sec[sid], F), ratio])
    out.table("主题_产业主线", ["编号", "名称", "方向数", "主方向节点", "占全部节点%", "主或副合计", "历史年表事件", "占年表%", "未来占比÷历史占比"], rows)

    # ---- 技能、学科
    sk = Counter(k for n in nodes for k in n.get("skills", []))
    disc = Counter()
    for n in nodes:
        for x in node_disciplines(d, n):
            disc[x] += 1
    fact_disc = Counter()
    for f in d.facts:
        for x in {d.discipline_of_skill(dm["id"]) for dm in f["domains"] if dm["id"] in d.skills}:
            fact_disc[x] += 1
    rows = []
    for kid in sorted(d.skills):
        s = d.skills[kid]
        ratio = round((sk[kid] / N) / (fact_skill[kid] / F), 2) if fact_skill[kid] else ""
        rows.append([kid, s["title"], d.disciplines[s["discipline"]]["title"], s.get("source", ""), sk[kid], fact_skill[kid], ratio])
    out.table("主题_技能", ["技能", "名称", "学科", "来源", "节点数", "历史年表事件", "未来占比÷历史占比"], rows,
              "历史年表只给上游的 51 个技能打过标签，平台补的 22 个技能年表里为 0")
    rows = []
    for did in sorted(d.disciplines):
        ds = d.disciplines[did]
        nsk = sum(1 for s in d.skills.values() if s["discipline"] == did)
        ratio = round((disc[did] / N) / (fact_disc[did] / F), 2) if fact_disc[did] else ""
        rows.append([did, ds["title"], ds.get("source", ""), nsk, disc[did], pct(disc[did], N), fact_disc[did], pct(fact_disc[did], F), ratio])
    out.table("主题_学科", ["学科", "名称", "来源", "技能数", "节点数", "占全部节点%", "历史年表事件", "占年表%", "未来占比÷历史占比"], rows,
              "一个节点按它的技能推出 1 个或多个学科，每个学科计一次")
    for r in rows:
        out.num(f"主题.学科.{r[1]}", r[4])
    out.num("主题.学科基尼", gini([disc[x] for x in d.disciplines]))
    out.num("主题.技能基尼", gini([sk[x] for x in d.skills]))
    out.num("主题.技能节点数中位", median([sk[x] for x in d.skills]))
    out.num("主题.无技能节点", sum(1 for n in nodes if not n.get("skills")))
    out.num("主题.技能个数分布", dict(sorted(Counter(len(n.get("skills", [])) for n in nodes).items())))
    out.num("主题.少于20节点的技能", [[k, d.skills[k]["title"], sk[k]] for k in sorted(d.skills, key=lambda k: (sk[k], k)) if sk[k] < 20])

    # 学科 × 五年段
    c = defaultdict(Counter)
    for n in nodes:
        for x in node_disciplines(d, n):
            c[x][bin5(n["year"])] += 1
    out.table("主题_学科x五年段", ["学科"] + BINS, [[d.disciplines[x]["title"]] + [c[x][b] for b in BINS] for x in sorted(d.disciplines)])
    # 学科 × 产业主线（主方向）
    c = defaultdict(Counter)
    for n in nodes:
        s = d.sector_of(n["direction"])
        for x in node_disciplines(d, n):
            c[s][x] += 1
    dl = sorted(d.disciplines)
    out.table("主题_产业主线x学科", ["主线或大类"] + [d.disciplines[x]["title"] for x in dl],
              [[d.sector_title(s["id"])] + [c[s["id"]][x] for x in dl] for s in d.tax["sectors"]])

    # ---- 组、类别、视角、范围、辖区、行业
    out.table("主题_组", ["组", "节点数", "占比%"], counter_rows(Counter(n["group"] for n in nodes)))
    out.table("主题_类别", ["类别", "节点数", "占比%"], counter_rows(Counter(n["category"] for n in nodes)))
    persp = Counter()
    persp_n = Counter()
    for n in nodes:
        p = n.get("perspective", "")
        ids = re.findall(r"(?:^|[；;]\s*)(\d{1,2})\s", p)
        persp_n[len(ids)] += 1
        for i in sorted(set(ids)):
            persp[int(i)] += 1
    out.table("主题_思想视角", ["视角编号", "节点数", "占比%"], counter_rows(persp, total=N))
    out.num("主题.思想视角个数分布", {str(k): v for k, v in sorted(persp_n.items())})
    for fld, nm in (("scope", "范围"), ("jurisdiction", "辖区"), ("industry", "行业")):
        c = Counter(n.get(fld, "（空）") for n in nodes)
        out.table(f"主题_{nm}", [nm, "节点数", "占比%"], counter_rows(c, total=N), f"自由文本，{len(c)} 种写法（含空）")
        out.num(f"主题.{nm}.写法数", len([k for k in c if k != "（空）"]))
        out.num(f"主题.{nm}.填写数", N - c["（空）"])
