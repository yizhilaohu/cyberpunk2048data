"""一、终局：终点节点、直接来线、能回溯到的节点（两种口径）、路径长度、共用节点；到不了终局的节点。"""
from collections import Counter, defaultdict

from common import TYPES, median, natural_key, pct
from sec_time import BINS, bin5


def back_bfs(starts, rev, allowed):
    """从终点节点集合沿来线往回走，返回 {节点: 最短距离}。"""
    dist = {s: 0 for s in starts}
    q = list(starts)
    i = 0
    while i < len(q):
        v = q[i]
        i += 1
        for e in rev.get(v, ()):
            if e["relation"] not in allowed:
                continue
            u = e["from"]
            if u not in dist:
                dist[u] = dist[v] + 1
                q.append(u)
    return dist


def run(d, out):
    ids = [n["id"] for n in d.nodes]
    N = len(ids)
    rev = defaultdict(list)
    for e in d.edges:
        rev[e["to"]].append(e)
    PP = {"前提", "促进"}
    ALL = {"前提", "促进", "抑制"}

    reach_pp = {}
    reach_all = {}
    for en in d.endings:
        reach_pp[en["id"]] = back_bfs(en.get("nodes", []), rev, PP)
        reach_all[en["id"]] = back_bfs(en.get("nodes", []), rev, ALL)

    # 每个节点能到几个终局
    n_end_pp = Counter()
    n_end_all = Counter()
    for eid in reach_pp:
        for v in reach_pp[eid]:
            n_end_pp[v] += 1
        for v in reach_all[eid]:
            n_end_all[v] += 1

    home = Counter(n.get("home_ending", "（空）") for n in d.nodes)
    rows = []
    for en in d.endings:
        eid = en["id"]
        T = en.get("nodes", [])
        direct = [e for t in T for e in rev.get(t, ())]
        dr = Counter(e["relation"] for e in direct)
        rp = reach_pp[eid]
        ra = reach_all[eid]
        dists = [v for k, v in rp.items() if k not in T]
        excl = sum(1 for v in rp if n_end_pp[v] == 1)
        types = Counter(d.node[v]["node_type"] for v in rp)
        early = sum(1 for v in rp if d.node[v]["year"] <= 2030)
        own = [t for t in T if len(d.terminal_of[t]) == 1]
        rown = back_bfs(own, rev, PP) if own else {}
        hop2 = sum(1 for k, v in rp.items() if 1 <= v <= 2)
        late = sum(1 for v in rp if d.node[v]["year"] >= 2041 and v not in T)
        late_thr3 = sum(1 for k, v in rp.items() if 1 <= v <= 3 and d.node[k]["year"] >= 2041 and d.node[k]["node_type"] == "门槛")
        rows.append([eid, en["name"], en["family"], len(T), "、".join(T), len(direct), dr["前提"], dr["促进"], dr["抑制"],
                     len(rp) - len(T), len(ra) - len(T), max(dists) if dists else 0, median(dists) if dists else 0,
                     excl, pct(excl, len(rp)), types["门槛"], types["里程碑"], types["事件"], early, home.get(eid, 0),
                     len(own), max(0, len(rown) - len(own)), hop2, late, late_thr3])
    out.table("终局_支撑情况", ["终局", "名称", "家族", "终点节点数", "终点节点", "直接来线", "其中前提", "其中促进", "其中抑制",
                             "回溯节点（前提促进）", "回溯节点（全部关系）", "最长最短路径", "最短路径中位", "只通向本终局的节点",
                             "独占%", "回溯里门槛", "回溯里里程碑", "回溯里事件", "回溯里2030年前节点", "所属终局写本终局的节点",
                             "本终局独有的终点节点", "回溯节点（只从独有终点节点出发）", "2跳内的上游节点", "回溯里2041年后节点", "3跳内2041年后的门槛"], rows,
              "回溯节点不含终点节点本身；路径长度按“前提促进”口径的最短跳数")
    pp_sizes = [r[9] for r in rows]
    out.num("终局.回溯前提促进.最小", min(pp_sizes))
    out.num("终局.回溯前提促进.最大", max(pp_sizes))
    out.num("终局.回溯前提促进.中位", median(pp_sizes))
    out.num("终局.回溯全部.中位", median([r[10] for r in rows]))
    out.num("终局.回溯前提促进.最少5个", [[r[0], r[1], r[9]] for r in sorted(rows, key=lambda r: r[9])[:5]])
    out.num("终局.回溯前提促进.最多5个", [[r[0], r[1], r[9]] for r in sorted(rows, key=lambda r: -r[9])[:5]])
    out.num("终局.终点节点总数", len(d.terminal_of))
    out.num("终局.终点节点数分布", dict(sorted(Counter(r[3] for r in rows).items())))
    out.num("终局.直接来线中位", median([r[5] for r in rows]))
    out.num("终局.直接来线最少5个", [[r[0], r[1], r[5]] for r in sorted(rows, key=lambda r: r[5])[:5]])
    out.num("终局.所属终局为0的终局", [r[0] for r in rows if r[19] == 0])
    own_sizes = [r[21] for r in rows]
    out.num("终局.只从独有终点出发.最小", min(own_sizes))
    out.num("终局.只从独有终点出发.最大", max(own_sizes))
    out.num("终局.只从独有终点出发.中位", median(own_sizes))
    out.num("终局.只从独有终点出发.最少5个", [[r[0], r[1], r[21]] for r in sorted(rows, key=lambda r: (r[21], r[0]))[:5]])
    out.num("终局.只从独有终点出发.最多5个", [[r[0], r[1], r[21]] for r in sorted(rows, key=lambda r: (-r[21], r[0]))[:5]])
    out.num("终局.2跳内上游.中位", median([r[22] for r in rows]))
    out.num("终局.2跳内上游.最少5个", [[r[0], r[1], r[22]] for r in sorted(rows, key=lambda r: (r[22], r[0]))[:5]])
    out.num("终局.3跳内2041后门槛.分布", dict(sorted(Counter(r[24] for r in rows).items())))
    out.num("终局.3跳内2041后门槛不足3个", [[r[0], r[1], r[24]] for r in rows if r[24] < 3])
    out.num("终局.独占节点为0的终局数", sum(1 for r in rows if r[13] == 0))
    shared = {t: es for t, es in d.terminal_of.items() if len(es) > 1}
    out.num("终局.多终局共用的终点节点", {t: [d.name(t), es] for t, es in sorted(shared.items())})
    tt = [e for e in d.edges if e["from"] in d.terminal_of and e["to"] in d.terminal_of]
    out.num("终局.终点节点之间的连线", dict(Counter(e["relation"] for e in tt)))
    out.num("终局.全部关系口径下能到全部55个终局的节点", sum(1 for v in ids if n_end_all[v] == len(d.endings)))

    # 家族汇总
    fam = defaultdict(list)
    for r in rows:
        fam[r[2]].append(r)
    frows = []
    for f in sorted(fam):
        rs = fam[f]
        union = set()
        for r in rs:
            union |= set(reach_pp[r[0]])
        frows.append([f, len(rs), "、".join(f"{r[0]} {r[1]}" for r in rs), sum(r[3] for r in rs), len(union), median([r[9] for r in rs])])
    out.table("终局_家族", ["家族", "终局数", "终局", "终点节点合计", "回溯节点并集（前提促进）", "各终局回溯中位"], frows)

    # 终局两两共用节点
    eids = [en["id"] for en in d.endings]
    rows = []
    for i, a in enumerate(eids):
        for b in eids[i + 1:]:
            A, B = set(reach_pp[a]), set(reach_pp[b])
            inter = len(A & B)
            uni = len(A | B)
            rows.append([a, b, len(A), len(B), inter, round(inter / uni, 3) if uni else 0])
    rows.sort(key=lambda r: (-r[5], r[0], r[1]))
    out.table("终局_两两共用节点", ["终局甲", "终局乙", "甲回溯", "乙回溯", "共用", "Jaccard"], rows, "前提促进口径，含终点节点")

    # 每个节点能到几个终局
    out.table("终局_每节点可达终局数", ["可达终局数", "节点数（前提促进）", "节点数（全部关系）"],
              [[k, sum(1 for v in ids if n_end_pp[v] == k), sum(1 for v in ids if n_end_all[v] == k)] for k in range(0, 56)
               if any(n_end_pp[v] == k or n_end_all[v] == k for v in ids)])
    out.num("终局.到不了任何终局.前提促进", sum(1 for v in ids if n_end_pp[v] == 0))
    out.num("终局.到不了任何终局.全部关系", sum(1 for v in ids if n_end_all[v] == 0))
    out.num("终局.每节点可达终局数中位", median([n_end_pp[v] for v in ids]))

    # 到不了终局的节点
    unreached = [d.node[v] for v in ids if n_end_pp[v] == 0]
    # 原因归类
    def reason(n):
        oe = d.out_edges[n["id"]]
        if not oe:
            return "没有出线"
        rels = {e["relation"] for e in oe}
        if rels == {"抑制"}:
            return "出线全是抑制"
        if n_end_all[n["id"]] == 0:
            return "沿任何线都到不了"
        return "前提促进出线只通向同样到不了的节点，要经过抑制线才到终局"
    rrows = []
    for n in unreached:
        rrows.append([n["id"], n["name"], n["node_type"], n.get("origin", ""), n["category"], n["year"], n["status"], n["group"],
                      n["direction"], d.direction_title(n["direction"]), len(d.in_edges[n["id"]]), len(d.out_edges[n["id"]]),
                      "、".join(sorted({e["relation"] for e in d.out_edges[n["id"]]})), reason(n), n_end_all[n["id"]]])
    out.table("终局_到不了终局的节点", ["编号", "名字", "类型", "来源做法", "类别", "年份", "现状", "组", "主方向", "方向名", "入线", "出线",
                                "出线关系", "原因", "全部关系口径可达终局数"], rrows, "按“前提促进”口径到不了任何终局")
    c = Counter(r[13] for r in rrows)
    out.num("终局.到不了.原因", dict(c.most_common()))
    out.num("终局.到不了.类型", dict(Counter(n["node_type"] for n in unreached).most_common()))
    out.num("终局.到不了.来源做法", dict(Counter(n.get("origin", "") for n in unreached).most_common()))
    out.num("终局.到不了.类别", dict(Counter(n["category"] for n in unreached).most_common()))
    out.num("终局.到不了.五年段", {b: sum(1 for n in unreached if bin5(n["year"]) == b) for b in BINS})
    # 对照：全部节点的来源做法比例
    out.num("终局.到不了.占各来源做法比例", {o: pct(sum(1 for n in unreached if n.get("origin") == o),
                                              sum(1 for n in d.nodes if n.get("origin") == o)) for o in d.vocab["origin"]["values"]})

    # 所属终局 vs 实际可达
    rows = []
    mism = 0
    filled = 0
    for n in d.nodes:
        h = n.get("home_ending")
        if not h:
            continue
        filled += 1
        ok = h in reach_pp and n["id"] in reach_pp[h]
        if not ok:
            mism += 1
            rows.append([n["id"], n["name"], h, n["node_type"], n.get("origin", ""), n_end_pp[n["id"]]])
    out.num("终局.所属终局填写", filled)
    out.num("终局.所属终局为空", N - filled)
    out.num("终局.所属终局但前提促进到不了该终局", mism)
    out.table("终局_所属终局与可达不符", ["编号", "名字", "所属终局", "类型", "来源做法", "实际可达终局数"], rows)
    out.num("终局.所属终局为空x来源做法", dict(Counter(n.get("origin", "") for n in d.nodes if not n.get("home_ending")).most_common()))

    # 保存给别的部分用
    d._reach_pp = reach_pp
    d._n_end_pp = n_end_pp
    d._n_end_all = n_end_all
