import type { EntityName } from '../schema.ts';
import type { TaxonomyIndex } from '../taxonomy.ts';

/** error：必须改，体检不通过；warning：应当看一看；info：只标出，不拦。 */
export type Level = 'error' | 'warning' | 'info';

export interface RuleInfo {
  id: string;
  level: Level;
  /** 级别被项目设置改过时，这里是 rules.ts 里的默认级别。 */
  defaultLevel?: Level;
  /** 中文规则名。 */
  title: string;
  /** 规则怎么判，写给人看。 */
  description: string;
}

export interface Issue {
  rule: string;
  level: Level;
  entity?: EntityName | undefined;
  id?: string | undefined;
  message: string;
}

/** 检查总览里的一项。item 与团队“检查总览”表的“项目”栏同名，便于对照。 */
export interface Metric {
  item: string;
  value: string;
  note?: string | undefined;
}

export interface MetricComparison extends Metric {
  /** 团队原表“检查总览”里同名项目的数值（如果数据里有存档）。 */
  reference?: string | undefined;
  referenceNote?: string | undefined;
}

export interface ValidationReport {
  rules: RuleInfo[];
  issues: Issue[];
  metrics: MetricComparison[];
  counts: Record<Level, number>;
  /** 没有 error 即通过。 */
  ok: boolean;
}

/** 历史年表的一条事件（sources/timeline/facts.json 里的字段，只用到这几个）。 */
export interface TimelineEvent {
  date: string;
  domains?: { id: string }[];
}

export interface ValidateOptions {
  taxonomy?: TaxonomyIndex | undefined;
  /** 图的年份范围，默认 [2026, 2055]。 */
  yearRange?: [number, number];
  /** “现在”，默认 2026。 */
  now?: number;
  /** 已起步或已达成的节点，年份晚于它就标出，默认 2028。 */
  startedCutoff?: number;
  /** 这一年及以后却判为已起步，按规矩从严，默认 2040。 */
  strictStartedYear?: number;
  /** 长线的跨度下限，默认 5 年。 */
  longSpan?: number;
  /** 每隔几年补一个阶段成就，默认 3 年。 */
  stepInterval?: number;
  /** 每年节点数的目标，默认 150。 */
  yearlyTarget?: number;
  /** 疑似重复：名字两字片段的 Jaccard 下限，默认 0.6。 */
  duplicateNameThreshold?: number;
  /** 疑似重复：达成标准两字片段的 Jaccard 下限，默认 0.7。 */
  duplicateCriteriaThreshold?: number;
  /** 是否找疑似重复，默认是。 */
  duplicates?: boolean;
  /** 历史年表事件；给了就算“历史年表对照”几项。 */
  timeline?: TimelineEvent[] | undefined;
  /** 检查总览“输入文件”一项显示的文字。 */
  inputLabel?: string;
  /** 数据文件的规范写法检查结果（由读磁盘的一方用 checkCanonical 算好传进来）。 */
  fileProblems?: { path: string; problem: 'differs' | 'missing' | 'unexpected' }[] | undefined;
  /** 每条规则在报告里最多列几条，默认 50（JSON 里是全部）。 */
  maxListed?: number;
  /**
   * 按规则编号改级别（项目设置，见 schema/validate.json，由 loadRuleLevels 读出）。
   * 不给就用 rules.ts 里的默认级别；复现团队原表的检查时不给。
   */
  ruleLevels?: Readonly<Record<string, Level>> | undefined;
  /** 终点节点的粗略年份不应早于这一年，默认 2040。 */
  terminalMinYear?: number;
  /** “早期”的年份区间（含两端），算终局区分度用，默认 [现在 + 1, 现在 + 6]，即 2027–2032。 */
  earlyWindow?: [number, number];
  /** 早期节点沿前提或促进线最多通向几个终局，才算能区分终局的信号，默认 3。 */
  distinctReach?: number;
}
