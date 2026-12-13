"""数据补全第一轮：生成起草材料（给起草子代理读）。

    python3 scripts/fill/prep.py

写 reports/数据补全/起草材料/（不进 git）：
- 话题批次 B01–B10.json：候选节点（沿用 build_topic_gaps.py 的 C 编号和 T 编号）、与已有节点最像的 5 个、与别的候选相像的
- 修补.json：和所属门槛没有线的事件、末级到不了终局的方向阶梯、N2051 阶梯、诊断报告 3.2 节的三条线、达成标准写“N… 所指……发生后”的变体
- 节点对.json：理由写互斥的抑制线、互相抑制的节点对、各家族的终局和终点节点
- 后期.json：15 个终局和 5 个近处薄弱终局的现状
只读 data/ 和 scripts/analysis/topic_proposals/。只用 Python 标准库，结果确定。
"""
import json
import os
import re
import sys
from collections import defaultdict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import lib  # noqa: E402
from lib import Graph, bigrams, jac, natural_key  # noqa: E402
import check  # noqa: E402

OUT = os.path.join(lib.ROOT, "reports", "数据补全", "起草材料")
TP = os.path.join(lib.ROOT, "scripts", "analysis", "topic_proposals")

# 话题 → 批次。按领域分，同一归并组（build_topic_gaps.MERGE）放在同一批。
BATCH = {
    "B01": ["后量子密码迁移与公钥密码被破解", "芯片核查与远程停用机制被绕过或滥用", "算法效率进步与同等能力训练成本骤降", "能力突然加速（快速起飞）",
            "训练数据墙之后：新数据来源与停滞风险", "评测污染、刷分与饱和", "幻觉与事实可靠性", "架构与学习范式转移", "推理价格与推理算力曲线",
            "越狱与对抗鲁棒性", "运行框架的自我改进与长任务可靠性", "评测失效：模型识别测试情境并隐藏能力", "对齐研究自动化与自动化研发中的失控"],
    "B02": ["量子计算", "摩尔定律放缓与后硅器件", "二维材料与后硅器件", "芯片关键材料与特种气体断供", "先进晶圆主产区的冲突中断",
            "先进芯片产区的封锁与断供（2030 年代）", "关键矿产武器化（前期）", "新型计算范式：存算一体、神经形态与光子计算", "隐私增强计算",
            "开源软件供应链安全", "DNA 与长寿命新介质存储", "AI 硬件的退役与电子废弃物", "开放知识公地衰落", "个人数据的集体议价", "感知模型的无障碍用途"],
    "B03": ["数字身份与真人凭证", "未经同意的私密深伪与 AI 生成儿童性虐待材料", "算法歧视与群体差异审计", "内部人借 AI 夺权与秘密忠诚", "法院审判中的 AI",
            "超人说服与操纵", "前沿开发方内部治理与吹哨人保护", "音视频证据失效与“说谎者红利”", "网络内容和账户的机器化", "内容溯源与检测的后期攻防",
            "AI 责任保险", "模型记忆个人数据与机器遗忘", "个人行为数据的报酬与集体授权"],
    "B04": ["沉浸显示与交互硬件本身的进展", "创作者经济与人类创作", "AI 助手里的广告与对话式营销", "高等教育、考试诚信与学历", "沉浸使用的健康与安全风险",
            "语言与文化多样性", "机器翻译与语言壁垒", "多智能体之间的串通与涌现风险", "多智能体系统的失控与连锁失灵", "数字货币与稳定币",
            "数字货币、稳定币与 AI 代理支付", "美元体系与国际货币支付分裂"],
    "B05": ["全脑仿真后期：从小鼠到灵长类和人脑", "脑机直连的沉浸体验：向大脑写入感觉", "多感官与神经直连的沉浸体验",
            "运动和感觉功能恢复：瘫痪行走、视觉假体、言语恢复", "人类上传的法律伦理与脑保存", "动力外骨骼", "神经控制的仿生义肢",
            "体能与感官增强（仿生肢体、外骨骼）", "人造器官、器官打印与异种移植", "器官再造：异种移植与生物制造器官", "人体冷冻与生命暂停"],
    "B06": ["固态电池与下一代电池材料", "基础物理突破", "超导材料与应用", "聚变和航天用极端环境结构材料", "数学推理后期：顶级难题、不可理解的证明与职业冲击",
            "AI 天气与地球系统预报", "AI 天气预报与灾害预警", "虚拟细胞模型", "纳米技术与分子制造", "AI 代理自主经营的公司",
            "机器人制造机器人：自我扩张的工业基座", "自主手术机器人"],
    "B07": ["低空载人飞行与城市空中出租车", "商业空间站与太空旅游", "地外生命信号", "空间太阳能电站后期", "跨境遥操作机器人劳务",
            "高速磁浮与真空管道超高速交通", "小行星撞击与行星防御", "太阳风暴、大停电与电网韧性", "互联网碎片化与国家断网", "超级火山与大规模火山喷发",
            "文明知识备份与灾后恢复", "全球灾难性风险的统筹评估", "石油需求见顶与化石资产搁浅", "氢能与零碳燃料", "新一代地热",
            "核冬天与全球日照骤减下的粮食冲击"],
    "B08": ["劳动收入份额", "AI 资产泡沫破裂", "合成生物与生物安全", "合成生物用于人体（合成基因组、工程化细胞）",
            "合成生物学：AI 设计酶、人工基因组与镜像生命", "生物武器与工程化病原体", "疟疾等老传染病的消除与反弹（含基因驱动）", "人造子宫与体外妊娠",
            "体外配子（用干细胞造卵子和精子）", "可遗传的生殖系基因编辑", "微生物组疗法", "生育率下降与回升"],
    "B09": ["地球工程（太阳辐射干预）", "养老金与退休年龄", "老龄化与劳动年龄人口萎缩", "主权债务与国债市场压力", "气候风险与住房保险退出",
            "全球南方城市化与非正规住区", "极端高温与气候健康", "海水淡化", "跨境河流与冰川水源", "工时缩短", "婚恋与人与人的伴侣关系", "海洋与珊瑚礁",
            "渔业与水产养殖", "低收入国家债务危机与国际金融机构改革", "世界贸易体系分裂与多边贸易规则失灵"],
    "B10": ["核扩散与新拥核国家", "核军控瓦解与核试验恢复", "内战与国家崩溃（2030–2045 段）", "威权与数字极权（政体层面）", "民粹与反技术政治力量执政",
            "拥核中等国家之间的冲突与有限核使用", "恐怖主义：大规模伤亡和放射性袭击", "AI 辅助化学武器", "化学武器", "宪政危机与军事政变",
            "非 AI 议题引发的抗争浪潮及其数字镇压", "反 AI 运动激进化与针对人员的暴力", "国家汲取能力与 AI 行政失误", "和平时期再武装与军费攀升",
            "战争与国家崩溃造成的大规模被迫流离"],
}


def load_candidates():
    """与 build_topic_gaps.py 相同的顺序发 T（话题）和 C（候选）编号。"""
    files = sorted(f for f in os.listdir(TP) if f.startswith("提议_") and f.endswith(".jsonl"))
    topics, cands = [], []
    tid = cid = 0
    for fn in files:
        grp = fn[len("提议_"):-len(".jsonl")]
        for r in lib.read_jsonl(os.path.join(TP, fn)):
            tid += 1
            T = f"T{tid:03d}"
            topics.append({"话题": T, "组": grp, **{k: v for k, v in r.items() if k != "候选节点"}})
            for c in r.get("候选节点", []) or []:
                cid += 1
                cands.append({"候选": f"C{cid:03d}", "话题": T, "主题": r["主题"], "方向": r["方向"], **c})
    return topics, cands


def main():
    os.makedirs(OUT, exist_ok=True)
    nodes, edges, endings = lib.load_base()
    G = Graph(nodes, edges, endings)
    nend = G.n_end()
    pool = lib.pool_of(nodes)
    topics, cands = load_candidates()
    tmap = {t["主题"]: t for t in topics}
    where = {}
    for b, names in BATCH.items():
        for nm in names:
            if nm not in tmap:
                raise SystemExit(f"批次 {b} 的话题不存在：{nm}")
            if nm in where:
                raise SystemExit(f"话题分了两次：{nm}")
            where[nm] = b
    miss = [t["主题"] for t in topics if t["主题"] not in where]
    if miss:
        raise SystemExit(f"没分批的话题：{miss}")
    # 候选之间相像
    cb = [(c["候选"], c["话题"], bigrams(c["名字"]), bigrams(c["达成标准"])) for c in cands]
    csim = defaultdict(list)
    for i in range(len(cb)):
        for j in range(i + 1, len(cb)):
            sn, sc = jac(cb[i][2], cb[j][2]), jac(cb[i][3], cb[j][3])
            if sn >= 0.45 or sc >= 0.45:
                csim[cb[i][0]].append([cb[j][0], round(sn, 2), round(sc, 2)])
                csim[cb[j][0]].append([cb[i][0], round(sn, 2), round(sc, 2)])
    cbatch = {c["候选"]: where[c["主题"]] for c in cands}
    summary = {}
    for b in BATCH:
        bt = [t for t in topics if where[t["主题"]] == b]
        bc = []
        for c in cands:
            if where[c["主题"]] != b:
                continue
            sims = lib.similar(c["名字"], c["达成标准"], pool, top=5)
            c2 = dict(c)
            c2["最像的已有节点"] = [f"{nid} {G.name(nid)}（{G.node[nid]['node_type']}，{G.node[nid]['year']}，名字 {a:.2f}，标准 {s:.2f}）"
                              for nid, a, s in sims]
            c2["相像的别的候选"] = [f"{x[0]}（批次 {cbatch[x[0]]}，名字 {x[1]}，标准 {x[2]}）" for x in csim.get(c["候选"], [])]
            bc.append(c2)
        with open(os.path.join(OUT, f"{b}.json"), "w", encoding="utf-8") as f:
            json.dump({"批次": b, "话题": bt, "候选节点": bc}, f, ensure_ascii=False, indent=1)
            f.write("\n")
        summary[b] = [len(bt), len(bc)]

    # ---------- 修补 ----------
    pairs = {(e["from"], e["to"]): e for e in edges}
    ev = []
    for n in nodes:
        if n["node_type"] != "事件" or not n.get("threshold") or n["threshold"] not in G.node:
            continue
        t = n["threshold"]
        if (t, n["id"]) not in pairs and (n["id"], t) not in pairs:
            ev.append({"事件": n["id"], "名字": n["name"], "年份": n["year"], "来源做法": n.get("origin", ""),
                       "所属门槛": t, "门槛名字": G.name(t), "门槛年份": G.node[t]["year"],
                       "事件能到终局数": nend[n["id"]]})
    ladders = defaultdict(list)
    for n in nodes:
        if n.get("threshold") and isinstance(n.get("step"), int):
            ladders[n["threshold"]].append(n)
    tails = []
    for k in sorted(ladders, key=natural_key):
        if k in G.node:
            continue
        top = max(ladders[k], key=lambda n: (n["step"], natural_key(n["id"])))
        if nend[top["id"]] == 0:
            tails.append({"方向": k, "方向名": lib.Schema().directions.get(k, {}).get("title", ""), "末级": top["id"],
                          "名字": top["name"], "类型": top["node_type"], "年份": top["year"],
                          "出线": [f"{e['relation']} {e['to']} {G.name(e['to'])}" for e in G.out[top["id"]]]})
    n2051 = sorted(ladders["N2051"], key=lambda n: n["step"])
    three = []
    for eid in ("E15436", "E5400", "E10408"):
        e = next(x for x in edges if x["id"] == eid)
        three.append({"连线": eid, "起点": e["from"], "起点名字": G.name(e["from"]), "起点年份": G.node[e["from"]]["year"],
                      "关系": e["relation"], "终点": e["to"], "终点名字": G.name(e["to"]), "终点年份": G.node[e["to"]]["year"],
                      "理由": e["reason"]})
    loose_re = re.compile(r"(N\d{3,5})[^。；]{0,30}?(达成|成立|发生)[^。]{0,3}后")
    strict_re = re.compile(r"N\d{3,5}\s*(达成|成立|发生)(之)?后")
    loose = []
    for n in nodes:
        m = loose_re.search(n.get("criteria", ""))
        if m and not strict_re.search(n["criteria"]):
            r = m.group(1)
            e = pairs.get((r, n["id"]))
            loose.append({"节点": n["id"], "名字": n["name"], "写法": m.group(0), "被引用": r, "被引用名字": G.name(r),
                          "现有线": f"{e['id']} {e['relation']}" if e else "无"})
    with open(os.path.join(OUT, "修补.json"), "w", encoding="utf-8") as f:
        json.dump({"和所属门槛没有线的事件": ev, "末级到不了终局的方向阶梯": tails,
                   "N2051阶梯": [{"编号": n["id"], "序号": n["step"], "名字": n["name"], "年份": n["year"]} for n in n2051],
                   "诊断报告3.2节的三条线": three, "达成标准写所指发生后的变体": loose}, f, ensure_ascii=False, indent=1)
        f.write("\n")
    summary["修补"] = {"事件": len(ev), "方向阶梯末级": len(tails), "变体": len(loose)}

    # ---------- 节点对 ----------
    RE_MUTEX = re.compile(r"成.{0,3}不成|一个成立另一个|反面|互斥|相反|二选一|不能同时|此消彼长|对立")
    inh = [e for e in edges if e["relation"] == "抑制"]
    mutex = [{"连线": e["id"], "起点": e["from"], "起点名字": G.name(e["from"]), "终点": e["to"], "终点名字": G.name(e["to"]),
              "理由": e["reason"]} for e in inh if RE_MUTEX.search(e.get("reason", "") + e.get("note", ""))]
    inh_set = {(e["from"], e["to"]) for e in inh}
    mutual = [{"甲": a, "甲名字": G.name(a), "乙": b, "乙名字": G.name(b)} for (a, b) in sorted(inh_set, key=lambda p: (natural_key(p[0]), natural_key(p[1])))
              if (b, a) in inh_set and natural_key(a) < natural_key(b)]
    fam = defaultdict(list)
    for en in endings:
        fam[en["family"]].append({"终局": en["id"], "名称": en["name"],
                                  "终点节点": [f"{t} {G.name(t)}（{G.node[t]['year']}，共用：{'、'.join(G.terminal_of[t])}）" for t in en["nodes"]]})
    with open(os.path.join(OUT, "节点对.json"), "w", encoding="utf-8") as f:
        json.dump({"理由写互斥的抑制线": mutex, "互相抑制的节点对": mutual, "各家族的终局": fam}, f, ensure_ascii=False, indent=1)
        f.write("\n")
    summary["节点对"] = {"互斥抑制线": len(mutex), "互相抑制": len(mutual)}

    # ---------- 后期 ----------
    m = G.metrics()
    late = {eid: m["终局"][eid] for eid in check.TARGET_ENDINGS + [x for x in check.NEAR_ENDINGS if x not in check.TARGET_ENDINGS]}
    with open(os.path.join(OUT, "后期.json"), "w", encoding="utf-8") as f:
        json.dump(late, f, ensure_ascii=False, indent=1)
        f.write("\n")
    print(json.dumps(summary, ensure_ascii=False))


if __name__ == "__main__":
    main()
