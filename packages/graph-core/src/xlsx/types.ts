import type { Cell } from '../model.ts';

/** 工作簿里的一张表：只关心格子里的文字，加上冻结窗格和栏宽，够往返用。 */
export interface SheetData {
  name: string;
  /** 行从第 1 行（表头）开始；空格子为 null。 */
  rows: Cell[][];
  freeze?: { columns: number; rows: number } | undefined;
  /** 第 i 栏的宽度；null 表示未设置。 */
  widths?: (number | null)[] | undefined;
}

export interface WorkbookData {
  sheets: SheetData[];
}

export class XlsxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'XlsxError';
  }
}
