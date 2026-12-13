"""数据收尾（D4 第一件）：清掉节点和连线注意栏（note）里拼接备注时留下的分隔符残渣。

    python3 scripts/fill/clean_notes.py            # 改 data/graph/ 的节点、连线文件
    python3 scripts/fill/clean_notes.py --dry-run  # 只打印要改什么

- 只有分隔符（| ｜）或空白的：清空（去掉这个键）。
- 开头或结尾多出来的分隔符（| ｜，以及去掉“|”后露在开头结尾的“；”和空白）：去掉。
- 中间连着两个“|”的：并成一个（全图目前没有）。
别的内容一个字不动，不追加改动记录。可重跑，第二次跑没有改动。只用 Python 标准库。
"""
import os
import re
import sys
from collections import Counter

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import lib  # noqa: E402

ONLY_SEP = re.compile(r"[\s|｜]*")
EDGE_SEP = re.compile(r"^[\s|｜]*[|｜][\s|｜；;]*|[\s|｜；;]*[|｜][\s|｜]*$")
DOUBLE = re.compile(r"[|｜]\s*[|｜]")


def clean(note):
    if note is None:
        return None, None
    if ONLY_SEP.fullmatch(note):
        return "", "只有分隔符或空白"
    new = EDGE_SEP.sub("", note)
    kind = "开头或结尾有分隔符" if new != note else None
    if DOUBLE.search(new):
        new = DOUBLE.sub("|", new)
        kind = kind or "连着两个分隔符"
    return (new, kind) if kind else (note, None)


def main(dry=False):
    stats = Counter()
    changed = []
    for sub, label in (("nodes", "节点"), ("edges", "连线")):
        d = os.path.join(lib.GRAPH, sub)
        for fn in sorted(os.listdir(d)):
            path = os.path.join(d, fn)
            rows = lib.read_jsonl(path)
            dirty = False
            for r in rows:
                new, kind = clean(r.get("note"))
                if kind:
                    stats[(label, kind)] += 1
                    changed.append((label, r["id"], kind, r["note"], new))
                    if new:
                        r["note"] = new
                    else:
                        r.pop("note")
                    dirty = True
            if dirty and not dry:
                lib.write_jsonl(path, rows)
    for k, v in sorted(stats.items()):
        print(f"{k[0]}·{k[1]}：{v}")
    if dry:
        for x in changed[:40]:
            print(x)
    return changed


if __name__ == "__main__":
    main(dry="--dry-run" in sys.argv)
