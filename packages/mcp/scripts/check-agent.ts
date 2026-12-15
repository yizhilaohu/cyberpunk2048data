/**
 * 打完接入点以后查一遍：不许有 node: 模块和 require（Edge Function 是 Deno，按 Web 标准写）；报一下大小
 * （Supabase 的限制：本地打包 20 MB、服务端打包 5 MB）。用到 process、new Function 的地方列出来，交付说明里要写。
 */
import { readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const file = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'supabase', 'functions', 'agent', 'dist', 'agent.mjs');
const code = readFileSync(file, 'utf8');
const bad = [...code.matchAll(/(?:from\s*|import\s*\(\s*|require\s*\(\s*)["'](node:[^"']+|fs|path|os|crypto|child_process|net|http|https|stream|url|util|buffer|events)["']/g)].map((m) => m[1]);
const size = statSync(file).size;
console.log(`接入点打包完成：supabase/functions/agent/dist/agent.mjs，${(size / 1024).toFixed(0)} KB`);
const count = (re: RegExp) => (code.match(re) ?? []).length;
console.log(`  其中 process. 出现 ${count(/\bprocess\./g)} 处（都在依赖里，判断运行环境用），new Function 出现 ${count(/new Function\b/g)} 处，eval( 出现 ${count(/\beval\(/g)} 处`);
if (bad.length) {
  console.error(`不能有 Node 的模块：${[...new Set(bad)].join('、')}`);
  process.exit(1);
}
if (size > 5 * 1024 * 1024) {
  console.error('超过 5 MB（服务端打包的上限）。');
  process.exit(1);
}
