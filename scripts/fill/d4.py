"""数据收尾（D4）：现状从严、已有节点调整、第三轮没有去路的事件。

    python3 scripts/fill/d4.py deadend   # 第四件：给有站得住去路的事件补线（见 DEADEND_EDGES）
    python3 scripts/fill/d4.py status    # 第二件：按判定结果改现状（读 reports/数据补全/收尾/现状判定_*.jsonl）
    python3 scripts/fill/d4.py changes   # 第三件：按主会话的批复改已有节点和线（见 CHANGES）

每个子命令都可重跑：已经改过的不再改，补过的线不再补。改动在 change_log 末尾追加一句“数据收尾：……”。
新线编号接在全图最大的 E 编号之后。只用 Python 标准库。
"""
import json
import os
import re
import sys
from collections import OrderedDict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import lib  # noqa: E402
from lib import natural_key  # noqa: E402
from apply import group_file, ordered  # noqa: E402

MARK = "数据收尾"
JUDGE = os.path.join(lib.ROOT, "reports", "数据补全", "收尾")

# 第三轮留下的 18 个没有去路的事件里，找到站得住去路的 3 个（其余 15 个不硬连，列在交付说明里）
DEADEND_EDGES = [
    ("N7820", "促进", "N7821",
     "一次养殖疫病让一个主要养殖国当年产量减一成后，开放式网箱的病原体外溢和交叉感染成为立法焦点，禁止新建开放式网箱、改封闭式或陆基养殖的理由更充分"),
    ("N7809", "抑制", "N7810",
     "下游国家把截流争端提交国际法院、仲裁或安理会后，争端有了法律和外交渠道，双方转而对水坝或引水设施动武的可能下降"),
    ("N8336", "促进", "N2235",
     "疑似有生命的系外行星成为专用观测任务的目标后，向该恒星系统发射探测器的科学理由和公众支持随之增加，星际探测任务更容易立项"),
]


def load_files():
    out = {}
    for sub in ("nodes", "edges"):
        d = os.path.join(lib.GRAPH, sub)
        out[sub] = OrderedDict((fn, lib.read_jsonl(os.path.join(d, fn))) for fn in sorted(os.listdir(d)))
    return out


def save(files, subs=("nodes", "edges")):
    for sub in subs:
        for fn, rows in files[sub].items():
            rows.sort(key=lambda r: natural_key(r["id"]))
            lib.write_jsonl(os.path.join(lib.GRAPH, sub, fn), rows)


def append_log(rec, text):
    rec["change_log"] = (rec["change_log"] + "；" + text) if rec.get("change_log") else text


def cmd_deadend():
    files = load_files()
    node = {n["id"]: n for rows in files["nodes"].values() for n in rows}
    edges = [e for rows in files["edges"].values() for e in rows]
    have = {(e["from"], e["to"]) for e in edges}
    k = max(int(e["id"][1:]) for e in edges)
    ekeys = list(lib.Schema().stored_keys("edge"))
    added = []
    for a, rel, b, reason in DEADEND_EDGES:
        if (a, b) in have:
            continue
        ya, yb = node[a]["year"], node[b]["year"]
        if rel != "抑制" and yb < ya:
            raise SystemExit(f"{a}→{b} 年份颠倒，促进线不能颠倒")
        k += 1
        r = {"id": f"E{k}", "from": a, "relation": rel, "to": b, "reason": reason, "basis": "待补", "basis_type": "无依据",
             "counterexample": "待补", "note": ("年份颠倒；" if yb < ya else "") + "依据待补", "group": node[a]["group"],
             "purpose": "跨接", "change_log": f"{MARK}：给第三轮没有去路的事件 {a} 补的去路"}
        files["edges"].setdefault(group_file(r["group"]), []).append(ordered(r, ekeys))
        added.append(r["id"])
    save(files, ("edges",))
    print(f"补线 {len(added)}：{'、'.join(added)}")


def cmd_status():
    files = load_files()
    node = {n["id"]: n for rows in files["nodes"].values() for n in rows}
    res = []
    for fn in sorted(os.listdir(JUDGE)):
        if re.fullmatch(r"现状判定_S\d+\.jsonl", fn):
            res += lib.read_jsonl(os.path.join(JUDGE, fn))
    changed = []
    for r in res:
        if r["结果"] != "改为尚无迹象":
            continue
        n = node[r["id"]]
        if n["status"] == "尚无迹象":
            continue
        old = n.get("status_basis", "")
        n["status"] = "尚无迹象"
        n["status_basis"] = r["新依据"]
        append_log(n, f"{MARK}：现状由“已起步”改为“尚无迹象”（年份 {n['year']}，按 2040 年以后从严：{r['理由']}）；原依据：{old}")
        changed.append(r["id"])
    save(files, ("nodes",))
    print(f"改现状 {len(changed)}：{'、'.join(changed)}")


# 第三件：主会话 2026-12-13 对第三轮“改法提议表”的批复里写“改”的几条。原则：不改年份、不改挂、不合并节点。
# ("node"|"edge", 编号, 字段, 新值, 提议编号, 理由)；新值为函数时按原值算出。已经是新值的不再改。
FL = "佛罗里达州最后保险人公司保单 2026 年 3 月约 33.6 万份，比 2023 年峰值少 76%（该公司公告），美国另一主要州的最后保险人份额在缩小。"
CHANGES = [
    ("node", "N2139", "criteria", "2026 年以后，至少一次核武器在两个二十国集团成员国之间的战争中被引爆用于攻击",
     "TA0002", "收窄到两个二十国集团成员国之间的战争，与名字“大国战争”一致，并与 N7629（大国战争之外的冲突）不重叠"),
    ("node", "N7598", "status_basis",
     lambda v: v.replace("世界银行世界发展指标中撒哈拉以南非洲 2025 年城市人口占比约 45%",
                         "世界银行世界发展指标中撒哈拉以南非洲 2024 年城市人口占比约 44.2%（2026 年 2 月版数据，每年约升 0.5 个百分点）"),
     "TA0009", "第三轮核实台阶时查到的数字（世界银行世界发展指标）改正原依据里偏高的“2025 年约 45%”"),
    ("node", "N7598", "year_max", 2040, "TA0009", "按 2024 年 44.2%、每年约升 0.5 个百分点，2036 年前后才过半，年份上限放宽到 2040（年份不改）"),
    ("node", "N7612", "constraints", lambda v: v + "；2040 年达到三分之二快于粮农组织的展望（预计 2034 年约 62%、2050 年约 65%）",
     "TA0010", "注明年份快于粮农组织的展望（年份不改）"),
    ("node", "N7596", "status_basis", lambda v: v + FL, "TA0011", "补上佛罗里达州最后保险人份额缩小的一句（第三轮核实台阶时查到）"),
    ("node", "N7381", "status_basis",
     lambda v: v + "另：2025 年 11 月有 48 个纠错逻辑比特的演示；2026 年 10 月厂商公告单个逻辑比特每轮纠错错误率约 5×10⁻⁶；"
                   "有厂商路线图称 2027 年推出约 100 个逻辑比特的机器、2029 年实现容错，属厂商自述，未经独立验证。",
     "TA0012", "补 2025–2026 年的进展，写明厂商路线图是自述（年份不改）"),
    ("node", "N7375", "status_basis",
     "独立评测机构的 AA-Omniscience 测评专门度量模型答错时是否拒答（“幻觉率”=答错题中强行作答的比例）。据 2026 年 10 月 31 日发布的 v1.1 版"
     "的二手汇总：幻觉率最低的公开模型约 4%，另一模型（高推理档）约 11% 并在净得分上居首；答对率最高的模型幻觉率约 59%。"
     "是否有综合能力前三的模型达到幻觉率≤10% 待核实；未见与执业专家对照组的比较。",
     "TA0014", "按 v1.1 测评的二手汇总更新已过时的依据，保留“是否有综合能力前三的模型达到 ≤10% 待核实”"),
    ("node", "N7490", "criteria",
     lambda v: v.replace("上市前测评中七成以上使用者", "只产生运动感或平衡感的前庭电刺激不计；上市前测评中七成以上使用者"),
     "TA0018", "排除只产生运动感或平衡感的前庭电刺激（这类无创设备 2026 年已有企业发布），与“写入可辨识感觉”的本意一致"),
    ("node", "N7609", "status_basis",
     lambda v: v.replace("第三个尚未达到：", "法国统计局 2022 年人口普查一人户占全部家庭户 38.5%。第三个尚未达到："),
     "TA0019", "补上法国（第三轮起草时查到）；年份可能明显偏晚，记入交付说明的待定（年份不改）"),
    ("edge", "E18585", "relation", "前提", "TA0015", "N7429 的达成标准写明它是 N6686 同一指标的更高一档，按定义是前提；N6686 保持事件不动"),
    ("edge", "E18585", "basis_type", "按定义", "TA0015", "同上"),
    ("edge", "E18585", "basis", "按 N7429 的达成标准", "TA0015", "同上"),
    ("edge", "E19388", "relation", "前提", "TA0020", "N7692 要求按合同送电满 12 个月、平均 100 兆瓦以上，达成时必然满足 N7539，按定义是前提；用途不动"),
    ("edge", "E19388", "basis_type", "按定义", "TA0020", "同上"),
    ("edge", "E19388", "basis", "按 N7692 的达成标准", "TA0020", "同上"),
]
# 批复要补的线（已有的不重复加）
CHANGE_EDGES = [
    ("N6325", "促进", "N7657", "跨接", "TA0013",
     "经本人同意、长期运行的数字人格过十万个，是经认证的真人原型数字人格累计过千万的早期量级；早期规模积累的用户、制作流程和认证需求推动后来的大规模认证",
     "待补", "无依据"),
    ("N7388", "促进", "N5729", "跨接", "TA0016",
     "先进制程主要产区早年因冲突或封锁停产三个月以上，暴露了封锁这一手段对芯片供应的打击效果，长期战争中产区更可能再被封锁、停产更久",
     "待补", "无依据"),
    ("N7691", "促进", "N4133", "跨接", "TA0021",
     "N7691 达成即满足 N4133 的采矿设施一档：无人采掘处理系统连续作业 12 个月，就是一处无人驻留的地外采矿设施连续运行满一年；"
     "N4133 也可由冶炼或发电设施达成，所以是促进而不是前提（主会话更正批复）",
     "待补", "无依据"),
]


def short(v, n=80):
    s = str(v)
    return s if len(s) <= n else s[:n] + "……"


def cmd_changes():
    files = load_files()
    node = {n["id"]: n for rows in files["nodes"].values() for n in rows}
    edge = {e["id"]: e for rows in files["edges"].values() for e in rows}
    done = []
    for kind, rid, key, val, ta, why in CHANGES:
        rec = node[rid] if kind == "node" else edge[rid]
        old = rec.get(key)
        new = val(old) if callable(val) else val
        if new == old or (callable(val) and MARK in rec.get("change_log", "") and ta in rec.get("change_log", "") and key in rec.get("change_log", "")):
            continue
        rec[key] = new
        append_log(rec, f"{MARK}：{ta}（主会话批复）{key} 原为“{short(old)}”，改为“{short(new)}”；理由：{why}")
        done.append(f"{ta} {rid}.{key}")
    edges = [e for rows in files["edges"].values() for e in rows]
    have = {(e["from"], e["to"]) for e in edges}
    k = max(int(e["id"][1:]) for e in edges)
    ekeys = list(lib.Schema().stored_keys("edge"))
    for a, rel, b, purpose, ta, reason, basis, btype in CHANGE_EDGES:
        if (a, b) in have:
            continue
        if node[b]["year"] < node[a]["year"]:
            raise SystemExit(f"{a}→{b} 年份颠倒")
        k += 1
        r = {"id": f"E{k}", "from": a, "relation": rel, "to": b, "reason": reason, "basis": basis, "basis_type": btype,
             "counterexample": "待补", "note": "依据待补", "group": node[a]["group"], "purpose": purpose,
             "change_log": f"{MARK}：{ta}（主会话批复）补线"}
        files["edges"].setdefault(group_file(r["group"]), []).append(ordered(r, ekeys))
        done.append(f"{ta} {a}→{b}（{r['id']}）")
    for sub in ("nodes", "edges"):
        for fn in files[sub]:
            files[sub][fn] = [ordered(x, list(lib.Schema().stored_keys("node" if sub == "nodes" else "edge"))) for x in files[sub][fn]]
    save(files)
    print(f"改动 {len(done)}：" + "；".join(done))


if __name__ == "__main__":
    cmds = {"deadend": cmd_deadend, "status": cmd_status, "changes": cmd_changes}
    if len(sys.argv) < 2 or sys.argv[1] not in cmds:
        print(__doc__)
        sys.exit(1)
    cmds[sys.argv[1]]()
