/**
 * 词表里几个有固定含义的值。界面上按它们决定画法（门槛骨架、三种关系的线型和颜色）。
 * 其它取值一律照数据显示，认不出的值用中性的样式，不报错。
 */

export const THRESHOLD_TYPE = '门槛';

/** 有方向的三种关系，按这个先后列。 */
export const RELATIONS = ['前提', '促进', '抑制'] as const;

/**
 * 第四种关系「互斥」：两件事不能同时成立。它没有方向（数据里仍记成从一头到另一头，但两头对等），
 * 所以不算来路也不算去路，单列成「与它互斥」；路径追踪、往回找终局、阻力节点的判断都不沿它走。
 */
export const MUTEX_RELATION = '互斥';

/** 往回找来路时沿哪几种关系走（抑制、互斥都不算来路）。 */
export const FORWARD_RELATIONS: ReadonlySet<string> = new Set(['前提', '促进']);

export function isMutex(relation: string): boolean {
  return relation === MUTEX_RELATION;
}

/** 关系 → CSS 类名后缀。认不出的关系用 other。 */
export function relationKey(relation: string): 'pre' | 'pro' | 'inh' | 'mut' | 'other' {
  switch (relation) {
    case '前提':
      return 'pre';
    case '促进':
      return 'pro';
    case '抑制':
      return 'inh';
    case MUTEX_RELATION:
      return 'mut';
    default:
      return 'other';
  }
}

/** 界面上关系的写法：认得的照写，认不出的统一写「其它关系」（原值放在悬停提示里）。 */
export function relationText(relation: string): string {
  return relationKey(relation) === 'other' ? '其它关系' : relation;
}

/** 节点类型 → CSS 类名后缀。 */
export function typeKey(type: string): 'th' | 'ms' | 'ev' | 'other' {
  switch (type) {
    case '门槛':
      return 'th';
    case '里程碑':
      return 'ms';
    case '事件':
      return 'ev';
    default:
      return 'other';
  }
}

/** 现状 → CSS 类名后缀。 */
export function statusKey(status: string): 'done' | 'started' | 'none' | 'other' {
  switch (status) {
    case '已达成':
      return 'done';
    case '已起步':
      return 'started';
    case '尚无迹象':
      return 'none';
    default:
      return 'other';
  }
}
