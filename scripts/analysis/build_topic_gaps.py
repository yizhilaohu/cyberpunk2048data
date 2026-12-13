"""主题缺口：合并各领域审读的提议，做机器校验和查重，写出表格。

    python3 scripts/analysis/build_topic_gaps.py

读 scripts/analysis/topic_proposals/提议_*.jsonl（AI 子代理按任务书写的提议，任务书是文档，不在仓库里），
写 reports/主题缺口/表/*.csv 和 deliverables/主题缺口与候选节点.xlsx。只读 data/，不改。输出是确定的。
"""
import csv
import json
import os
import re
import sys
from collections import Counter

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from common import Data, Out, ROOT, natural_key, read_jsonl  # noqa: E402
import build_xlsx  # noqa: E402
import sec_coverage  # noqa: E402
import sec_endings  # noqa: E402
from sec_text import bigrams  # noqa: E402

IN_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "topic_proposals")
OUT_SUB = os.path.join(ROOT, "reports", "主题缺口", "汇总")
XLSX = os.path.join(ROOT, "deliverables", "主题缺口与候选节点.xlsx")
CATS = {"能力", "落地", "规则", "社会", "突发", "格局", "自然"}
TYPES = {"门槛", "里程碑", "事件"}
RE_LINK = re.compile(r"^\s*(?:(前提|促进|抑制)\s*(N\d+)|(N\d+)\s*(前提|促进|抑制))\s*$")
RE_NAMED = re.compile(r"OpenAI|Anthropic|Google|谷歌|DeepMind|Meta|微软|Microsoft|英伟达|NVIDIA|特斯拉|Tesla|SpaceX|苹果公司|华为|台积电|马斯克|ChatGPT|Claude|Gemini|Neuralink")


# 人工归并：不同领域提了同一话题时，建议合成一个，挂在“建议方向”下。按话题的主题名匹配（话题编号随输入变化，主题名不变）。
MERGE = [
    ("量子计算", ["量子计算"], "F02", "两组都提了；量子硬件不是 AI 芯片，挂 F02 更贴近“物理”，C01 作副方向"),
    ("合成生物与生物安全", ["合成生物与生物安全", "合成生物学：AI 设计酶、人工基因组与镜像生命", "生物武器与工程化病原体", "合成生物用于人体（合成基因组、工程化细胞）"], "F03",
     "技术本身挂 F03；生物安全立法和袭击挂 ZB2、G05 作副方向；人体应用挂 ZB4"),
    ("器官再造", ["器官再造：异种移植与生物制造器官", "人造器官、器官打印与异种移植"], "ZB6", "两组候选几乎相同，保留一套"),
    ("仿生与外骨骼", ["体能与感官增强（仿生肢体、外骨骼）", "动力外骨骼", "神经控制的仿生义肢"], "E07", "外骨骼挂 R02，神经控制义肢挂 E07，社会侧挂 ZB4 作副方向"),
    ("数字货币", ["数字货币与稳定币", "数字货币、稳定币与 AI 代理支付", "美元体系与国际货币支付分裂"], "ZA3", "货币体系挂 ZA3；代理支付挂 A04；国际支付分裂挂 ZD2"),
    ("脑机直连沉浸", ["多感官与神经直连的沉浸体验", "脑机直连的沉浸体验：向大脑写入感觉"], "E07", "技术挂 E07，消费产品挂 A07 作副方向"),
    ("AI 天气预报", ["AI 天气预报与灾害预警", "AI 天气与地球系统预报"], "F02", "模型挂 F02，预警应用挂 A10"),
    ("化学武器", ["AI 辅助化学武器", "化学武器"], "G05", "AI 辅助的能力评估挂 G05，国家使用和公约挂 ZD1"),
    ("后硅器件", ["二维材料与后硅器件", "摩尔定律放缓与后硅器件"], "C02", "材料挂 F05，工艺和摩尔定律挂 C02"),
    ("芯片产区与关键材料断供", ["先进芯片产区的封锁与断供（2030 年代）", "先进晶圆主产区的冲突中断", "芯片关键材料与特种气体断供", "关键矿产武器化（前期）"], "ZD1",
     "冲突侧挂 ZD1，产业侧挂 C02，矿产挂 ZD2"),
    ("语言与翻译", ["机器翻译与语言壁垒", "语言与文化多样性"], "M05", "翻译能力挂 M05，语言存续挂 ZB5 作副方向"),
]


def jac(a, b):
    return len(a & b) / len(a | b) if a and b else 0.0


def main():
    d = Data()
    sec_endings.run(d, Out())  # 算出每个节点能到几个终局
    files = sorted(f for f in os.listdir(IN_DIR) if f.startswith("提议_") and f.endswith(".jsonl")) if os.path.isdir(IN_DIR) else []
    topics = []
    for fn in files:
        grp = fn[len("提议_"):-len(".jsonl")]
        for i, r in enumerate(read_jsonl(os.path.join(IN_DIR, fn)), 1):
            r["_组"] = grp
            r["_序"] = i
            topics.append(r)

    name_bg = [(n["id"], n["name"], bigrams(n["name"])) for n in d.nodes]
    trows, crows, issues = [], [], []
    tid = 0
    cid = 0
    for t in topics:
        tid += 1
        T = f"T{tid:03d}"
        did = t.get("方向", "")
        if did not in d.directions:
            issues.append([T, "", "方向编号不存在", did])
        cands = t.get("候选节点", []) or []
        trows.append([T, t["_组"], did, d.direction_title(did) if did in d.directions else "", t.get("主题", ""), t.get("缺口类型", ""),
                      t.get("优先级", ""), "、".join(t.get("相关终局", []) or []), len(cands), t.get("现状", ""), t.get("为什么重要", ""),
                      t.get("备注", "")])
        for c in cands:
            cid += 1
            C = f"C{cid:03d}"
            nm = c.get("名字", "")
            cr = c.get("达成标准", "")
            prob = []
            if c.get("类型") not in TYPES:
                prob.append("类型不在词表")
            if c.get("类别") not in CATS:
                prob.append("类别不在词表")
            y0, y1 = c.get("年份下限"), c.get("年份上限")
            if not (isinstance(y0, int) and isinstance(y1, int) and 2026 <= y0 <= y1 <= 2055):
                prob.append("年份区间不合规")
            if not (8 <= len(nm) <= 40):
                prob.append("名字长度异常")
            if (isinstance(y0, int) and y0 >= 2027) and RE_NAMED.search(nm + cr):
                prob.append("点名了具体公司或产品")
            links = c.get("接到", []) or []
            bad = []
            ok_links = 0
            for L in links:
                m = RE_LINK.match(L)
                if not m:
                    bad.append(L)
                    continue
                nid = m.group(2) or m.group(3)
                if nid not in d.node:
                    bad.append(L)
                else:
                    ok_links += 1
            if bad:
                prob.append("接到的格式或编号不对：" + "、".join(bad))
            if ok_links == 0:
                prob.append("没有有效的连线")
            # 与已有节点查重
            bg = bigrams(nm)
            best = max(name_bg, key=lambda x: (jac(bg, x[2]), -natural_key(x[0])[1]))
            sim = round(jac(bg, best[2]), 3)
            if sim >= 0.5:
                prob.append("可能与已有节点重复")
            for p in prob:
                issues.append([T, C, p, nm])
            # 能通向终局吗：接到的节点能到几个终局
            reach = 0
            for L in links:
                m = RE_LINK.match(L)
                if not m:
                    continue
                nid = m.group(2) or m.group(3)
                rel = m.group(1) or m.group(4)
                if m.group(2) and nid in d.node and rel in ("前提", "促进"):  # 本节点 → 已有节点
                    reach = max(reach, d._n_end_pp.get(nid, 0))
            crows.append([C, T, did, t.get("主题", ""), c.get("类型", ""), nm, cr, c.get("类别", ""), y0, y1, "、".join(links),
                          reach, best[0], best[1], sim, "；".join(prob) or "通过", t.get("优先级", "")])

    # 话题之间的重复（不同组提了同一个话题）
    tb = [(r[0], bigrams(r[4])) for r in trows]
    dup = []
    for i in range(len(tb)):
        for j in range(i + 1, len(tb)):
            s = jac(tb[i][1], tb[j][1])
            if s >= 0.5:
                dup.append([tb[i][0], trows[i][4], tb[j][0], trows[j][4], round(s, 3)])

    # 候选节点之间的重复（不同话题提了相近的节点）
    cb = [(r[0], r[1], r[5], bigrams(r[5]), bigrams(r[6])) for r in crows]
    cdup = []
    for i in range(len(cb)):
        for j in range(i + 1, len(cb)):
            if cb[i][1] == cb[j][1]:
                continue
            sn, sc = jac(cb[i][3], cb[j][3]), jac(cb[i][4], cb[j][4])
            if sn >= 0.45 or sc >= 0.45:
                cdup.append([cb[i][0], cb[i][1], cb[i][2], cb[j][0], cb[j][1], cb[j][2], round(sn, 3), round(sc, 3)])
    # 年份分布（取区间中点）
    mid = Counter()
    for r in crows:
        if isinstance(r[8], int) and isinstance(r[9], int):
            m = (r[8] + r[9]) / 2
            mid["2026–2035" if m < 2036 else ("2036–2045" if m < 2046 else "2046–2055")] += 1

    # 归并建议
    by_name = {}
    for r in trows:
        by_name.setdefault(r[4], []).append(r[0])
    mrows = []
    merged = set()
    for label, names, did, note in MERGE:
        ids = [i for nm in names for i in by_name.get(nm, [])]
        merged |= set(ids)
        mrows.append([label, "、".join(ids), "、".join(names), did, note])
    distinct = len(trows) - len(merged) + sum(1 for m in mrows if m[1])

    out = Out()
    out.table("话题归并建议", ["归并后", "话题", "原主题", "建议主方向", "说明"], mrows)
    out.table("候选节点可能重复", ["候选甲", "话题甲", "名字甲", "候选乙", "话题乙", "名字乙", "名字相似度", "达成标准相似度"], cdup)
    out.table("候选年份分布", ["区间中点所在段", "候选节点数"], sorted(mid.items()))
    out.table("话题清单", ["话题", "组", "方向", "方向名", "主题", "缺口类型", "优先级", "相关终局", "候选节点数", "现状", "为什么重要", "备注"], trows)
    out.table("候选节点", ["候选", "话题", "方向", "主题", "类型", "名字", "达成标准", "类别", "年份下限", "年份上限", "接到", "经出线可达终局数",
                         "最像的已有节点", "其名字", "名字相似度", "机器校验", "优先级"], crows)
    out.table("校验问题", ["话题", "候选", "问题", "名字"], issues)
    out.table("话题可能重复", ["话题甲", "主题甲", "话题乙", "主题乙", "相似度"], dup)
    out.write(OUT_SUB)

    sheets = [("说明", ["项目", "内容"], [
        ["是什么", "各领域审读（AI 子代理按 reports/主题缺口/任务书.txt）提出的缺失话题和候选节点。只是提议，没有进图。"],
        ["话题数", len(trows)], ["归并后的话题数", distinct], ["候选节点数", len(crows)],
        ["机器校验通过的候选", sum(1 for r in crows if r[15] == "通过")],
        ["怎么用", "按优先级和缺口类型筛选；要进图的，走变更集和人工审阅。“可能与已有节点重复”要人看最像的那个节点再定。"],
        ["生成方式", "python3 scripts/analysis/build_topic_gaps.py"],
    ], "")]
    for name in ("话题清单", "候选节点", "话题归并建议", "校验问题", "话题可能重复", "候选节点可能重复", "候选年份分布"):
        h, rows, _ = out.tables[name]
        sheets.append((name, h, rows, ""))
    # 附外部清单覆盖
    cov = Out()
    sec_coverage.run(d, cov)
    h, rows, _ = cov.tables["主题_外部清单覆盖"]
    sheets.append(("关键词粗查", h, rows, ""))
    build_xlsx.write_workbook(sheets, XLSX)
    print(f"话题 {len(trows)} 个，候选节点 {len(crows)} 个，校验问题 {len(issues)} 条，话题可能重复 {len(dup)} 对，候选可能重复 {len(cdup)} 对")
    print("候选年份（区间中点）", dict(sorted(mid.items())))
    print(f"归并后话题 {distinct} 个；归并组 {sum(1 for m in mrows if m[1])} 个，涉及原话题 {len(merged)} 个")
    print(f"已写 {XLSX}")


if __name__ == "__main__":
    main()
