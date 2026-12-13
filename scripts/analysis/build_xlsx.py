"""把主要的表写成 deliverables/数据画像.xlsx。只用标准库（zipfile + 手写 XML），输出逐字节确定。"""
import os
import re
import zipfile
from xml.sax.saxutils import escape

# (工作表名, 表名, 说明)
SHEETS = [
    ("每年x类型", "时间_每年x类型", "每年的节点数，按类型、现状、类别、原有/新增拆"),
    ("每五年x类型", "时间_每五年x类型", "每五年的节点数"),
    ("每五年x主线", "时间_每五年x产业主线", "每五年的节点数，按主方向所属的产业主线或议题大类"),
    ("方向", "主题_方向", "123 个方向（104 技术方向 + 19 社会议题）的节点数，及与历史年表的对比"),
    ("技能", "主题_技能", "73 个技能的节点数，及与历史年表的对比"),
    ("学科", "主题_学科", "19 个学科的节点数（按技能推出），及与历史年表的对比"),
    ("产业主线", "主题_产业主线", "11 条产业主线 + 5 个议题大类"),
    ("终局支撑", "终局_支撑情况", "55 个终局的终点节点、直接来线、回溯节点、路径长度、独占节点"),
    ("终局两两共用", "终局_两两共用节点", "两个终局回溯节点的重合"),
    ("门槛的阶梯", "组织_门槛的阶梯情况", "769 个门槛各有几级台阶、挂了几个事件"),
    ("阶梯", "组织_阶梯", "492 条阶梯：台阶数、相邻台阶是否有连线、末级是否连到门槛"),
    ("到不了终局", "终局_到不了终局的节点", "沿前提和促进线到不了任何终局的节点"),
    ("缺依据节点", "证据_缺依据节点清单", "“现状的依据”为空或待补的节点，带补依据优先分"),
    ("疑似重复", "文字_疑似重复节点对", "名字或达成标准高度相似的节点对（候选，需人工判断）"),
    ("连线端点x关系", "组织_连线端点类型x关系", "连线按起点类型、终点类型、关系计数"),
    ("用途x端点", "组织_用途x端点类型", "线的用途与两端类型"),
    ("主方向疑问", "标签_主方向疑问", "打标签时 AI 认为主方向可能不对的节点"),
    ("漏打学科例子", "标签_漏打学科例子", "名字里出现材料、量子、教育等词但没有对应学科技能的节点"),
    ("枢纽", "结构_枢纽前40", "总度最高的 40 个节点"),
    ("阅读路径", "路径_阅读路径例子", "报告第二部分引用的阅读路径"),
    ("可判定性抽样", "文字_可判定性抽样核对", "达成标准可判定性：规则初筛与逐条判断的对照"),
    ("依据归类抽样", "证据_归类抽样核对", "现状依据文本：规则归类与逐条判断的对照"),
    ("抑制线抽样", "组织_抑制线含义抽样", "抑制线的实际含义与是否成立（两位判断者）"),
    ("促进线抽样", "组织_促进线含义抽样", "促进线的实际机制、强度与是否成立（两位判断者）"),
    ("标签抽样", "标签_抽样核对", "技能和副方向是否合适（两位判断者）"),
    ("每年x来源做法", "时间_每年x来源做法", "每年的节点数按来源做法拆，看逢 0 逢 5 的成因"),
]

FIXED = (2026, 12, 13, 0, 0, 0)


def col(i):
    s = ""
    i += 1
    while i:
        i, r = divmod(i - 1, 26)
        s = chr(65 + r) + s
    return s


_bad = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f]")


def cell(ref, v, style=0):
    st = f' s="{style}"' if style else ""
    if isinstance(v, bool):
        v = "是" if v else ""
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return f'<c r="{ref}"{st}><v>{v}</v></c>'
    if v is None or v == "":
        return ""
    t = escape(_bad.sub("", str(v)))
    return f'<c r="{ref}" t="inlineStr"{st}><is><t xml:space="preserve">{t}</t></is></c>'


def width_of(headers, rows, j):
    w = len(str(headers[j])) * 2 + 2
    for r in rows[:300]:
        if j < len(r):
            s = str(r[j])
            w = max(w, min(60, sum(2 if ord(ch) > 255 else 1 for ch in s) + 2))
    return max(8, min(60, w))


def sheet_xml(headers, rows):
    ncol = len(headers)
    last = f"{col(ncol - 1)}{len(rows) + 1}"
    cols = "".join(f'<col min="{j + 1}" max="{j + 1}" width="{width_of(headers, rows, j)}" customWidth="1"/>' for j in range(ncol))
    out = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
           '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
           'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
           f'<dimension ref="A1:{last}"/>',
           '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>',
           f'<cols>{cols}</cols><sheetData>']
    out.append('<row r="1">' + "".join(cell(f"{col(j)}1", h, 1) for j, h in enumerate(headers)) + "</row>")
    for i, r in enumerate(rows, 2):
        out.append(f'<row r="{i}">' + "".join(cell(f"{col(j)}{i}", v, 2) for j, v in enumerate(r)) + "</row>")
    out.append("</sheetData>")
    out.append(f'<autoFilter ref="A1:{last}"/>')
    out.append("</worksheet>")
    return "".join(out)


STYLES = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
          '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
          '<fonts count="2"><font><sz val="11"/><name val="Arial"/></font><font><b/><sz val="11"/><name val="Arial"/></font></fonts>'
          '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'
          '<fill><patternFill patternType="solid"><fgColor rgb="FFEEEEEE"/></patternFill></fill></fills>'
          '<borders count="1"><border/></borders>'
          '<cellStyleXfs count="1"><xf/></cellStyleXfs>'
          '<cellXfs count="3"><xf/>'
          '<xf fontId="1" fillId="2" applyFont="1" applyFill="1"/>'
          '<xf applyAlignment="1"><alignment vertical="top"/></xf></cellXfs>'
          '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
          '</styleSheet>')


def build(out, path):
    sheets = [("说明", ["工作表", "内容", "对应的 CSV"], [], "")]
    avail = [(s, t, note) for s, t, note in SHEETS if t in out.tables]
    sheets[0] = ("说明", ["工作表", "内容", "对应的 CSV（reports/数据画像/表/）"],
                 [[s, note, t + ".csv"] for s, t, note in avail] +
                 [["", "", ""], ["生成方式", "python3 scripts/analysis/profile.py", ""],
                  ["口径", "只读 data/、schema/、sources/；报告见 docs/数据诊断报告.md", ""]], "")
    for s, t, note in avail:
        h, rows, _ = out.tables[t]
        sheets.append((s, h, rows, note))
    write_workbook(sheets, path)


def write_workbook(sheets, path):
    """sheets: [(工作表名, 表头, 行, 说明)]。写出确定的 xlsx。"""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as z:
        def w(name, data):
            zi = zipfile.ZipInfo(name, FIXED)
            zi.compress_type = zipfile.ZIP_DEFLATED
            zi.external_attr = 0o644 << 16
            z.writestr(zi, data.encode("utf-8"))

        n = len(sheets)
        w("[Content_Types].xml",
          '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
          '<Default Extension="xml" ContentType="application/xml"/>'
          '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
          '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
          + "".join(f'<Override PartName="/xl/worksheets/sheet{i + 1}.xml" '
                    f'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' for i in range(n))
          + "</Types>")
        w("_rels/.rels",
          '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
          '</Relationships>')
        defined = "".join(
            f'<definedName name="_xlnm._FilterDatabase" localSheetId="{i}" hidden="1">\'{name}\'!$A$1:${col(len(h) - 1)}${len(rows) + 1}</definedName>'
            for i, (name, h, rows, _) in enumerate(sheets))
        w("xl/workbook.xml",
          '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
          '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
          'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>'
          + "".join(f'<sheet name="{escape(name)}" sheetId="{i + 1}" r:id="rId{i + 1}"/>' for i, (name, *_r) in enumerate(sheets))
          + f"</sheets><definedNames>{defined}</definedNames></workbook>")
        w("xl/_rels/workbook.xml.rels",
          '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
          + "".join(f'<Relationship Id="rId{i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" '
                    f'Target="worksheets/sheet{i + 1}.xml"/>' for i in range(n))
          + f'<Relationship Id="rId{n + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
          "</Relationships>")
        w("xl/styles.xml", STYLES)
        for i, (name, h, rows, _) in enumerate(sheets):
            w(f"xl/worksheets/sheet{i + 1}.xml", sheet_xml(h, rows))
    os.replace(tmp, path)
