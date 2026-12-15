// 远程接入点（Supabase Edge Function，Deno）：访客把网址交给自己的 AI 助手，就能读图、读写评论。
// 代码在 packages/mcp/src/remote/（和本机版、网页共用一份工具实现），打包成 ./dist/agent.mjs（不进 git）：
// 部署前先在仓库根目录跑 `pnpm agent:build`。部署流程见 .github/workflows/agent.yml。
import { createAgentHandler, readAgentEnv } from './dist/agent.mjs';

const handler = createAgentHandler(readAgentEnv((name: string) => Deno.env.get(name)));

Deno.serve(handler);
