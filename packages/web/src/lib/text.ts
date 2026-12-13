/** 打包和显示都用到的小规则。 */

/** 「现状的依据」只写了这些占位词时，当作还没有依据。 */
const PLACEHOLDERS = new Set(['待补', '待补充', '暂无', '无', '无依据', '-', '—', '/']);

export function isMissingBasis(text: string | undefined | null): boolean {
  if (text === undefined || text === null) return true;
  const t = text.trim().replace(/[。.]$/, '');
  return t === '' || PLACEHOLDERS.has(t);
}

/**
 * 思想视角以「编号 名称：说明」开头，例如「7 社会形态的分叉：……」。
 * 返回编号和名称；认不出时返回 null。
 */
export function parsePerspective(text: string | undefined | null): { num: number; title: string } | null {
  if (!text) return null;
  const m = /^\s*(\d+)\s*([^：:]*?)\s*[：:]/.exec(text) ?? /^\s*(\d+)\s*(\S[^：:]*)$/.exec(text);
  if (!m) return null;
  const num = Number(m[1]);
  if (!Number.isInteger(num) || num <= 0) return null;
  return { num, title: (m[2] ?? '').trim() };
}
