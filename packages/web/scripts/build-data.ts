/**
 * 数据打包：把仓库里的 data/graph/、data/taxonomy/、schema/ 编成网站用的静态 JSON，写到 packages/web/public/data/
 * （被 git 忽略）。`pnpm dev` 和 `pnpm build` 之前自动运行。
 *
 * 数据版本：命令行参数 --commit <短编号> --date <日期>，或环境变量 DATA_COMMIT、DATA_DATE；都没有就写「本地」。
 * 输出目录可用 --out <目录> 改；--root <目录> 换一个仓库检出读数据。
 *
 * 另写网站的公开配置 data/site.json（格式见 src/lib/site.ts）：评论后端的地址和公开密钥（和网页代码里的是同一对，
 * 按 Vite 的规矩从环境变量或本目录的 .env.local 读，--mode 选哪一套）、数据版本、MCP 接入工具的版本。
 * packages/mcp/dist/qidian-mcp.tgz 在的话（先运行 pnpm mcp:build），复制到网站的 mcp/ 目录下。这些都在被 git 忽略的目录里。
 */
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { loadEnv } from 'vite';
import { shardFileName } from '../src/lib/shard.ts';
import { agentEndpoint, MCP_FILE, SITE_FORMAT, type SiteFile } from '../src/lib/site.ts';
import { buildBundle, versionFrom } from './bundle.ts';
import { findRepoRoot, readInputs } from './repo.ts';

const here = dirname(fileURLToPath(import.meta.url));

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function kb(n: number): string {
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(2)} MB` : `${(n / 1024).toFixed(1)} KB`;
}

function main(): void {
  const started = performance.now();
  // --root 可以指向别的仓库检出（例如另一个分支导出的 data/ 和 schema/），用来预览还没合并的数据。
  const root = arg('root') ? resolve(arg('root')!) : findRepoRoot(here);
  const outDir = resolve(arg('out') ?? join(here, '..', 'public', 'data'));
  const out = buildBundle({
    ...readInputs(root),
    version: versionFrom(arg('commit') ?? process.env.DATA_COMMIT, arg('date') ?? process.env.DATA_DATE),
  });

  // 散列算在内容上（不含散列本身），数据不变散列就不变。
  const hasher = createHash('sha256');
  hasher.update(JSON.stringify(out.index));
  hasher.update(JSON.stringify(out.search));
  for (const d of out.details) hasher.update(JSON.stringify(d));
  const hash = hasher.digest('hex').slice(0, 12);
  out.index.hash = hash;
  out.search.hash = hash;
  out.history.hash = hash;

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(join(outDir, 'detail'), { recursive: true });
  const sizes: { name: string; raw: number; gz: number }[] = [];
  const write = (name: string, value: unknown) => {
    const text = JSON.stringify(value);
    writeFileSync(join(outDir, name), text);
    const raw = Buffer.byteLength(text);
    sizes.push({ name, raw, gz: gzipSync(text, { level: 9 }).length });
  };
  write('index.json', out.index);
  write('search.json', out.search);
  out.details.forEach((d, i) => write(shardFileName(i), d));
  write('history.json', out.history);

  // 网站的公开配置和 MCP 接入工具的包。
  const env = loadEnv(arg('mode') ?? 'development', join(here, '..'), 'VITE_');
  const url = env.VITE_SUPABASE_URL?.trim();
  const key = env.VITE_SUPABASE_ANON_KEY?.trim();
  const mcpDir = join(dirname(outDir), 'mcp');
  const tgz = join(root, 'packages', 'mcp', 'dist', 'qidian-mcp.tgz');
  rmSync(mcpDir, { recursive: true, force: true });
  let mcp: SiteFile['mcp'] = null;
  if (existsSync(tgz)) {
    mkdirSync(mcpDir, { recursive: true });
    copyFileSync(tgz, join(dirname(outDir), MCP_FILE));
    const meta = join(root, 'packages', 'mcp', 'dist', 'pkg', 'package.json');
    mcp = { file: MCP_FILE, version: existsSync(meta) ? String((JSON.parse(readFileSync(meta, 'utf8')) as { version?: string }).version ?? '') : '' };
  }
  const v = out.index.version;
  // 远程接入点：设了 Supabase 的项目编号（发布流程里是仓库变量 SUPABASE_PROJECT_REF）才写网址；没设时接入页只显示本机版。
  const agentUrl = agentEndpoint(process.env.SUPABASE_PROJECT_REF ?? '');
  const site: SiteFile = { format: SITE_FORMAT, comments: url && key ? { url, key } : null, data: { commit: v.commit, date: v.date, label: v.label, hash }, mcp, agent: agentUrl ? { url: agentUrl } : null };
  write('site.json', site);

  const sum = (list: typeof sizes) => list.reduce((a, b) => ({ raw: a.raw + b.raw, gz: a.gz + b.gz }), { raw: 0, gz: 0 });
  const first = sizes.filter((x) => x.name === 'index.json');
  const firstWithSearch = sizes.filter((x) => x.name === 'index.json' || x.name === 'search.json');
  const detail = sizes.filter((x) => x.name.startsWith('detail/'));
  const hist = sizes.find((x) => x.name === 'history.json')!;
  const all = sum(sizes);
  const f = sum(first);
  const fs2 = sum(firstWithSearch);
  const d = sum(detail);
  const maxShard = Math.max(...detail.map((x) => x.gz));
  const ix = out.index;
  console.log(`数据打包完成（${Math.round(performance.now() - started)} 毫秒）→ ${relative(process.cwd(), outDir) || outDir}`);
  console.log(`  数据版本：${ix.version.label}，散列 ${hash}`);
  console.log(`  节点 ${ix.nodes.id.length}，连线 ${ix.edges.id.length}，终局 ${ix.endings.length}，阶梯 ${ix.ladders.length}，方向 ${ix.taxonomy.directions.length}，技能 ${ix.taxonomy.skills.length}`);
  console.log(`  首屏 index.json：${kb(f.raw)}，gzip 后 ${kb(f.gz)}`);
  console.log(`  首屏加搜索用的 search.json：${kb(fs2.raw)}，gzip 后 ${kb(fs2.gz)}`);
  console.log(`  详情 ${detail.length} 片：共 ${kb(d.raw)}，gzip 后 ${kb(d.gz)}（单片 gzip 最大 ${kb(maxShard)}）`);
  console.log(`  评论用的指纹和墓碑 history.json：${kb(hist.raw)}，gzip 后 ${kb(hist.gz)}（墓碑 ${out.history.tombstones.length} 条）`);
  console.log(`  公开配置 site.json：评论服务${site.comments ? '已配置' : '没配置'}；MCP 接入工具${mcp ? ` ${mcp.version}，放在 ${MCP_FILE}` : '没打包（要放进网站先运行 pnpm mcp:build）'}；远程接入点${site.agent ? ` ${site.agent.url}` : '没配置（没设 SUPABASE_PROJECT_REF）'}`);
  console.log(`  全部数据：${kb(all.raw)}，gzip 后 ${kb(all.gz)}`);
  if (out.warnings.length) {
    console.log(`  提示 ${out.warnings.length} 条：`);
    for (const w of out.warnings.slice(0, 20)) console.log(`    ${w}`);
  }
}

main();
