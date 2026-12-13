"""一、证据：现状、现状的依据、可信度、证据强度、连线依据种类和反例，按类型、年份、主线拆；自由文本依据的规则归类。"""
import re
from collections import Counter, defaultdict

from common import RELATIONS, TYPES, pct
from sec_time import BINS, bin5

PLACEHOLDER = {"待补", "待补。", ""}

RE_EV = re.compile(r"EV[0-9A-F]{10}")
RE_SAME = re.compile(r"^同\s*[NE]\d+")
RE_TITLE = re.compile(r"《[^》]{2,}》")
RE_DATE = re.compile(r"(19|20)\d\d\s*(年|-\d\d)")
RE_NOTFOUND = re.compile(r"未查到|没查到|未找到|没有找到|查不到")
RE_ORG = re.compile(r"(组织|机构|中心|研究所|实验室|委员会|政府|部|局|署|银行|大学|学会|协会|公司|基金会|法院|议会|国会|联合国|欧盟|"
                    r"OpenAI|Anthropic|Google|DeepMind|Meta|NVIDIA|Microsoft|METR|Epoch|IEA|IMF|OECD|WHO|FDA|Pew|皮尤|盖洛普|麦肯锡)")


def classify_basis(text):
    """现状的依据 / 连线依据的自由文本 → 一个类别（规则归类，判据见报告附录）。"""
    t = (text or "").strip()
    if t in PLACEHOLDER:
        return "待补或空"
    if t in ("按达成标准的定义", "按定义") or t.startswith("按达成标准的定义"):
        return "按定义"
    if RE_SAME.match(t):
        return "同某节点或连线的依据"
    if RE_EV.search(t) or "年表事件" in t or t.startswith("年表"):
        return "引用历史年表事件"
    has_title = bool(RE_TITLE.search(t))
    has_date = bool(RE_DATE.search(t))
    has_org = bool(RE_ORG.search(t))
    if RE_NOTFOUND.search(t) and not (has_title and has_date):
        return "写明未查到"
    if has_title and (has_date or has_org):
        return "有题名和出处"
    if has_date and has_org:
        return "有机构和时间，无题名"
    if has_date or has_org or has_title:
        return "只有部分出处信息"
    return "只有推理或判断，无出处"


def run(d, out):
    nodes = d.nodes
    N = len(nodes)

    def real_basis(n):
        return (n.get("status_basis") or "").strip() not in PLACEHOLDER

    # 现状 × 类型 × 依据
    rows = []
    for t in TYPES + ["全部"]:
        for s in d.vocab["status"]["values"] + ["全部"]:
            ns = [n for n in nodes if (t == "全部" or n["node_type"] == t) and (s == "全部" or n["status"] == s)]
            if not ns:
                continue
            filled = sum(1 for n in ns if n.get("status_basis"))
            real = sum(1 for n in ns if real_basis(n))
            rows.append([t, s, len(ns), filled, real, pct(real, len(ns))])
    out.table("证据_现状依据x类型x现状", ["类型", "现状", "节点数", "现状的依据非空", "其中不是“待补”", "有实际依据%"], rows)
    out.num("证据.现状依据非空", sum(1 for n in nodes if n.get("status_basis")))
    out.num("证据.现状依据为待补", sum(1 for n in nodes if (n.get("status_basis") or "").strip() in ("待补", "待补。")))
    out.num("证据.现状依据有实际内容", sum(1 for n in nodes if real_basis(n)))
    out.num("证据.现状.分布", dict(Counter(n["status"] for n in nodes)))
    for s in d.vocab["status"]["values"]:
        ns = [n for n in nodes if n["status"] == s]
        out.num(f"证据.{s}.节点", len(ns))
        out.num(f"证据.{s}.依据非空", sum(1 for n in ns if n.get("status_basis")))
        out.num(f"证据.{s}.有实际依据", sum(1 for n in ns if real_basis(n)))

    # 按五年段、主线、来源做法
    for name, keyf, keys in (("五年段", lambda n: bin5(n["year"]), BINS),
                             ("来源做法", lambda n: n.get("origin", ""), d.vocab["origin"]["values"]),
                             ("产业主线", lambda n: d.sector_title(d.sector_of(n["direction"])), None)):
        c = defaultdict(lambda: [0, 0, 0, 0])
        for n in nodes:
            k = keyf(n)
            c[k][0] += 1
            c[k][1] += 1 if real_basis(n) else 0
            c[k][2] += 1 if n["status"] != "尚无迹象" else 0
            c[k][3] += 1 if (n["status"] != "尚无迹象" and real_basis(n)) else 0
        ks = keys if keys else sorted(c, key=lambda k: -c[k][0])
        out.table(f"证据_现状依据x{name}", [name, "节点数", "有实际依据", "有实际依据%", "已起步或已达成", "其中有实际依据"],
                  [[k, c[k][0], c[k][1], pct(c[k][1], c[k][0]), c[k][2], c[k][3]] for k in ks])

    # 已起步/已达成却没有依据
    nb = [n for n in nodes if n["status"] != "尚无迹象" and not real_basis(n)]
    out.num("证据.已起步或已达成但无实际依据", len(nb))

    # 自由文本归类：现状的依据
    cls = Counter()
    by_cls = defaultdict(list)
    for n in nodes:
        if n.get("status_basis"):
            k = classify_basis(n["status_basis"])
            cls[k] += 1
            by_cls[k].append(n["id"])
    out.table("证据_现状依据文本归类", ["类别", "节点数", "占非空%"], [[k, v, pct(v, sum(cls.values()))] for k, v in cls.most_common()],
              "规则归类，判据见 sec_evidence.classify_basis；抽样核对见“证据_归类抽样核对”")
    out.num("证据.现状依据归类", dict(cls.most_common()))
    d._basis_class = {n["id"]: classify_basis(n["status_basis"]) for n in nodes if n.get("status_basis")}

    # 书名号标题
    titles = Counter()
    for n in nodes:
        for m in RE_TITLE.findall(n.get("status_basis", "")):
            titles[m] += 1
    for e in d.edges:
        for f in ("basis", "counterexample"):
            for m in RE_TITLE.findall(e.get(f, "")):
                titles[m] += 1
    out.num("证据.书名号标题种数", len(titles))
    out.num("证据.年表事件编号被引用", len({m for n in nodes for m in RE_EV.findall(n.get("status_basis", ""))}))
    out.table("证据_书名号标题", ["标题", "出现次数"], sorted(titles.items(), key=lambda kv: (-kv[1], kv[0])),
              "节点“现状的依据”和连线“依据”“反例”里出现的《》标题，可作文献库的种子（未核实）")

    # 可信度、证据强度
    rows = []
    for b in BINS:
        ns = [n for n in nodes if bin5(n["year"]) == b]
        c = Counter(n.get("credibility", "（空）") for n in ns)
        rows.append([b, len(ns), c["A"], c["B"], c["C"], c["（空）"], pct(c["A"], len(ns))])
    out.table("证据_可信度x五年段", ["五年段", "节点数", "A", "B", "C", "空", "A%"], rows)
    out.num("证据.可信度", dict(Counter(n.get("credibility", "（空）") for n in nodes)))
    out.num("证据.节点证据强度", dict(Counter(n.get("evidence_strength", "（空）") for n in nodes)))
    out.num("证据.连线证据强度", dict(Counter(e.get("evidence_strength", "（空）") for e in d.edges)))

    # 连线依据种类 × 关系 × 新旧
    rows = []
    bts = d.vocab["basis_type"]["values"]
    for rel in RELATIONS + ["全部"]:
        for old in ("旧线", "新线", "全部"):
            es = [e for e in d.edges if (rel == "全部" or e["relation"] == rel) and
                  (old == "全部" or (old == "旧线") == (int(e["id"][1:]) < 10001))]
            if not es:
                continue
            c = Counter(e.get("basis_type", "（空）") for e in es)
            rows.append([rel, old, len(es)] + [c[b] for b in bts] + [c["（空）"], pct(c["无依据"], len(es))])
    out.table("证据_连线依据种类", ["关系", "新旧", "连线数"] + bts + ["空", "无依据%"], rows, "旧线 = 编号小于 E10001（加密度之前的线）")
    out.num("证据.连线依据种类", dict(Counter(e.get("basis_type", "（空）") for e in d.edges).most_common()))
    out.num("证据.连线无依据占比", pct(sum(1 for e in d.edges if e.get("basis_type") == "无依据"), len(d.edges)))
    # 按定义 × 关系
    out.num("证据.按定义x关系", dict(Counter(e["relation"] for e in d.edges if e.get("basis_type") == "按定义")))
    # 依据文本
    ecls = Counter(classify_basis(e.get("basis", "")) for e in d.edges)
    out.table("证据_连线依据文本归类", ["类别", "连线数", "占比%"], [[k, v, pct(v, len(d.edges))] for k, v in ecls.most_common()])
    out.num("证据.连线依据文本归类", dict(ecls.most_common()))
    cx = Counter()
    for e in d.edges:
        t = (e.get("counterexample") or "").strip()
        if t in PLACEHOLDER:
            cx["待补或空"] += 1
        elif t.startswith("不适用") or t.startswith("按定义无反例"):
            cx["不适用或按定义无反例"] += 1
        elif t.startswith("未找到") or t.startswith("没有找到") or t.startswith("未查到"):
            cx["写明未找到"] += 1
        else:
            cx["写了具体反例"] += 1
    out.table("证据_反例填写", ["类别", "连线数", "占比%"], [[k, v, pct(v, len(d.edges))] for k, v in cx.most_common()])
    out.num("证据.反例", dict(cx.most_common()))
    # 有实际依据的连线，按端点类型
    real_e = [e for e in d.edges if e.get("basis_type") not in ("无依据", "按定义", None)]
    out.num("证据.有外部依据种类的连线", len(real_e))
    out.num("证据.有外部依据种类的连线x新旧", dict(Counter("旧线" if int(e["id"][1:]) < 10001 else "新线" for e in real_e)))

    # 缺依据清单：尚无迹象且无依据的节点（优先：终点节点、门槛、枢纽）
    n_end = getattr(d, "_n_end_pp", {})
    rows = []
    for n in nodes:
        if real_basis(n):
            continue
        deg = len(d.in_edges[n["id"]]) + len(d.out_edges[n["id"]])
        prio = 0
        prio += 3 if n["id"] in d.terminal_of else 0
        prio += 2 if n["node_type"] == "门槛" else 0
        prio += 2 if n["status"] != "尚无迹象" else 0
        prio += 1 if deg >= 15 else 0
        rows.append([n["id"], n["name"], n["node_type"], n["status"], n["year"], n.get("origin", ""), n["direction"],
                     d.direction_title(n["direction"]), "是" if n["id"] in d.terminal_of else "", deg, n_end.get(n["id"], 0),
                     n.get("status_basis", ""), prio])
    rows.sort(key=lambda r: (-r[12], -r[9], r[0]))
    out.table("证据_缺依据节点清单", ["编号", "名字", "类型", "现状", "年份", "来源做法", "主方向", "方向名", "终点节点", "总度", "可达终局数",
                               "现状的依据原文", "补依据优先分"], rows,
              "“现状的依据”为空或“待补”的节点；优先分 = 终点节点 3 + 门槛 2 + 已起步或已达成 2 + 总度≥15 1")
    out.num("证据.缺依据节点数", len(rows))
