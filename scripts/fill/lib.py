"""数据补全的公共部分：读图、读暂存提议、在内存里合并、算可达性和对比指标。

只用 Python 标准库。所有遍历按排好序的键，输出确定。
读图的写法和口径沿用 scripts/analysis/（common.py、sec_endings.py、sec_text.py、sec_time.py）。
"""
import json
import os
import re
import sys
from collections import Counter, defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
GRAPH = os.path.join(ROOT, "data", "graph")
PROP = os.path.join(HERE, "proposals")          # 第一、二轮的暂存
PROP3 = os.path.join(HERE, "proposals", "r3")   # 第三轮的暂存（台阶和后果反弹事件）
CUR = PROP3                                     # q、check 的暂存模式、build_table 默认看的那一轮
sys.path.insert(0, os.path.join(ROOT, "scripts", "analysis"))

from common import natural_key, read_jsonl  # noqa: E402
from sec_endings import back_bfs  # noqa: E402
from sec_text import bigrams  # noqa: E402
from sec_time import BINS, bin5  # noqa: E402

PP = ("前提", "促进")
LATE = 2041
RE_TID = re.compile(r"^T\d{4}$")
RE_TEID = re.compile(r"^TE\d{4}$")


def load_json(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def read_jsonl_opt(path):
    return read_jsonl(path) if os.path.exists(path) else []


def write_jsonl(path, rows):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False, separators=(",", ":")) + "\n")


def jac(a, b):
    return len(a & b) / len(a | b) if a and b else 0.0


class Schema:
    def __init__(self):
        self.fields = load_json(os.path.join(ROOT, "schema", "fields.json"))["entities"]
        self.vocab = load_json(os.path.join(ROOT, "schema", "vocab.json"))["vocabularies"]
        self.tax = load_json(os.path.join(ROOT, "data", "taxonomy", "taxonomy.json"))
        self.directions = {d["id"]: d for d in self.tax["directions"]}
        self.skills = {s["id"]: s for s in self.tax["skills"]}
        self.legacy = {m["legacy"]: m for m in self.tax["legacy_map"]}

    def stored_keys(self, entity):
        return [f["key"] for f in self.fields[entity]["fields"] if f.get("storage", "stored") == "stored"]

    def field(self, entity, key):
        for f in self.fields[entity]["fields"]:
            if f["key"] == key:
                return f
        return None

    def values(self, vocab):
        return self.vocab[vocab]["values"]


def load_graph():
    nodes, edges = [], []
    for fn in sorted(os.listdir(os.path.join(GRAPH, "nodes"))):
        nodes += read_jsonl(os.path.join(GRAPH, "nodes", fn))
    for fn in sorted(os.listdir(os.path.join(GRAPH, "edges"))):
        edges += read_jsonl(os.path.join(GRAPH, "edges", fn))
    endings = read_jsonl(os.path.join(GRAPH, "endings.jsonl"))
    nodes.sort(key=lambda n: natural_key(n["id"]))
    edges.sort(key=lambda e: natural_key(e["id"]))
    endings.sort(key=lambda e: natural_key(e["id"]))
    return nodes, edges, endings


def load_base(prop_dir=PROP):
    """暂存提议所对照的底图：data/graph/ 去掉这一轮落盘的内容（按 <prop_dir>/id_map.json 认），
    落盘时改过或删掉的已有线、终局恢复原样。还没落盘时就是 data/graph/ 本身。
    暂存这一侧的工具（merge、check 的暂存模式、q、build_table）都读它，落盘前后结果一致。
    第三轮（prop_dir=PROP3）的底图含第二轮已进图的内容。"""
    nodes, edges, endings = load_graph()
    # 这一轮和它之后各轮落盘的记录都去掉（后一轮的线会连到这一轮的节点）
    rounds = [PROP, PROP3]
    later = rounds[rounds.index(prop_dir):] if prop_dir in rounds else [prop_dir]
    new_n, new_e, orig_e, orig_end = set(), set(), {}, {}
    for d in reversed(later):  # 先撤后一轮，再撤这一轮；改过的已有记录以最早一轮的原样为准
        idp = os.path.join(d, "id_map.json")
        if not os.path.exists(idp):
            continue
        idm = load_json(idp)
        new_n |= set(idm["nodes"].values())
        new_e |= set(idm["edges"].values()) | set(idm.get("exclusive", {}).values())
        orig = idm.get("originals", {})
        orig_e.update({e["id"]: e for e in orig.get("edges", [])})
        orig_end.update({e["id"]: e for e in orig.get("endings", [])})
    if not new_n and not new_e:
        return nodes, edges, endings
    nodes = [n for n in nodes if n["id"] not in new_n]
    have = {e["id"] for e in edges}
    edges = [orig_e.get(e["id"], e) for e in edges if e["id"] not in new_e] + [e for k, e in orig_e.items() if k not in have]
    endings = [orig_end.get(e["id"], e) for e in endings]
    edges.sort(key=lambda e: natural_key(e["id"]))
    return nodes, edges, endings


def load_proposals(prop_dir=PROP):
    return {
        "nodes": read_jsonl_opt(os.path.join(prop_dir, "nodes.jsonl")),
        "edges": read_jsonl_opt(os.path.join(prop_dir, "edges.jsonl")),
        "edge_changes": read_jsonl_opt(os.path.join(prop_dir, "edge_changes.jsonl")),
        "exclusive_pairs": read_jsonl_opt(os.path.join(prop_dir, "exclusive_pairs.jsonl")),
    }


class Graph:
    """一张图（已有的，或已有加暂存合并后的）。节点、连线都是 dict。"""

    def __init__(self, nodes, edges, endings):
        self.nodes = nodes
        self.edges = edges
        self.endings = endings
        self.node = {}
        for n in nodes:
            self.node.setdefault(n["id"], n)
        self.out = defaultdict(list)
        self.inn = defaultdict(list)
        for e in edges:
            self.out[e["from"]].append(e)
            self.inn[e["to"]].append(e)
        self.terminal_of = defaultdict(list)
        for en in endings:
            for nid in en.get("nodes", []):
                self.terminal_of[nid].append(en["id"])
        self._reach = None

    # ---- 可达性 ----
    def reach_pp(self):
        """{终局: {节点: 沿前提促进线到终点节点的最短跳数}}"""
        if self._reach is None:
            self._reach = {en["id"]: back_bfs(en.get("nodes", []), self.inn, set(PP)) for en in self.endings}
        return self._reach

    def endings_of(self, nid):
        """节点沿前提促进线能到的终局（按编号排）。"""
        return [eid for eid, r in self.reach_pp().items() if nid in r]

    def n_end(self):
        c = Counter()
        for r in self.reach_pp().values():
            for v in r:
                c[v] += 1
        return c

    def name(self, nid):
        n = self.node.get(nid)
        return n["name"] if n else "（不存在）"

    # ---- 指标 ----
    def metrics(self):
        reach = self.reach_pp()
        n_end = self.n_end()
        thr = [n for n in self.nodes if n["node_type"] == "门槛"]
        bins = {b: sum(1 for n in thr if isinstance(n.get("year"), int) and bin5(n["year"]) == b) for b in BINS}
        per = {}
        for en in self.endings:
            eid = en["id"]
            T = set(en.get("nodes", []))
            r = reach[eid]
            per[eid] = {
                "名称": en["name"],
                "3跳内2041后门槛": sum(1 for k, v in r.items() if 1 <= v <= 3 and k not in T
                                  and self.node[k]["node_type"] == "门槛" and self.node[k]["year"] >= LATE),
                "2跳内上游": sum(1 for k, v in r.items() if 1 <= v <= 2),
                "回溯节点": len(r) - len(T),
            }
        unreached = sum(1 for n in self.nodes if n_end[n["id"]] == 0)
        tt_pre = sum(1 for e in self.edges if e["relation"] == "前提" and e["from"] in self.node and e["to"] in self.node
                     and self.node[e["from"]]["node_type"] == "门槛" and self.node[e["to"]]["node_type"] == "门槛")
        return {
            "节点数": len(self.nodes),
            "连线数": len(self.edges),
            "门槛数": len(thr),
            "各五年段门槛数": bins,
            "终局": per,
            "到不了终局的节点": unreached,
            "门槛之间的前提线": tt_pre,
            "前提线": sum(1 for e in self.edges if e["relation"] == "前提"),
        }


def apply_changes(edges, changes):
    """把对已有线的改法应用到连线列表上（返回新列表，不改原对象）。

    改法记录：{"id": 已有连线编号, "_change": "改关系"|"改方向"|"删除"|"改端点", 以及要改的字段（from、to、relation……）}
    """
    by = {c["id"]: c for c in changes}
    out = []
    for e in edges:
        c = by.get(e["id"])
        if c is None:
            out.append(e)
            continue
        if c.get("_change") == "删除":
            continue
        e2 = dict(e)
        for k, v in c.items():
            if not k.startswith("_") and k != "id":
                e2[k] = v
        out.append(e2)
    return out


def merged_graph(prop=None, prop_dir=None):
    """已有的图（落盘前的底图）+ 暂存提议，在内存里合起来。返回 (合并前, 合并后)。默认看 CUR 那一轮。"""
    prop_dir = prop_dir or CUR
    nodes, edges, endings = load_base(prop_dir)
    before = Graph(nodes, edges, endings)
    prop = prop if prop is not None else load_proposals(prop_dir)
    edges2 = apply_changes(edges, prop["edge_changes"]) + list(prop["edges"])
    after = Graph(nodes + list(prop["nodes"]), edges2, endings)
    return before, after


def similar(name, criteria, pool, top=5):
    """在 pool=[(编号, 名字二字片段, 达成标准二字片段)] 里找最像的几个。返回 [(编号, 名字相似度, 达成标准相似度)]。"""
    nb, cb = bigrams(name), bigrams(criteria)
    sc = []
    for nid, pn, pc in pool:
        a, b = jac(nb, pn), jac(cb, pc)
        if a > 0.2 or b > 0.2:
            sc.append((max(a, b), -natural_key(nid)[1], nid, round(a, 3), round(b, 3)))
    sc.sort(reverse=True)
    return [(x[2], x[3], x[4]) for x in sc[:top]]


def is_dup(sn, sc):
    """疑似重复的口径（同诊断报告附录 C）：名字 ≥0.6，或达成标准 ≥0.7，或两者都 ≥0.5。"""
    return sn >= 0.6 or sc >= 0.7 or (sn >= 0.5 and sc >= 0.5)


def pool_of(nodes):
    return [(n["id"], bigrams(n["name"]), bigrams(n.get("criteria", ""))) for n in nodes]
