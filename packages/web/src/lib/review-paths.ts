/**
 * 审核台用到的网站文件（构建网站时写、审核台用到才取）：
 * - data/versions/<提交号>.changes.json：这个版本的修改清单（graph-core 的 buildChangeList，和上一版比）。
 * - data/versions/changes-index.json：每个版本几张卡、几张带提示、卡片的指纹（审核列表算「我审了多少」用，不用取整份清单）。
 * 老网站没有这两样：版本页就由差异文件拼一份轻量的清单（light.ts）。
 */
export const versionChangesFile = (commit: string): string => `data/versions/${commit}.changes.json`;
export const CHANGES_INDEX = 'data/versions/changes-index.json';
export const CHANGES_INDEX_FORMAT = 1;

export interface ChangesIndexEntry {
  cards: number;
  hinted: number;
  changed: number;
  /** 每张卡的指纹（按清单里的先后）。 */
  fps: string[];
}

export interface ChangesIndex {
  format: number;
  versions: Record<string, ChangesIndexEntry>;
}
