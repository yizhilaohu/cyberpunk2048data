"""Write the taxonomy decisions into the graph data: three node fields, nothing else.

    python3 scripts/taxonomy/apply_to_graph.py            # main direction, and labels if node_labels.csv exists
    python3 scripts/taxonomy/apply_to_graph.py --check    # report what would change, write nothing (exit 1 if anything would)
    python3 scripts/taxonomy/apply_to_graph.py --only-direction

Inputs:
    data/taxonomy/reclass_z.csv      编号 → 新方向 for the 1,347 nodes whose direction_original is Z01–Z12
    data/taxonomy/node_labels.csv    编号 → 副方向、技能 for every node (optional)
    data/taxonomy/taxonomy.json      to validate the codes
    schema/fields.json               to keep the canonical key order
Output:
    data/graph/nodes/*.jsonl, fields direction, directions_secondary and skills only.

Rules:
    - direction changes only on nodes whose direction_original is an old Z code; it becomes the reclass target.
      direction_original is never touched. Every other node keeps its direction.
    - directions_secondary (0–3) and skills (0–4) are replaced by the labels file for the nodes it lists; empty
      lists are omitted, as the data format requires. Nodes added to the graph after the labelling round are not
      in the file and keep whatever they have.
    - A node whose 疑问处理 cell reads "改为 X（原 Y）：理由" gets direction X (Y must be its direction before this
      decision: the reclass target for old Z nodes, direction_original otherwise), and change_log gets the sentence
      "主方向由 Y 改为 X：理由" appended once (with "；" when the log is not empty).
    - Lines whose record does not change are kept byte for byte. Changed records are written in the canonical
      form of docs/数据格式.md section 2 (key order from the field table, compact JSON, non-ASCII as is),
      so `pnpm cli fmt` has nothing to do afterwards.

Idempotent and deterministic: running it twice changes nothing the second time.
"""
import argparse
import collections
import glob
import json
import re
import os
import sys

from common import LABEL_COLUMNS, LABELS, LEGACY, ROOT, load_json, load_labels, load_reclass, load_taxonomy, split_list

NODES_GLOB = os.path.join(ROOT, "data/graph/nodes/*.jsonl")
FIELDS = os.path.join(ROOT, "schema/fields.json")
MAX_SECONDARY = 3
MAX_SKILLS = 4
TOUCHED = ("direction", "directions_secondary", "skills", "change_log")
DECISION_RE = re.compile(r"^改为 ([A-Z]+[0-9]+)（原 ([A-Z]+[0-9]+)）：(.+)$")


def decision(cell):
    """Parse the 疑问处理 cell. Returns (new, old, why) for 改为, else None."""
    m = DECISION_RE.match(cell or "")
    return m.groups() if m else None


def change_log_line(new, old, why):
    return f"主方向由 {old} 改为 {new}：{why}"


def node_field_order():
    entity = load_json(FIELDS)["entities"]["node"]
    return [f["key"] for f in entity["fields"] if f.get("storage", "stored") == "stored"]


def canonical_line(rec, order):
    """One record as one line, keys in field-table order, unknown keys sorted after, `extra` last."""
    known = [k for k in order if k in rec]
    unknown = sorted(k for k in rec if k not in order and k != "extra")
    keys = known + unknown + (["extra"] if "extra" in rec else [])
    dump = lambda v: json.dumps(v, ensure_ascii=False, separators=(",", ":"))
    return "{" + ",".join(f"{dump(k)}:{dump(rec[k])}" for k in keys) + "}"


def plan(only_direction=False):
    """Return (files, problems): files maps path → (old_text, new_text); problems is a list of strings."""
    tax = load_taxonomy()
    dirs = {d["id"] for d in tax["directions"]}
    skills = {s["id"] for s in tax["skills"]}
    order = node_field_order()
    problems = []

    reclass = {r["编号"]: r for r in load_reclass()}
    labels = None
    rows = None if only_direction else load_labels()
    if rows is not None:
        if rows and list(rows[0].keys()) != LABEL_COLUMNS:
            problems.append(f"node_labels.csv 列名应为 {LABEL_COLUMNS}")
        labels = {r["编号"]: r for r in rows}
        if len(labels) != len(rows):
            problems.append("node_labels.csv 有重复编号")

    files = {}
    seen = set()
    for path in sorted(glob.glob(NODES_GLOB)):
        with open(path, encoding="utf-8", newline="") as f:
            old = f.read()
        out = []
        for line in old.split("\n")[:-1] if old else []:
            rec = json.loads(line, object_pairs_hook=collections.OrderedDict)
            nid = rec["id"]
            seen.add(nid)
            new = collections.OrderedDict(rec)
            orig = rec.get("direction_original")
            if orig in LEGACY:
                r = reclass.get(nid)
                if r is None:
                    problems.append(f"{nid}：原技术方向是 {orig}，reclass_z.csv 里没有它")
                else:
                    if r["原方向"] != orig:
                        problems.append(f"{nid}：reclass_z.csv 的原方向 {r['原方向']} ≠ 原技术方向 {orig}")
                    if r["新方向"] not in dirs or r["新方向"] in LEGACY:
                        problems.append(f"{nid}：新方向 {r['新方向']} 不在分类表里")
                    new["direction"] = r["新方向"]
            elif nid in reclass:
                problems.append(f"{nid}：在 reclass_z.csv 里，但原技术方向是 {orig}")
            if labels is not None:
                lab = labels.get(nid)
                if lab is not None:  # nodes added after the labelling round are left as they are
                    sec, sk = split_list(lab["副方向"]), split_list(lab["技能"])
                    dec = decision(lab.get("疑问处理", ""))
                    if dec is not None:
                        to, frm, why = dec
                        base = reclass[nid]["新方向"] if orig in LEGACY else orig
                        if frm != base or lab["主方向"] != to or to not in dirs:
                            problems.append(f"{nid}：疑问处理“改为 {to}（原 {frm}）”与原主方向 {base} 或主方向栏 {lab['主方向']} 对不上")
                        else:
                            new["direction"] = to
                            line_ = change_log_line(to, frm, why)
                            log = new.get("change_log", "")
                            if line_ not in log:
                                new["change_log"] = f"{log}；{line_}" if log else line_
                    elif lab.get("疑问处理", "").startswith("改为"):
                        problems.append(f"{nid}：疑问处理写法应为“改为 X（原 Y）：理由”")
                    if lab["主方向"] != new["direction"]:
                        problems.append(f"{nid}：node_labels.csv 的主方向 {lab['主方向']} ≠ 图上的 {new['direction']}")
                    if len(sec) > MAX_SECONDARY or len(sk) > MAX_SKILLS:
                        problems.append(f"{nid}：副方向 {len(sec)} 个、技能 {len(sk)} 个，超过上限")
                    if len(set(sec)) != len(sec) or len(set(sk)) != len(sk):
                        problems.append(f"{nid}：副方向或技能有重复")
                    if new["direction"] in sec:
                        problems.append(f"{nid}：副方向与主方向重复")
                    problems += [f"{nid}：副方向 {x} 不在分类表里" for x in sec if x not in dirs or x in LEGACY]
                    problems += [f"{nid}：技能 {x} 不在分类表里" for x in sk if x not in skills]
                    for key, val in (("directions_secondary", sec), ("skills", sk)):
                        if val:
                            new[key] = val
                        else:
                            new.pop(key, None)
            if any(rec.get(k) != new.get(k) for k in TOUCHED):
                out.append(canonical_line(new, order))
            else:
                out.append(line)
        text = "".join(x + "\n" for x in out)
        files[path] = (old, text)
    missing = sorted(set(reclass) - seen)
    if missing:
        problems.append(f"reclass_z.csv 里有图上不存在的节点：{missing[:10]}")
    if labels is not None and set(labels) - seen:
        problems.append(f"node_labels.csv 里有图上不存在的节点：{sorted(set(labels) - seen)[:10]}")
    return files, problems


def changed_records(files):
    """Count records whose touched fields differ, per field."""
    c = collections.Counter()
    for old, new in files.values():
        a = [json.loads(x) for x in old.split("\n") if x]
        b = [json.loads(x) for x in new.split("\n") if x]
        for x, y in zip(a, b):
            fields = [k for k in TOUCHED if x.get(k) != y.get(k)]
            if fields:
                c["records"] += 1
            for k in fields:
                c[k] += 1
    return c


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true", help="只报告，不写文件；有改动时退出码为 1")
    ap.add_argument("--only-direction", action="store_true", help="只改主方向，不读 node_labels.csv")
    args = ap.parse_args()
    files, problems = plan(args.only_direction)
    if problems:
        sys.exit("不能应用：\n  " + "\n  ".join(problems[:50]))
    c = changed_records(files)
    print(f"要改的节点 {c['records']} 个：主方向 {c['direction']}，副方向 {c['directions_secondary']}，技能 {c['skills']}，改动记录 {c['change_log']}")
    if args.check:
        sys.exit(1 if c["records"] else 0)
    for path, (old, new) in files.items():
        if old != new:
            with open(path, "w", encoding="utf-8", newline="") as f:
                f.write(new)
    print("已写入 data/graph/nodes/")


if __name__ == "__main__":
    main()
