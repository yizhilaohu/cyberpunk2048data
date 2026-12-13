"""数据画像脚本的公共部分：读数据、建索引、写输出。只用 Python 标准库。

所有输出都是确定的：遍历一律按排好序的键，集合转列表前先排序，不用随机数。
"""
import csv
import json
import os
import re
from collections import Counter, defaultdict

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OUT_DIR = os.path.join(ROOT, "reports", "数据画像")
XLSX_PATH = os.path.join(ROOT, "deliverables", "数据画像.xlsx")
JUDGMENT_DIR = os.path.join(os.path.dirname(__file__), "judgments")

YEAR_MIN, YEAR_MAX = 2026, 2055
TYPES = ["门槛", "里程碑", "事件"]
RELATIONS = ["前提", "促进", "抑制"]


def natural_key(s):
    m = re.match(r"^([A-Za-z]*)(\d+)(.*)$", s)
    if m:
        return (m.group(1), int(m.group(2)), m.group(3), s)
    return (s, 0, "", s)


def read_jsonl(path):
    out = []
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line:
                out.append(json.loads(line))
    return out


def load_json(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


class Data:
    """一次读入全部数据，建好常用索引。"""

    def __init__(self):
        g = os.path.join(ROOT, "data", "graph")
        self.nodes = []
        for fn in sorted(os.listdir(os.path.join(g, "nodes"))):
            self.nodes += read_jsonl(os.path.join(g, "nodes", fn))
        self.edges = []
        for fn in sorted(os.listdir(os.path.join(g, "edges"))):
            self.edges += read_jsonl(os.path.join(g, "edges", fn))
        self.nodes.sort(key=lambda n: natural_key(n["id"]))
        self.edges.sort(key=lambda e: natural_key(e["id"]))
        self.endings = read_jsonl(os.path.join(g, "endings.jsonl"))
        self.endings.sort(key=lambda e: natural_key(e["id"]))
        self.tombstones = read_jsonl(os.path.join(g, "tombstones.jsonl"))
        self.tax = load_json(os.path.join(ROOT, "data", "taxonomy", "taxonomy.json"))
        self.facts = load_json(os.path.join(ROOT, "sources", "timeline", "facts.json"))
        self.vocab = load_json(os.path.join(ROOT, "schema", "vocab.json"))["vocabularies"]
        self.labels = {}
        lab = os.path.join(ROOT, "data", "taxonomy", "node_labels.csv")
        if os.path.exists(lab):
            with open(lab, encoding="utf-8-sig") as f:
                for r in csv.DictReader(f):
                    self.labels[r["编号"]] = r
        self.archive = {}
        adir = os.path.join(ROOT, "data", "archive")
        for fn in sorted(os.listdir(adir)):
            if fn.endswith(".jsonl"):
                self.archive[fn[:-6]] = read_jsonl(os.path.join(adir, fn))

        self.node = {}
        for n in self.nodes:
            self.node.setdefault(n["id"], n)
        self.out_edges = defaultdict(list)
        self.in_edges = defaultdict(list)
        for e in self.edges:
            self.out_edges[e["from"]].append(e)
            self.in_edges[e["to"]].append(e)

        # 分类索引
        self.directions = {d["id"]: d for d in self.tax["directions"]}
        self.sectors = {s["id"]: s for s in self.tax["sectors"]}
        self.skills = {s["id"]: s for s in self.tax["skills"]}
        self.disciplines = {d["id"]: d for d in self.tax["disciplines"]}
        self.legacy = {m["legacy"]: m for m in self.tax["legacy_map"]}

        # 终局
        self.ending_name = {e["id"]: e["name"] for e in self.endings}
        self.terminal_of = defaultdict(list)  # 节点 → 终局
        for e in self.endings:
            for nid in e.get("nodes", []):
                self.terminal_of[nid].append(e["id"])

    # ---- 便捷 ----
    def sector_of(self, direction_id):
        d = self.directions.get(direction_id)
        if d:
            return d["sector"]
        return "旧编号" if direction_id in self.legacy else "未知"

    def sector_title(self, sid):
        s = self.sectors.get(sid)
        return s["title"] if s else sid

    def direction_title(self, did):
        d = self.directions.get(did)
        return d["title"] if d else did

    def discipline_of_skill(self, kid):
        s = self.skills.get(kid)
        return s["discipline"] if s else "未知"

    def name(self, nid):
        n = self.node.get(nid)
        return n["name"] if n else "（不存在）"


# ---------------------------------------------------------------- 输出


class Out:
    """收集所有表和数字，最后统一写盘。"""

    def __init__(self):
        self.tables = {}  # 名字 → (表头, 行, 说明)
        self.numbers = {}  # 键 → 值（报告正文引用的关键数字）
        self.order = []

    def table(self, name, headers, rows, note=""):
        if name not in self.tables:
            self.order.append(name)
        self.tables[name] = (list(headers), [list(r) for r in rows], note)

    def num(self, key, value):
        self.numbers[key] = value

    def write(self, out_dir=OUT_DIR):
        os.makedirs(out_dir, exist_ok=True)
        tdir = os.path.join(out_dir, "表")
        os.makedirs(tdir, exist_ok=True)
        # 清掉旧表，保证输出只含本次的内容
        for fn in os.listdir(tdir):
            if fn.endswith(".csv"):
                os.remove(os.path.join(tdir, fn))
        for name in self.order:
            headers, rows, _ = self.tables[name]
            with open(os.path.join(tdir, name + ".csv"), "w", encoding="utf-8-sig", newline="") as f:
                w = csv.writer(f, lineterminator="\n")
                w.writerow(headers)
                for r in rows:
                    w.writerow(["" if v is None else v for v in r])
        with open(os.path.join(out_dir, "关键数字.json"), "w", encoding="utf-8") as f:
            json.dump(self.numbers, f, ensure_ascii=False, indent=1, sort_keys=True)
            f.write("\n")
        # 一份可读的索引
        lines = ["# 数据画像：表的索引", "", "由 `python3 scripts/analysis/profile.py` 生成，不要手改。", ""]
        lines.append("| 表 | 行数 | 说明 |")
        lines.append("|---|---|---|")
        for name in self.order:
            headers, rows, note = self.tables[name]
            lines.append(f"| {name} | {len(rows)} | {note} |")
        lines.append("")
        with open(os.path.join(out_dir, "索引.md"), "w", encoding="utf-8") as f:
            f.write("\n".join(lines))


def pct(a, b, digits=1):
    if not b:
        return 0.0
    return round(100.0 * a / b, digits)


def counter_rows(counter, total=None, key_title=None):
    """Counter → [(键, 数, 占比)]，按数降序、键升序。"""
    total = total if total is not None else sum(counter.values())
    rows = sorted(counter.items(), key=lambda kv: (-kv[1], str(kv[0])))
    return [(k if key_title is None else key_title(k), v, pct(v, total)) for k, v in rows]


def median(xs):
    xs = sorted(xs)
    if not xs:
        return None
    n = len(xs)
    if n % 2:
        return xs[n // 2]
    return (xs[n // 2 - 1] + xs[n // 2]) / 2


def quantile(xs, q):
    xs = sorted(xs)
    if not xs:
        return None
    i = min(len(xs) - 1, max(0, int(round(q * (len(xs) - 1)))))
    return xs[i]


def gini(values):
    xs = sorted(values)
    n = len(xs)
    s = sum(xs)
    if n == 0 or s == 0:
        return 0.0
    cum = 0
    for i, x in enumerate(xs, 1):
        cum += i * x
    return round((2 * cum) / (n * s) - (n + 1) / n, 3)


def top_share(values, k):
    xs = sorted(values, reverse=True)
    s = sum(xs)
    return pct(sum(xs[:k]), s) if s else 0.0
