import { strToU8, unzipSync, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { readXlsx, writeXlsx, XlsxError, type WorkbookData } from '../src/index.ts';
import { columnLetters, decodeText, encodeText, parseCellRef } from '../src/xlsx/xml.ts';

describe('XML 与单元格引用', () => {
  it('列号 ↔ 字母', () => {
    expect([0, 25, 26, 32, 701, 702].map(columnLetters)).toEqual(['A', 'Z', 'AA', 'AG', 'ZZ', 'AAA']);
    expect(parseCellRef('AG4650')).toEqual([32, 4650]);
    expect(parseCellRef('$B$2')).toEqual([1, 2]);
  });
  it('文字编码再解码不变，包括控制字符和字面上的 _xHHHH_', () => {
    for (const s of ['a&b<c>d"e\'', '_x0041_', '控制\u0001字符', '_x005F_x0041_', '😀 表情', 'tab\tnl\ncr\r']) {
      expect(decodeText(encodeText(s))).toBe(s);
    }
  });
  it('数字字符引用和命名实体都能解', () => {
    expect(decodeText('&#32534;&#21495;&amp;&lt;&#x4E2D;')).toBe('编号&<中');
  });
  it('超出 Unicode 范围的字符引用原样保留，不崩', () => {
    expect(decodeText('a&#x110000;b&#99999999999;c')).toBe('a&#x110000;b&#99999999999;c');
  });
  it('回车写成 _x000D_，不在 XML 里留下裸回车', () => {
    expect(encodeText('a\r\nb\rc')).toBe('a_x000D_\nb_x000D_c');
  });
});

describe('写 xlsx 再读回来', () => {
  const wb: WorkbookData = {
    sheets: [
      {
        name: '节点',
        freeze: { columns: 2, rows: 1 },
        widths: [12, 30, null, 40],
        rows: [
          ['编号', '名字', '注意', '空栏后'],
          ['N1', '  前后有空格  ', '多行\n第二行', null],
          ['N2', 'a&b<c>"d"', null, '隔一栏'],
          [],
          ['N3', '_x0041_ 字面', '控制\u0002字符', '😀'],
        ],
      },
      { name: '说明', freeze: { columns: 0, rows: 1 }, rows: [['说明'], ['只有一栏']] },
    ],
  };

  it('格子的文字、冻结窗格、栏宽都保留', () => {
    const back = readXlsx(writeXlsx(wb));
    expect(back.sheets.map((s) => s.name)).toEqual(['节点', '说明']);
    expect(back.sheets[0]!.rows).toEqual([
      ['编号', '名字', '注意', '空栏后'],
      ['N1', '  前后有空格  ', '多行\n第二行'],
      ['N2', 'a&b<c>"d"', null, '隔一栏'],
      [],
      ['N3', '_x0041_ 字面', '控制\u0002字符', '😀'],
    ]);
    expect(back.sheets[0]!.freeze).toEqual({ columns: 2, rows: 1 });
    expect(back.sheets[0]!.widths).toEqual([12, 30, null, 40]);
    expect(back.sheets[1]!.freeze).toEqual({ columns: 0, rows: 1 });
  });

  it('含回车的格子写出再读回相等，写出的 XML 里没有裸回车', () => {
    const bytes = writeXlsx({ sheets: [{ name: '甲', rows: [['标题'], ['a\r\nb'], ['只有\r回车']] }] });
    expect(readXlsx(bytes).sheets[0]!.rows).toEqual([['标题'], ['a\r\nb'], ['只有\r回车']]);
    const xml = new TextDecoder().decode(unzipSync(bytes)['xl/worksheets/sheet1.xml']!);
    expect(xml).not.toContain('\r');
    expect(xml).toContain('a_x000D_\nb');
  });

  it('输出是确定的：同样的输入逐字节相同', () => {
    const a = writeXlsx(wb);
    const b = writeXlsx(structuredClone(wb));
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
  });

  it('拒绝不合 Excel 规矩的表名', () => {
    expect(() => writeXlsx({ sheets: [{ name: 'a/b', rows: [] }] })).toThrow(XlsxError);
    expect(() => writeXlsx({ sheets: [{ name: '一'.repeat(32), rows: [] }] })).toThrow(XlsxError);
    expect(() => writeXlsx({ sheets: [{ name: '甲', rows: [] }, { name: '甲', rows: [] }] })).toThrow(/重复/);
  });
});

describe('读 Excel、WPS 写出的文件', () => {
  /** 手工拼一个用共享字符串、数字、布尔、富文本的 xlsx，模拟 Excel 保存后的样子。 */
  function excelStyleFile(): Uint8Array {
    const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
    const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const files = {
      '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'),
      '_rels/.rels': strToU8(
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
      ),
      'xl/workbook.xml': strToU8(
        `<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets><sheet name="节点&amp;表" sheetId="1" r:id="rId7"/><sheet name="第二" sheetId="2" r:id="rId8"/></sheets></workbook>`,
      ),
      'xl/_rels/workbook.xml.rels': strToU8(
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
          `<Relationship Id="rId7" Type="${rel}/worksheet" Target="/xl/worksheets/a.xml"/>` +
          `<Relationship Id="rId8" Type="${rel}/worksheet" Target="worksheets/b.xml"/>` +
          `<Relationship Id="rId9" Type="${rel}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
      ),
      'xl/sharedStrings.xml': strToU8(
        `<sst xmlns="${ns}" count="4" uniqueCount="4">` +
          '<si><t>编号</t></si>' +
          '<si><r><rPr><b/></rPr><t>富</t></r><r><t xml:space="preserve">文本 </t></r><rPh sb="0" eb="1"><t>フ</t></rPh></si>' +
          '<si><t>带_x000D_回车</t></si>' +
          '<si><t/></si>' +
          '</sst>',
      ),
      'xl/worksheets/a.xml': strToU8(
        `<worksheet xmlns="${ns}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" state="frozen"/></sheetView></sheetViews>` +
          '<cols><col min="1" max="2" width="20" customWidth="1"/></cols><sheetData>' +
          '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>' +
          '<row r="2"><c r="A2"><v>2040</v></c><c r="B2"><v>4.2999999999999998</v></c><c r="C2" t="b"><v>1</v></c><c r="D2" t="str"><f>A2&amp;"x"</f><v>2040x</v></c></row>' +
          '<row r="4"><c r="C4" t="s"><v>2</v></c><c r="D4" t="s"><v>3</v></c><c r="E4" s="3"/></row>' +
          '<row r="5"><c r="A5"><v></v></c><c r="B5" t="s"><v> </v></c><c r="C5" t="inlineStr"><is><t>字面\r\n换行&#13;引用</t></is></c></row>' +
          '</sheetData></worksheet>',
      ),
      'xl/worksheets/b.xml': strToU8(`<worksheet xmlns="${ns}"><sheetData><row><c t="inlineStr"><is><t>无引用</t></is></c><c t="e"><v>#N/A</v></c></row></sheetData></worksheet>`),
    };
    return zipSync(files);
  }

  it('共享字符串、富文本（忽略注音）、数字、布尔、公式结果、_xHHHH_、空行都读对', () => {
    const wb = readXlsx(excelStyleFile());
    expect(wb.sheets.map((s) => s.name)).toEqual(['节点&表', '第二']);
    // 第 5 行：空的 <v> 是空格子（不是 0，也不是第 0 条共享字符串）；字面的 CRLF 按 XML 规则读成 LF，&#13; 仍是回车。
    expect(wb.sheets[0]!.rows).toEqual([['编号', '富文本 '], ['2040', '4.3', 'TRUE', '2040x'], [], [null, null, '带\r回车'], [null, null, '字面\n换行\r引用']]);
    expect(wb.sheets[0]!.freeze).toEqual({ columns: 0, rows: 1 });
    expect(wb.sheets[0]!.widths).toEqual([20, 20]);
    expect(wb.sheets[1]!.rows).toEqual([['无引用', '#N/A']]);
  });

  it('不是 xlsx 时报错', () => {
    expect(() => readXlsx(new Uint8Array([1, 2, 3, 4]))).toThrow(XlsxError);
  });
});
