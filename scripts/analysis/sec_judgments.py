"""判断类内容的抽样：生成样本（固定种子），读入两位判断者的结果，算一致率和与规则初筛的一致率。

样本写到 reports/数据画像/抽样/（不进 git）；判断结果放在 scripts/analysis/judgments/<任务>_<判断者>.jsonl（进 git），
每行 {"id": 编号, ...判断字段}。判据写在 judgments/判据.md 之外的地方会丢，所以判据也写在本文件的 RUBRICS 里。
"""
import json
import os
import random
from collections import Counter, defaultdict

from common import JUDGMENT_DIR, OUT_DIR, natural_key, pct, read_jsonl

SEED = 2026

TASKS = {
    "可判定性": {"field": "判定", "values": ["可判定", "部分可判定", "不可判定"]},
    "依据归类": {"field": "类别", "values": ["引用历史年表事件", "同某节点或连线的依据", "有题名和出处", "有机构和时间，无题名",
                                         "只有部分出处信息", "写明未查到", "只有推理或判断，无出处"]},
    "抑制线": {"field": "含义", "values": ["互斥", "反制或回应", "阻碍或延缓", "资源或注意力竞争", "其它"]},
    "促进线": {"field": "含义", "values": ["实为必要条件", "提供能力或条件", "需求或压力", "示范或扩散", "资源或资金", "制度或规则推动",
                                       "因果后果", "弱相关或只是信号"]},
    "标签": {"field": "技能", "values": ["合适", "部分合适", "不合适"]},
}


def make_samples(d):
    rnd = random.Random(SEED)
    samples = {}
    # 可判定性：按类型分层
    s = []
    for t, k in (("门槛", 60), ("里程碑", 50), ("事件", 50)):
        pool = sorted([n["id"] for n in d.nodes if n["node_type"] == t], key=natural_key)
        s += rnd.sample(pool, k)
    samples["可判定性"] = [{"id": i, "类型": d.node[i]["node_type"], "类别": d.node[i]["category"], "年份": d.node[i]["year"],
                         "名字": d.node[i]["name"], "达成标准": d.node[i]["criteria"]} for i in s]
    # 依据归类：非空且不是待补
    pool = sorted([n["id"] for n in d.nodes if (n.get("status_basis") or "").strip() not in ("", "待补", "待补。")], key=natural_key)
    s = rnd.sample(pool, 120)
    samples["依据归类"] = [{"id": i, "现状": d.node[i]["status"], "名字": d.node[i]["name"], "现状的依据": d.node[i]["status_basis"]} for i in s]
    # 抑制线
    pool = sorted([e["id"] for e in d.edges if e["relation"] == "抑制"], key=natural_key)
    eidx = {e["id"]: e for e in d.edges}
    s = rnd.sample(pool, 120)

    def edge_rec(i):
        e = eidx[i]
        a, b = d.node[e["from"]], d.node[e["to"]]
        return {"id": i, "起点": f"{a['id']}〔{a['node_type']}·{a['year']}〕{a['name']}", "起点达成标准": a["criteria"],
                "终点": f"{b['id']}〔{b['node_type']}·{b['year']}〕{b['name']}", "终点达成标准": b["criteria"],
                "关系": e["relation"], "一句理由": e.get("reason", "")}
    samples["抑制线"] = [edge_rec(i) for i in s]
    # 促进线：按用途分层
    s = []
    for p, k in (("跨接", 40), ("阶梯", 30), ("后果", 25), ("挂接", 20), ("主干", 15), (None, 20)):
        pool = sorted([e["id"] for e in d.edges if e["relation"] == "促进" and e.get("purpose") == p], key=natural_key)
        s += rnd.sample(pool, k)
    samples["促进线"] = [edge_rec(i) | {"用途": eidx[i].get("purpose", "（空）")} for i in s]
    # 标签
    pool = sorted([n["id"] for n in d.nodes], key=natural_key)
    s = rnd.sample(pool, 100)

    def lab(i):
        n = d.node[i]
        return {"id": i, "名字": n["name"], "达成标准": n["criteria"],
                "主方向": f"{n['direction']} {d.direction_title(n['direction'])}",
                "副方向": [f"{x} {d.direction_title(x)}" for x in n.get("directions_secondary", [])],
                "技能": [f"{k} {d.skills[k]['title']}（{d.disciplines[d.skills[k]['discipline']]['title']}）" for k in n.get("skills", [])]}
    samples["标签"] = [lab(i) for i in s]

    sdir = os.path.join(OUT_DIR, "抽样")
    os.makedirs(sdir, exist_ok=True)
    for k, rows in samples.items():
        with open(os.path.join(sdir, f"{k}.jsonl"), "w", encoding="utf-8") as f:
            for r in rows:
                f.write(json.dumps(r, ensure_ascii=False) + "\n")
    # 分类表（标签任务要用）
    with open(os.path.join(sdir, "分类表.txt"), "w", encoding="utf-8") as f:
        for did in sorted(d.directions, key=natural_key):
            x = d.directions[did]
            f.write(f"方向 {did} {x['title']}（{d.sector_title(x['sector'])}）\n")
        for kid in sorted(d.skills, key=natural_key):
            x = d.skills[kid]
            f.write(f"技能 {kid} {x['title']}（{d.disciplines[x['discipline']]['title']}）\n")
    return samples


def load_judgments(task):
    out = {}
    if not os.path.isdir(JUDGMENT_DIR):
        return out
    for fn in sorted(os.listdir(JUDGMENT_DIR)):
        if fn.startswith(task + "_") and fn.endswith(".jsonl"):
            rater = fn[len(task) + 1:-6]
            out[rater] = {r["id"]: r for r in read_jsonl(os.path.join(JUDGMENT_DIR, fn))}
    return out


def cohen_kappa(a, b, cats):
    n = len(a)
    if n == 0:
        return None
    po = sum(1 for x, y in zip(a, b) if x == y) / n
    ca, cb = Counter(a), Counter(b)
    pe = sum(ca[c] * cb[c] for c in cats) / (n * n)
    return round((po - pe) / (1 - pe), 3) if pe < 1 else None


def run(d, out):
    samples = make_samples(d)
    summary = []
    for task, spec in TASKS.items():
        ids = [r["id"] for r in samples[task]]
        js = load_judgments(task)
        raters = sorted(js)
        fld = spec["field"]
        rows = []
        dist = {r: Counter() for r in raters}
        for i in ids:
            row = [i]
            for r in raters:
                v = js[r].get(i, {}).get(fld, "")
                dist[r][v] += 1
                row += [v, js[r].get(i, {}).get("说明", "")]
            if task == "可判定性":
                row.append(d._criteria_class.get(i, ""))
            if task == "依据归类":
                row.append(d._basis_class.get(i, ""))
            rows.append(row)
        headers = ["编号"]
        for r in raters:
            headers += [f"{r}·{fld}", f"{r}·说明"]
        if task == "可判定性":
            headers.append("规则初筛档位")
        if task == "依据归类":
            headers.append("规则归类")
        name = {"可判定性": "文字_可判定性抽样核对", "依据归类": "证据_归类抽样核对", "抑制线": "组织_抑制线含义抽样",
                "促进线": "组织_促进线含义抽样", "标签": "标签_抽样核对"}[task]
        out.table(name, headers, rows, f"样本 {len(ids)} 条（固定种子 {SEED}）；判断者 {len(raters)} 位")
        out.num(f"抽样.{task}.样本数", len(ids))
        out.num(f"抽样.{task}.判断者", raters)
        for r in raters:
            done = sum(1 for i in ids if js[r].get(i, {}).get(fld))
            out.num(f"抽样.{task}.{r}.完成", done)
            out.num(f"抽样.{task}.{r}.分布", {k: v for k, v in dist[r].most_common() if k})
        if len(raters) >= 2:
            a, b = raters[0], raters[1]
            both = [i for i in ids if js[a].get(i, {}).get(fld) and js[b].get(i, {}).get(fld)]
            va = [js[a][i][fld] for i in both]
            vb = [js[b][i][fld] for i in both]
            agree = sum(1 for x, y in zip(va, vb) if x == y)
            out.num(f"抽样.{task}.两位一致率", pct(agree, len(both)))
            out.num(f"抽样.{task}.两位kappa", cohen_kappa(va, vb, spec["values"]))
            # 两位一致的取值分布（报告用这个作为“判断结果”）
            cons = Counter(x for x, y in zip(va, vb) if x == y)
            out.num(f"抽样.{task}.两位一致的分布", dict(cons.most_common()))
            # 合并分布：两位各算半票
            half = Counter()
            for x, y in zip(va, vb):
                half[x] += 0.5
                half[y] += 0.5
            out.num(f"抽样.{task}.两位平均分布", {k: v for k, v in half.most_common()})
            if task in ("可判定性", "依据归类"):
                rule = d._criteria_class if task == "可判定性" else d._basis_class
                if task == "可判定性":
                    # 规则档位甲 ↔ 可判定；乙丙丁 ↔ 非“可判定”
                    m = sum(1 for i in both if (rule[i].startswith("甲")) == (js[a][i][fld] == "可判定"))
                    m2 = sum(1 for i in both if (rule[i].startswith("甲")) == (js[b][i][fld] == "可判定"))
                    cross = Counter((rule[i][:1], js[a][i][fld]) for i in both)
                    out.num(f"抽样.{task}.规则档位x{a}", {f"{k[0]}·{k[1]}": v for k, v in sorted(cross.items())})
                else:
                    m = sum(1 for i in both if rule[i] == js[a][i][fld])
                    m2 = sum(1 for i in both if rule[i] == js[b][i][fld])
                out.num(f"抽样.{task}.规则与{a}一致率", pct(m, len(both)))
                out.num(f"抽样.{task}.规则与{b}一致率", pct(m2, len(both)))
        # 次要字段：各位分布和两位一致率
        for sub in {"抑制线": ["成立"], "促进线": ["强度", "成立"], "标签": ["副方向"]}.get(task, []):
            for r in raters:
                out.num(f"抽样.{task}.{r}.{sub}", dict(Counter(js[r].get(i, {}).get(sub, "") for i in ids).most_common()))
            if len(raters) >= 2:
                a, b = raters[0], raters[1]
                both = [i for i in ids if js[a].get(i, {}).get(sub) and js[b].get(i, {}).get(sub)]
                out.num(f"抽样.{task}.{sub}.两位一致率", pct(sum(1 for i in both if js[a][i][sub] == js[b][i][sub]), len(both)))
        # 按分层（类型或用途）看主字段，两位各算半票
        strat = {"可判定性": "类型", "促进线": "用途"}.get(task)
        if strat and len(raters) >= 2:
            srec = {r["id"]: r[strat] for r in samples[task]}
            c = defaultdict(Counter)
            for i in ids:
                for r in raters[:2]:
                    v = js[r].get(i, {}).get(fld)
                    if v:
                        c[srec[i]][v] += 0.5
            out.num(f"抽样.{task}.按{strat}", {k: dict(v.most_common()) for k, v in sorted(c.items())})
        # 附加字段的分布
        for r in raters:
            extra = Counter()
            for i in ids:
                rec = js[r].get(i, {})
                for key in ("缺陷", "漏掉的学科", "副方向"):
                    v = rec.get(key)
                    if isinstance(v, list):
                        for x in v:
                            extra[f"{key}:{x}"] += 1
                    elif v:
                        extra[f"{key}:{v}"] += 1
            if extra:
                out.num(f"抽样.{task}.{r}.附加", dict(extra.most_common(25)))
