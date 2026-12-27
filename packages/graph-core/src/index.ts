/**
 * @cyberpunk2048data/graph-core 的公开接口。
 *
 * 本包同时运行于 Node 和浏览器：不依赖 fs、path、process、Buffer 等 Node 专有的东西。
 * 读写磁盘在 packages/cli 里。
 */
export * from './ids.ts';
export * from './schema.ts';
export * from './model.ts';
export * from './values.ts';
export * from './jsonl.ts';
export * from './store.ts';
export * from './taxonomy.ts';
export * from './graph.ts';
export * from './diff.ts';
export * from './draft.ts';
export { readXlsx } from './xlsx/read.ts';
export { writeXlsx } from './xlsx/write.ts';
export type { SheetData, WorkbookData } from './xlsx/types.ts';
export { XlsxError } from './xlsx/types.ts';
export { importWorkbook, ImportError, type ImportResult, type ImportWarning } from './excel/import.ts';
export { exportWorkbook, entityColumns, type ExportColumn } from './excel/export.ts';
export { DERIVATIONS, endingLabel, type Derivation } from './excel/derive.ts';
export * from './excel/compare.ts';
export { validate, RULES, loadRuleLevels } from './validate/index.ts';
export { isPersistent } from './validate/context.ts';
export { edgeOrder, isPersistentNote, PERSISTENT_MARK, type EdgeOrder } from './order.ts';
export type * from './validate/types.ts';
export { renderMarkdown, renderConsole, summaryLine, type RenderOptions } from './validate/report.ts';
export { similarPairs, duplicateCandidates } from './validate/duplicates.ts';
export {
  buildRelease,
  validateReleaseInfo,
  toCsv,
  ReleaseError,
  RELEASE_FORMAT,
  RELEASE_FORMAT_VERSION,
  MANIFEST_FORMAT,
  RELEASE_FILES,
  PROJECT_NAME,
  type ReleaseInfo,
  type ReleaseLicense,
  type ReleaseInput,
  type ReleaseFile,
  type ReleaseCounts,
  type ReleasePackage,
} from './release/build.ts';
export { canonicalJson, compareCodePoints, CanonicalJsonError } from './release/json.ts';
export { findAliases, normalizeAliases, describeAliasUse, scanRecordAliases, aliasFields, type AliasUse } from './aliases.ts';
export { sha256Hex } from './release/sha256.ts';
export * from './changes/index.ts';
export * from './draft-remove.ts';
