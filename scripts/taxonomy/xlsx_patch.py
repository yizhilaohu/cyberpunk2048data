"""Edit an existing .xlsx at the XML level so that everything not edited stays byte-identical.

Why not openpyxl load/save: the team workbook holds ~30,000 cells written as an empty inline string
(<c t="inlineStr"></c>). openpyxl reads those as blank and drops them on save, so a round trip
silently changes cells. Here the untouched parts of the package are copied verbatim and only the
parts we must change are rewritten:

    xl/worksheets/sheetN.xml   one sheet: replace some cell values, append columns
    xl/worksheets/sheetM.xml   new sheets (plain tables)
    xl/workbook.xml, xl/_rels/workbook.xml.rels, [Content_Types].xml   register the new sheets
    xl/styles.xml              one cell style appended at the end (wrap text) for the new sheets

Works only for inline-string workbooks like the ones openpyxl writes (no sharedStrings part), which
is what sources/excel/ holds; it stops with an error on anything else.
"""
import re
import zipfile
from xml.sax.saxutils import escape

from openpyxl.utils import column_index_from_string, get_column_letter

FIXED_DATE = (2026, 12, 12, 0, 0, 0)
MAIN_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
WS_TYPE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet"
WS_CT = "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"

ROW_RE = re.compile(r'<row r="(\d+)"([^>]*)>(.*?)</row>', re.S)


def text_cell(ref, value, style=None):
    s = f' s="{style}"' if style is not None else ""
    v = escape(str(value))
    space = ' xml:space="preserve"' if v != v.strip() else ""
    return f'<c r="{ref}"{s} t="inlineStr"><is><t{space}>{v}</t></is></c>'


def cell_value_re(col, row):
    return re.compile(rf'<c r="{col}{row}"( [^>]*)?><is><t>([^<]*)</t></is></c>')


class Package:
    def __init__(self, path):
        self.zf = zipfile.ZipFile(path)
        self.names = [i.filename for i in self.zf.infolist()]
        if "xl/sharedStrings.xml" in self.names:
            raise SystemExit("xlsx_patch only handles inline-string workbooks")
        self.parts = {}
        self.added = []

    def read(self, name):
        if name not in self.parts:
            self.parts[name] = self.zf.read(name).decode("utf-8")
        return self.parts[name]

    def write(self, name, text):
        self.parts[name] = text
        if name not in self.names and name not in self.added:
            self.added.append(name)

    def sheet_part(self, title):
        wb = self.read("xl/workbook.xml")
        m = re.search(rf'<sheet [^>]*name="{re.escape(title)}"[^>]*r:id="(rId\d+)"', wb)
        rid = m.group(1)
        rels = self.read("xl/_rels/workbook.xml.rels")
        target = re.search(rf'Target="([^"]+)" Id="{rid}"', rels).group(1)
        return target.lstrip("/")

    def add_wrap_style(self):
        """Append one cellXfs entry (wrap text, top aligned) and return its index."""
        st = self.read("xl/styles.xml")
        m = re.search(r'<cellXfs count="(\d+)">', st)
        n = int(m.group(1))
        xf = ('<xf numFmtId="0" fontId="0" fillId="0" borderId="0" applyAlignment="1" pivotButton="0" quotePrefix="0" xfId="0">'
              '<alignment vertical="top" wrapText="1"/></xf>')
        st = st.replace(m.group(0), f'<cellXfs count="{n + 1}">', 1)
        st = st.replace("</cellXfs>", xf + "</cellXfs>", 1)
        self.write("xl/styles.xml", st)
        return n

    def add_sheet(self, title, headers, rows, widths, header_style, wrap_style=None, wrap_cols=()):
        """Append a new sheet holding a simple table: frozen header, filter, column widths."""
        wb = self.read("xl/workbook.xml")
        ids = [int(x) for x in re.findall(r'sheetId="(\d+)"', wb)]
        rels = self.read("xl/_rels/workbook.xml.rels")
        rids = [int(x) for x in re.findall(r'Id="rId(\d+)"', rels)]
        nums = [int(x) for x in re.findall(r"worksheets/sheet(\d+)\.xml", rels)]
        sheet_id, rid, num = max(ids) + 1, max(rids) + 1, max(nums) + 1
        part = f"xl/worksheets/sheet{num}.xml"
        local_id = len(ids)

        last_col = get_column_letter(len(headers))
        last_row = len(rows) + 1
        out = [f'<worksheet xmlns="{MAIN_NS}"><sheetPr><outlinePr summaryBelow="1" summaryRight="1"/><pageSetUpPr/></sheetPr>',
               f'<dimension ref="A1:{last_col}{last_row}"/>',
               '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>'
               '<selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews>',
               '<sheetFormatPr baseColWidth="8" defaultRowHeight="15"/><cols>']
        for i, w in enumerate(widths):
            out.append(f'<col width="{w}" customWidth="1" min="{i + 1}" max="{i + 1}"/>')
        out.append("</cols><sheetData>")
        out.append('<row r="1">' + "".join(text_cell(f"{get_column_letter(i + 1)}1", h, header_style)
                                            for i, h in enumerate(headers)) + "</row>")
        for r, row in enumerate(rows, start=2):
            cells = []
            for i, v in enumerate(row):
                if v is None or v == "":
                    continue
                style = wrap_style if (wrap_style is not None and i in wrap_cols) else None
                cells.append(text_cell(f"{get_column_letter(i + 1)}{r}", v, style))
            out.append(f'<row r="{r}">' + "".join(cells) + "</row>")
        out.append(f'</sheetData><autoFilter ref="A1:{last_col}{last_row}"/>'
                   '<pageMargins left="0.75" right="0.75" top="1" bottom="1" header="0.5" footer="0.5"/></worksheet>')
        self.write(part, "".join(out))

        wb = wb.replace("</sheets>", f'<sheet xmlns:r="{REL_NS}" name="{escape(title)}" sheetId="{sheet_id}" state="visible" r:id="rId{rid}"/></sheets>', 1)
        dn = (f'<definedName name="_xlnm._FilterDatabase" localSheetId="{local_id}" hidden="1">'
              f"'{escape(title)}'!$A$1:${last_col}${last_row}</definedName>")
        wb = wb.replace("</definedNames>", dn + "</definedNames>", 1)
        self.write("xl/workbook.xml", wb)
        # Keep the relationship ids of styles/theme as they are; just add one more worksheet relationship.
        rels = rels.replace("</Relationships>", f'<Relationship Type="{WS_TYPE}" Target="/{part}" Id="rId{rid}"/></Relationships>', 1)
        self.write("xl/_rels/workbook.xml.rels", rels)
        ct = self.read("[Content_Types].xml")
        ct = ct.replace('<Override PartName="/xl/workbook.xml"', f'<Override PartName="/{part}" ContentType="{WS_CT}"/><Override PartName="/xl/workbook.xml"', 1)
        self.write("[Content_Types].xml", ct)

    def save(self, path):
        """Write the package: original entry order, new parts right after the last worksheet, fixed timestamps."""
        order = list(self.names)
        last_ws = max(i for i, n in enumerate(order) if n.startswith("xl/worksheets/"))
        order[last_ws + 1:last_ws + 1] = self.added
        with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as out:
            for name in order:
                data = self.parts[name].encode("utf-8") if name in self.parts else self.zf.read(name)
                zi = zipfile.ZipInfo(name, date_time=FIXED_DATE)
                zi.compress_type = zipfile.ZIP_DEFLATED
                zi.external_attr = 0o600 << 16
                out.writestr(zi, data)
        self.zf.close()


def patch_sheet(xml, header_row_cells, row_fn, new_cols, widths):
    """Rewrite one worksheet.

    header_row_cells: list of header texts to append to row 1 (styled like the existing A1 header).
    row_fn(row_number, row_xml) -> (row_xml, list_of_values_to_append): may rewrite cells of the row and
        returns the values for the appended columns (None = leave the cell out).
    new_cols: index (1-based) of the first appended column.
    """
    m = re.search(r'<c r="A1"( s="(\d+)")?', xml)
    header_style = m.group(2)
    m = re.search(r'<dimension ref="A1:([A-Z]+)(\d+)"/>', xml)
    old_last_col, last_row = m.group(1), int(m.group(2))
    if column_index_from_string(old_last_col) != new_cols - 1:
        raise SystemExit("unexpected sheet width")
    new_last = get_column_letter(new_cols + len(header_row_cells) - 1)

    def one_row(mm):
        r, attrs, body = int(mm.group(1)), mm.group(2), mm.group(3)
        if r == 1:
            extra = [text_cell(f"{get_column_letter(new_cols + k)}1", h, header_style) for k, h in enumerate(header_row_cells)]
        else:
            body, vals = row_fn(r, body)
            extra = [text_cell(f"{get_column_letter(new_cols + k)}{r}", v) for k, v in enumerate(vals) if v not in (None, "")]
        return f'<row r="{r}"{attrs}>{body}{"".join(extra)}</row>'

    head, rest = xml.split("<sheetData>", 1)
    data, tail = rest.split("</sheetData>", 1)
    data = ROW_RE.sub(one_row, data)
    cols = "".join(f'<col width="{w}" customWidth="1" min="{new_cols + k}" max="{new_cols + k}"/>' for k, w in enumerate(widths))
    head = head.replace(f'<dimension ref="A1:{old_last_col}{last_row}"/>', f'<dimension ref="A1:{new_last}{last_row}"/>', 1)
    head = head.replace("</cols>", cols + "</cols>", 1)
    tail = tail.replace(f'<autoFilter ref="A1:{old_last_col}{last_row}"/>', f'<autoFilter ref="A1:{new_last}{last_row}"/>', 1)
    return head + "<sheetData>" + data + "</sheetData>" + tail, old_last_col, new_last, last_row
