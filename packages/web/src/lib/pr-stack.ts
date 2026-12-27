/** 一摞 PR 有哪几个：审核台整摞一起审、接入点的 get_review 整摞读意见都用，不带别的代码。 */

/** 一摞 PR：从这个 PR 顺着目标分支往下找打开着的 PR，直到 main（从下往上排）。找不到下一层就停，并说明底下是哪个分支。 */
export function stackOf(pull: { number: number; head: { ref: string }; base: { ref: string } }, open: readonly { number: number; title: string; head: { ref: string; sha: string }; base: { ref: string } }[], main = 'main'): { chain: number[]; bottom: string } {
  const chain = [pull.number];
  let base = pull.base.ref;
  const seen = new Set([pull.head.ref]);
  while (base !== main && chain.length < 30) {
    const below = open.find((x) => x.head.ref === base);
    if (!below || seen.has(below.head.ref)) break;
    seen.add(below.head.ref);
    chain.unshift(below.number);
    base = below.base.ref;
  }
  return { chain, bottom: base };
}
