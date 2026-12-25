/**
 * 检查总览里数值的写法：中位数、保留小数（恰在正中取偶数，与团队的 Python 检查脚本一致）、整数照写、百分比。
 * 检查总览（metrics.ts）和结构指标（structure.ts）共用。
 */
export function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/**
 * 保留 d 位小数，恰好落在两数正中时取偶数（与团队检查脚本所用的 Python 一致：186.25 → 186.2）。
 * 是否“恰在正中”要看这个浮点数精确的十进制展开：186.35 实际是 186.3499…，不算正中，得 186.3；
 * 不能先乘 10 再判断，因为 186.35 × 10 会被舍入成恰好的 1863.5。toFixed 给出的是精确展开，用它多取 30 位来判断。
 */
export function fixed(x: number, d: number): string {
  if (!Number.isFinite(x)) return String(x);
  const neg = x < 0;
  const exact = Math.abs(x).toFixed(Math.min(100, d + 30));
  const [intPart, frac = ''] = exact.split('.');
  const kept = intPart! + frac.slice(0, d);
  const rest = frac.slice(d);
  const last = Number(kept[kept.length - 1]);
  const up = /^50*$/.test(rest) ? last % 2 === 1 : rest[0]! >= '5';
  let digits = (BigInt(kept) + (up ? 1n : 0n)).toString().padStart(d + 1, '0');
  if (d > 0) digits = `${digits.slice(0, -d)}.${digits.slice(-d)}`;
  return neg && /[1-9]/.test(digits) ? `-${digits}` : digits;
}

/** 整数照写，否则保留一位小数（148.5）。 */
export function num(x: number): string {
  return Number.isInteger(x) ? String(x) : fixed(x, 1);
}

export function pct(part: number, whole: number): string {
  return whole === 0 ? '0%' : `${fixed((100 * part) / whole, 0)}%`;
}
