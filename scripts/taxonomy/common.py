"""Shared helpers for the taxonomy scripts. Standard library plus openpyxl."""
import csv
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SOURCE_XLSX = os.path.join(ROOT, "sources/excel/奇点纪元_第1至10组_加密.xlsx")
TAXONOMY = os.path.join(ROOT, "data/taxonomy/taxonomy.json")
RECLASS = os.path.join(ROOT, "data/taxonomy/reclass_z.csv")
AFFINITY = os.path.join(ROOT, "data/taxonomy/direction_skill_affinity.json")
FACTS = os.path.join(ROOT, "sources/timeline/facts.json")
LEGACY = [f"Z{i:02d}" for i in range(1, 13)]
RECLASS_COLUMNS = ["编号", "名字", "原方向", "新方向", "新方向名称", "方式", "把握", "理由"]
LABELS = os.path.join(ROOT, "data/taxonomy/node_labels.csv")
LABEL_COLUMNS = ["编号", "名字", "主方向", "副方向", "技能", "把握", "理由", "主方向疑问", "疑问处理"]
LIST_SEP = "、"


def load_json(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def load_taxonomy():
    return load_json(TAXONOMY)


def node_key(node_id):
    """Sort N001 < N099 < N1000 numerically."""
    return (node_id[0], int(node_id[1:]))


def load_nodes_edges(path=SOURCE_XLSX):
    import openpyxl
    wb = openpyxl.load_workbook(path, read_only=True)
    out = []
    for name in ("节点", "连线"):
        it = wb[name].iter_rows(values_only=True)
        head = next(it)
        out.append([dict(zip(head, r)) for r in it if any(v is not None for v in r)])
    wb.close()
    return out


def load_reclass(path=RECLASS):
    with open(path, encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def load_labels(path=LABELS):
    """node_labels.csv rows, or None when the file does not exist yet."""
    if not os.path.exists(path):
        return None
    with open(path, encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def split_list(cell):
    return [x for x in (cell or "").split(LIST_SEP) if x]
