/**
 * 每处改动的指纹：按内容算，同一处改动不管在草稿里、发布以后、PR 里、并入以后，指纹都一样；内容一变，指纹就变。
 *
 * - 改过的记录：哪条记录（编号）、改了哪些字段、改前、改后。
 * - 删掉的记录：哪条记录、删前的整条内容。
 * - 新加的记录：整条内容，但不含它自己的编号——草稿里新加记录的编号是暂定的，发布时可能变。
 *   内容里指向别的新记录的编号（线的两头是新节点、所属门槛是新节点……）也换成那条新记录的指纹。
 *   先把这些编号一律当作「某条新记录」算一遍底子，再接上被指向的那几条的底子，这样互相指着也算得出来、和编号无关。
 * - 墓碑：记的是哪类、哪条、内容、删除还是合并、并进了谁。
 * - 「改动记录」（change_log）和墓碑的「来源」不进指纹：发布、合并前复查都会往改动记录里接一段，那不算内容改了。
 *   只改了改动记录的除外（那就只有它可比）。
 */
import { getId, type Rec } from '../model.ts';
import type { FieldChange } from '../diff.ts';
import { canonical, hashText } from './hash.ts';
import type { RecordKind } from './types.ts';

/** 不进指纹的字段。 */
export const FP_SKIP_FIELDS = new Set(['change_log']);
const TOMB_FIELDS = ['kind', 'id', 'content', 'action', 'merged_into'] as const;

const NEW = '+new';

export interface NewRecord {
  kind: RecordKind;
  rec: Rec;
}

/** 新加记录的指纹，和把「新记录的编号」换成指纹的替身用的表。 */
export class Fingerprints {
  /** 新记录的编号 → 指纹。 */
  readonly added = new Map<string, string>();

  constructor(newRecords: readonly NewRecord[]) {
    const ids = new Set(newRecords.map((x) => getId(x.rec)));
    const isNew = (v: unknown) => typeof v === 'string' && ids.has(v);
    const blank = (v: unknown): unknown => (isNew(v) ? NEW : Array.isArray(v) ? v.map((x) => (isNew(x) ? NEW : x)) : v);
    const content = (r: Rec): Rec => {
      const out: Rec = {};
      for (const [k, v] of Object.entries(r)) if (k !== 'id' && !FP_SKIP_FIELDS.has(k)) out[k] = blank(v);
      return out;
    };
    // 第一遍：底子（指向新记录的编号一律写成 +new）。
    const base = new Map<string, string>();
    for (const x of newRecords) base.set(getId(x.rec), hashText(`A|${x.kind}|${canonical(content(x.rec))}`));
    // 第二遍：接上被指向的那几条的底子。
    for (const x of newRecords) {
      const id = getId(x.rec);
      const refs: string[] = [];
      for (const k of Object.keys(x.rec).sort()) {
        if (k === 'id' || FP_SKIP_FIELDS.has(k)) continue;
        const v = x.rec[k];
        const hits = (Array.isArray(v) ? v : [v]).filter(isNew).map((r) => base.get(r as string)!);
        if (hits.length) refs.push(`${k}=${hits.join(',')}`);
      }
      this.added.set(id, refs.length ? hashText(`${base.get(id)!}|${refs.join(';')}`) : base.get(id)!);
    }
  }

  /** 值里出现的新记录编号换成「~指纹」（字符串本身，或列表里的一项）。 */
  sub(v: unknown): unknown {
    const one = (x: unknown) => (typeof x === 'string' && this.added.has(x) ? `~${this.added.get(x)!}` : x);
    return Array.isArray(v) ? v.map(one) : one(v);
  }

  /** 改过的记录。 */
  modified(kind: RecordKind, id: string, changes: readonly FieldChange[]): string {
    const real = changes.filter((c) => !FP_SKIP_FIELDS.has(c.field));
    const use = real.length ? real : changes;
    const parts = [...use].sort((a, b) => (a.field < b.field ? -1 : a.field > b.field ? 1 : 0)).map((c) => `${c.field}:${canonical(this.sub(c.before))}>${canonical(this.sub(c.after))}`);
    return hashText(`M|${kind}|${id}|${parts.join('\n')}`);
  }

  /** 删掉的记录。 */
  removed(kind: RecordKind, rec: Rec): string {
    const content: Rec = {};
    for (const [k, v] of Object.entries(rec)) if (!FP_SKIP_FIELDS.has(k)) content[k] = v;
    return hashText(`D|${kind}|${getId(rec)}|${canonical(content)}`);
  }

  /** 新加的记录（编号不进指纹）。 */
  addedOf(rec: Rec): string {
    return this.added.get(getId(rec)) ?? '';
  }

  /** 墓碑：新加的（plus）或少了的。 */
  tombstone(rec: Rec, plus: boolean): string {
    const content: Rec = {};
    for (const k of TOMB_FIELDS) content[k] = k === 'id' || k === 'merged_into' ? this.sub(rec[k]) : rec[k];
    return hashText(`${plus ? 'T' : 'T-'}|${canonical(content)}`);
  }
}

/** 卡片的指纹：由它盖到的全部记录的指纹合成（和先后无关）。 */
export function cardFingerprint(type: string, recordFps: readonly string[]): string {
  return hashText(`C|${type}|${[...recordFps].sort().join(',')}`);
}
