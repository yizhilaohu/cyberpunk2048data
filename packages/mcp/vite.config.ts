/**
 * 把 MCP 服务打成一个文件（dist/pkg/cli.mjs）：所有依赖（MCP SDK、zod、Supabase 客户端、网页的共用模块）都编进去，
 * 只留 Node 自带的模块，没有原生依赖，Node 20 及以上能跑。打进去的第三方包的许可证原文另写进 THIRD_PARTY_LICENSES.txt。
 * 打包成 tgz 由 scripts/pack.ts 接着做。
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

/** 打进去的第三方包：从模块路径里认出 node_modules 下的包，带上它的许可证原文。 */
export function licenses(): Plugin {
  return {
    name: 'third-party-licenses',
    generateBundle(_opts, bundle) {
      const pkgs = new Map<string, string>();
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') continue;
        for (const id of Object.keys(chunk.modules)) {
          const m = /^(.*node_modules\/((?:@[^/]+\/)?[^/]+))\//.exec(id.replace(/\\/g, '/'));
          if (m) pkgs.set(m[2]!, m[1]!);
        }
      }
      const parts: string[] = ['这个文件里打包了下列第三方软件，各自的许可证原文如下。', ''];
      for (const [name, dir] of [...pkgs].sort((a, b) => a[0].localeCompare(b[0]))) {
        const meta = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { version?: string; license?: string };
        const file = existsSync(dir) ? readdirSync(dir).find((f) => /^(licen[sc]e|copying)(\.|$)/i.test(f)) : undefined;
        parts.push('='.repeat(72), `${name}@${meta.version ?? ''}  (${meta.license ?? '未写明'})`, '='.repeat(72));
        parts.push(file ? readFileSync(join(dir, file), 'utf8').trim() : `（包里没有许可证文件；package.json 写的许可证是 ${meta.license ?? '未写明'}）`, '');
      }
      this.emitFile({ type: 'asset', fileName: 'THIRD_PARTY_LICENSES.txt', source: parts.join('\n') });
    },
  };
}

const here = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: here,
  logLevel: 'warn',
  plugins: [licenses()],
  build: {
    ssr: 'src/main.ts',
    outDir: 'dist/pkg',
    emptyOutDir: true,
    target: 'node20',
    minify: false,
    sourcemap: false,
    rollupOptions: {
      output: { format: 'es', entryFileNames: 'cli.mjs', banner: '#!/usr/bin/env node', codeSplitting: false },
    },
  },
  ssr: { noExternal: true, target: 'node' },
});
