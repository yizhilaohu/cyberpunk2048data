"""一、结构：度分布、枢纽、无入线无出线、跨组跨主线、连通性、桥、环、长线。"""
import sys
from collections import Counter, defaultdict

from common import RELATIONS, TYPES, median, natural_key, pct, quantile


def scc(nodes, adj):
    """Tarjan 强连通分量，迭代写法；返回分量列表（每个分量内按编号排序）。"""
    index = {}
    low = {}
    on = set()
    stack = []
    comps = []
    counter = [0]
    for root in nodes:
        if root in index:
            continue
        work = [(root, iter(adj.get(root, ())))]
        index[root] = low[root] = counter[0]
        counter[0] += 1
        stack.append(root)
        on.add(root)
        while work:
            v, it = work[-1]
            advanced = False
            for w in it:
                if w not in index:
                    index[w] = low[w] = counter[0]
                    counter[0] += 1
                    stack.append(w)
                    on.add(w)
                    work.append((w, iter(adj.get(w, ()))))
                    advanced = True
                    break
                elif w in on:
                    low[v] = min(low[v], index[w])
            if advanced:
                continue
            work.pop()
            if work:
                low[work[-1][0]] = min(low[work[-1][0]], low[v])
            if low[v] == index[v]:
                comp = []
                while True:
                    w = stack.pop()
                    on.discard(w)
                    comp.append(w)
                    if w == v:
                        break
                comps.append(sorted(comp, key=natural_key))
    return comps


def components(nodes, und):
    seen = set()
    comps = []
    for s in nodes:
        if s in seen:
            continue
        comp = [s]
        seen.add(s)
        i = 0
        while i < len(comp):
            for w in und[comp[i]]:
                if w not in seen:
                    seen.add(w)
                    comp.append(w)
            i += 1
        comps.append(sorted(comp, key=natural_key))
    comps.sort(key=lambda c: (-len(c), natural_key(c[0])))
    return comps


def bridges(nodes, edges):
    """无向多重图里的桥（Tarjan，迭代）。edges: [(eid, a, b)]。返回桥的 eid 列表。"""
    adj = defaultdict(list)
    for eid, a, b in edges:
        adj[a].append((b, eid))
        adj[b].append((a, eid))
    disc, low = {}, {}
    t = [0]
    out = []
    for root in nodes:
        if root in disc:
            continue
        disc[root] = low[root] = t[0]
        t[0] += 1
        work = [(root, None, iter(adj[root]))]
        while work:
            v, pe, it = work[-1]
            adv = False
            for w, eid in it:
                if eid == pe:
                    continue
                if w not in disc:
                    disc[w] = low[w] = t[0]
                    t[0] += 1
                    work.append((w, eid, iter(adj[w])))
                    adv = True
                    break
                low[v] = min(low[v], disc[w])
            if adv:
                continue
            work.pop()
            if work:
                u = work[-1][0]
                low[u] = min(low[u], low[v])
                if low[v] > disc[u]:
                    out.append(pe)
    return sorted(out, key=natural_key)


def run(d, out):
    ids = [n["id"] for n in d.nodes]
    nodes = d.nodes
    indeg = {i: len(d.in_edges[i]) for i in ids}
    outdeg = {i: len(d.out_edges[i]) for i in ids}
    deg = {i: indeg[i] + outdeg[i] for i in ids}

    # 度分布
    rows = []
    for t in TYPES + ["全部"]:
        ns = [n["id"] for n in nodes if t == "全部" or n["node_type"] == t]
        di = [indeg[i] for i in ns]
        do = [outdeg[i] for i in ns]
        dt = [deg[i] for i in ns]
        rows.append([t, len(ns), median(di), median(do), median(dt), round(sum(dt) / len(dt), 2), quantile(dt, 0.9), max(dt),
                     sum(1 for x in di if x == 0), sum(1 for x in do if x == 0), sum(1 for x in dt if x == 1), sum(1 for x in dt if x == 2)])
    out.table("结构_度分布x类型", ["类型", "节点数", "入度中位", "出度中位", "总度中位", "总度平均", "总度P90", "最大", "无入线", "无出线", "只有1条线", "只有2条线"], rows)
    out.num("结构.总度中位", rows[-1][4])
    out.num("结构.总度最大", rows[-1][7])
    out.num("结构.无入线", rows[-1][8])
    out.num("结构.无出线", rows[-1][9])
    out.num("结构.只有1条线", rows[-1][10])
    hist = Counter(deg.values())
    out.table("结构_总度直方图", ["总度", "节点数"], sorted(hist.items()))

    # 无入线 / 无出线 的节点画像
    term = set(d.terminal_of)
    no_in = [n for n in nodes if indeg[n["id"]] == 0]
    no_out = [n for n in nodes if outdeg[n["id"]] == 0]
    out.table("结构_无入线节点", ["编号", "名字", "类型", "来源做法", "年份", "现状", "出线数"],
              [[n["id"], n["name"], n["node_type"], n.get("origin", ""), n["year"], n["status"], outdeg[n["id"]]] for n in no_in])
    out.num("结构.无入线x现状", dict(Counter(n["status"] for n in no_in)))
    out.num("结构.无出线且非终点", sum(1 for n in no_out if n["id"] not in term))
    # 只有抑制或无前提促进来路
    no_pp_in = [n for n in nodes if not any(e["relation"] in ("前提", "促进") for e in d.in_edges[n["id"]])]
    out.num("结构.无前提促进来路", len(no_pp_in))
    out.num("结构.无前提促进来路x现状", dict(Counter(n["status"] for n in no_pp_in)))

    # 枢纽
    hubs = sorted(ids, key=lambda i: (-deg[i], natural_key(i)))[:40]
    out.table("结构_枢纽前40", ["编号", "名字", "类型", "年份", "主方向", "入度", "出度", "总度", "出线里促进", "出线里抑制"],
              [[i, d.name(i), d.node[i]["node_type"], d.node[i]["year"], d.node[i]["direction"], indeg[i], outdeg[i], deg[i],
                sum(1 for e in d.out_edges[i] if e["relation"] == "促进"), sum(1 for e in d.out_edges[i] if e["relation"] == "抑制")] for i in hubs])
    out.num("结构.总度≥15", sum(1 for i in ids if deg[i] >= 15))
    out.num("结构.总度≥30", sum(1 for i in ids if deg[i] >= 30))

    # 跨组、跨主线
    cross_g = sum(1 for e in d.edges if d.node[e["from"]]["group"] != d.node[e["to"]]["group"])
    cross_s = sum(1 for e in d.edges if d.sector_of(d.node[e["from"]]["direction"]) != d.sector_of(d.node[e["to"]]["direction"]))
    cross_dir = sum(1 for e in d.edges if d.node[e["from"]]["direction"] != d.node[e["to"]]["direction"])
    out.num("结构.跨组连线", cross_g)
    out.num("结构.跨组连线占比", pct(cross_g, len(d.edges)))
    out.num("结构.跨主线连线", cross_s)
    out.num("结构.跨主线连线占比", pct(cross_s, len(d.edges)))
    out.num("结构.跨方向连线", cross_dir)
    groups = d.vocab["group"]["values"]
    m = defaultdict(Counter)
    for e in d.edges:
        m[d.node[e["from"]]["group"]][d.node[e["to"]]["group"]] += 1
    out.table("结构_组x组连线", ["起点组＼终点组"] + groups, [[g] + [m[g][h] for h in groups] for g in groups])
    sids = [s["id"] for s in d.tax["sectors"]]
    m = defaultdict(Counter)
    for e in d.edges:
        m[d.sector_of(d.node[e["from"]]["direction"])][d.sector_of(d.node[e["to"]]["direction"])] += 1
    out.table("结构_主线x主线连线", ["起点＼终点"] + [d.sector_title(s) for s in sids],
              [[d.sector_title(s)] + [m[s][t] for t in sids] for s in sids])

    # 连通性
    und = defaultdict(set)
    for e in d.edges:
        und[e["from"]].add(e["to"])
        und[e["to"]].add(e["from"])
    comps = components(ids, und)
    out.num("结构.弱连通分量数", len(comps))
    out.num("结构.最大分量节点数", len(comps[0]))
    und_pp = defaultdict(set)
    for e in d.edges:
        if e["relation"] != "抑制":
            und_pp[e["from"]].add(e["to"])
            und_pp[e["to"]].add(e["from"])
    comps_pp = components(ids, und_pp)
    out.num("结构.只算前提促进_弱连通分量数", len(comps_pp))
    out.num("结构.只算前提促进_最大分量", len(comps_pp[0]))
    out.table("结构_只算前提促进的小分量", ["分量序号", "节点数", "节点"],
              [[i + 1, len(c), "、".join(f"{x} {d.name(x)}" for x in c[:8])] for i, c in enumerate(comps_pp[1:60])],
              "去掉抑制线后从主体脱落的小块（只列前 60 块）")

    # 桥：去掉一条线就脱落的部分
    br = bridges(ids, [(e["id"], e["from"], e["to"]) for e in d.edges])
    eidx = {e["id"]: e for e in d.edges}
    # 计算每条桥切开后小的一侧的大小
    rows = []
    sizes = Counter()
    for bid in br:
        e = eidx[bid]
        a, b = e["from"], e["to"]
        # 从 b 出发不经过这条桥的 BFS（多重边已由 bridge 定义排除）
        seen = {b}
        q = [b]
        limit = 200
        while q and len(seen) <= limit:
            v = q.pop()
            for w in und[v]:
                if (v == b and w == a) or (v == a and w == b):
                    continue
                if w not in seen:
                    seen.add(w)
                    q.append(w)
        side_b = len(seen) if len(seen) <= limit else None
        seen = {a}
        q = [a]
        while q and len(seen) <= limit:
            v = q.pop()
            for w in und[v]:
                if (v == a and w == b) or (v == b and w == a):
                    continue
                if w not in seen:
                    seen.add(w)
                    q.append(w)
        side_a = len(seen) if len(seen) <= limit else None
        small = min(x for x in (side_a, side_b) if x is not None) if (side_a or side_b) else None
        sizes["1" if small == 1 else ("2–5" if small and small <= 5 else ("6–200" if small else ">200"))] += 1
        if small and small >= 2:
            rows.append([bid, e["from"], d.name(e["from"]), e["relation"], e["to"], d.name(e["to"]), small])
    out.num("结构.桥数", len(br))
    out.num("结构.桥切下的小侧大小", dict(sorted(sizes.items())))
    out.table("结构_桥切下多节点的小块", ["桥连线", "起点", "起点名字", "关系", "终点", "终点名字", "切下的节点数"],
              sorted(rows, key=lambda r: (-r[6], natural_key(r[0]))), "只靠这一条线与图的其余部分相连的小块（≥2 个节点）")

    # 环
    for label, rels in (("全部", set(RELATIONS)), ("前提", {"前提"}), ("前提促进", {"前提", "促进"})):
        adj = defaultdict(list)
        for e in d.edges:
            if e["relation"] in rels:
                adj[e["from"]].append(e["to"])
        for k in adj:
            adj[k] = sorted(set(adj[k]), key=natural_key)
        cs = [c for c in scc(ids, adj) if len(c) > 1]
        out.num(f"结构.环.{label}.强连通分量数", len(cs))
        out.num(f"结构.环.{label}.涉及节点", sum(len(c) for c in cs))
        out.num(f"结构.环.{label}.最大分量", max((len(c) for c in cs), default=0))
        if label == "前提促进":
            out.table("结构_前提促进环", ["序号", "节点数", "节点"],
                      [[i + 1, len(c), "、".join(f"{x} {d.name(x)}" for x in c[:10])] for i, c in enumerate(sorted(cs, key=lambda c: (-len(c), natural_key(c[0]))))])
    # 互为来回的一对线
    pairs = Counter()
    s = {(e["from"], e["to"]): e["relation"] for e in d.edges}
    for (a, b), r in s.items():
        if (b, a) in s and natural_key(a) < natural_key(b):
            pairs[(r, s[(b, a)])] += 1
    out.num("结构.来回成对的线", {f"{k[0]}/{k[1]}": v for k, v in sorted(pairs.items())})
    # 重复线（同起点同终点多条）
    dup = Counter((e["from"], e["to"]) for e in d.edges)
    out.num("结构.同起点同终点多条线", sum(1 for v in dup.values() if v > 1))
