"""Dump a compact reading sheet for every Z01–Z12 node, grouped by legacy code and by ladder.

    python3 scripts/taxonomy/z_context.py OUTDIR

Used as the reading material for the manual reclassification behind data/taxonomy/reclass_z.csv.
For each node it prints: type, category, group, ladder (所属门槛 and 阶梯序号), name, 达成标准,
the directions its graph neighbours sit in, and the names of up to five neighbours.
Writes one text file per legacy code (Z01.txt … Z12.txt). Read-only on sources/.
"""
import collections
import os
import sys

from common import ROOT, load_nodes_edges

def main(outdir):
    nodes, edges = load_nodes_edges()
    byid = {n["编号"]: n for n in nodes}
    nbrs = collections.defaultdict(list)
    for e in edges:
        a, b = e["起点编号"], e["终点编号"]
        nbrs[a].append((b, "→", e["关系"]))
        nbrs[b].append((a, "←", e["关系"]))
    z = [n for n in nodes if str(n["年表技术方向"]).startswith("Z")]
    os.makedirs(outdir, exist_ok=True)
    by_code = collections.defaultdict(list)
    for n in z:
        by_code[n["年表技术方向"]].append(n)

    def line(n):
        c = collections.Counter(byid[m]["年表技术方向"] for m, _, _ in nbrs[n["编号"]] if m in byid)
        nd = " ".join(f"{k}×{v}" for k, v in c.most_common(6))
        nn = "；".join(f"{d}{rel}{m} {byid[m]['名字'][:18]}[{byid[m]['年表技术方向']}]" for m, d, rel in nbrs[n["编号"]][:5] if m in byid)
        crit = (n["达成标准"] or "").replace("\n", " ")[:110]
        lad = n["所属门槛"] or "-"
        if n["阶梯序号"]:
            lad += f"#{n['阶梯序号']}"
        return (f"{n['编号']}｜{n['节点类型']}｜{n['类别']}｜组{str(n['所属组']).split(' ')[0]}｜梯:{lad}｜{n['名字']}｜标准:{crit}"
                f"｜邻方向:{nd}｜邻居:{nn}")

    for code, ns in sorted(by_code.items()):
        ids = {n["编号"] for n in ns}
        tracks = collections.OrderedDict()
        for n in ns:
            key = n["编号"] if n["节点类型"] == "门槛" else (n["所属门槛"] or "-")
            if key not in ids:
                key = "方向轨道:" + str(key)
            tracks.setdefault(key, [])
        for n in ns:
            key = n["编号"] if n["节点类型"] == "门槛" else (n["所属门槛"] or "-")
            if key not in ids:
                key = "方向轨道:" + str(key)
            tracks[key].append(n)
        out = []
        for key, members in tracks.items():
            members.sort(key=lambda n: (n["节点类型"] != "门槛", float(n["阶梯序号"] or 0), n["编号"]))
            out.append(f"## 阶梯 {key}（{len(members)} 个）")
            out += [line(n) for n in members]
            out.append("")
        with open(os.path.join(outdir, f"{code}.txt"), "w", encoding="utf-8") as f:
            f.write("\n".join(out))
        print(code, len(ns), "nodes,", len(tracks), "ladders")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "/tmp/z_context")
