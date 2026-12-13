"""Review material for the node labels (directions_secondary, skills) in data/taxonomy/node_labels.csv.

    python3 scripts/taxonomy/build_label_review.py      (also run by build_deliverables.py)

Inputs (read-only):
    data/taxonomy/node_labels.csv, data/taxonomy/taxonomy.json, data/graph/nodes/*.jsonl
    deliverables/节点标签判据.md              optional: the written criteria every batch used, quoted in the review
    deliverables/节点标签_独立复判样本.tsv     optional: an independent second labelling of the self-check sample
Outputs (not committed; deliverables/ is git-ignored):
    deliverables/节点标签验收.xlsx            one row per node, plus usage counts
    deliverables/节点标签验收材料.md          distribution, self-check agreement, the robotics figure, doubts

Deterministic: the same inputs give byte-identical outputs.
"""
import collections
import csv
import glob
import json
import os
import random
import re

import openpyxl

from common import LEGACY, ROOT, load_labels, load_taxonomy, node_key, split_list
from xlsx_util import save_deterministic, write_table

OUT_XLSX = os.path.join(ROOT, "deliverables/节点标签验收.xlsx")
OUT_MD = os.path.join(ROOT, "deliverables/节点标签验收材料.md")
CRITERIA_MD = os.path.join(ROOT, "deliverables/节点标签判据.md")
SECOND_TSV = os.path.join(ROOT, "deliverables/节点标签_独立复判样本.tsv")
SAMPLE_SEED = 20261212
SAMPLE_SIZE = 200
ROBOT_RE = re.compile(r"机器人|具身|人形")
ROBOT_SKILL_DISCIPLINE = "DISC07"  # 机械与控制工程：K30–K33


def load_graph_nodes():
    nodes = []
    for path in sorted(glob.glob(os.path.join(ROOT, "data/graph/nodes/*.jsonl"))):
        with open(path, encoding="utf-8") as f:
            nodes += [json.loads(x) for x in f if x.strip()]
    return {n["id"]: n for n in nodes}


def self_check_sample(ids):
    """The fixed random sample used for the independent second labelling."""
    return sorted(random.Random(SAMPLE_SEED).sample(sorted(ids, key=node_key), SAMPLE_SIZE), key=node_key)


def jaccard(a, b):
    a, b = set(a), set(b)
    return 1.0 if not a and not b else len(a & b) / len(a | b)


def agreement(mine, second):
    """mine, second: {id: (secondary list, skills list)} over the same ids. Returns per-field statistics."""
    out = {}
    for k, name in ((0, "副方向"), (1, "技能")):
        ids = sorted(second, key=node_key)
        exact = sum(1 for i in ids if set(mine[i][k]) == set(second[i][k]))
        overlap = sum(1 for i in ids if (not mine[i][k] and not second[i][k]) or set(mine[i][k]) & set(second[i][k]))
        jac = sum(jaccard(mine[i][k], second[i][k]) for i in ids) / len(ids)
        # Per-code agreement: how often a code one side gave is also given by the other side.
        pairs = sum(len(set(mine[i][k]) & set(second[i][k])) for i in ids)
        given_mine = sum(len(set(mine[i][k])) for i in ids)
        given_second = sum(len(set(second[i][k])) for i in ids)
        out[name] = {"n": len(ids), "exact": exact, "overlap": overlap, "jaccard": jac,
                     "precision_vs_second": pairs / given_mine if given_mine else 1.0,
                     "recall_vs_second": pairs / given_second if given_second else 1.0}
    return out


def robot_figure(nodes, lab, skill_disc):
    """Nodes whose name or criteria mention robots/embodiment/humanoids but whose main direction is outside R."""
    hits = [i for i, n in nodes.items() if i in lab and ROBOT_RE.search(n.get("name", "") + n.get("criteria", "")) and not n["direction"].startswith("R")]
    with_r = [i for i in hits if any(d.startswith("R") for d in split_list(lab[i]["副方向"]))]
    with_sk = [i for i in hits if any(skill_disc.get(s) == ROBOT_SKILL_DISCIPLINE for s in split_list(lab[i]["技能"]))]
    either = sorted(set(with_r) | set(with_sk), key=node_key)
    return {"hits": sorted(hits, key=node_key), "with_r": with_r, "with_skill": with_sk, "either": either}


def load_second():
    if not os.path.exists(SECOND_TSV):
        return None
    with open(SECOND_TSV, encoding="utf-8", newline="") as f:
        rows = list(csv.DictReader(f, delimiter="\t"))
    return {r["编号"]: (split_list(r["副方向"]), split_list(r["技能"])) for r in rows}


def md_cell(s):
    return str(s if s is not None else "").replace("|", "／").replace("\n", " ")


def build():
    tax = load_taxonomy()
    dirs = {d["id"]: d for d in tax["directions"]}
    skills = {s["id"]: s for s in tax["skills"]}
    skill_disc = {s["id"]: s["discipline"] for s in tax["skills"]}
    rows = load_labels()
    if rows is None:
        return False
    lab = {r["编号"]: r for r in rows}
    nodes = load_graph_nodes()  # may include nodes added after the labelling round; only labelled ones are reported
    dname = lambda codes: "、".join(f"{c} {dirs[c]['title']}" for c in codes)
    sname = lambda codes: "、".join(f"{c} {skills[c]['title']}" for c in codes)

    sec_n = collections.Counter(len(split_list(r["副方向"])) for r in rows)
    sk_n = collections.Counter(len(split_list(r["技能"])) for r in rows)
    conf = collections.Counter(r["把握"] for r in rows)
    main_use = collections.Counter(nodes[i]["direction"] for i in lab)
    sec_use = collections.Counter(d for r in rows for d in split_list(r["副方向"]))
    sk_use = collections.Counter(s for r in rows for s in split_list(r["技能"]))
    no_skill = sorted((i for i, r in lab.items() if not split_list(r["技能"])), key=node_key)
    doubts = [r for r in rows if r["主方向疑问"]]
    robot = robot_figure(nodes, lab, skill_disc)
    second = load_second()

    # ------------------------------------------------------------ xlsx
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "节点标签"
    out = []
    for r in rows:
        n = nodes[r["编号"]]
        d = n["direction"]
        out.append([r["编号"], n["name"], n["group"], n["node_type"], d, dirs[d]["title"],
                    "Z 类复判" if n.get("direction_original") in LEGACY else ("疑问复核改过" if (r.get("疑问处理") or "").startswith("改为") else "原有"), dname(split_list(r["副方向"])),
                    sname(split_list(r["技能"])), r["把握"], r["理由"], r["主方向疑问"], r.get("疑问处理", ""), n.get("criteria", "")])
    write_table(ws, ["编号", "名字", "所属组", "节点类型", "主方向", "主方向名称", "主方向来源", "副方向", "技能", "把握", "理由",
                     "主方向疑问", "疑问处理", "达成标准"], out, [9, 36, 14, 8, 7, 20, 10, 36, 44, 6, 36, 30, 40, 60],
                wrap_cols=(1, 7, 8, 10, 11, 12))
    ws.freeze_panes = "C2"
    ws = wb.create_sheet("方向使用次数")
    out = [[d["id"], d["title"], "产业线" if d["line"] == "industry" else "社会议题线", main_use.get(d["id"], 0),
            sec_use.get(d["id"], 0), main_use.get(d["id"], 0) + sec_use.get(d["id"], 0)] for d in tax["directions"]]
    write_table(ws, ["方向编号", "方向名称", "线", "作主方向的节点数", "作副方向的节点数", "合计"], out, [10, 28, 12, 14, 14, 10])
    ws = wb.create_sheet("技能使用次数")
    out = [[s["id"], s["title"], s["discipline"], sk_use.get(s["id"], 0)] for s in tax["skills"]]
    write_table(ws, ["技能编号", "技能名称", "所属学科", "使用的节点数"], out, [10, 26, 10, 14])
    if second is not None:
        ws = wb.create_sheet("自查样本")
        out = []
        for i in sorted(second, key=node_key):
            a, b = (split_list(lab[i]["副方向"]), split_list(lab[i]["技能"])), second[i]
            out.append([i, nodes[i]["name"], nodes[i]["direction"], "、".join(a[0]), "、".join(b[0]),
                        "是" if set(a[0]) == set(b[0]) else "否", "、".join(a[1]), "、".join(b[1]), "是" if set(a[1]) == set(b[1]) else "否"])
        write_table(ws, ["编号", "名字", "主方向", "副方向（本次）", "副方向（独立复判）", "副方向一致", "技能（本次）", "技能（独立复判）", "技能一致"],
                    out, [9, 36, 7, 18, 18, 8, 22, 22, 8], wrap_cols=(1,))
    save_deterministic(wb, OUT_XLSX)

    # ------------------------------------------------------------ markdown
    N = len(rows)
    L = []
    w = L.append
    w("# 节点标签验收材料：副方向与技能")
    w("")
    w("由 `scripts/taxonomy/build_label_review.py` 从 `data/taxonomy/node_labels.csv` 和图数据生成。逐节点清单见同目录的 `节点标签验收.xlsx`（可筛选）。")
    w("")
    w("## 1. 概况")
    w("")
    has_sec = N - sec_n[0]
    w(f"- 节点 {N} 个，全部标注。有副方向的 {has_sec} 个（{has_sec / N:.1%}）。")
    w("- 副方向个数：" + "，".join(f"{k} 个的 {sec_n[k]} 个节点" for k in sorted(sec_n)) + "。")
    w("- 技能个数：" + "，".join(f"{k} 个的 {sk_n[k]} 个节点" for k in sorted(sk_n)) + "。")
    w(f"- 没有任何技能的节点：{len(no_skill)} 个" + (f"（{'、'.join(no_skill)}）" if no_skill else "") + "。")
    w(f"- 把握：高 {conf['高']}，中 {conf['中']}，低 {conf['低']}。不是高的都写了理由，见 xlsx 的“理由”栏。")
    w(f"- 平均每个节点 {sum(k * v for k, v in sec_n.items()) / N:.2f} 个副方向、{sum(k * v for k, v in sk_n.items()) / N:.2f} 个技能。")
    w("")
    w("## 2. 自查：独立复判的一致率")
    w("")
    if second is None:
        w(f"（独立复判样本 `{os.path.relpath(SECOND_TSV, ROOT)}` 不在本工作区，跳过。）")
    else:
        ag = agreement({i: (split_list(lab[i]["副方向"]), split_list(lab[i]["技能"])) for i in second}, second)
        w(f"按随机种子 {SAMPLE_SEED} 从全部节点里抽 {SAMPLE_SIZE} 个，交给一个没看过本次标签的子代理按同一份判据独立再标一次。")
        w("")
        w("| 字段 | 完全一致 | 至少有一个相同（或都为空） | 平均 Jaccard | 本次给的编号里复判也给了的比例 | 复判给的编号里本次也给了的比例 |")
        w("|---|---|---|---|---|---|")
        for name, a in ag.items():
            w(f"| {name} | {a['exact']}/{a['n']}（{a['exact'] / a['n']:.0%}） | {a['overlap']}/{a['n']}（{a['overlap'] / a['n']:.0%}） | {a['jaccard']:.2f} | {a['precision_vs_second']:.0%} | {a['recall_vs_second']:.0%} |")
        w("")
        w("不一致的例子（各取前 12 个，按编号）：")
        w("")
        w("| 编号 | 名字 | 主方向 | 字段 | 本次 | 独立复判 |")
        w("|---|---|---|---|---|---|")
        for k, name in ((0, "副方向"), (1, "技能")):
            shown = 0
            for i in sorted(second, key=node_key):
                a = split_list(lab[i]["副方向" if k == 0 else "技能"])
                b = second[i][k]
                if set(a) != set(b) and shown < 12:
                    w(f"| {i} | {md_cell(nodes[i]['name'])} | {nodes[i]['direction']} | {name} | {'、'.join(a) or '（空）'} | {'、'.join(b) or '（空）'} |")
                    shown += 1
        w("")
    w("## 3. 专项：讲机器人、具身、人形但主方向不在机器人主线的节点")
    w("")
    h = len(robot["hits"])
    w(f"名字或达成标准里出现“机器人”“具身”“人形”、主方向不以 R 开头的节点共 {h} 个。其中带 R 开头副方向的 {len(robot['with_r'])} 个，"
      f"带机械与控制工程类技能（K30–K33）的 {len(robot['with_skill'])} 个，两者至少有一个的 {len(robot['either'])} 个"
      + (f"（{len(robot['either']) / h:.0%}）" if h else "") + "。")
    rest = [i for i in robot["hits"] if i not in set(robot["either"])]
    w("")
    w(f"两者都没有的 {len(rest)} 个节点（按判据，机器人只是背景、陈述的是别的事时不加）：")
    w("")
    w("| 编号 | 名字 | 主方向 | 副方向 | 技能 |")
    w("|---|---|---|---|---|")
    for i in rest:
        w(f"| {i} | {md_cell(nodes[i]['name'])} | {nodes[i]['direction']} | {lab[i]['副方向']} | {lab[i]['技能']} |")
    w("")
    w("## 4. 主方向疑问及处理")
    w("")
    handled = collections.Counter((r.get("疑问处理") or "未处理").split(" ")[0].split("：")[0] for r in doubts)
    w(f"标注时发现主方向可能放错的节点 {len(doubts)} 个。疑问复核（独立判定后裁定）的结果："
      + "，".join(f"{k} {v} 个" for k, v in sorted(handled.items())) + "。处理结果写在 node_labels.csv 的“疑问处理”栏。")
    w("")
    w("| 编号 | 名字 | 现主方向 | 疑问 | 处理 |")
    w("|---|---|---|---|---|")
    for r in doubts:
        n = nodes[r["编号"]]
        w(f"| {r['编号']} | {md_cell(n['name'])} | {n['direction']} {dirs[n['direction']]['title']} | {md_cell(r['主方向疑问'])} | {md_cell(r.get('疑问处理', ''))} |")
    w("")
    w("## 5. 每个方向被用了多少次")
    w("")
    w("| 方向 | 作主方向 | 作副方向 |")
    w("|---|---|---|")
    for d in tax["directions"]:
        w(f"| {d['id']} {d['title']} | {main_use.get(d['id'], 0)} | {sec_use.get(d['id'], 0)} |")
    w("")
    w("## 6. 每个技能被用了多少次")
    w("")
    w("| 技能 | 节点数 |")
    w("|---|---|")
    for s in tax["skills"]:
        w(f"| {s['id']} {s['title']} | {sk_use.get(s['id'], 0)} |")
    w("")
    w("## 7. 判据")
    w("")
    if os.path.exists(CRITERIA_MD):
        with open(CRITERIA_MD, encoding="utf-8") as f:
            body = f.read().rstrip("\n")
        w("各批次共用的成文判据（原文）：")
        w("")
        w(re.sub(r"^(#+) ", lambda m: "#" * (len(m.group(1)) + 2) + " ", body, flags=re.M))
    else:
        w(f"（判据原文 `{os.path.relpath(CRITERIA_MD, ROOT)}` 不在本工作区。）")
    w("")
    with open(OUT_MD, "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(L))
    return True


def main():
    os.makedirs(os.path.join(ROOT, "deliverables"), exist_ok=True)
    if build():
        print("wrote", os.path.relpath(OUT_XLSX, ROOT))
        print("wrote", os.path.relpath(OUT_MD, ROOT))
    else:
        print("node_labels.csv 不存在，跳过节点标签验收材料")


if __name__ == "__main__":
    main()
