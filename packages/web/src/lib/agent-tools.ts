/**
 * 「接入你的 AI 助手」页上的工具清单（不依赖 React）。MCP 服务的协议测试会核对这里和服务实际登记的工具一一对应。
 */
export interface AgentTool {
  name: string;
  what: string;
  writes: boolean;
}

export const AGENT_TOOLS: readonly AgentTool[] = [
  { name: 'search_nodes', what: '按关键词（认得英文和同义说法）、方向、技能、年份、类型、现状、终局找节点，按相关度排；可顺带带回几个字段', writes: false },
  { name: 'get_node', what: '一个节点的全部内容和网站链接；连线默认给简要（links=brief），也可以全给或不给', writes: false },
  { name: 'get_nodes', what: '一次读最多 20 个节点的基本信息和指定字段（不带连线）', writes: false },
  { name: 'get_edge', what: '一条连线的内容和两端', writes: false },
  { name: 'list_directions', what: '方向表：产业、社会议题、学科和技能的层级', writes: false },
  { name: 'list_endings', what: '终局表', writes: false },
  { name: 'list_segments', what: '列出逐段看的段（门槛阶梯、方向时间线）', writes: false },
  { name: 'get_segment', what: '一段的成员和成员之间的连线', writes: false },
  { name: 'trace_to_ending', what: '从一个节点沿前提、促进线走到某个终局的路', writes: false },
  { name: 'list_comments', what: '某个对象下的评论，或全站最近的评论，带表态汇总', writes: false },
  { name: 'whoami', what: '有没有游客身份、称呼、大约还能写多少', writes: false },
  { name: 'make_node_set_link', what: '只生成一组节点的网站链接，什么也不写', writes: false },
  { name: 'list_my_comments', what: '自己写的评论、现在的状态和作者确认，管理员改图的附差异页链接', writes: false },
  { name: 'add_comment', what: '对节点、连线、终局、方向、一段写评论（8 种类型）', writes: true },
  { name: 'comment_on_node_set', what: '把 2–50 个节点作为一组写评论', writes: true },
  { name: 'reply_comment', what: '回复一条评论', writes: true },
  { name: 'react', what: '表态：合理、存疑、撤回；对一段存疑时可带原因', writes: true },
  { name: 'suggest_reference', what: '给节点或连线建议一条文献（待核实）', writes: true },
  { name: 'edit_my_comment', what: '改自己写的评论', writes: true },
  { name: 'delete_my_comment', what: '删自己写的评论', writes: true },
  { name: 'my_updates', what: '自己评论上次看过以后的新回复、状态变化和差异页链接；可以记下看过', writes: true },
  { name: 'respond_to_resolution', what: '管理员按自己的评论改图后，按用户的意思确认没问题或说还有问题', writes: true },
];
