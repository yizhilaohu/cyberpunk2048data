# cyberpunk2048data

"奇点纪元"情景图谱的数据平台。

这张图描述 2026 到 2055 年人类社会与技术可能怎样演变。它不预测哪一种未来会发生，而是把可能发生的事写成可以判定是否达成的节点，用连线写明谁是谁的前提、谁促进谁、谁抑制谁，最后汇到 55 种终局。现在图里约有 5,700 个节点、11,600 条连线。

在线浏览：<https://yizhilaohu.github.io/cyberpunk2048data/>

## 网站能做什么

- 按自己的专业方向（产业、学科、社会议题）找出相关的节点。
- 从一个终局往回看：要走到那里，先得跨过哪些门槛。
- 按分类、按年份浏览，或在全景图上看整张图。
- 查看任意节点的达成标准、现状、来路和去路。

评论、版本历史和在线修改还在开发中。

## 接入你的 AI 助手

给你的 AI 助手一个网址，它就能检索节点、读图、读评论，并以游客身份写评论、表态、建议文献。只提议，不改图；写的东西在网站上标「经由 AI 助手」。

1. 打开网站的接入页 <https://yizhilaohu.github.io/cyberpunk2048data/#/agent>，点「生成专属网址」（钥匙只存在你的浏览器里；不要外传）。
2. 支持远程 MCP 的客户端（Claude Code、Claude 的自定义连接器、Cursor 等）把网址加成 MCP 服务；不支持 MCP 的 agent，把页面上那段说明整段发给它。
3. 不带钥匙的只读网址谁都能用；不想经过我们的接入点时，可以用本机版：`npx -y https://yizhilaohu.github.io/cyberpunk2048data/mcp/qidian-mcp.tgz`（要 Node 20 以上）。

接入点是 Supabase 的 Edge Function（`supabase/functions/agent/`，打包用 `pnpm agent:build`）；本机版打包用 `pnpm mcp:build`。

## 目录

| 路径 | 内容 |
|---|---|
| `data/graph/` | 图的数据：节点、连线、终局。一行一条记录 |
| `data/taxonomy/` | 分类体系：学科、技能、产业主线、技术方向、社会议题 |
| `schema/` | 字段表、词表和体检设置（`validate.json`：按规则调整级别） |
| `sources/` | 导入用的原始数据（团队的工作表、历史年表） |
| `packages/graph-core/` | 核心库：数据模型、校验、比较、Excel 读写 |
| `packages/cli/` | 命令行工具 |
| `packages/web/` | 网站 |
| `packages/mcp/` | AI 助手的接入：工具实现（和网站共用读图、评论的代码），远程接入点（`src/remote/`）和本机版（stdio） |
| `supabase/` | 评论的数据库迁移（按顺序在 SQL 编辑器里执行）、远程接入点的函数入口和配置 |
| `integrations/upstream/` | 给上游 cyberpunk2048 的导入脚本 |
| `scripts/` | 数据准备脚本；`scripts/fix/` 是成批修正数据的补丁（生成补丁的脚本、代理的判断和补丁本身，每次修正一个子目录） |

## 本机运行

需要 Node 24 和 pnpm 10。

```bash
pnpm install
pnpm web:dev          # 在本机打开网站
pnpm test             # 运行测试
pnpm cli validate     # 体检数据
pnpm cli export 图谱.xlsx   # 把数据导出成 Excel
```

## 关于数据

- 节点分三种：门槛（骨架）、里程碑（通向门槛的台阶）、事件（门槛前后的信号、后果和反弹）。
- 连线有四种关系：前提、促进、抑制、互斥。
- 节点上的年份是粗略估计，不是预测；现状（已达成、已起步、尚无迹象）按 2026 年底的公开信息判断。年份可以调，先后不能乱：前提、促进、抑制线都从早到晚（终点年份不早于起点），前提线和促进线不成环，这两条在体检里是错误。唯一的例外是维持线：持续型节点（注意栏以“持续型”开头）的年份是它开始成立的年份，成立后要一直保持到 2055 年底，更晚的促进线、抑制线作用在它能否一直保持上，不算颠倒。
- 一部分节点由 AI 起草。其中未经独立复核的，修改记录里写有"未经独立复核"。
- 多数连线的依据一栏还是"无依据"，表示出处尚未补录。
- 体检除了字段和写法，还只沿前提线和促进线看结构：前提促进是否成环、能否走到终局、收缩串联节点后的有效节点数、早期有没有能区分终局的节点、两个终局的上游是否重合。各规则的级别在 `schema/validate.json` 里按项目调整。

## 许可证

整个仓库（代码、图数据、分类表）采用 [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/)：可以转载和改编，须署名，不得用于商业用途。Copyright (c) 2026 cyberpunk2048 team。详见 `LICENSE`。

## 数据来源与署名

- `sources/excel/`：团队的情景图谱工作表。
- `sources/timeline/`：2018 到 2026 年的历史年表及其分类，来自 [cyberpunk2048](https://github.com/ShuKK777/cyberpunk2048)，CC BY-NC 4.0，Copyright (c) 2026 Yike Wang。具体的提交和改动说明见 `sources/timeline/SOURCE.json`。`data/refs/sources.jsonl` 里类型为“时间线事件”的文献（事件标题、主体、日期、第一条原始出处的题名和链接）抄自这份年表，许可和署名相同；其中对年表原文的更正写在 `scripts/fix/history_refs/plan.py` 的 TITLE_FIXES 里。
