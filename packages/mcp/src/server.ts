/**
 * 把工具清单（catalog.ts）登记到一个 MCP 服务上。本机的 stdio（main.ts）和远程接入点的 /mcp（remote/）都用它。
 * 这里不碰网络、不碰传输、不碰 Node 或 Deno 特有的东西；工具上下文由调用方拼好传进来（本机见 local.ts，远程见 remote/context.ts）。
 */
import { McpServer } from '@modelcontextprotocol/server';
import { adminInstructions, execute, instructions, toolsFor, type Mode } from './catalog.ts';
import type { ToolContext } from './tools.ts';
import { NAME, VERSION } from './version.ts';

export function buildServer(ctx: ToolContext, mode: Mode = 'local'): McpServer {
  const text = ctx.admin ? `${instructions(mode)}\n\n${adminInstructions(ctx.admin.adminPage)}` : instructions(mode);
  const server = new McpServer({ name: NAME, version: VERSION }, { instructions: text, capabilities: { tools: {} } });
  for (const tool of toolsFor(ctx)) {
    const handler = async (args: unknown) => {
      const r = await execute(ctx, tool, args);
      return r.ok ? { content: [{ type: 'text' as const, text: r.text }] } : { content: [{ type: 'text' as const, text: r.message }], isError: true };
    };
    server.registerTool(tool.name, { title: tool.title, description: tool.description, annotations: tool.annotations, ...(tool.input ? { inputSchema: tool.input } : {}) }, handler);
  }
  return server;
}
