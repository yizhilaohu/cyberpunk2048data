/** 年份的小计算（不依赖 React）。 */

/**
 * 滑动平均：每一年取它和前后各 half 年的平均（窗口 2·half+1 年）。两头缺的年份不算进分母。
 * 用来画年份密度：团队取年份时偏好逢 0、逢 5 的年份，原始个数有锯齿，平均之后才看得出趋势。
 */
export function movingAverage(values: readonly number[], half = 1): number[] {
  return values.map((_, k) => {
    let sum = 0;
    let cnt = 0;
    for (let j = k - half; j <= k + half; j++) {
      if (j < 0 || j >= values.length) continue;
      sum += values[j]!;
      cnt++;
    }
    return cnt ? sum / cnt : 0;
  });
}

/** 年份 → 个数的表，展开成从 lo 到 hi 每一年一个数（缺的年份记 0）。 */
export function yearSeries(counts: Readonly<Record<string, number>>, lo: number, hi: number): number[] {
  const out: number[] = [];
  for (let y = lo; y <= hi; y++) out.push(counts[String(y)] ?? 0);
  return out;
}
