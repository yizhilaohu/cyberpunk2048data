/**
 * 指纹用的同步散列和规范写法。不用防伪，只要「同样的内容得到同样的串、内容一变串就变」，
 * 并且在 Node、浏览器、Deno 里算出来一样（只用 charCodeAt 和 32 位整数乘法）。
 */
import { isEmptyValue } from '../model.ts';

/** cyrb53：一个 53 位的字符串散列。 */
function cyrb53(str: string, seed: number): number {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** 两个种子各算一遍拼起来：22 个字符（0-9a-z），一百多位，撞上的机会可以不管。 */
export function hashText(s: string): string {
  return cyrb53(s, 1).toString(36).padStart(11, '0') + cyrb53(s, 2).toString(36).padStart(11, '0');
}

/** 指纹的样子：数据库和清单文件都按这个查。 */
export const FINGERPRINT = /^[0-9a-z]{22}$/;

/** 规范写法：对象的键排序，空值（undefined、null、''、[]）不写，数组照原顺序。 */
export function canonical(v: unknown): string {
  if (v === undefined || v === null) return 'null';
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o)
      .filter((k) => !isEmptyValue(o[k]))
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}
