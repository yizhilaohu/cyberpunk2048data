"""Small openpyxl helpers shared by the deliverable builders."""
import io
import zipfile
from copy import copy

from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

HEADER_FONT = Font(name="Arial", bold=True)
HEADER_FILL = PatternFill("solid", fgColor="00EEEEEE")
WRAP = Alignment(wrap_text=True, vertical="top")
TOP = Alignment(vertical="top")

FIXED_DATE = (2026, 12, 12, 0, 0, 0)
FIXED_CORE = (
    '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties">'
    '<dc:creator xmlns:dc="http://purl.org/dc/elements/1.1/">cyberpunk2048data scripts/taxonomy</dc:creator>'
    '<dcterms:created xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" '
    'xsi:type="dcterms:W3CDTF">2026-12-12T00:00:00Z</dcterms:created>'
    '<dcterms:modified xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" '
    'xsi:type="dcterms:W3CDTF">2026-12-12T00:00:00Z</dcterms:modified></cp:coreProperties>'
)


def write_table(ws, headers, rows, widths, wrap_cols=(), header_style_from=None, freeze="A2"):
    """Write a header row plus data rows, freeze the header, add a filter and set column widths.

    widths: list of column widths, same length as headers.
    wrap_cols: 0-based column indexes whose cells wrap.
    header_style_from: a cell whose style the header copies (keeps a workbook visually consistent).
    """
    ws.append(headers)
    for c in range(1, len(headers) + 1):
        cell = ws.cell(row=1, column=c)
        if header_style_from is not None:
            cell._style = copy(header_style_from._style)
        else:
            cell.font = HEADER_FONT
            cell.fill = HEADER_FILL
    for r in rows:
        ws.append(list(r))
    for i, w in enumerate(widths):
        ws.column_dimensions[get_column_letter(i + 1)].width = w
    if rows:
        for i in range(len(headers)):
            align = WRAP if i in wrap_cols else TOP
            for row in ws.iter_rows(min_row=2, max_row=len(rows) + 1, min_col=i + 1, max_col=i + 1):
                row[0].alignment = align
    if freeze:
        ws.freeze_panes = freeze
    ws.auto_filter.ref = f"A1:{get_column_letter(len(headers))}{len(rows) + 1}"


def save_deterministic(wb, path, core_xml=None):
    """Save so that the same workbook content always gives the same bytes.

    openpyxl stamps the zip entries and docProps/core.xml with the current time; this rewrites the
    archive with a fixed timestamp and a fixed (or supplied) core.xml.
    """
    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    src = zipfile.ZipFile(buf)
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as out:
        for info in src.infolist():
            data = src.read(info.filename)
            if info.filename == "docProps/core.xml":
                data = (core_xml or FIXED_CORE).encode("utf-8")
            zi = zipfile.ZipInfo(info.filename, date_time=FIXED_DATE)
            zi.compress_type = zipfile.ZIP_DEFLATED
            zi.external_attr = 0o600 << 16
            out.writestr(zi, data)
