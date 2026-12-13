"""三、分类标签：AI 打的副方向和技能哪里明显偏了。"""
import re
from collections import Counter, defaultdict

from common import load_json, median, pct, ROOT
import os


# 内容关键词 → 应当出现的学科（只用来找“内容提到了，但标签里没有这个学科”的节点）
CONTENT_DISC = [
    ("DISC12", "化学与材料科学", r"材料|电池|催化|化学|聚合物|合金|钙钛矿|固态电解质|超导材料"),
    ("DISC05", "物理学", r"量子|核聚变|聚变|粒子|光子|超导|等离子体|引力|物理"),
    ("DISC01", "数学", r"数学|定理|证明|猜想|算法复杂度"),
    ("DISCX5", "教育学", r"教育|学校|课堂|学生|教师|课程|辅导|学位|高考"),
]


def run(d, out):
    nodes = d.nodes
    N = len(nodes)
    aff = load_json(os.path.join(ROOT, "data", "taxonomy", "direction_skill_affinity.json"))
    aff_sk = {}
    for x in aff["directions"]:
        s = {k["skill"]: k.get("count", 0) for k in x.get("skills", [])}
        for k in x.get("skills_extra", []) or []:
            s.setdefault(k["skill"] if isinstance(k, dict) else k, 99)
        aff_sk[x["direction"]] = s

    # 标签把握与主方向疑问
    lab = d.labels
    out.num("标签.把握", dict(Counter(lab[n["id"]]["把握"] for n in nodes if n["id"] in lab)))
    doubt = [n for n in nodes if n["id"] in lab and lab[n["id"]].get("主方向疑问")]
    out.num("标签.主方向疑问", len(doubt))
    out.table("标签_主方向疑问", ["编号", "名字", "主方向", "方向名", "打标时的疑问"],
              [[n["id"], n["name"], n["direction"], d.direction_title(n["direction"]), lab[n["id"]]["主方向疑问"]] for n in doubt],
              "打标签时 AI 认为主方向可能不对、但没有改的节点（node_labels.csv 的“主方向疑问”栏）")
    out.num("标签.主方向疑问x主线", dict(Counter(d.sector_title(d.sector_of(n["direction"])) for n in doubt).most_common()))
    # 疑问里建议的去向
    sug = Counter()
    for n in doubt:
        m = re.search(r"建议\s*([A-Z]{1,2}\d{1,2})", lab[n["id"]]["主方向疑问"])
        if m:
            sug[(n["direction"], m.group(1))] += 1
    out.table("标签_主方向疑问建议去向", ["现主方向", "建议改为", "节点数"], [[k[0], k[1], v] for k, v in sug.most_common()])

    # 技能与方向关联表的一致性（只看产业方向）
    rows = []
    agree_any = agree_2 = tot = 0
    per_dir = defaultdict(lambda: [0, 0, 0])
    for n in nodes:
        did = n["direction"]
        if did not in aff_sk or d.directions.get(did, {}).get("line") != "industry":
            continue
        sks = n.get("skills", [])
        a = aff_sk[did]
        hit_any = any(k in a for k in sks)
        hit_2 = any(a.get(k, 0) >= 2 for k in sks)
        tot += 1
        agree_any += hit_any
        agree_2 += hit_2
        per_dir[did][0] += 1
        per_dir[did][1] += hit_any
        per_dir[did][2] += hit_2
    out.num("标签.产业方向节点", tot)
    out.num("标签.技能落在方向关联表内", agree_any)
    out.num("标签.技能落在方向关联表内占比", pct(agree_any, tot))
    out.num("标签.技能落在关联表且共现≥2", agree_2)
    rows = [[did, d.direction_title(did), v[0], v[1], pct(v[1], v[0]), v[2]] for did, v in per_dir.items()]
    rows.sort(key=lambda r: (r[4], -r[2], r[0]))
    out.table("标签_技能与方向关联一致性", ["方向", "名称", "主方向节点", "至少一个技能在关联表内", "一致%", "且共现≥2"], rows,
              "关联表来自历史年表的方向×技能共现；一致率低说明要么标签偏了，要么未来节点的内容本就和过去不同，需人工看")

    # 社会科学类技能（政治学、治理、经济）落在技术方向上的比例
    soc_disc = {"DISCX4", "DISC14", "DISC08", "DISC10"}
    rows = []
    for s in d.tax["sectors"]:
        ns = [n for n in nodes if d.sector_of(n["direction"]) == s["id"]]
        if not ns:
            continue
        only_soc = sum(1 for n in ns if n.get("skills") and all(d.discipline_of_skill(k) in soc_disc for k in n["skills"]))
        any_soc = sum(1 for n in ns if any(d.discipline_of_skill(k) in soc_disc for k in n.get("skills", [])))
        rows.append([s["title"], s["line"], len(ns), any_soc, pct(any_soc, len(ns)), only_soc, pct(only_soc, len(ns))])
    out.table("标签_社科技能x主线", ["主线或大类", "线", "节点数", "有社科类技能", "%", "只有社科类技能", "%"], rows,
              "社科类 = 政治学与国际关系、治理与组织科学、经济学、社会科学四个学科的技能")
    ind = [n for n in nodes if d.directions.get(n["direction"], {}).get("line") == "industry"]
    out.num("标签.产业方向节点只有社科技能", sum(1 for n in ind if n.get("skills") and all(d.discipline_of_skill(k) in soc_disc for k in n["skills"])))
    out.num("标签.产业方向节点数", len(ind))
    # 类别 × 社科技能
    out.num("标签.只有社科技能x类别", dict(Counter(n["category"] for n in nodes if n.get("skills") and
                                              all(d.discipline_of_skill(k) in soc_disc for k in n["skills"])).most_common()))

    # 内容提到但标签里没有的学科
    rows = []
    for did, title, pat in CONTENT_DISC:
        rx = re.compile(pat)
        hit = [n for n in nodes if rx.search(n["name"] + n["criteria"])]
        has = [n for n in hit if any(d.discipline_of_skill(k) == did for k in n.get("skills", []))]
        labelled = sum(1 for n in nodes if any(d.discipline_of_skill(k) == did for k in n.get("skills", [])))
        rows.append([title, pat, len(hit), len(has), pct(len(has), len(hit)), labelled])
    out.table("标签_内容关键词与学科标签", ["学科", "关键词", "名字或达成标准命中", "其中带该学科技能", "%", "全图带该学科技能的节点"], rows,
              "命中关键词不等于该学科的专家应该看，只用来估计标签是否漏打；例子见“标签_漏打学科例子”")
    ex = []
    for did, title, pat in CONTENT_DISC:
        rx = re.compile(pat)
        for n in nodes:
            if rx.search(n["name"]) and not any(d.discipline_of_skill(k) == did for k in n.get("skills", [])):
                ex.append([title, n["id"], n["name"], "、".join(n.get("skills", [])),
                           "、".join(d.skills[k]["title"] for k in n.get("skills", []) if k in d.skills)])
    out.table("标签_漏打学科例子", ["可能漏的学科", "编号", "名字", "现有技能", "技能名"], ex, "名字里就出现关键词、但没有该学科技能的节点")

    # 副方向
    sec = Counter(x for n in nodes for x in n.get("directions_secondary", []))
    out.num("标签.副方向前10", [[k, d.direction_title(k), v] for k, v in sec.most_common(10)])
    out.num("标签.副方向个数分布", dict(sorted(Counter(len(n.get("directions_secondary", [])) for n in nodes).items())))
    # 副方向与主方向同一主线的比例
    same = sum(1 for n in nodes for x in n.get("directions_secondary", []) if d.sector_of(x) == d.sector_of(n["direction"]))
    out.num("标签.副方向与主方向同主线占比", pct(same, sum(sec.values())))
    # 技能前10
    sk = Counter(k for n in nodes for k in n.get("skills", []))
    out.num("标签.技能前10", [[k, d.skills[k]["title"], v] for k, v in sk.most_common(10)])
    # G06 节点的技能分布
    g = Counter(k for n in nodes if n["direction"] == "G06" for k in n.get("skills", []))
    out.num("标签.G06技能前8", [[k, d.skills[k]["title"], v] for k, v in g.most_common(8)])
