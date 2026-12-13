/**
 * 读 xlsx，只取每张表格子里的文字、冻结窗格和栏宽。
 *
 * 能读 Excel、WPS、openpyxl 写出的文件：共享字符串表（s）、内联字符串（inlineStr）、公式字符串结果（str）、
 * 数字（n，转成最短的十进制写法，例如 2040、4.3）、布尔（b → TRUE/FALSE）、错误值（e）、ISO 日期（d）。
 * 富文本按顺序拼接各段文字，忽略注音（rPh）。不读样式、公式、批注、图表。
 */
import { unzipSync } from 'fflate';
import type { Cell } from '../model.ts';
import { attr, decodeText, parseAttrs, parseCellRef } from './xml.ts';
import { XlsxError, type SheetData, type WorkbookData } from './types.ts';

const decoder = new TextDecoder('utf-8');

/**
 * 读包里的一个 XML 文件。按 XML 1.0 的行尾规则把字面的 CRLF 和单独的 CR 都换成 LF，
 * 与 Excel、WPS、openpyxl 的 XML 解析器一致（字符引用 &#13; 和 _x000D_ 不受影响，仍是回车）。
 */
function text(files: Record<string, Uint8Array>, path: string): string | undefined {
  const f = files[path];
  return f === undefined ? undefined : decoder.decode(f).replace(/\r\n?/g, '\n');
}

/** 关系文件里的目标路径 → 包内的绝对路径（不带开头的 /）。 */
function resolveTarget(baseDir: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = (baseDir === '' ? [] : baseDir.split('/')).concat(target.split('/'));
  const out: string[] = [];
  for (const p of parts) {
    if (p === '..') out.pop();
    else if (p !== '.' && p !== '') out.push(p);
  }
  return out.join('/');
}

interface Rel {
  type: string;
  target: string;
}

function readRels(files: Record<string, Uint8Array>, relsPath: string, baseDir: string): Map<string, Rel> {
  const xml = text(files, relsPath);
  const m = new Map<string, Rel>();
  if (xml === undefined) return m;
  for (const tag of xml.matchAll(/<Relationship\b[^>]*>/g)) {
    const a = parseAttrs(tag[0]);
    const id = a.get('Id');
    const target = a.get('Target');
    if (id === undefined || target === undefined) continue;
    if (a.get('TargetMode') === 'External') continue;
    m.set(id, { type: a.get('Type') ?? '', target: resolveTarget(baseDir, target) });
  }
  return m;
}

/** 取一段 XML 里所有 <t> 的文字（去掉注音 rPh 之后），按顺序拼接。 */
function collectText(fragment: string): string {
  let s = fragment;
  if (s.indexOf('<rPh') >= 0) s = s.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
  let out = '';
  for (const m of s.matchAll(/<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g)) {
    if (m[1] !== undefined) out += m[1];
  }
  return decodeText(out);
}

function readSharedStrings(xml: string | undefined): string[] {
  if (xml === undefined) return [];
  const out: string[] = [];
  for (const m of xml.matchAll(/<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g)) out.push(m[1] === undefined ? '' : collectText(m[1]));
  return out;
}

function numberText(v: string): string {
  const n = Number(v);
  return Number.isFinite(n) ? String(n) : v;
}

const ROW = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;
const CELL = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
const V = /<v\b[^>]*?(?:\/>|>([\s\S]*?)<\/v>)/;
const IS = /<is\b[^>]*?(?:\/>|>([\s\S]*?)<\/is>)/;

function readSheet(xml: string, name: string, shared: string[]): SheetData {
  const rows: Cell[][] = [];
  const start = xml.indexOf('<sheetData');
  const end = xml.lastIndexOf('</sheetData>');
  const data = start >= 0 && end > start ? xml.slice(start, end) : '';
  let rowNo = 0;
  for (const rm of data.matchAll(ROW)) {
    const ra = parseAttrs(rm[1] ?? '');
    const r = ra.get('r');
    rowNo = r !== undefined ? Number(r) : rowNo + 1;
    const cells: Cell[] = [];
    let colNo = -1;
    const body = rm[2];
    if (body !== undefined) {
      for (const cm of body.matchAll(CELL)) {
        const ca = parseAttrs(cm[1] ?? '');
        const ref = ca.get('r');
        const pos = ref !== undefined ? parseCellRef(ref) : undefined;
        colNo = pos ? pos[0] : colNo + 1;
        const inner = cm[2] ?? '';
        const t = ca.get('t') ?? 'n';
        let value: Cell = null;
        if (t === 'inlineStr') {
          const im = IS.exec(inner);
          value = im && im[1] !== undefined ? collectText(im[1]) : '';
        } else {
          const vm = V.exec(inner);
          const raw = vm && vm[1] !== undefined ? vm[1] : undefined;
          // 空的 <v></v> 是空格子：不能当数字 0，也不能当共享字符串第 0 条。
          if (raw !== undefined && raw.trim() !== '') {
            if (t === 's') {
              const idx = Number(raw);
              const s = shared[idx];
              if (s === undefined) throw new XlsxError(`表“${name}”的格子 ${ref ?? ''} 引用了不存在的共享字符串 ${raw}`);
              value = s;
            } else if (t === 'b') value = raw.trim() === '1' ? 'TRUE' : 'FALSE';
            else if (t === 'n') value = numberText(raw.trim());
            else value = decodeText(raw); // str、e、d
          }
        }
        if (value === '') value = null;
        if (value !== null) {
          while (cells.length < colNo) cells.push(null);
          cells[colNo] = value;
        }
      }
    }
    while (rows.length < rowNo - 1) rows.push([]);
    rows[rowNo - 1] = cells;
  }
  // 去掉末尾的空行。
  while (rows.length > 0 && rows[rows.length - 1]!.every((c) => c === null)) rows.pop();

  const sheet: SheetData = { name, rows };
  const pane = /<pane\b[^>]*>/.exec(xml);
  if (pane) {
    const pa = parseAttrs(pane[0]);
    const state = pa.get('state');
    if (state === 'frozen' || state === 'frozenSplit') {
      sheet.freeze = { columns: Math.round(Number(pa.get('xSplit') ?? 0)), rows: Math.round(Number(pa.get('ySplit') ?? 0)) };
    }
  }
  const colsStart = xml.indexOf('<cols');
  if (colsStart >= 0 && colsStart < (start >= 0 ? start : xml.length)) {
    const widths: (number | null)[] = [];
    const colsEnd = xml.indexOf('</cols>', colsStart);
    const cols = xml.slice(colsStart, colsEnd >= 0 ? colsEnd : undefined);
    for (const cm of cols.matchAll(/<col\b[^>]*>/g)) {
      const a = parseAttrs(cm[0]);
      const min = Number(a.get('min'));
      const max = Number(a.get('max'));
      const w = a.get('width');
      if (!Number.isFinite(min) || !Number.isFinite(max) || w === undefined) continue;
      // 只记录到最后一个有数据的栏附近，避免“整行 16384 栏”的设置撑大数组。
      const cap = Math.min(max, min + 1024);
      for (let i = min; i <= cap; i++) {
        while (widths.length < i - 1) widths.push(null);
        widths[i - 1] = Number(w);
      }
    }
    if (widths.length > 0) sheet.widths = widths;
  }
  return sheet;
}

export function readXlsx(bytes: Uint8Array): WorkbookData {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes);
  } catch (e) {
    throw new XlsxError(`不是有效的 xlsx 文件（解压失败：${(e as Error).message}）`);
  }
  const rootRels = readRels(files, '_rels/.rels', '');
  let wbPath = 'xl/workbook.xml';
  for (const r of rootRels.values()) if (r.type.endsWith('/officeDocument')) wbPath = r.target;
  const wbXml = text(files, wbPath);
  if (wbXml === undefined) throw new XlsxError('xlsx 里找不到工作簿（workbook.xml）');
  const wbDir = wbPath.includes('/') ? wbPath.slice(0, wbPath.lastIndexOf('/')) : '';
  const relsPath = `${wbDir === '' ? '' : wbDir + '/'}_rels/${wbPath.slice(wbPath.lastIndexOf('/') + 1)}.rels`;
  const rels = readRels(files, relsPath, wbDir);

  let ssPath: string | undefined;
  for (const r of rels.values()) if (r.type.endsWith('/sharedStrings')) ssPath = r.target;
  const shared = readSharedStrings(text(files, ssPath ?? (wbDir === '' ? 'sharedStrings.xml' : `${wbDir}/sharedStrings.xml`)));

  const sheets: SheetData[] = [];
  for (const tag of wbXml.matchAll(/<sheet\b[^>]*>/g)) {
    const a = parseAttrs(tag[0]);
    const name = a.get('name');
    const rid = attr(a, 'id', true);
    if (name === undefined || rid === undefined) continue;
    const rel = rels.get(rid);
    if (!rel) throw new XlsxError(`工作簿里的表“${name}”找不到对应的文件`);
    if (!rel.type.endsWith('/worksheet')) continue; // 图表页、对话框页不读
    const xml = text(files, rel.target);
    if (xml === undefined) throw new XlsxError(`工作簿里的表“${name}”的文件 ${rel.target} 不存在`);
    sheets.push(readSheet(xml, name, shared));
  }
  return { sheets };
}
