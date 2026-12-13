"""Cell-by-cell check of deliverables/奇点纪元_第1至10组_分类更新.xlsx against the source workbook.

    python3 scripts/taxonomy/check_updated_xlsx.py [--report PATH]

Proves that the only differences are the allowed ones:
  1. "节点"!年表技术方向: the Z01–Z12 cells now hold the new code from reclass_z.csv; the non-Z nodes whose main
     direction was changed by the doubt review (node_labels.csv 疑问处理 "改为 X（原 Y）：理由") hold X; every
     other cell of that column is unchanged.
  2. "节点": eight columns appended on the right (原技术方向, 方向名称, 主线或议题大类, 归类方式, 归类把握, 归类理由,
     副方向, 技能) holding exactly the expected values (副方向、技能 from node_labels.csv, empty when it is absent); filter range widened to cover them; their column widths.
  3. Two sheets appended at the end: 分类表, Z对应表.
  4. One cell style appended to styles.xml (used only by the new sheets).
Everything else must be equal. The check runs on three levels:
  A. package: every zip part other than the five that must change is byte-identical;
  B. XML: every <c> element of the 节点 sheet is byte-identical except the allowed ones, and the sheet XML outside
     the cells differs only in dimension / cols / autoFilter;
  C. openpyxl: every cell of every original sheet has the same value and the same style (font, fill, border,
     alignment, number format, protection), sheet order, freeze panes, column widths, filters and merged cells.
Expected values are recomputed here from taxonomy.json, reclass_z.csv and node_labels.csv, independently of build_deliverables.py.
Exits non-zero on any difference. Read-only.
"""
import argparse
import collections
import hashlib
import os
import re
import subprocess
import sys
import zipfile

import openpyxl
from openpyxl.utils import get_column_letter

from common import LEGACY, ROOT, SOURCE_XLSX, load_labels, load_reclass, load_taxonomy

NEW_XLSX = os.path.join(ROOT, "deliverables/奇点纪元_第1至10组_分类更新.xlsx")
NEW_COLUMNS = ["原技术方向", "方向名称", "主线或议题大类", "归类方式", "归类把握", "归类理由", "副方向", "技能"]
NEW_SHEETS = ["分类表", "Z对应表"]
CELL_RE = re.compile(r'<c r="([A-Z]+)(\d+)"[^>]*?(?:/>|>.*?</c>)', re.S)


class Report:
    def __init__(self):
        self.lines, self.failures = [], 0

    def ok(self, cond, msg):
        self.lines.append(("通过  " if cond else "不通过 ") + msg)
        if not cond:
            self.failures += 1
        return cond

    def info(self, msg):
        self.lines.append("      " + msg)


def unescape_t(s):
    return re.sub(r"&#(\d+);", lambda m: chr(int(m.group(1))), s).replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&")


def cell_text(xml):
    m = re.search(r"<t[^>]*>(.*?)</t>", xml, re.S)
    return unescape_t(m.group(1)) if m else None


_STYLE_CACHE = {}


def style_key(c):
    """The resolved style of a cell. Memoised on the cell's style-index tuple per workbook (resolving is slow)."""
    k = (id(c.parent.parent), tuple(c._style) if c._style is not None else None)
    if k not in _STYLE_CACHE:
        _STYLE_CACHE[k] = (repr(c.font), repr(c.fill), repr(c.border), repr(c.alignment), c.number_format, repr(c.protection))
    return _STYLE_CACHE[k]


def sheet_targets(z):
    wb = z.read("xl/workbook.xml").decode()
    rels = z.read("xl/_rels/workbook.xml.rels").decode()
    out = []
    for name, rid in re.findall(r'<sheet [^>]*name="([^"]+)"[^>]*r:id="(rId\d+)"', wb):
        out.append((name, re.search(rf'Target="([^"]+)" Id="{rid}"', rels).group(1).lstrip("/")))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--report", help="also write the report to this file")
    ap.add_argument("--new", default=NEW_XLSX, help="workbook to check (default: the deliverable)")
    args = ap.parse_args()
    new_xlsx = args.new
    rep = Report()
    tax = load_taxonomy()
    dirs = {d["id"]: d for d in tax["directions"]}
    sectors = {s["id"]: s for s in tax["sectors"]}
    rc = {r["编号"]: r for r in load_reclass()}
    labels = load_labels()
    lab = {r["编号"]: r for r in labels} if labels is not None else {}
    # 主方向疑问复核后改了主方向的非 Z 节点："改为 X（原 Y）：理由"
    decided = {}
    for i, r in lab.items():
        m = re.match(r"^改为 ([A-Z]+[0-9]+)（原 ([A-Z]+[0-9]+)）：(.+)$", r.get("疑问处理", "") or "")
        if m:
            decided[i] = m.groups()

    rep.info(f"原文件  {os.path.relpath(SOURCE_XLSX, ROOT)}  sha256 {hashlib.sha256(open(SOURCE_XLSX, 'rb').read()).hexdigest()[:16]}")
    rep.info(f"新文件  {os.path.relpath(new_xlsx, ROOT)}  sha256 {hashlib.sha256(open(new_xlsx, 'rb').read()).hexdigest()[:16]}")
    try:
        dirty = subprocess.run(["git", "status", "--porcelain", "--", "sources/"], cwd=ROOT, capture_output=True, text=True).stdout.strip()
        rep.ok(dirty == "", "原文件与 git 里提交的版本相同（git status 对 sources/ 无改动）")
    except FileNotFoundError:
        rep.info("没有 git，跳过原文件未改的 git 检查")

    # ------------------------------------------------------------ A. package
    rep.info("")
    rep.info("A. 包内文件")
    zo, zn = zipfile.ZipFile(SOURCE_XLSX), zipfile.ZipFile(new_xlsx)
    old_names, new_names = zo.namelist(), zn.namelist()
    t_old, t_new = sheet_targets(zo), sheet_targets(zn)
    node_part = dict(t_old)["节点"]
    may_change = {node_part, "xl/workbook.xml", "xl/_rels/workbook.xml.rels", "[Content_Types].xml", "xl/styles.xml"}
    same = [n for n in old_names if n not in may_change and zo.read(n) == zn.read(n)]
    changed = [n for n in old_names if n not in may_change and n in new_names and zo.read(n) != zn.read(n)]
    missing = [n for n in old_names if n not in new_names]
    rep.ok(not changed and not missing, f"除允许改动的 5 个部件外，{len(same)} 个部件逐字节相同（其余 9 张工作表、主题、文档属性）")
    added = [n for n in new_names if n not in old_names]
    new_parts = [dict(t_new)[s] for s in NEW_SHEETS if s in dict(t_new)]
    rep.ok(sorted(added) == sorted(new_parts), f"新增部件只有两张新表：{', '.join(added)}")

    # ------------------------------------------------------------ B. 节点 sheet XML
    rep.info("")
    rep.info("B. “节点”表逐格（XML）")
    xo, xn = zo.read(node_part).decode(), zn.read(node_part).decode()
    co = {(c, int(r)): m.group(0) for m in CELL_RE.finditer(xo) for c, r in [m.groups()]}
    cn = {(c, int(r)): m.group(0) for m in CELL_RE.finditer(xn) for c, r in [m.groups()]}
    head = {c: cell_text(x) for (c, r), x in co.items() if r == 1}
    col_of = {v: k for k, v in head.items()}
    cid, cdir = col_of["编号"], col_of["年表技术方向"]
    ncols = len(head)
    new_letters = [get_column_letter(ncols + 1 + k) for k in range(len(NEW_COLUMNS))]
    ids = {r: cell_text(x) for (c, r), x in co.items() if c == cid and r > 1}
    rep.info(f"原表 {len(co)} 个 <c> 元素（含 {sum(1 for x in co.values() if '<is>' not in x)} 个空的 inlineStr 元素），新表 {len(cn)} 个")

    unchanged = diff_other = 0
    z_ok = z_bad = nonz_same = dec_ok = dec_bad = 0
    for key, x in co.items():
        c, r = key
        y = cn.get(key)
        if c == cdir and r > 1:
            old = cell_text(x)
            if old in LEGACY:
                want = rc[ids[r]]["新方向"]
                if y == x.replace(f"<t>{old}</t>", f"<t>{want}</t>"):
                    z_ok += 1
                else:
                    z_bad += 1
            elif ids[r] in decided:
                to, frm, _why = decided[ids[r]]
                if frm == old and y == x.replace(f"<t>{old}</t>", f"<t>{to}</t>"):
                    dec_ok += 1
                else:
                    dec_bad += 1
            elif y == x:
                nonz_same += 1
            else:
                diff_other += 1
        elif y == x:
            unchanged += 1
        else:
            diff_other += 1
            if diff_other <= 5:
                rep.info(f"  不同：{c}{r}")
    rep.ok(diff_other == 0, f"年表技术方向以外的 {unchanged} 个原有格子逐字节相同（含格式属性 s= 和类型 t=）")
    rep.ok(z_bad == 0 and z_ok == len(rc), f"年表技术方向：{z_ok} 个 Z 类格子改成 reclass_z.csv 的新编号（应为 {len(rc)}），只改了值，属性未变")
    rep.ok(dec_bad == 0 and dec_ok == len(decided), f"年表技术方向：{dec_ok} 个非 Z 节点按 node_labels.csv 的疑问处理改成新编号（应为 {len(decided)}），只改了值")
    rep.ok(nonz_same == len(ids) - len(rc) - len(decided), f"年表技术方向：其余 {nonz_same} 个格子不变")
    left_z = sum(1 for (c, r), x in cn.items() if c == cdir and r > 1 and cell_text(x) in LEGACY)
    rep.ok(left_z == 0, f"更新后的“节点”表年表技术方向里没有 Z01–Z12（剩余 {left_z} 个）")

    extra = [k for k in cn if k not in co]
    bad_place = [k for k in extra if k[0] not in new_letters]
    rep.ok(not bad_place, f"新增的 {len(extra)} 个格子全部在追加的 {new_letters[0]}–{new_letters[-1]} 栏")
    header_style = re.search(r' s="(\d+)"', co[("A", 1)]).group(1)
    hdr_ok = all(cell_text(cn.get((L, 1), "")) == h and f' s="{header_style}"' in cn.get((L, 1), "")
                 for L, h in zip(new_letters, NEW_COLUMNS))
    rep.ok(hdr_ok, f"追加栏表头为 {'、'.join(NEW_COLUMNS)}，样式与原表头相同")
    wrong = 0
    filled = collections.Counter()
    for r, nid in ids.items():
        cur = cell_text(cn[(cdir, r)])
        old = cell_text(co[(cdir, r)])
        sec = sectors[dirs[cur]["sector"]]["title"]
        z = old in LEGACY
        if z:
            way = [rc[nid]["方式"], rc[nid]["把握"], rc[nid]["理由"] or None]
        elif nid in decided:
            way = ["主方向疑问复核", None, decided[nid][2]]
        else:
            way = [None] * 3
        want = [old, dirs[cur]["title"], sec] + way
        want += [lab[nid]["副方向"] or None, lab[nid]["技能"] or None] if nid in lab else [None, None]
        for L, w in zip(new_letters, want):
            got = cell_text(cn[(L, r)]) if (L, r) in cn else None
            if got != w:
                wrong += 1
            elif got is not None:
                filled[L] += 1
            if (L, r) in cn and ' s="' in cn[(L, r)]:
                wrong += 1
    rep.ok(wrong == 0, "追加栏的每个格子都等于由 taxonomy.json、reclass_z.csv 和 node_labels.csv 推出的值："
           + "，".join(f"{h} {filled[L]} 格" for L, h in zip(new_letters, NEW_COLUMNS)))

    def outside(x):
        x = re.sub(r"<sheetData>.*</sheetData>", "", x, flags=re.S)
        x = re.sub(r'<dimension ref="[^"]+"/>', "", x)
        x = re.sub(r'<autoFilter ref="[^"]+"/>', "", x)
        return re.sub(r"<cols>.*</cols>", "", x, flags=re.S)
    rep.ok(outside(xo) == outside(xn), "表的其余 XML（冻结窗格、视图、页边距等）相同；只改了 dimension、autoFilter 和 cols")
    cols_o = re.search(r"<cols>(.*)</cols>", xo).group(1)
    cols_n = re.search(r"<cols>(.*)</cols>", xn).group(1)
    rep.ok(cols_n.startswith(cols_o), "原有 33 栏的列宽定义不变，新栏的列宽追加在后")
    rows_o = re.findall(r'<row r="\d+"[^>]*>', xo)
    rows_n = re.findall(r'<row r="\d+"[^>]*>', xn)
    rep.ok(rows_o == rows_n, f"行数和行属性不变（{len(rows_o)} 行）")

    so, sn = zo.read("xl/styles.xml").decode(), zn.read("xl/styles.xml").decode()
    xo_ = re.search(r'<cellXfs count="\d+">(.*?)</cellXfs>', so, re.S).group(1)
    xn_ = re.search(r'<cellXfs count="\d+">(.*?)</cellXfs>', sn, re.S).group(1)
    rep.ok(xn_.startswith(xo_) and re.sub(r"<cellXfs.*</cellXfs>", "", so, flags=re.S) == re.sub(r"<cellXfs.*</cellXfs>", "", sn, flags=re.S),
           "styles.xml：原有样式原样保留，只在末尾追加 1 个换行样式供新表使用")
    wo, wn = zo.read("xl/workbook.xml").decode(), zn.read("xl/workbook.xml").decode()
    wn_stripped = re.sub(r'<sheet [^>]*name="(分类表|Z对应表)"[^>]*/>', "", wn)
    wn_stripped = re.sub(r'<definedName [^>]*localSheetId="(10|11)"[^>]*>[^<]*</definedName>', "", wn_stripped)
    wn_stripped = wn_stripped.replace(f"$A$1:${new_letters[-1]}$", f"$A$1:${get_column_letter(ncols)}$", 1)
    rep.ok(wn_stripped == wo, "workbook.xml：除了登记两张新表、把“节点”的筛选范围扩到新栏，其余相同")

    # ------------------------------------------------------------ C. openpyxl, every sheet
    rep.info("")
    rep.info("C. 全部工作表逐格（openpyxl 读取的值和格式）")
    wo_, wn_ = openpyxl.load_workbook(SOURCE_XLSX), openpyxl.load_workbook(new_xlsx)
    rep.ok(wn_.sheetnames == wo_.sheetnames + NEW_SHEETS, f"表的顺序：原 {len(wo_.sheetnames)} 张不变，末尾追加 {'、'.join(NEW_SHEETS)}")
    total = 0
    for name in wo_.sheetnames:
        a, b = wo_[name], wn_[name]
        n = bad = 0
        a_cols = a.max_column
        allowed_cols = set()
        if name == "节点":
            allowed_cols = {ncols + 1 + k for k in range(len(NEW_COLUMNS))}
        for row in a.iter_rows(min_row=1, max_row=a.max_row, max_col=a_cols):
            for c in row:
                d = b.cell(row=c.row, column=c.column)
                n += 1
                same_val = c.value == d.value
                if name == "节点" and c.column_letter == cdir and c.value in LEGACY:
                    same_val = d.value == rc[a.cell(row=c.row, column=1).value]["新方向"]
                elif name == "节点" and c.column_letter == cdir and a.cell(row=c.row, column=1).value in decided:
                    same_val = d.value == decided[a.cell(row=c.row, column=1).value][0]
                if not same_val or style_key(c) != style_key(d):
                    bad += 1
        b_cols = b.max_column  # max_column is a property that scans every cell: read it once
        # properties that scan every cell: read once
        beyond = [(r, c) for r in range(1, b.max_row + 1) for c in range(a_cols + 1, b_cols + 1)
                  if b.cell(row=r, column=c).value is not None and c not in allowed_cols]
        dims_ok = all(a.column_dimensions[k].width == b.column_dimensions[k].width for k in a.column_dimensions)
        props_ok = (a.freeze_panes == b.freeze_panes and a.max_row == b.max_row and
                    sorted(map(str, a.merged_cells.ranges)) == sorted(map(str, b.merged_cells.ranges)) and
                    (name == "节点" or a.auto_filter.ref == b.auto_filter.ref) and
                    len(a.data_validations.dataValidation) == len(b.data_validations.dataValidation) and
                    len(a.conditional_formatting) == len(b.conditional_formatting))
        total += n
        rep.ok(bad == 0 and not beyond and dims_ok and props_ok,
               f"{name}：{n} 格（{a.max_row} 行 × {a_cols} 栏）值和格式相同；冻结窗格、列宽、筛选、合并单元格、行数相同"
               + ("；Z 类节点的年表技术方向按 reclass_z.csv 改动，疑问复核改了主方向的节点按 node_labels.csv 改动" if name == "节点" else "")
               + ("" if bad == 0 else f"；不同 {bad} 格"))
    rep.ok(wn_["节点"].auto_filter.ref == f"A1:{new_letters[-1]}{wo_['节点'].max_row}", f"“节点”筛选范围从 {wo_['节点'].auto_filter.ref} 扩到 {wn_['节点'].auto_filter.ref}")
    rep.info(f"共比较原有格子 {total} 个")
    t = wn_["分类表"]
    rep.ok(t.max_row - 1 == len(tax["directions"]) and {t.cell(row=r, column=4).value for r in range(2, t.max_row + 1)} == set(dirs),
           f"分类表：{t.max_row - 1} 个方向，与 taxonomy.json 的 directions 一致")
    t = wn_["Z对应表"]
    zrows = {t.cell(row=r, column=1).value: t.cell(row=r, column=5).value for r in range(2, t.max_row + 1)}
    rep.ok(zrows == {k: v["新方向"] for k, v in rc.items()}, f"Z对应表：{len(zrows)} 行，与 reclass_z.csv 一致")

    rep.info("")
    rep.info("结论：" + ("全部通过。除上面列出的允许改动外，新旧两份文件的所有格子相等。" if rep.failures == 0 else f"{rep.failures} 项不通过。"))
    text = "\n".join(rep.lines) + "\n"
    print(text, end="")
    if args.report:
        with open(args.report, "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
    sys.exit(1 if rep.failures else 0)


if __name__ == "__main__":
    main()
