"""数据补全第三轮：复核反复指出的两类字段问题，按图里现有的写法统一改，写成修订补丁。

    python3 scripts/fill/fix3.py

写 reports/数据补全/第三轮/修订/Z0_机械修正.jsonl（不进 git），merge3.py 读修订目录时并入。只改字段，不改达成标准，不触发重判。
1. 事件的类别按事件类型定（现有 823 个后果反弹事件的写法，见 CAT_OK）：类别不在该事件类型的常用值里时，改为最常用的那个。
2. 台阶的可信度不低于所属门槛（现有阶梯里门槛 A、台阶 B 的只有 5 个，门槛 B、台阶 A 的有 126 个）：低于门槛时改为门槛的值。
只用 Python 标准库，结果确定。
"""
import json
import os
import sys
from collections import OrderedDict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import lib  # noqa: E402

OUT = os.path.join(lib.ROOT, "reports", "数据补全", "第三轮", "修订", "Z0_机械修正.jsonl")
# 事件类型 → 现有后果反弹事件里占比一成五以上的类别（第一个是最常用的）
CAT_OK = {
    "法规政策": ["规则"], "事故": ["突发"], "执法或诉讼": ["规则"], "机构设立或协议": ["规则", "格局"],
    "撤销或回退": ["规则", "格局"], "部署证据": ["落地", "格局"], "投资或基建": ["落地", "格局"], "社会动员": ["社会"],
    "产品或服务发布": ["落地"], "论文或基准": ["能力", "落地"],
}
RANK = {"A": 0, "B": 1, "C": 2}


def main():
    nodes, edges, endings = lib.load_base(lib.PROP3)
    node = {n["id"]: n for n in nodes}
    prop = lib.load_proposals(lib.PROP3)
    out = []
    for n in prop["nodes"]:
        pt = OrderedDict([("kind", "node_patch"), ("_local", n["_local"])])
        why = []
        if n.get("node_type") == "事件":
            ok = CAT_OK.get(n.get("event_type"))
            if ok and n.get("category") not in ok:
                pt["category"] = ok[0]
                why.append(f"类别 {n.get('category')} → {ok[0]}（事件类型“{n.get('event_type')}”的常用类别）")
        if n.get("node_type") == "里程碑":
            tc = node.get(n.get("threshold"), {}).get("credibility")
            if tc in RANK and RANK.get(n.get("credibility"), 0) > RANK[tc]:
                pt["credibility"] = tc
                why.append(f"可信度 {n.get('credibility')} → {tc}（台阶不低于所属门槛）")
        if why:
            pt["_rev"] = "机械修正：" + "；".join(why)
            out.append(pt)
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    lib.write_jsonl(OUT, out)
    print(f"写出 {OUT}：{len(out)} 条（类别 {sum(1 for x in out if 'category' in x)}，可信度 {sum(1 for x in out if 'credibility' in x)}）")


if __name__ == "__main__":
    main()
