"""数据补全第三轮：分批，并给起草子代理准备材料。

    python3 scripts/fill/prep3.py            # 起草材料
    python3 scripts/fill/prep3.py --revise   # 复核以后：修订材料（reports/数据补全/第三轮/修订材料/G3-NN.json）

对象：第二轮进图的门槛（按 proposals/id_map.json 认）里，要补台阶的（2031 年以后、未达成、还没有台阶）
和要补事件的（还没有挂事件的），两者的并集。按所属组、编号排序后每批约 14 个，批次名 D3-01、D3-02……
写 reports/数据补全/第三轮/起草材料/D3-NN.json（不进 git）：每个门槛的字段、来线去线、已挂的台阶和事件、
要补什么，以及名字最像的、年份更早的已有节点（可能已经是它的中间档）。只用 Python 标准库，结果确定。
"""
import json
import os
import sys
from collections import defaultdict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import lib  # noqa: E402
from lib import Graph, natural_key  # noqa: E402

OUT = os.path.join(lib.ROOT, "reports", "数据补全", "第三轮", "起草材料")
PER_BATCH = 14
KEYS = ("id", "name", "criteria", "year", "year_min", "year_max", "status", "status_basis", "category", "scope", "direction",
        "directions_secondary", "skills", "group", "home_ending", "granularity", "credibility", "perspective", "constraints", "impact")


def targets(G):
    idm = lib.load_json(os.path.join(lib.PROP, "id_map.json"))
    new = set(idm["nodes"].values())
    hang = defaultdict(list)
    for n in G.nodes:
        if n.get("threshold"):
            hang[n["threshold"]].append(n)
    out = []
    for n in G.nodes:
        if n["id"] not in new or n.get("node_type") != "门槛":
            continue
        ms = [x for x in hang[n["id"]] if x.get("node_type") == "里程碑"]
        ev = [x for x in hang[n["id"]] if x.get("node_type") == "事件"]
        need_l = not ms and n["year"] >= 2031 and n.get("status") != "已达成"
        need_e = not ev
        if need_l or need_e:
            out.append((n, need_l, need_e, ms, ev))
    gorder = {g: i for i, g in enumerate(lib.Schema().values("group"))}
    out.sort(key=lambda t: (gorder.get(t[0]["group"], 99), natural_key(t[0]["id"])))
    return out


def main():
    nodes, edges, endings = lib.load_base(lib.PROP3)
    G = Graph(nodes, edges, endings)
    reach = G.reach_pp()
    pool = lib.pool_of([n for n in G.nodes])
    tg = targets(G)
    batches = [tg[i:i + PER_BATCH] for i in range(0, len(tg), PER_BATCH)]
    os.makedirs(OUT, exist_ok=True)
    for bi, b in enumerate(batches, 1):
        items = []
        for n, need_l, need_e, ms, ev in b:
            rec = {k: n.get(k) for k in KEYS if n.get(k) not in (None, "", [])}
            rec["要补"] = [x for x, f in (("台阶", need_l), ("事件", need_e)) if f]
            if not need_l:
                rec["不补台阶的原因"] = "已有台阶" if ms else ("已达成" if n.get("status") == "已达成" else "年份早（2030 年以前）")
            rec["来线"] = [f"{e['id']} {e['from']} {G.name(e['from'])}（{G.node[e['from']]['year']}）—{e['relation']}→ ：{e['reason']}"
                         for e in G.inn[n["id"]]]
            rec["去线"] = [f"{e['id']} —{e['relation']}→ {e['to']} {G.name(e['to'])}（{G.node[e['to']]['year']}）：{e['reason']}"
                         for e in G.out[n["id"]]]
            rec["已挂的事件"] = [f"{x['id']} {x.get('event_type')} {x['year']} {x['name']}" for x in ev]
            rec["能到的终局"] = [f"{e}（{reach[e][n['id']]} 跳）" for e in sorted(reach, key=natural_key) if n["id"] in reach[e]]
            sims = lib.similar(n["name"], n.get("criteria", ""), pool, top=8)
            rec["名字最像的已有节点"] = [f"{pid} {G.node[pid]['node_type']} {G.node[pid]['year']} {G.node[pid]['name']}（{sn:.2f}/{sc:.2f}）"
                                  for pid, sn, sc in sims if pid != n["id"]]
            items.append(rec)
        name = f"D3-{bi:02d}"
        with open(os.path.join(OUT, name + ".json"), "w", encoding="utf-8") as f:
            json.dump({"批次": name, "门槛": items}, f, ensure_ascii=False, indent=1)
            f.write("\n")
        print(name, len(items), "要补台阶", sum(1 for x in items if "台阶" in x["要补"]), "要补事件", sum(1 for x in items if "事件" in x["要补"]),
              items[0]["group"], "…", items[-1]["group"])
    print(f"共 {len(tg)} 个门槛，{len(batches)} 批")


REV_OUT = os.path.join(lib.ROOT, "reports", "数据补全", "第三轮", "修订材料")
GROUPS = [["D3-00", "D3-01", "D3-02"], ["D3-03", "D3-04"], ["D3-05", "D3-06"], ["D3-07", "D3-08"], ["D3-09", "D3-10"],
          ["D3-11", "D3-12"], ["D3-13", "D3-14"], ["D3-15", "D3-16"]]


def revise_materials():
    """修订材料：每组若干批，列出复核为有保留或不合格的节点，带复核意见和本节点各条线的 TE → 草稿编号对照。"""
    prop = lib.load_proposals(lib.PROP3)
    by_node = defaultdict(list)
    for e in prop["edges"]:
        for x in (e["from"], e["to"]):
            by_node[x].append(e)
    os.makedirs(REV_OUT, exist_ok=True)
    for gi, bs in enumerate(GROUPS, 1):
        items = []
        for n in prop["nodes"]:
            if n.get("_batch") not in bs:
                continue
            rv = n.get("_review") or {}
            c = rv.get("结论", "")
            if c == "合格":
                continue
            items.append({
                "T": n["id"], "草稿编号": n["_local"], "类别": "改写后重判" if not c.startswith("合格") else "有保留：照意见改",
                "类型": n.get("node_type"), "所属门槛": n.get("threshold"), "名字": n.get("name"), "达成标准": n.get("criteria"),
                "现状": n.get("status"), "复核": rv, "起草建议": n.get("_advice", ""),
                "线": [f"{e['id']}={e.get('_local', '')}：{e['from']} —{e['relation']}·{e.get('purpose', '')}→ {e['to']}" for e in by_node[n["id"]]],
            })
        name = f"G3-{gi:02d}"
        with open(os.path.join(REV_OUT, name + ".json"), "w", encoding="utf-8") as f:
            json.dump({"组": name, "批次": bs, "节点": items}, f, ensure_ascii=False, indent=1)
            f.write("\n")
        print(name, "、".join(bs), len(items), "个节点要修订（其中改写后重判", sum(1 for x in items if x["类别"] == "改写后重判"), "个）")


if __name__ == "__main__":
    if "--revise" in sys.argv:
        revise_materials()
    else:
        main()
