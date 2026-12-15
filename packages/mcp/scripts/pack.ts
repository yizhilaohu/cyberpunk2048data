/**
 * 把打好的单文件（dist/pkg/cli.mjs）装成 npm 能直接装的 tgz：dist/qidian-mcp.tgz。
 * tgz 里的 package.json 是这里另写的：没有任何依赖（都编进 cli.mjs 了），npx 装的时候不用再连 npm 的源。
 * 文件名不带版本号，放到网站上网址不变；换了内容 npx 会取新的（它每次都问一下网址上的文件变了没有）。
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NAME, VERSION } from '../src/version.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const pkgDir = join(root, 'dist', 'pkg');
const cli = join(pkgDir, 'cli.mjs');
if (!existsSync(cli)) throw new Error('先运行 vite build（找不到 dist/pkg/cli.mjs）');
chmodSync(cli, 0o755);

writeFileSync(
  join(pkgDir, 'package.json'),
  JSON.stringify(
    {
      name: NAME,
      version: VERSION,
      description: '「奇点纪元」情景图谱的 MCP 接入工具（stdio）：让你自己的 AI 助手检索节点、读图、写评论和表态、选节点集、建议文献。只提议，不改图。',
      type: 'module',
      bin: { [NAME]: 'cli.mjs' },
      files: ['cli.mjs', 'README.md', 'THIRD_PARTY_LICENSES.txt'],
      engines: { node: '>=20' },
      license: 'CC-BY-NC-4.0',
    },
    null,
    2,
  ) + '\n',
);
writeFileSync(
  join(pkgDir, 'README.md'),
  `# ${NAME} ${VERSION}\n\n「奇点纪元」情景图谱的 MCP 接入工具（stdio）。由 AI 助手的客户端启动，接入方法见网站上的「接入你的 AI 助手」页。\n\n运行 \`${NAME} --help\` 看环境变量。打包进来的第三方软件的许可证见 THIRD_PARTY_LICENSES.txt。\n`,
);

const out = join(root, 'dist');
for (const f of readdirSync(out)) if (f.endsWith('.tgz')) rmSync(join(out, f));
const name = execFileSync('npm', ['pack', '--silent', '--pack-destination', out], { cwd: pkgDir, encoding: 'utf8', shell: process.platform === 'win32' }).trim().split('\n').pop()!;
copyFileSync(join(out, name), join(out, `${NAME}.tgz`));
rmSync(join(out, name));
process.stdout.write(`打包完成：packages/mcp/dist/${NAME}.tgz（${NAME} ${VERSION}）\n`);
