import type { RuleInfo } from './types.ts';

/** 全部规则。报告按这里的先后列出，没有问题的规则也列出（计数为 0），让人知道查过什么。 */
export const RULES: RuleInfo[] = [
  // ---- 字段与写法 ----
  { id: 'format.canonical', level: 'error', title: '数据文件写法不规范', description: '数据文件读进来再写出去应当逐字节相同（键序、排序、分文件、末尾换行）；手改后不规范的用 pnpm cli fmt 整理' },
  { id: 'id.format', level: 'error', title: '编号格式不对', description: '节点为 N 加数字，连线为 E 加数字，终局为一个大写字母加数字，文献为 S 加至少三位数字，引用为 CIT 加至少四位数字' },
  { id: 'id.duplicate', level: 'error', title: '编号重复', description: '同一类记录里编号必须唯一（墓碑记录是日志，不查）' },
  { id: 'field.required', level: 'error', title: '必填栏为空', description: '字段表里 required 为 true 的栏不能空' },
  { id: 'field.integer', level: 'error', title: '应为整数', description: '年份、阶梯序号等整数栏必须是规范的整数写法' },
  { id: 'field.enum', level: 'error', title: '不在词表里', description: '枚举栏只能取 schema/vocab.json 里列出的值' },
  { id: 'field.alias', level: 'info', title: '用了词表别名', description: '枚举栏写的是 schema/vocab.json 里登记的旧写法（aliases），每个别名汇总成一条；运行 pnpm cli fmt 改成规范写法' },
  { id: 'field.unknown', level: 'warning', title: '字段表不认识的键', description: '数据文件里出现了字段表没有的键（Excel 里不认识的栏应放在 extra 里）' },
  { id: 'field.list_too_long', level: 'error', title: '列表超过上限', description: '副方向最多 3 个，技能最多 4 个' },
  { id: 'direction.unknown', level: 'error', title: '方向编号不存在', description: '方向编号要在 data/taxonomy/taxonomy.json 的 directions 里，或者是 legacy_map 里的旧编号' },
  { id: 'direction.legacy', level: 'info', title: '待重新归类（旧编号 Z01–Z12）', description: '主方向还是旧编号；按分类体系第 5 节重新归类后消失' },
  { id: 'skill.unknown', level: 'error', title: '技能编号不存在', description: '技能编号要在分类表的 skills 里' },
  { id: 'ref.dangling', level: 'error', title: '引用的编号不存在', description: '连线的起点终点、终局的终点节点、引用的文献和挂靠对象都必须存在' },
  // ---- 节点 ----
  { id: 'node.year_range', level: 'error', title: '年份在范围之外', description: '粗略年份、年份下限、年份上限都要在图的年份范围内（默认 2026–2055）' },
  { id: 'node.year_bounds', level: 'error', title: '年份区间不对', description: '年份下限和上限要么都填、要么都空；填了的话 下限 ≤ 粗略年份 ≤ 上限' },
  { id: 'node.event_type', level: 'error', title: '事件类型与节点类型不符', description: '节点类型为“事件”的必须写事件类型，其它类型不写' },
  { id: 'node.threshold', level: 'error', title: '所属门槛不对', description: '所属门槛只能是一个门槛节点的编号，或一个方向编号（方向阶梯）' },
  { id: 'node.ladder_fields', level: 'warning', title: '阶梯栏与节点类型不符', description: '里程碑要有所属门槛和阶梯序号；门槛节点不写所属门槛和阶梯序号；写了阶梯序号就要写所属门槛' },
  { id: 'node.home_ending', level: 'warning', title: '所属终局不是已知终局', description: '所属终局应为终局编号' },
  // ---- 连线 ----
  { id: 'edge.self_loop', level: 'error', title: '自环（起点终点相同）', description: '起点编号等于终点编号（互斥线的自环另由 edge.exclusion_self_loop 报）' },
  { id: 'edge.duplicate', level: 'warning', title: '重复连线', description: '起点和终点都相同的线出现不止一条（不含互斥线，互斥线另由 edge.exclusion_duplicate 报）' },
  { id: 'edge.by_definition', level: 'warning', title: '“按定义”用在了前提线和互斥线以外的线上', description: '依据种类“按定义”只用于前提线和互斥线（两个节点是同一件事的“成”与“不成”时，互斥就是定义上的）' },
  { id: 'edge.reversed_unmarked', level: 'warning', title: '年份颠倒却没标出', description: '终点年份早于起点年份的线，注意栏要写“年份颠倒”（原表的规矩是只标出、不拦；项目设置把 edge.reversed 提成错误后，颠倒的线本身就要改；互斥线不查）' },
  { id: 'edge.reversed_marker_stale', level: 'info', title: '标了年份颠倒但并不颠倒', description: '注意栏写了“年份颠倒”，但现在终点年份不早于起点年份（多半是后来改过年份），或者这是连向持续型节点的维持线' },
  { id: 'edge.exclusion_order', level: 'error', title: '互斥线的两端写反了', description: '互斥线没有方向，存一条，起点取编号小的一端（按编号里的数字比，N9 小于 N10）；写反了导入时不会自动交换' },
  { id: 'edge.exclusion_duplicate', level: 'error', title: '同一对节点有不止一条互斥线', description: '同一对节点只能有一条互斥线（不分两端的先后）' },
  { id: 'edge.exclusion_self_loop', level: 'error', title: '互斥线两端是同一个节点', description: '一个节点不能和自己互斥' },
  { id: 'edge.exclusion_conflict', level: 'warning', title: '既互斥又有前提或促进线', description: '同一对节点之间既有互斥线，又有前提线或促进线（不分方向），两者矛盾；抑制线不算矛盾' },
  // ---- 终局 ----
  { id: 'ending.family', level: 'error', title: '家族字母与编号不一致', description: '终局的家族字母应等于编号开头的字母' },
  { id: 'ending.no_terminal', level: 'warning', title: '终局没有终点节点', description: '每个终局至少要有一个终点节点' },
  { id: 'ending.early_terminal', level: 'info', title: '终点节点早于设定年份', description: '终点节点的粗略年份早于设定的下限（默认 2040）；这样的节点更像上游门槛，留在终局里会让终局沿线通向别的终局' },
  { id: 'ending.same_upstream', level: 'info', title: '两个终局的上游完全相同', description: '沿前提线或促进线反向走（走到别的终局的终点节点就停），两个终局的上游节点集合完全一样：通向其中一个的节点也都通向另一个' },
  // ---- 墓碑记录 ----
  { id: 'tombstone.merge_target', level: 'error', title: '并入编号不对', description: '处理为“合并”的必须写并入哪个编号，且沿合并链能找到现存的记录；删除的不写并入编号' },
  { id: 'tombstone.reused', level: 'info', title: '旧编号被重新使用', description: '墓碑记录里的旧编号现在又是一条现存记录的编号；按编号解析时以现存记录为准' },
  // ---- 图结构 ----
  { id: 'graph.prerequisite_cycle', level: 'error', title: '前提线成环', description: '只看关系为“前提”的线，不能有环' },
  { id: 'graph.isolated', level: 'warning', title: '孤立节点', description: '一条线都没有的节点（互斥线不算路：只有互斥线的节点也算孤立）' },
  { id: 'graph.dead_end', level: 'warning', title: '死路', description: '没有去路（没有任何以它为起点的线，互斥线不算）的非终点节点' },
  { id: 'graph.unreachable_terminal', level: 'warning', title: '走不到终点节点', description: '沿任何线（前提、促进、抑制都算，互斥线不算路）都走不到终点节点的节点' },
  { id: 'graph.push_cycle', level: 'info', title: '前提线和促进线成环', description: '把前提线和促进线放在一起看，不能有环：每个节点只有一个粗略年份，环里必有一条线倒着走或同一年互相推动；真实的反馈要拆成分阶段的节点（甲1 → 乙 → 甲2）；连向持续型节点的维持线不算进环（它作用在节点成立以后能否一直保持上）' },
  { id: 'graph.unreachable_push', level: 'info', title: '沿前提或促进线走不到终点节点', description: '只沿前提线和促进线走，到不了任何终点节点；只靠抑制线连上的“刹车”节点会列在这里，它们还应接到自己推动的那条路上' },
  { id: 'ladder.step_collision', level: 'error', title: '阶梯序号重复', description: '同一阶梯（同一所属门槛）里两个台阶的阶梯序号相同' },
  { id: 'ladder.year_order', level: 'warning', title: '台阶年份倒序', description: '同一阶梯里，阶梯序号大的台阶年份反而早' },
  { id: 'ladder.after_threshold', level: 'warning', title: '台阶晚于门槛', description: '台阶（有阶梯序号的节点）的年份晚于它所属的门槛节点' },
  { id: 'ladder.reversed_edge', level: 'error', title: '阶梯线颠倒', description: '阶梯线（两端是同一阶梯的台阶，或一端是台阶、另一端是它所属的门槛）的终点年份早于起点年份（互斥线不查）' },
  // ---- 只标出、不拦 ----
  { id: 'node.unstarted_no_incoming', level: 'info', title: '尚无迹象却没有来路', description: '现状为“尚无迹象”，且没有前提或促进线指向它（只有抑制线进来的也算）' },
  { id: 'node.started_late', level: 'info', title: '已起步或已达成、但年份晚于 2028', description: '现状为“已起步”或“已达成”，粗略年份晚于 2028' },
  { id: 'node.started_late_no_incoming', level: 'warning', title: '没有来路的晚年份已起步节点', description: '已起步或已达成、年份晚于 2028，且没有任何线（不分关系）指向它；这是“停下条件”留下的空档' },
  { id: 'node.started_after_strict', level: 'warning', title: '2040 年以后却判为已起步', description: '粗略年份 ≥ 2040 而现状为“已起步”（规矩要求从严）' },
  { id: 'node.achieved_after_now', level: 'info', title: '已达成却晚于现在', description: '现状为“已达成”，粗略年份却晚于“现在”（默认 2026）；多半说的是“一直维持到某年”的条件，和“到某年达成”不是一回事' },
  { id: 'edge.reversed', level: 'info', title: '年份颠倒的线', description: '终点粗略年份早于起点粗略年份（互斥线没有方向，不查）；连向持续型节点（注意栏以“持续型”开头）的促进线、抑制线作用在它能否一直保持上，是维持线，不算颠倒；项目设置可以把它提成错误，让前后顺序成为硬规矩' },
  { id: 'node.duplicate_candidate', level: 'info', title: '疑似重复的节点对', description: '名字两字片段的 Jaccard ≥ 0.6，或达成标准两字片段的 Jaccard ≥ 0.7；排除同一阶梯上的、已经有线直接相连的；只是候选，要人工判断' },
];

export const RULE_BY_ID = new Map(RULES.map((r) => [r.id, r]));
