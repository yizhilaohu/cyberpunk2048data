"""一、文字质量：达成标准的可判定性（规则初筛）、长度、疑似重复、互为反面的节点对。"""
import re
from collections import Counter, defaultdict

from common import TYPES, median, natural_key, pct, quantile

RE_DIGIT = re.compile(r"[0-9０-９]")
RE_CNUM = re.compile(r"[一二两三四五六七八九十百千万亿半][个家项成倍年国次座台例名所人分]|[十百千万亿]分之|过半|半数|三分之|四分之|五分之")
RE_COUNTWORD = re.compile(r"首次|首个|首家|首例|首部|首批|至少一|至少 1|第一|任何一|任一")
RE_QUANT_VAGUE = re.compile(r"多数|大多数|大部分|少数|多个|若干|一些|部分")
RE_VAGUE = re.compile(r"普遍|广泛|显著|明显|大幅|主流|常态|大量|基本上|成熟|深刻|较大|较高|较多|明确|有效|实质|严重|大规模|广为")
RE_ACTOR = re.compile(r"国|政府|机构|监管|公司|企业|厂商|法院|议会|国会|组织|联合国|欧盟|集团|医院|学校|大学|实验室|平台|运营|部门|城市|地区|"
                      r"全球|世界|人口|居民|成年人|患者|用户|家庭|劳动者|工人|军队|央行|交易所")
RE_TIME = re.compile(r"连续|持续|以上|年内|月内|期间|之前|以前|年底|年末|截至|同比|每年|一年|两年|三年|五年|十年|[0-9]+\s*年")
RE_SOURCE = re.compile(r"统计|登记|公告|公布|发布|报告|官方|公开|审批|批准|立法|通过|生效|注册|上市|数据显示")
RE_NEG = re.compile(r"仍|未能|未|没有|不再|失败|放弃|停滞|撤销|回退|拒绝|禁止|无法|不能|不足|不到|低于|少于")


def criteria_flags(c):
    return {
        "数字阈值": bool(RE_DIGIT.search(c) or RE_CNUM.search(c)),
        "计数词": bool(RE_COUNTWORD.search(c)),
        "模糊数量词": bool(RE_QUANT_VAGUE.search(c)),
        "模糊程度词": bool(RE_VAGUE.search(c)),
        "主体或范围": bool(RE_ACTOR.search(c)),
        "时间条件": bool(RE_TIME.search(c)),
        "可查的判定来源": bool(RE_SOURCE.search(c)),
    }


def rule_class(f):
    """规则初筛的可判定性档位。不是最终判断，抽样核对见报告。"""
    precise = f["数字阈值"] or f["计数词"]
    if precise and f["主体或范围"]:
        return "甲：有明确阈值和主体"
    if f["主体或范围"] and f["模糊数量词"] and not f["模糊程度词"]:
        return "乙：有主体，阈值靠“多数”等词"
    if f["模糊程度词"] and not precise:
        return "丁：靠“普遍、显著”等程度词"
    return "丙：其它（缺阈值或缺主体）"


def bigrams(s):
    s = re.sub(r"\s+", "", s)
    return {s[i:i + 2] for i in range(len(s) - 1)}


def similar_pairs(items, thr, df_max):
    """items: [(id, 二字片段集合)]。用倒排索引找 Jaccard ≥ thr 的对。"""
    inv = defaultdict(list)
    for i, (_, bg) in enumerate(items):
        for g in bg:
            inv[g].append(i)
    common = {g for g, lst in inv.items() if len(lst) > df_max}
    out = {}
    for i, (a, A) in enumerate(items):
        if not A:
            continue
        cnt = Counter()
        for g in A:
            if g in common:
                continue
            for j in inv[g]:
                if j > i:
                    cnt[j] += 1
        for j, c in cnt.items():
            B = items[j][1]
            # 只用非高频片段计数做粗筛，再算真实 Jaccard
            if c < 2:
                continue
            inter = len(A & B)
            jac = inter / len(A | B)
            if jac >= thr:
                out[(a, items[j][0])] = round(jac, 3)
    return out


def run(d, out):
    nodes = d.nodes
    N = len(nodes)

    # 长度
    rows = []
    for t in TYPES + ["全部"]:
        ns = [n for n in nodes if t == "全部" or n["node_type"] == t]
        nl = [len(n["name"]) for n in ns]
        cl = [len(n["criteria"]) for n in ns]
        rows.append([t, len(ns), median(nl), quantile(nl, 0.9), max(nl), median(cl), quantile(cl, 0.1), quantile(cl, 0.9), max(cl),
                     sum(1 for x in cl if x < 20)])
    out.table("文字_长度x类型", ["类型", "节点数", "名字长度中位", "名字P90", "名字最长", "达成标准长度中位", "达成标准P10", "达成标准P90", "达成标准最长", "达成标准不足20字"], rows)
    out.num("文字.名字长度中位", rows[-1][2])
    out.num("文字.达成标准长度中位", rows[-1][5])
    out.num("文字.达成标准不足20字", rows[-1][9])

    # 可判定性规则初筛
    flags = {n["id"]: criteria_flags(n["criteria"]) for n in nodes}
    cls = {k: rule_class(f) for k, f in flags.items()}
    d._criteria_class = cls
    d._criteria_flags = flags
    keys = list(next(iter(flags.values())).keys())
    rows = []
    for t in TYPES + ["全部"]:
        ns = [n for n in nodes if t == "全部" or n["node_type"] == t]
        c = Counter(cls[n["id"]] for n in ns)
        rows.append([t, len(ns)] + [pct(sum(1 for n in ns if flags[n["id"]][k]), len(ns)) for k in keys] +
                    [c[x] for x in sorted(set(cls.values()))])
    out.table("文字_达成标准规则初筛", ["类型", "节点数"] + [k + "%" for k in keys] + sorted(set(cls.values())), rows,
              "正则初筛，判据见 sec_text.py；与人工式判断的一致率见“文字_可判定性抽样核对”")
    out.num("文字.规则初筛档位", dict(sorted(Counter(cls.values()).items())))
    out.num("文字.草稿取值", sum(1 for n in nodes if "草稿取值" in (n.get("criteria", "") + n.get("note", ""))))
    # 按类别
    rows = []
    for cat in d.vocab["category"]["values"]:
        ns = [n for n in nodes if n["category"] == cat]
        c = Counter(cls[n["id"]] for n in ns)
        rows.append([cat, len(ns)] + [c[x] for x in sorted(set(cls.values()))])
    out.table("文字_达成标准规则初筛x类别", ["类别", "节点数"] + sorted(set(cls.values())), rows)

    # 达成标准里引用别的节点编号（例如“N012 达成后……”）
    ref = re.compile(r"N\d{3,5}")
    refn = [n for n in nodes if ref.search(n["criteria"])]
    out.num("文字.达成标准引用别的节点", len(refn))
    out.num("文字.达成标准引用别的节点x来源做法", dict(Counter(n.get("origin", "") for n in refn).most_common()))
    after = [n for n in nodes if re.search(r"N\d{3,5}\s*(达成|成立|发生)(之)?后", n["criteria"])]
    out.num("文字.达成标准写某节点达成后", len(after))

    # 疑似重复
    name_items = [(n["id"], bigrams(n["name"])) for n in nodes]
    crit_items = [(n["id"], bigrams(n["criteria"])) for n in nodes]
    pn = similar_pairs(name_items, 0.5, 300)
    pc = similar_pairs(crit_items, 0.5, 300)
    namebg = dict(name_items)
    critbg = dict(crit_items)
    cand = set(pn) | set(pc)
    edge_rel = {}
    for e in d.edges:
        edge_rel[(e["from"], e["to"])] = e["relation"]
    rows = []
    for a, b in sorted(cand, key=lambda p: (natural_key(p[0]), natural_key(p[1]))):
        A, B = d.node[a], d.node[b]
        jn = pn.get((a, b)) or round(len(namebg[a] & namebg[b]) / max(1, len(namebg[a] | namebg[b])), 3)
        jc = pc.get((a, b)) or round(len(critbg[a] & critbg[b]) / max(1, len(critbg[a] | critbg[b])), 3)
        if not (jn >= 0.6 or jc >= 0.7 or (jn >= 0.5 and jc >= 0.5)):
            continue
        rel = edge_rel.get((a, b)) or edge_rel.get((b, a)) or ""
        same_thr = A.get("threshold") and A.get("threshold") == B.get("threshold")
        thr_link = A.get("threshold") == b or B.get("threshold") == a
        neg = bool(RE_NEG.search(A["name"])) != bool(RE_NEG.search(B["name"]))
        if same_thr or thr_link:
            kind = "同一阶梯或台阶与门槛"
        elif rel == "抑制":
            kind = "有抑制线相连"
        elif rel:
            kind = "有" + rel + "线相连"
        elif A.get("jurisdiction", "") != B.get("jurisdiction", "") and (A.get("jurisdiction") or B.get("jurisdiction")):
            kind = "辖区不同"
        else:
            kind = "无连线、不同阶梯"
        rows.append([a, A["name"], A["year"], A["node_type"], b, B["name"], B["year"], B["node_type"], jn, jc, kind,
                     "是" if neg else "", A["criteria"], B["criteria"]])
    rows.sort(key=lambda r: (-(max(r[8], r[9])), natural_key(r[0])))
    out.table("文字_疑似重复节点对", ["甲", "甲名字", "甲年份", "甲类型", "乙", "乙名字", "乙年份", "乙类型", "名字相似度", "达成标准相似度", "关系",
                               "一方含否定词", "甲达成标准", "乙达成标准"], rows,
              "二字片段 Jaccard：名字 ≥0.6 或达成标准 ≥0.7 或两者都 ≥0.5；只是候选")
    out.num("文字.疑似重复对", len(rows))
    out.num("文字.疑似重复对x关系", dict(Counter(r[10] for r in rows).most_common()))
    strong = [r for r in rows if r[10] == "无连线、不同阶梯" and (r[8] >= 0.7 or r[9] >= 0.8)]
    out.num("文字.高度相似且无连线不同阶梯", len(strong))
    d._dup_rows = rows

    # 互为反面：抑制线的理由
    RE_MUTEX = re.compile(r"成.{0,3}不成|一个成立另一个|反面|互斥|相反|二选一|不能同时|此消彼长|对立")
    inh = [e for e in d.edges if e["relation"] == "抑制"]
    mutex = [e for e in inh if RE_MUTEX.search(e.get("reason", "") + e.get("note", ""))]
    out.num("文字.抑制线", len(inh))
    out.num("文字.抑制线理由写互斥或成与不成", len(mutex))
    out.table("文字_互斥抑制线", ["连线", "起点", "起点名字", "终点", "终点名字", "理由"],
              [[e["id"], e["from"], d.name(e["from"]), e["to"], d.name(e["to"]), e.get("reason", "")] for e in mutex])
    # 成对抑制（甲抑制乙且乙抑制甲）
    inh_set = {(e["from"], e["to"]) for e in inh}
    out.num("文字.双向抑制对", sum(1 for (a, b) in inh_set if (b, a) in inh_set and natural_key(a) < natural_key(b)))
