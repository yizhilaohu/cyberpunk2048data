/**
 * 逐字对比：两段文字 → 片段列表（'=' 相同、'-' 删掉的、'+' 新加的）。审核台的「理由、注意栏」逐字高亮用。
 *
 * 先去掉相同的开头和结尾（改动记录多半只是在后面接一段），中间再按字求最长公共子序列；中间太长时整段算替换，
 * 免得卡住页面。两处改动之间夹着不到 3 个字的相同片段，并进改动里，免得高亮碎成一格一格（和参考页同样的做法）。
 *
 * 编号（N123、E456、C6）、数字（连小数点、千分位、百分号）、英文单词各算一个整体，不从中间拆开：
 * N180 改成 N3730 就是整个换掉，不会拼成一个谁也不是的编号。
 */

export type DiffOp = '=' | '-' | '+';
export type DiffSegment = [DiffOp, string];

/** 中间部分两段长度的乘积超过这个数，就不细比，整段算替换。 */
const MAX_CELLS = 1_500_000;

/** 一个整体：字母数字连着的一串，中间可以夹小数点、千分位逗号、连字符、撇号（GPT-4.5、2025-05-15、1,000、it's），后面可以跟百分号。 */
const WORD = /\+?[\p{Script=Latin}\p{Nd}]+(?:(?:[.．](?=\p{Nd})|,(?=\p{Nd}{3}(?!\p{Nd}))|[-'’](?=[\p{Script=Latin}\p{Nd}]))[\p{Script=Latin}\p{Nd}]+)*[%％‰]?/gu;

/** 拆成比的单位：一个整体（见 WORD）或一个字。 */
export function diffTokens(text: string): string[] {
  const out: string[] = [];
  let at = 0;
  for (const m of text.matchAll(WORD)) {
    out.push(...text.slice(at, m.index), m[0]);
    at = m.index + m[0].length;
  }
  out.push(...text.slice(at));
  return out;
}

function lcs(a: string[], b: string[]): DiffSegment[] {
  const n = a.length;
  const m = b.length;
  if (!n) return m ? [['+', b.join('')]] : [];
  if (!m) return [['-', a.join('')]];
  if (n * m > MAX_CELLS) return [['-', a.join('')], ['+', b.join('')]];
  // dp[i][j]：a[i..] 和 b[j..] 的最长公共子序列长度。
  const w = m + 1;
  const dp = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * w + j] = a[i] === b[j] ? dp[(i + 1) * w + j + 1]! + 1 : Math.max(dp[(i + 1) * w + j]!, dp[i * w + j + 1]!);
    }
  }
  const out: DiffSegment[] = [];
  const push = (op: DiffOp, ch: string) => {
    const last = out[out.length - 1];
    if (last && last[0] === op) last[1] += ch;
    else out.push([op, ch]);
  };
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      push('=', a[i]!);
      i++;
      j++;
    } else if (dp[(i + 1) * w + j]! >= dp[i * w + j + 1]!) push('-', a[i++]!);
    else push('+', b[j++]!);
  }
  while (i < n) push('-', a[i++]!);
  while (j < m) push('+', b[j++]!);
  return out;
}

/** 两段文字逐字比（编号、数字、英文单词各算一个字）。按 Unicode 字符（不是 UTF-16 码元）比，汉字和表情都不会被拆开。 */
export function textDiff(before: string, after: string): DiffSegment[] {
  const a = diffTokens(before);
  const b = diffTokens(after);
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  const raw: DiffSegment[] = [];
  if (p) raw.push(['=', a.slice(0, p).join('')]);
  raw.push(...lcs(a.slice(p, a.length - s), b.slice(p, b.length - s)));
  if (s) raw.push(['=', a.slice(a.length - s).join('')]);
  return tidy(raw);
}

/** 夹在两处改动之间、不到 3 个字的相同片段并进改动；再把相邻的删、加各自合成一段（删在前）。 */
function tidy(seg: DiffSegment[]): DiffSegment[] {
  const merged: DiffSegment[] = [];
  for (let k = 0; k < seg.length; k++) {
    const x = seg[k]!;
    const prev = merged[merged.length - 1];
    const next = seg[k + 1];
    if (x[0] === '=' && [...x[1]].length < 3 && prev && prev[0] !== '=' && next && next[0] !== '=') {
      merged.push(['-', x[1]], ['+', x[1]]);
    } else merged.push([x[0], x[1]]);
  }
  const out: DiffSegment[] = [];
  let del = '';
  let ins = '';
  const flush = () => {
    if (del) out.push(['-', del]);
    if (ins) out.push(['+', ins]);
    del = '';
    ins = '';
  };
  for (const [op, t] of merged) {
    if (op === '=') {
      flush();
      const last = out[out.length - 1];
      if (last && last[0] === '=') last[1] += t;
      else out.push(['=', t]);
    } else if (op === '-') del += t;
    else ins += t;
  }
  flush();
  return out;
}

/** 由片段还原改前、改后（测试和自检用）。 */
export function diffSides(seg: readonly DiffSegment[]): { before: string; after: string } {
  return { before: seg.filter((x) => x[0] !== '+').map((x) => x[1]).join(''), after: seg.filter((x) => x[0] !== '-').map((x) => x[1]).join('') };
}
