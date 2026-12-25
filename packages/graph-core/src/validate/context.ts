import { GraphIndex } from '../graph.ts';
import { getInt, getStr, type Dataset, type Rec } from '../model.ts';
import type { EntityName, Schema } from '../schema.ts';
import type { TaxonomyIndex } from '../taxonomy.ts';
import { RULE_BY_ID } from './rules.ts';
import { ruleLevelProblem } from './settings.ts';
import type { Issue, Level, ValidateOptions } from './types.ts';

export interface ResolvedOptions {
  yearRange: [number, number];
  now: number;
  startedCutoff: number;
  strictStartedYear: number;
  longSpan: number;
  stepInterval: number;
  yearlyTarget: number;
  duplicateNameThreshold: number;
  duplicateCriteriaThreshold: number;
  duplicates: boolean;
  ruleLevels: ReadonlyMap<string, Level>;
  terminalMinYear: number;
  earlyWindow: [number, number];
  distinctReach: number;
}

export function resolveOptions(o: ValidateOptions): ResolvedOptions {
  const now = o.now ?? 2026;
  const ruleLevels = new Map<string, Level>();
  for (const [id, level] of Object.entries(o.ruleLevels ?? {})) {
    const problem = ruleLevelProblem(id, level);
    if (problem) throw new Error(`体检设置：${problem}`);
    ruleLevels.set(id, level);
  }
  const earlyWindow = o.earlyWindow ?? [now + 1, now + 6];
  if (earlyWindow[0] > earlyWindow[1]) throw new Error(`早期年份区间写反了：${earlyWindow[0]}–${earlyWindow[1]}`);
  return {
    yearRange: o.yearRange ?? [2026, 2055],
    now,
    startedCutoff: o.startedCutoff ?? 2028,
    strictStartedYear: o.strictStartedYear ?? 2040,
    longSpan: o.longSpan ?? 5,
    stepInterval: o.stepInterval ?? 3,
    yearlyTarget: o.yearlyTarget ?? 150,
    duplicateNameThreshold: o.duplicateNameThreshold ?? 0.6,
    duplicateCriteriaThreshold: o.duplicateCriteriaThreshold ?? 0.7,
    duplicates: o.duplicates ?? true,
    ruleLevels,
    terminalMinYear: o.terminalMinYear ?? 2040,
    earlyWindow,
    distinctReach: o.distinctReach ?? 3,
  };
}

/** 关系为前提或促进的线算“推动来路”。 */
export const PUSH_RELATIONS: ReadonlySet<string> = new Set(['前提', '促进']);
export const PREREQUISITE = '前提';
export const INHIBIT = '抑制';
export const STARTED: ReadonlySet<string> = new Set(['已起步', '已达成']);
export const UNSTARTED = '尚无迹象';
export const PROMOTE = '促进';
export const REVERSED_MARK = '年份颠倒';
/** 持续型节点的标记：注意栏以它开头。持续型节点的年份是开始成立的年份，成立后要一直保持到 2055 年底（或达成标准写的期限）。 */
export const PERSISTENT_MARK = '持续型';

/** 注意栏以“持续型”开头的节点（“不标持续型”“连向持续型终点”这类写法不算）。 */
export function isPersistent(n: Rec | undefined): boolean {
  return n !== undefined && (getStr(n, 'note') ?? '').trimStart().startsWith(PERSISTENT_MARK);
}
export const BY_DEFINITION = '按定义';
/** 原表规矩：没填节点类型的旧节点按“门槛”算。 */
export const DEFAULT_NODE_TYPE = '门槛';

export class Ctx {
  readonly issues: Issue[] = [];
  readonly index: GraphIndex;

  constructor(
    readonly ds: Dataset,
    readonly schema: Schema,
    readonly opts: ResolvedOptions,
    readonly taxonomy: TaxonomyIndex | undefined,
  ) {
    this.index = new GraphIndex(ds);
  }

  add(rule: string, entity: EntityName | undefined, id: string | undefined, message: string): void {
    const r = RULE_BY_ID.get(rule);
    if (!r) throw new Error(`未登记的规则：${rule}`);
    this.issues.push({ rule, level: this.opts.ruleLevels.get(rule) ?? r.level, entity, id, message });
  }

  year(nodeId: string): number | undefined {
    const n = this.index.nodeById.get(nodeId);
    return n ? getInt(n, 'year') : undefined;
  }

  nodeType(n: Rec): string {
    return getStr(n, 'node_type') ?? DEFAULT_NODE_TYPE;
  }

  /** 连线跨度 = 终点粗略年份 − 起点粗略年份；任一端没有年份时为 undefined。 */
  span(e: Rec): number | undefined {
    const a = this.year(getStr(e, 'from') ?? '');
    const b = this.year(getStr(e, 'to') ?? '');
    return a === undefined || b === undefined ? undefined : b - a;
  }

  /**
   * 维持线：终点是持续型节点、起点晚于终点开始成立的年份的促进线或抑制线。
   * 它作用在终点能否一直保持上（促进是帮它保持，抑制是威胁或终结它），不算年份颠倒，也不算进前提促进环。
   * 前提线不算：前提总要在终点成立以前。
   */
  isMaintenance(e: Rec): boolean {
    const rel = getStr(e, 'relation');
    if (rel !== PROMOTE && rel !== INHIBIT) return false;
    const s = this.span(e);
    return s !== undefined && s < 0 && isPersistent(this.index.nodeById.get(getStr(e, 'to') ?? ''));
  }

  /** 从 a 年到 b 年之间每隔 interval 年可补的阶段成就数：⌊(跨度 − 1) / 间隔⌋，跨度不足 1 年为 0。 */
  slots(span: number): number {
    return span < 1 ? 0 : Math.floor((span - 1) / this.opts.stepInterval);
  }
}
