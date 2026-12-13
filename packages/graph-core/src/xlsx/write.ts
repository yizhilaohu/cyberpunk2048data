/**
 * 写 xlsx。所有格子都写成内联字符串（与团队原表一致：原表里年份、序号也是文字）。
 * 每张表第 1 行用表头样式（加粗、浅灰底），整表加筛选，按需冻结窗格、设栏宽。
 *
 * 输出是确定的：压缩包里文件的先后、修改时间都固定，同样的输入得到逐字节相同的文件。
 */
import { zipSync, strToU8 } from 'fflate';
import { columnLetters, encodeText, escapeAttr, escapeXml } from './xml.ts';
import { XlsxError, type SheetData, type WorkbookData } from './types.ts';

const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/** 压缩包里每个文件的修改时间。用本地时间构造，fflate 按本地时间写入，所以在任何时区结果都一样。 */
const FIXED_MTIME = new Date(1980, 0, 1, 0, 0, 0);

const INVALID_SHEET_NAME = /[\\/?*[\]:]/;

function validateNames(sheets: SheetData[]): void {
  const seen = new Set<string>();
  for (const s of sheets) {
    if (s.name === '' || s.name.length > 31 || INVALID_SHEET_NAME.test(s.name)) {
      throw new XlsxError(`表名不合 Excel 的规矩（1–31 个字，不能含 \\ / ? * [ ] :）：${s.name}`);
    }
    const k = s.name.toLowerCase();
    if (seen.has(k)) throw new XlsxError(`表名重复：${s.name}`);
    seen.add(k);
  }
}

function sheetDims(s: SheetData): { cols: number; rows: number } {
  let cols = 0;
  for (const r of s.rows) {
    for (let i = r.length - 1; i >= 0; i--) {
      if (r[i] !== null && r[i] !== undefined && r[i] !== '') {
        cols = Math.max(cols, i + 1);
        break;
      }
    }
  }
  return { cols: Math.max(cols, 1), rows: Math.max(s.rows.length, 1) };
}

function rangeRef(cols: number, rows: number): string {
  return `A1:${columnLetters(cols - 1)}${rows}`;
}

function sheetXml(s: SheetData, index: number): string {
  const { cols, rows } = sheetDims(s);
  const parts: string[] = [];
  parts.push(XML_HEAD, `<worksheet xmlns="${NS_MAIN}" xmlns:r="${NS_REL}">`);
  parts.push(`<dimension ref="${rangeRef(cols, rows)}"/>`);
  parts.push(`<sheetViews><sheetView workbookViewId="0"${index === 0 ? ' tabSelected="1"' : ''}>`);
  const fc = s.freeze?.columns ?? 0;
  const fr = s.freeze?.rows ?? 0;
  if (fc > 0 || fr > 0) {
    const pane = fc > 0 && fr > 0 ? 'bottomRight' : fc > 0 ? 'topRight' : 'bottomLeft';
    const topLeft = `${columnLetters(fc)}${fr + 1}`;
    parts.push(
      `<pane${fc > 0 ? ` xSplit="${fc}"` : ''}${fr > 0 ? ` ySplit="${fr}"` : ''} topLeftCell="${topLeft}" activePane="${pane}" state="frozen"/>`,
      `<selection pane="${pane}" activeCell="${topLeft}" sqref="${topLeft}"/>`,
    );
  }
  parts.push('</sheetView></sheetViews>');
  parts.push('<sheetFormatPr defaultRowHeight="15"/>');
  if (s.widths && s.widths.some((w) => w !== null && w !== undefined)) {
    parts.push('<cols>');
    s.widths.forEach((w, i) => {
      if (w !== null && w !== undefined) parts.push(`<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`);
    });
    parts.push('</cols>');
  }
  parts.push('<sheetData>');
  s.rows.forEach((row, ri) => {
    const r = ri + 1;
    const style = ri === 0 ? ' s="1"' : '';
    let cells = '';
    row.forEach((v, ci) => {
      if (v === null || v === undefined || v === '') return;
      const space = /^\s|\s$/.test(v) ? ' xml:space="preserve"' : '';
      cells += `<c r="${columnLetters(ci)}${r}"${style} t="inlineStr"><is><t${space}>${encodeText(v)}</t></is></c>`;
    });
    parts.push(cells === '' ? `<row r="${r}"/>` : `<row r="${r}">${cells}</row>`);
  });
  parts.push('</sheetData>');
  parts.push(`<autoFilter ref="${rangeRef(cols, rows)}"/>`);
  parts.push('</worksheet>');
  return parts.join('');
}

function quoteSheetName(name: string): string {
  return `'${name.replace(/'/g, "''")}'`;
}

function workbookXml(sheets: SheetData[]): string {
  const sheetTags = sheets
    .map((s, i) => `<sheet name="${escapeAttr(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
    .join('');
  const names = sheets
    .map((s, i) => {
      const { cols, rows } = sheetDims(s);
      const ref = `${quoteSheetName(s.name)}!$A$1:$${columnLetters(cols - 1)}$${rows}`;
      return `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">${escapeXml(ref)}</definedName>`;
    })
    .join('');
  return (
    XML_HEAD +
    `<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_REL}">` +
    '<workbookPr/>' +
    '<bookViews><workbookView activeTab="0"/></bookViews>' +
    `<sheets>${sheetTags}</sheets>` +
    `<definedNames>${names}</definedNames>` +
    '<calcPr calcId="191029"/>' +
    '</workbook>'
  );
}

function workbookRels(n: number): string {
  let rels = '';
  for (let i = 1; i <= n; i++) {
    rels += `<Relationship Id="rId${i}" Type="${NS_REL}/worksheet" Target="worksheets/sheet${i}.xml"/>`;
  }
  rels += `<Relationship Id="rId${n + 1}" Type="${NS_REL}/styles" Target="styles.xml"/>`;
  return XML_HEAD + `<Relationships xmlns="${NS_PKG_REL}">${rels}</Relationships>`;
}

const STYLES =
  XML_HEAD +
  `<styleSheet xmlns="${NS_MAIN}">` +
  '<fonts count="2"><font><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font>' +
  '<font><b/><sz val="11"/><name val="Arial"/><family val="2"/></font></fonts>' +
  '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
  '<fill><patternFill patternType="solid"><fgColor rgb="FFEEEEEE"/><bgColor indexed="64"/></patternFill></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
  '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs>' +
  '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
  '</styleSheet>';

function contentTypes(n: number): string {
  let overrides = '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>';
  overrides += '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>';
  for (let i = 1; i <= n; i++) {
    overrides += `<Override PartName="/xl/worksheets/sheet${i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`;
  }
  return (
    XML_HEAD +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    overrides +
    '</Types>'
  );
}

const ROOT_RELS =
  XML_HEAD +
  `<Relationships xmlns="${NS_PKG_REL}"><Relationship Id="rId1" Type="${NS_REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`;

export function writeXlsx(wb: WorkbookData): Uint8Array {
  if (wb.sheets.length === 0) throw new XlsxError('工作簿至少要有一张表');
  validateNames(wb.sheets);
  const n = wb.sheets.length;
  const opts = { mtime: FIXED_MTIME };
  const files: Record<string, [Uint8Array, typeof opts]> = {
    '[Content_Types].xml': [strToU8(contentTypes(n)), opts],
    '_rels/.rels': [strToU8(ROOT_RELS), opts],
    'xl/workbook.xml': [strToU8(workbookXml(wb.sheets)), opts],
    'xl/_rels/workbook.xml.rels': [strToU8(workbookRels(n)), opts],
    'xl/styles.xml': [strToU8(STYLES), opts],
  };
  wb.sheets.forEach((s, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = [strToU8(sheetXml(s, i)), opts];
  });
  return zipSync(files, { level: 6, mtime: FIXED_MTIME });
}
