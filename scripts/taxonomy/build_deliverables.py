"""Build everything that follows from data/taxonomy/reclass_z.csv.

    python3 scripts/taxonomy/build_deliverables.py

Inputs (read-only):
    data/taxonomy/taxonomy.json, data/taxonomy/reclass_z.csv, sources/timeline/facts.json,
    sources/excel/奇点纪元_第1至10组_加密.xlsx
    deliverables/归类验收材料_口径与问题.md   (optional, hand-written; appended to the review when present)
Outputs:
    data/taxonomy/direction_skill_affinity.json      (via build_affinity.py)
    deliverables/分类体系.xlsx
    deliverables/奇点纪元_第1至10组_分类更新.xlsx
    deliverables/归类验收材料.md
    deliverables/节点标签验收.xlsx, deliverables/节点标签验收材料.md   (via build_label_review.py, when node_labels.csv exists)

Deliverables and review material are not committed (deliverables/ is git-ignored on main); only the
scripts and the data files reclass_z.csv and direction_skill_affinity.json are.

Deterministic: the same inputs give byte-identical outputs. Validates reclass_z.csv first and stops on any problem.
"""
import collections
import os
import random
import re
import sys

import openpyxl
from openpyxl.utils import get_column_letter

import apply_to_graph
import build_affinity
from common import (AFFINITY, LABEL_COLUMNS, LEGACY, RECLASS_COLUMNS, ROOT, SOURCE_XLSX, load_json, load_labels,
                    load_nodes_edges, load_reclass, load_taxonomy, node_key, split_list)
from xlsx_patch import Package, cell_value_re, patch_sheet
from xlsx_util import save_deterministic, write_table

OUT_TAXONOMY_XLSX = os.path.join(ROOT, "deliverables/分类体系.xlsx")
OUT_UPDATED_XLSX = os.path.join(ROOT, "deliverables/奇点纪元_第1至10组_分类更新.xlsx")
REVIEW_MD = os.path.join(ROOT, "deliverables/归类验收材料.md")
ISSUES_MD = os.path.join(ROOT, "deliverables/归类验收材料_口径与问题.md")

DIR_COL = "年表技术方向"
NEW_COLUMNS = ["原技术方向", "方向名称", "主线或议题大类", "归类方式", "归类把握", "归类理由", "副方向", "技能"]
NEW_COLUMN_WIDTHS = [12, 26, 20, 10, 10, 60, 16, 22]
TAX_SHEET = "分类表"
Z_SHEET = "Z对应表"
SAMPLE_SEED = 20261212
SAMPLE_SIZE = 60
WAYS = ("整组", "逐个判定", "纠错")
REVIEW_WAY = "主方向疑问复核"  # 归类方式 for non-Z nodes whose main direction was changed by the doubt review
CONFIDENCE = ("高", "中", "低")


# ---------------------------------------------------------------- validation

def expected_way(rule, targets, new):
    if rule["rule"] == "all":
        return "整组" if new == targets[0] else "纠错"
    return "逐个判定" if new in targets else "纠错"


def validate_reclass(rows, nodes, tax):
    """Return a list of problems (empty when reclass_z.csv is consistent with the source and the taxonomy)."""
    problems = []
    dirs = {d["id"]: d for d in tax["directions"]}
    rules = {m["legacy"]: m for m in tax["legacy_map"]}
    z_nodes = {n["编号"]: n for n in nodes if n[DIR_COL] in rules}
    ids = [r["编号"] for r in rows]
    if len(rows) != len(z_nodes):
        problems.append(f"reclass_z.csv 有 {len(rows)} 行，原表 Z 类节点 {len(z_nodes)} 个")
    dup = sorted({i for i in ids if ids.count(i) > 1})
    if dup:
        problems.append(f"重复编号 {dup}")
    if sorted(set(ids) ^ set(z_nodes)):
        problems.append(f"编号不对应：{sorted(set(ids) ^ set(z_nodes))[:20]}")
    if ids != sorted(ids, key=node_key):
        problems.append("没有按编号排序")
    for r in rows:
        if list(r.keys()) != RECLASS_COLUMNS:
            problems.append(f"列名不对：{list(r.keys())}")
            break
    for r in rows:
        i, n = r["编号"], z_nodes.get(r["编号"])
        if n is None:
            continue
        if r["名字"] != n["名字"]:
            problems.append(f"{i} 名字与原表不同")
        if r["原方向"] != n[DIR_COL]:
            problems.append(f"{i} 原方向应为 {n[DIR_COL]}")
        new = r["新方向"]
        if new not in dirs or new in rules:
            problems.append(f"{i} 新方向 {new} 不在 directions 里或仍是旧编号")
            continue
        if r["新方向名称"] != dirs[new]["title"]:
            problems.append(f"{i} 新方向名称应为 {dirs[new]['title']}")
        m = rules[n[DIR_COL]]
        if r["方式"] != expected_way(m, m["to"], new):
            problems.append(f"{i} 方式应为 {expected_way(m, m['to'], new)}")
        if r["把握"] not in CONFIDENCE:
            problems.append(f"{i} 把握 {r['把握']} 无效")
        if not r["理由"] and not (r["方式"] == "整组" and r["把握"] == "高"):
            problems.append(f"{i} 缺理由")
    return problems


# ---------------------------------------------------------------- helpers

class Ctx:
    def __init__(self):
        self.tax = load_taxonomy()
        self.dirs = {d["id"]: d for d in self.tax["directions"]}
        self.sectors = {s["id"]: s for s in self.tax["sectors"]}
        self.skills = {s["id"]: s for s in self.tax["skills"]}
        self.discs = {d["id"]: d for d in self.tax["disciplines"]}
        self.rules = {m["legacy"]: m for m in self.tax["legacy_map"]}
        self.nodes, self.edges = load_nodes_edges()
        self.byid = {n["编号"]: n for n in self.nodes}
        self.reclass = load_reclass()
        self.rc = {r["编号"]: r for r in self.reclass}
        self.affinity = load_json(AFFINITY)
        self.received = collections.Counter(r["新方向"] for r in self.reclass)
        self.labels = load_labels()
        self.lab = {r["编号"]: r for r in self.labels} if self.labels is not None else {}

    def rule_text(self, legacy):
        m = self.rules[legacy]
        how = "整组改到 " if m["rule"] == "all" else "逐个判定 "
        return how + "、".join(f"{t} {self.dirs[t]['title']}" for t in m["to"])

    def sector_of(self, direction_id):
        return self.sectors[self.dirs[direction_id]["sector"]]

    def skill_list(self, ids):
        return "、".join(f"{k} {self.skills[k]['title']}" for k in ids)

    def distribution(self, legacy):
        c = collections.Counter(r["新方向"] for r in self.reclass if r["原方向"] == legacy)
        order = [d["id"] for d in self.tax["directions"]]
        return [(d, c[d]) for d in sorted(c, key=order.index)]


# ---------------------------------------------------------------- 分类体系.xlsx

def build_taxonomy_xlsx(ctx):
    tax = ctx.tax
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "总览"
    n = lambda kind, source, line=None: sum(1 for x in tax[kind] if x["source"] == source and (line is None or x.get("line") == line))
    rows = [
        ("学科线", "一级学科", n("disciplines", "upstream"), "二级技能", n("skills", "upstream"), "上游年表"),
        ("学科线（扩展）", "一级学科", n("disciplines", "platform"), "二级技能", n("skills", "platform"), "平台扩展"),
        ("产业线", "产业主线", n("sectors", "upstream", "industry"), "技术方向", n("directions", "upstream", "industry"), "上游年表"),
        ("社会议题线", "议题大类", n("sectors", "platform", "society"), "社会议题", n("directions", "platform", "society"), "平台扩展，承接原 Z01–Z12"),
        ("治理线", "企业治理路线", len(tax["governance"]["routes"]), "技术家族 / 企业治理能力",
         f"{len(tax['governance']['families'])} / {len(tax['governance']['capabilities'])}", "上游年表"),
    ]
    write_table(ws, ["线", "一级", "一级个数", "二级", "二级个数", "来源"], rows, [16, 14, 10, 24, 12, 30])
    ws.auto_filter.ref = None
    ways = collections.Counter(r["方式"] for r in ctx.reclass)
    conf = collections.Counter(r["把握"] for r in ctx.reclass)
    notes = [
        "",
        ("说明",),
        ("本文件由 scripts/taxonomy/build_deliverables.py 从 data/taxonomy/taxonomy.json、reclass_z.csv、direction_skill_affinity.json 生成，内容与它们一致。要改分类请改 platform_extension.json 后重新生成，不要手改本文件。",),
        ("上游的 14 个学科、51 个技能、11 条主线、104 个方向不改。平台扩展的编号带 X 或以 Z 加字母开头：DISCX1、KX01、ZA1。",),
        (f"原 Z01–Z12 共 {len(ctx.reclass)} 个节点已逐个归到新方向：整组 {ways['整组']}、逐个判定 {ways['逐个判定']}、纠错 {ways['纠错']}；把握 高 {conf['高']}、中 {conf['中']}、低 {conf['低']}。见“Z对应表”和“Z逐节点归类”。",),
        (f"方向×技能关联：104 个技术方向按历史年表 1,182 条事件的共现统计，{n('directions', 'platform', 'society')} 个社会议题取分类表规定的相关技能。口径见“方向×技能关联”表头说明和 direction_skill_affinity.json 的 method。",),
        (f"出处：{tax['provenance']['upstream']['repository']}，授权 {tax['provenance']['timeline']['licence']}，{tax['provenance']['timeline']['copyright']}。",),
    ]
    for r in notes:
        ws.append(list(r) if r else [])
    for row in ws.iter_rows(min_row=len(rows) + 3, max_row=ws.max_row):
        row[0].alignment = openpyxl.styles.Alignment(wrap_text=False)
    ws.cell(row=len(rows) + 3, column=1).font = openpyxl.styles.Font(bold=True)

    # 学科与技能
    ws = wb.create_sheet("学科与技能")
    rows = []
    for s in tax["skills"]:
        d = ctx.discs[s["discipline"]]
        rows.append((d["id"], d["title"], "上游" if d["source"] == "upstream" else "平台扩展", s["id"], s["title"],
                     "上游" if s["source"] == "upstream" else "平台扩展", s.get("scope", "")))
    order = {d["id"]: i for i, d in enumerate(tax["disciplines"])}
    rows.sort(key=lambda r: (order[r[0]], r[3].startswith("KX"), r[3]))
    write_table(ws, ["学科编号", "一级学科", "学科来源", "技能编号", "二级技能", "技能来源", "范围（扩展技能）"], rows,
                [10, 18, 10, 10, 24, 10, 60], wrap_cols=(6,))

    # 产业主线与方向
    ws = wb.create_sheet("产业主线与方向")
    rows = []
    for d in tax["directions"]:
        if d["line"] != "industry":
            continue
        s = ctx.sectors[d["sector"]]
        rows.append((s["id"], s["title"], s["title_en"], d["id"], d["title"], d["title_en"],
                     ctx.skill_list(d.get("skills_extra", [])), d.get("skills_extra_why", ""), ctx.received.get(d["id"], 0)))
    write_table(ws, ["主线编号", "产业主线", "主线英文名", "方向编号", "技术方向", "方向英文名", "补充的技能", "补充原因",
                     "接收的原 Z 类节点数"], rows, [11, 20, 30, 10, 26, 40, 30, 30, 12], wrap_cols=(6, 7))

    # 社会议题
    ws = wb.create_sheet("社会议题")
    rows = []
    for d in tax["directions"]:
        if d["line"] != "society":
            continue
        s = ctx.sectors[d["sector"]]
        rows.append((s["id"], s["title"], d["id"], d["title"], d["scope"], "、".join(d["legacy"]), ctx.skill_list(d["skills"]),
                     ctx.received.get(d["id"], 0)))
    write_table(ws, ["大类编号", "议题大类", "议题编号", "社会议题", "范围", "承接的原编号", "相关技能", "接收的原 Z 类节点数"], rows,
                [10, 14, 10, 20, 56, 12, 50, 12], wrap_cols=(4, 6))

    # Z对应表
    ws = wb.create_sheet("Z对应表")
    rows = []
    for m in tax["legacy_map"]:
        mine = [r for r in ctx.reclass if r["原方向"] == m["legacy"]]
        dist = ctx.distribution(m["legacy"])
        rows.append((m["legacy"], m["nodes"], len(mine), "整组改到目标" if m["rule"] == "all" else "逐个节点判定",
                     "；".join(f"{t} {ctx.dirs[t]['title']}" for t in m["to"]),
                     "；".join(f"{d} {ctx.dirs[d]['title']} {c}" for d, c in dist),
                     sum(1 for r in mine if r["方式"] == "纠错"), sum(1 for r in mine if r["把握"] == "低")))
    rows.append(("合计", sum(m["nodes"] for m in tax["legacy_map"]), len(ctx.reclass), "", "", "",
                 sum(1 for r in ctx.reclass if r["方式"] == "纠错"), sum(1 for r in ctx.reclass if r["把握"] == "低")))
    write_table(ws, ["原编号", "分类表登记的节点数", "实际归类的节点数", "规则", "规定去向", "实际去向及个数", "纠错个数", "把握低的个数"],
                rows, [8, 12, 12, 14, 50, 70, 10, 12], wrap_cols=(4, 5))
    ws.auto_filter.ref = f"A1:H{len(rows)}"
    ws.append([])
    ws.append([tax["legacy_map_note"]])

    # Z逐节点归类
    ws = wb.create_sheet("Z逐节点归类")
    rows = []
    for r in ctx.reclass:
        n = ctx.byid[r["编号"]]
        rows.append([r[c] for c in RECLASS_COLUMNS] + [n["节点类型"], n["所属组"], n["所属门槛"] or ""])
    write_table(ws, RECLASS_COLUMNS + ["节点类型", "所属组", "所属门槛"], rows,
                [10, 40, 8, 8, 22, 10, 6, 60, 8, 18, 10], wrap_cols=(1, 7))
    ws.freeze_panes = "C2"

    # 方向×技能关联
    ws = wb.create_sheet("方向×技能关联")
    rows = []
    for a in ctx.affinity["directions"]:
        sec = ctx.sectors[a["sector"]]
        base = [a["direction"], a["title"], "产业线" if a["line"] == "industry" else "社会议题线", sec["title"],
                "年表共现" if a["basis"] == "timeline" else "分类表规定", a["events"]]
        for s in a["skills"]:
            rows.append(base + [s["skill"], s["title"], ctx.discs[ctx.skills[s["skill"]]["discipline"]]["title"],
                                s["count"], s["weight"], s["lift"], "年表统计" if a["basis"] == "timeline" else "议题相关技能"])
        for s in a.get("skills_extra", []):
            rows.append(base + [s["skill"], s["title"], ctx.discs[ctx.skills[s["skill"]]["discipline"]]["title"],
                                None, None, None, "补充技能（skills_extra，不计权重）"])
    write_table(ws, ["方向编号", "方向名称", "线", "主线或议题大类", "依据", "事件数", "技能编号", "技能名称", "所属学科",
                     "共现次数", "权重", "lift", "来源"], rows, [10, 26, 12, 18, 12, 8, 10, 24, 18, 10, 9, 9, 28])
    for row in ws.iter_rows(min_row=2, min_col=11, max_col=11):
        row[0].number_format = "0.0000"

    # 治理线
    ws = wb.create_sheet("治理线")
    g = tax["governance"]
    rows = [("技术家族", f["id"], f["title"], f.get("title_en", ""), "") for f in g["families"]]
    rows += [("治理层级", lv["id"], lv["title"], "", "") for lv in g["levels"]]
    rows += [("企业治理路线", r["id"], r["title"], "", "") for r in g["routes"]]
    rows += [("企业治理能力", c["id"], c["title"], "", c["route"]) for c in g["capabilities"]]
    write_table(ws, ["类型", "编号", "名称", "英文名", "所属路线"], rows, [14, 8, 20, 40, 10])
    ws.append([])
    ws.append(["治理路线和治理能力只从上游读取了一次，使用前需对照上游文件复核。"])

    save_deterministic(wb, OUT_TAXONOMY_XLSX)


# ---------------------------------------------------------------- 分类更新.xlsx

def taxonomy_rows(ctx):
    rows = []
    for d in ctx.tax["directions"]:
        s = ctx.sectors[d["sector"]]
        line = "产业线" if d["line"] == "industry" else "社会议题线"
        skills = d.get("skills", []) + d.get("skills_extra", [])
        rows.append((line, s["id"], s["title"], d["id"], d["title"], d["title_en"], d.get("scope", ""),
                     "、".join(d.get("legacy", [])), ctx.skill_list(skills)))
    return rows


def build_updated_xlsx(ctx):
    """Patch the team workbook at the XML level (see xlsx_patch.py for why not openpyxl load/save)."""
    pkg = Package(SOURCE_XLSX)
    part = pkg.sheet_part("节点")
    head = list(ctx.nodes[0].keys())
    col_id = get_column_letter(head.index("编号") + 1)
    col_dir = get_column_letter(head.index(DIR_COL) + 1)

    def row_fn(r, body):
        m = cell_value_re(col_id, r).search(body)
        if not m:
            return body, []
        nid = m.group(2)
        md = cell_value_re(col_dir, r).search(body)
        old = md.group(2)
        rc = ctx.rc.get(nid)
        lab = ctx.lab.get(nid)
        dec = apply_to_graph.decision(lab.get("疑问处理", "")) if lab else None
        if old in ctx.rules:
            new = rc["新方向"]
            body = body[:md.start(2)] + new + body[md.end(2):]
        elif dec is not None:  # 主方向疑问复核后改了主方向
            new = dec[0]
            body = body[:md.start(2)] + new + body[md.end(2):]
        else:
            new = old
        vals = [old, ctx.dirs[new]["title"], ctx.sector_of(new)["title"]]
        if old in ctx.rules:
            vals += [rc["方式"], rc["把握"], rc["理由"]]
        elif dec is not None:
            vals += [REVIEW_WAY, None, dec[2]]
        else:
            vals += [None, None, None]
        vals += [lab["副方向"] or None, lab["技能"] or None] if lab else [None, None]
        return body, vals

    xml = pkg.read(part)
    xml, old_last, new_last, last_row = patch_sheet(xml, NEW_COLUMNS, row_fn, len(head) + 1, NEW_COLUMN_WIDTHS)
    pkg.write(part, xml)
    wb = pkg.read("xl/workbook.xml")
    wb = wb.replace(f"'节点'!$A$1:${old_last}${last_row}<", f"'节点'!$A$1:${new_last}${last_row}<", 1)
    pkg.write("xl/workbook.xml", wb)

    header_style = re.search(r'<c r="A1" s="(\d+)"', xml).group(1)
    wrap = pkg.add_wrap_style()
    pkg.add_sheet(TAX_SHEET, ["线", "主线或议题大类编号", "主线或议题大类", "方向编号", "方向名称", "英文名", "范围", "承接的原编号", "相关技能"],
                  taxonomy_rows(ctx), [12, 12, 20, 10, 26, 40, 56, 12, 50], header_style, wrap, (6, 8))
    rows = [(r["编号"], r["名字"], r["原方向"], ctx.rule_text(r["原方向"]), r["新方向"], r["新方向名称"], r["方式"], r["把握"],
             r["理由"]) for r in ctx.reclass]
    pkg.add_sheet(Z_SHEET, ["编号", "名字", "原方向", "原编号的去向规则", "新方向", "新方向名称", "方式", "把握", "理由"], rows,
                  [10, 40, 8, 40, 8, 22, 10, 6, 60], header_style)
    pkg.save(OUT_UPDATED_XLSX)


# ---------------------------------------------------------------- review markdown

def md_cell(s):
    return str(s if s is not None else "").replace("|", "／").replace("\n", " ")


def build_review(ctx):
    rc, dirs = ctx.reclass, ctx.dirs
    order = [d["id"] for d in ctx.tax["directions"]]
    out = []
    w = out.append
    ways = collections.Counter(r["方式"] for r in rc)
    conf = collections.Counter(r["把握"] for r in rc)
    w("# 原 Z01–Z12 节点重新归类：验收材料")
    w("")
    w("本文件由 `scripts/taxonomy/build_deliverables.py` 根据 `data/taxonomy/reclass_z.csv` 生成，不要手改。归类本身是人工阅读判断的结果，`reclass_z.csv` 是唯一依据。")
    w("")
    w("## 1. 总数")
    w("")
    w(f"- 归类节点 {len(rc)} 个（应为 1,347）。")
    w(f"- 方式：整组 {ways['整组']}，逐个判定 {ways['逐个判定']}，纠错 {ways['纠错']}。")
    w(f"- 把握：高 {conf['高']}，中 {conf['中']}，低 {conf['低']}。")
    w("")
    w("## 2. 每个新方向接收了多少节点")
    w("")
    w("| 新方向 | 名称 | 线 | 节点数 | 其中纠错进来的 |")
    w("|---|---|---|---|---|")
    corr_in = collections.Counter(r["新方向"] for r in rc if r["方式"] == "纠错")
    for d in sorted(ctx.received, key=order.index):
        w(f"| {d} | {dirs[d]['title']} | {'社会议题' if dirs[d]['line'] == 'society' else '技术方向'} | {ctx.received[d]} | {corr_in.get(d, 0)} |")
    w(f"| 合计 | | | {sum(ctx.received.values())} | {sum(corr_in.values())} |")
    w("")
    w("## 3. 每个原编号分到了哪些新方向")
    w("")
    w("| 原编号 | 节点数 | 规则 | 去向及个数 |")
    w("|---|---|---|---|")
    for m in ctx.tax["legacy_map"]:
        dist = ctx.distribution(m["legacy"])
        w(f"| {m['legacy']} | {sum(c for _, c in dist)} | {ctx.rule_text(m['legacy'])} | {'；'.join(f'{d} {c}' for d, c in dist)} |")
    w(f"| 合计 | {len(rc)} | | |")
    w("")
    w("`rule=all` 的原编号下，除标为“纠错”的节点外，其余全部去了规定的目标（脚本校验）。")
    w("")
    corr = [r for r in rc if r["方式"] == "纠错"]
    w(f"## 4. 全部纠错节点（{len(corr)} 个）")
    w("")
    w("| 编号 | 名字 | 原方向 | 默认去向 | 改到 | 把握 | 理由 |")
    w("|---|---|---|---|---|---|---|")
    for r in corr:
        m = ctx.rules[r["原方向"]]
        w(f"| {r['编号']} | {md_cell(r['名字'])} | {r['原方向']} | {'/'.join(m['to'])} | {r['新方向']} {dirs[r['新方向']]['title']} | {r['把握']} | {md_cell(r['理由'])} |")
    w("")
    low = [r for r in rc if r["把握"] == "低"]
    w(f"## 5. 把握为“低”的节点（{len(low)} 个）")
    w("")
    w("| 编号 | 名字 | 原方向 | 新方向 | 方式 | 理由 |")
    w("|---|---|---|---|---|---|")
    for r in low:
        w(f"| {r['编号']} | {md_cell(r['名字'])} | {r['原方向']} | {r['新方向']} {dirs[r['新方向']]['title']} | {r['方式']} | {md_cell(r['理由'])} |")
    w("")
    per = [r["编号"] for r in rc if r["方式"] == "逐个判定"]
    sample = sorted(random.Random(SAMPLE_SEED).sample(per, SAMPLE_SIZE), key=node_key)
    w(f"## 6. 逐个判定抽查样本（{SAMPLE_SIZE} 个，随机种子 {SAMPLE_SEED}，从 {len(per)} 个“逐个判定”节点中抽取）")
    w("")
    w("| 编号 | 名字 | 达成标准 | 原方向 | 新方向 | 把握 | 理由 |")
    w("|---|---|---|---|---|---|---|")
    for i in sample:
        r, n = ctx.rc[i], ctx.byid[i]
        w(f"| {i} | {md_cell(r['名字'])} | {md_cell(n['达成标准'])} | {r['原方向']} | {r['新方向']} {dirs[r['新方向']]['title']} | {r['把握']} | {md_cell(r['理由'])} |")
    w("")
    # ladders
    lad = collections.defaultdict(list)
    for r in rc:
        n = ctx.byid[r["编号"]]
        key = r["编号"] if n["节点类型"] == "门槛" else n["所属门槛"]
        if key in ctx.rc:
            lad[key].append(r["编号"])
    split = {k: v for k, v in lad.items() if len({ctx.rc[i]["新方向"] for i in v}) > 1}
    w("## 7. 阶梯一致性")
    w("")
    w(f"Z 类节点组成 {len(lad)} 条阶梯（门槛加挂在它下面的里程碑和事件；挂在方向轨道上的节点不算阶梯）。"
      f"其中 {len(lad) - len(split)} 条全部在同一方向，{len(split)} 条有成员与门槛不同。"
      "与门槛不同的成员，理由里都写明了“阶梯 X 其余在 Y”或说明了为何跟门槛不同（多为挂在社会门槛下、本身讲另一件事的事件）。")
    w("")
    w("| 门槛 | 门槛方向 | 与门槛不同的成员 |")
    w("|---|---|---|")
    for k in sorted(split, key=node_key):
        th = ctx.rc[k]["新方向"]
        diff = [f"{i}→{ctx.rc[i]['新方向']}" for i in sorted(split[k], key=node_key) if ctx.rc[i]["新方向"] != th]
        w(f"| {k} {md_cell(ctx.byid[k]['名字'])} | {th} | {'，'.join(diff)} |")
    w("")
    if os.path.exists(ISSUES_MD):
        with open(ISSUES_MD, encoding="utf-8") as f:
            w(f.read().rstrip("\n"))
    else:
        w(f"（手写部分“归类口径”和“分类体系问题”不在本工作区：{os.path.relpath(ISSUES_MD, ROOT)} 不存在。）")
    w("")
    with open(REVIEW_MD, "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(out))


def main():
    build_affinity.main()
    os.makedirs(os.path.join(ROOT, "deliverables"), exist_ok=True)
    ctx = Ctx()
    problems = validate_reclass(ctx.reclass, ctx.nodes, ctx.tax)
    if problems:
        sys.exit("reclass_z.csv 有问题：\n  " + "\n  ".join(problems[:50]))
    build_taxonomy_xlsx(ctx)
    print("wrote", os.path.relpath(OUT_TAXONOMY_XLSX, ROOT))
    build_updated_xlsx(ctx)
    print("wrote", os.path.relpath(OUT_UPDATED_XLSX, ROOT))
    build_review(ctx)
    print("wrote", os.path.relpath(REVIEW_MD, ROOT))
    import build_label_review
    build_label_review.main()


if __name__ == "__main__":
    main()
