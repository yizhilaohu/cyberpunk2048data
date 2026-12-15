/**
 * 把远程接入点打成一个文件（supabase/functions/agent/dist/agent.mjs，不进 git），给 Supabase 的 Edge Function（Deno）引用。
 * 所有依赖（MCP SDK、zod、Supabase 客户端、网页的共用模块）都编进去；按「Web Worker」的环境挑各包的版本，
 * 不留任何 node: 模块（打完由 scripts/check-agent.ts 再查一遍）。
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { licenses } from './vite.config.ts';

const here = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: here,
  logLevel: 'warn',
  plugins: [licenses()],
  build: {
    ssr: 'src/remote/entry.ts',
    outDir: join(here, '..', '..', 'supabase', 'functions', 'agent', 'dist'),
    emptyOutDir: true,
    target: 'es2022',
    minify: false,
    sourcemap: false,
    rollupOptions: {
      output: { format: 'es', entryFileNames: 'agent.mjs', codeSplitting: false },
    },
  },
  ssr: { noExternal: true, target: 'webworker', resolve: { conditions: ['worker', 'browser', 'import', 'module', 'default'] } },
});
