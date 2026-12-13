"""数据补全第一轮 · 第一项：按规则把"定义上的前提"改成前提线。

规则：节点的达成标准里写着"N… 达成后"（或"成立后""发生后"）时，被引用节点 → 该节点
之间现有的促进线，关系改为"前提"。

只改这几栏：
- relation：促进 → 前提
- basis_type：原为"无依据"的改为"按定义"
- basis：原为"待补"或空的改为"按 <终点> 的达成标准"（写明这个条件的是终点的达成标准，与图里已有的写法一致）
- change_log：末尾追加一句说明

其它字段不动。脚本可重跑：已经改过的线（关系已是前提）不会再改关系；
早先按起点写成"按 <起点> 的达成标准"的 basis，重跑时改正为按终点。
用法：python3 scripts/fill/apply_prereq.py [--dry-run]
只用 Python 标准库。
"""
import json
import os
import re
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
GRAPH = os.path.join(ROOT, "data", "graph")

AFTER = re.compile(r"(N\d{3,5})\s*(达成|成立|发生)(之)?后")
MARK = "数据补全第一轮：关系原为“促进”"
LOG = "数据补全第一轮：关系原为“促进”，因终点的达成标准写明“{ref} 达成后”，按定义改为“前提”"


def read_jsonl(path):
    with open(path, encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def write_jsonl(path, rows):
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False, separators=(",", ":")) + "\n")


def load_nodes():
    nodes = {}
    for fn in sorted(os.listdir(os.path.join(GRAPH, "nodes"))):
        for n in read_jsonl(os.path.join(GRAPH, "nodes", fn)):
            nodes.setdefault(n["id"], n)
    return nodes


def targets(nodes):
    """(被引用节点, 节点) → 被引用节点编号。只取达成标准里第一处"N… 达成后"。"""
    out = {}
    for nid, n in nodes.items():
        m = AFTER.search(n.get("criteria", ""))
        if m:
            out[(m.group(1), nid)] = m.group(1)
    return out


def main(dry_run=False):
    nodes = load_nodes()
    pairs = targets(nodes)
    changed = []
    already = []
    fixed = []
    for fn in sorted(os.listdir(os.path.join(GRAPH, "edges"))):
        path = os.path.join(GRAPH, "edges", fn)
        rows = read_jsonl(path)
        touched = False
        for e in rows:
            ref = pairs.get((e["from"], e["to"]))
            if ref is None:
                continue
            if e["relation"] == "前提":
                already.append(e["id"])
                # 改正第一版的写法：basis 应按终点的达成标准
                if MARK in e.get("change_log", "") and e.get("basis") == f"按 {ref} 的达成标准" and ref != e["to"]:
                    e["basis"] = f"按 {e['to']} 的达成标准"
                    fixed.append(e["id"])
                    touched = True
                continue
            if e["relation"] != "促进":
                continue
            e["relation"] = "前提"
            if e.get("basis_type", "") in ("", "无依据"):
                e["basis_type"] = "按定义"
            if e.get("basis", "") in ("", "待补"):
                e["basis"] = f"按 {e['to']} 的达成标准"
            log = LOG.format(ref=ref)
            e["change_log"] = (e["change_log"] + "；" + log) if e.get("change_log") else log
            changed.append(e["id"])
            touched = True
        if touched and not dry_run:
            write_jsonl(path, rows)
    print(f"达成标准写“N… 达成后”的节点对：{len(pairs)}")
    print(f"本次改为前提：{len(changed)} 条；原本已是前提（或已改过）：{len(already)} 条；basis 改为按终点：{len(fixed)} 条")
    return changed, already


if __name__ == "__main__":
    main(dry_run="--dry-run" in sys.argv)
