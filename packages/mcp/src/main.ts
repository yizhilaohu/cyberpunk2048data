/**
 * 入口：在访客自己的电脑上，以 stdio 跑 MCP 服务。stdout 只走协议，日志一律走 stderr。
 * 用法见网站上的「接入你的 AI 助手」页；--help 打印简短说明，--version 打印版本。
 */
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { readConfig } from './config.ts';
import { consoleToStderr, createContext } from './local.ts';
import { log } from './log.ts';
import { buildServer } from './server.ts';
import { NAME, VERSION } from './version.ts';

const HELP = `${NAME} ${VERSION} —「奇点纪元」情景图谱的 MCP 接入工具（stdio）。
让你自己的 AI 助手检索节点、读图、写评论和表态、选节点集、建议文献；只提议，不改图。

由 AI 助手的客户端（Claude Code、Claude Desktop、Cursor 等）启动，不用手动运行。接入方法见网站上的「接入你的 AI 助手」页。

环境变量：
  QIDIAN_SITE       网站地址（默认是线上网站）
  QIDIAN_NICKNAME   写评论时用的称呼（不设就显示为「游客-XXXX」）
  QIDIAN_MCP_HOME   存游客身份的目录（默认按各系统惯例放在用户配置目录下）
`;

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  process.stdout.write(HELP);
} else if (args.includes('--version') || args.includes('-v')) {
  process.stdout.write(`${VERSION}\n`);
} else {
  consoleToStderr();
  try {
    const cfg = readConfig();
    const ctx = createContext(cfg);
    serveStdio(() => buildServer(ctx));
    log(`${VERSION} 已在 stdio 上运行；网站：${cfg.site}`);
  } catch (e) {
    log('没能启动：', (e as Error).message);
    process.exitCode = 1;
  }
}
