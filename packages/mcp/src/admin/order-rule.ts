/**
 * 改图的次序（项目负责人 2026-12-26 定的）：关系说得通、只是年份倒着时，先挪年份，再换台阶，都不行才删。
 * 写进起草草稿的工具说明；体检报出年份颠倒时也跟着这一句。只是说明，不替人改年份。
 */
export const ORDER_RULE =
  '年份倒着（起点年份晚于终点）时按这个次序处理：关系说得通，先看能不能挪节点的年份（draft_set_node_fields 改「粗略年份」，按这件事实际会发生的年份）；' +
  '挪不动，就把线的一头换到同一道门槛更早或更晚的台阶（draft_set_edge_fields 改起点或终点编号）；都不行才删，删的理由要写清楚关系本身哪里不成立，不能只写年份颠倒。' +
  '终点是持续型节点（注意栏以「持续型」开头）的促进线、抑制线不算倒。';

/** 体检里说年份颠倒的几条规则（edge.reversed 在 schema/validate.json 里提成了错误）。 */
export const ORDER_ISSUES: ReadonlySet<string> = new Set(['edge.reversed', 'edge.reversed_unmarked', 'ladder.reversed_edge', 'ladder.year_order']);
