"""主题覆盖：用外部主题清单（topics.json）检查图里有没有覆盖；另为分领域审读写出每个方向的节点清单。"""
import json
import os
import re
from collections import Counter

from common import OUT_DIR, natural_key

HERE = os.path.dirname(os.path.abspath(__file__))

# 分领域审读的分组（按产业主线或议题大类）
GROUPS = {
    "甲_算力数据软件模型": ["SECTORC", "SECTORD", "SECTORP", "SECTORM"],
    "乙_智能体机器人工程科学": ["SECTORT", "SECTORR", "SECTORE", "SECTORF"],
    "丙_应用社会智能治理": ["SECTORA", "SECTORS", "SECTORG"],
    "丁_经济生命资源": ["ZA", "ZB", "ZC"],
    "戊_格局政治秩序": ["ZD", "ZE"],
}


def level(n):
    if n == 0:
        return "无"
    if n < 5:
        return "很薄（1–4）"
    if n < 15:
        return "薄（5–14）"
    return "有（≥15）"


def run(d, out):
    spec = json.load(open(os.path.join(HERE, "topics.json"), encoding="utf-8"))
    rows = []
    hit_ids = {}
    for t in spec["主题"]:
        rx = re.compile(t["正则"])
        ns = [n for n in d.nodes if rx.search(n["name"] + "\n" + n["criteria"])]
        hit_ids[t["主题"]] = [n["id"] for n in ns]
        thr = sum(1 for n in ns if n["node_type"] == "门槛")
        late = sum(1 for n in ns if n["year"] >= 2041)
        dirs = Counter(n["direction"] for n in ns).most_common(3)
        ex = "；".join(f"{n['id']} {n['name']}" for n in sorted(ns, key=lambda n: (n["year"], natural_key(n["id"])))[:3])
        rows.append([t["领域"], t["主题"], level(len(ns)), len(ns), thr, late,
                     min((n["year"] for n in ns), default=""), max((n["year"] for n in ns), default=""),
                     "、".join(f"{k}({v})" for k, v in dirs), "、".join(t["建议方向"]), ex, t["正则"]])
    out.table("主题_外部清单覆盖", ["领域", "主题", "覆盖", "命中节点", "其中门槛", "2041年后", "最早年份", "最晚年份",
                              "命中最多的主方向", "建议挂靠方向", "例子（最早的三个）", "正则"], rows,
              "按 topics.json 的正则在名字和达成标准里找；命中只说明出现相关字眼，要人看例子确认")
    out.num("覆盖.主题数", len(rows))
    out.num("覆盖.分档", dict(Counter(r[2] for r in rows)))
    out.num("覆盖.无", [r[1] for r in rows if r[3] == 0])
    out.num("覆盖.很薄", [[r[1], r[3]] for r in rows if 0 < r[3] < 5])
    out.num("覆盖.有但无后期", [[r[1], r[3]] for r in rows if r[3] >= 5 and r[5] == 0])
    d._topic_hits = hit_ids

    # 分领域审读材料：每个方向的主方向节点（按年份）
    mdir = os.path.join(OUT_DIR, "方向节点清单")
    os.makedirs(mdir, exist_ok=True)
    for fn in os.listdir(mdir):
        os.remove(os.path.join(mdir, fn))
    for g, secs in GROUPS.items():
        lines = []
        for sid in secs:
            lines.append(f"# {sid} {d.sector_title(sid)}")
            for did in sorted([x for x in d.directions if d.directions[x]["sector"] == sid], key=natural_key):
                ns = sorted([n for n in d.nodes if n["direction"] == did], key=lambda n: (n["year"], natural_key(n["id"])))
                nsec = sum(1 for n in d.nodes if did in n.get("directions_secondary", []))
                lines.append(f"## {did} {d.direction_title(did)}（主方向 {len(ns)} 个，另有 {nsec} 个节点把它作副方向）")
                for n in ns:
                    lines.append(f"{n['id']}\t{n['year']}\t{n['node_type']}\t{n['name']}")
            lines.append("")
        with open(os.path.join(mdir, f"{g}.txt"), "w", encoding="utf-8") as f:
            f.write("\n".join(lines) + "\n")
    # 全图节点名清单（审读时查重用）
    with open(os.path.join(mdir, "全部节点名.txt"), "w", encoding="utf-8") as f:
        for n in d.nodes:
            f.write(f"{n['id']}\t{n['year']}\t{n['node_type']}\t{n['direction']}\t{n['name']}\n")
