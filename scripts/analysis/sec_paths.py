"""二、阅读路径的例子：从终局往回读、从专业方向往前读。路径按确定的规则挑，不手选。"""
from collections import defaultdict

from common import natural_key

PP = {"前提", "促进"}


def bfs_back(d, targets, allowed=PP):
    """从目标集合往回走，记下每个节点下一步走哪条线（取编号最小的那条，保证确定）。"""
    nxt = {t: None for t in targets}
    q = sorted(targets, key=natural_key)
    i = 0
    while i < len(q):
        v = q[i]
        i += 1
        for e in sorted(d.in_edges[v], key=lambda e: natural_key(e["id"])):
            if e["relation"] not in allowed:
                continue
            u = e["from"]
            if u not in nxt:
                nxt[u] = e
                q.append(u)
    return nxt


def chain(d, start, nxt):
    out = []
    v = start
    while nxt.get(v) is not None:
        e = nxt[v]
        out.append(e)
        v = e["to"]
    return out


def fmt_node(d, nid):
    n = d.node[nid]
    extra = ""
    if n.get("threshold"):
        extra = f"，挂在 {n['threshold']}" + (f" 第 {n['step']} 级" if isinstance(n.get("step"), int) else "")
    return f"{nid}〔{n['node_type']}·{n['year']}·{n.get('origin', '')}{extra}〕{n['name']}"


def path_rows(d, label, start, edges, nxt=None):
    note = ""
    if nxt is not None and start not in nxt:
        note = "只沿前提和促进线走不到任何终点节点"
    elif nxt is not None and not edges:
        note = "本身就是终点节点"
    rows = [[label, 0, fmt_node(d, start), "", "", "", note]]
    for i, e in enumerate(edges, 1):
        rows.append([label, i, fmt_node(d, e["to"]), e["relation"], e.get("purpose", "（空）"), e["id"], e.get("reason", "")])
    return rows


def run(d, out):
    rows = []
    # 例 1：从“D3 大失业”往回，挑一个 2026 年已达成的起点里离终点最远的
    for eid in ("D3", "G1"):
        en = next(e for e in d.endings if e["id"] == eid)
        nxt = bfs_back(d, en["nodes"])
        dist = {}
        for v in nxt:
            dist[v] = len(chain(d, v, nxt))
        starts = [v for v in nxt if d.node[v]["year"] == 2026 and d.node[v]["status"] == "已达成"]
        if starts:
            far = max(starts, key=lambda v: (dist[v], [-x for x in natural_key(v)[1:2]]))
            near = min(starts, key=lambda v: (dist[v], natural_key(v)))
            rows += path_rows(d, f"从 2026 年最远的起点读到 {eid} {en['name']}", far, chain(d, far, nxt))
            rows += path_rows(d, f"从 2026 年最近的起点读到 {eid} {en['name']}", near, chain(d, near, nxt))
        out.num(f"路径.{eid}.可达节点", len(nxt))
        out.num(f"路径.{eid}.2026已达成起点数", len(starts))

    # 例 2：从专业方向出发：R04 运动控制与安全控制的方向阶梯，末级台阶往前走到最近的终局
    all_term = set(d.terminal_of)
    nxt_any = bfs_back(d, all_term)
    for did in ("R04", "F03"):
        steps = sorted([n for n in d.nodes if n.get("threshold") == did and isinstance(n.get("step"), int)],
                       key=lambda n: (n["step"], natural_key(n["id"])))
        if not steps:
            continue
        for n in steps:
            rows.append([f"方向阶梯 {did} {d.direction_title(did)}", n["step"], fmt_node(d, n["id"]),
                         "", "", "", f"出线 {len(d.out_edges[n['id']])} 条，入线 {len(d.in_edges[n['id']])} 条"])
        top = steps[-1]["id"]
        rows += path_rows(d, f"方向阶梯 {did} 末级台阶往前走到最近的终点节点", top, chain(d, top, nxt_any), nxt_any)

    # 例 3：一个后果反弹事件，出线只有抑制
    cand = [n for n in d.nodes if n.get("origin") == "后果反弹" and d.out_edges[n["id"]] and
            all(e["relation"] == "抑制" for e in d.out_edges[n["id"]])]
    if cand:
        n = sorted(cand, key=lambda n: natural_key(n["id"]))[0]
        rows.append(["只发抑制线的后果事件", 0, fmt_node(d, n["id"]), "", "", "", ""])
        for e in d.in_edges[n["id"]]:
            rows.append(["只发抑制线的后果事件", "入", fmt_node(d, e["from"]), e["relation"], e.get("purpose", "（空）"), e["id"], e.get("reason", "")])
        for e in d.out_edges[n["id"]]:
            rows.append(["只发抑制线的后果事件", "出", fmt_node(d, e["to"]), e["relation"], e.get("purpose", "（空）"), e["id"], e.get("reason", "")])

    # 例 4：最大的枢纽节点的出线按用途、关系分布
    hub = max(d.node, key=lambda i: (len(d.in_edges[i]) + len(d.out_edges[i]), [-x for x in natural_key(i)[1:2]]))
    from collections import Counter
    c = Counter((e["relation"], e.get("purpose", "（空）"), d.node[e["to"]]["node_type"]) for e in d.out_edges[hub])
    rows.append(["最大枢纽", 0, fmt_node(d, hub), "", "", "", f"入线 {len(d.in_edges[hub])}，出线 {len(d.out_edges[hub])}"])
    for k, v in c.most_common():
        rows.append(["最大枢纽", "出", f"→ {k[2]}", k[0], k[1], "", f"{v} 条"])
    out.table("路径_阅读路径例子", ["例子", "步", "节点", "关系", "用途", "连线", "理由"], rows,
              "路径按规则挑：最短路径、同长取编号小的；只沿前提和促进线")
