#!/usr/bin/env node
/**
 * 命令行入口：pnpm cli <命令> [参数]
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import {
  checkCanonical,
  describeAliasUse,
  diffGraphs,
  exportWorkbook,
  getStr,
  importWorkbook,
  isEmptyDiff,
  normalizeAliases,
  readDataset,
  readXlsx,
  renderConsole,
  renderDiff,
  renderMarkdown,
  summarizeDiff,
  validate,
  writeDataset,
  writeXlsx,
  type Dataset,
  type Rec,
} from '@cyberpunk2048data/graph-core';
import { loadDataDir, loadEnv, loadSource, readDataDir, userPath, writeDataDir, type Env } from './io.ts';
import { renderRoundtrip, runRoundtrip } from './roundtrip.ts';
import { makeRelease, writeRelease } from './release.ts';
import { cmdChanges } from './changes.ts';

const HELP = `用法：pnpm cli <命令> [参数]

  import <工作簿.xlsx> [--data <目录>]
      把 xlsx 导入成数据文件（写 data/graph 和 data/archive，不动 data/refs）。

  export <输出.xlsx> [--data <目录>]
      把数据文件导出成 xlsx。表和栏的先后与原表一致，派生栏重新计算。

  validate [--data <目录> | --xlsx <工作簿.xlsx>] [--out <报告.md>] [--json <报告.json>] [--no-dup] [--default-levels]
      体检。控制台打印摘要，完整报告写到 --out（默认 reports/体检报告.md）。有错误时退出码为 1。
      数据目录按 schema/validate.json 的项目设置定级别；--default-levels 改按规则的默认级别（体检外来的数据目录时用）。

  diff <甲> <乙> [--json <文件>] [--exit-code]
      比较两个图状态，按编号、按字段列出新增、删除、修改。
      甲、乙可以是数据目录、xlsx 文件，或 git:<版本>（如 git:HEAD~1）。

  changes <甲> <乙> --out <清单.json> [--hints <抽查意见文件>] [--title <标题>] [--note <说明>]
      出一份修改清单（一处改动一张卡，带指纹和提示），在网站管理页「审核」里「打开清单文件」审。
      甲、乙的写法和 diff 一样；两边各用各的字段表、词表、分类表。抽查意见文件是 JSON 数组或 JSONL，
      每条 { "record": "E123", "grade": "invalid" 或 "weak", "reason": "一句理由" }。

  roundtrip <工作簿.xlsx> [--out <报告.md>]
      往返测试：导入→导出→再导入的数据文件是否逐字节相同；导出的 xlsx 与原表逐格比较。
      报告默认写到 reports/往返报告.md。

  fmt [--data <目录>]
      把数据文件整理成规范写法（手改之后用）；词表登记的别名一并改成规范写法。

  release --version <版本号> [--out <目录>] [--ref <git 版本>] [--repository <网址>]
      组发布包（scenario-graph.json、CSV、manifest.json），默认写到 dist/release/<版本号>/。
      数据从 git 的提交里读（默认 HEAD），不读工作区；同一个提交、同一个版本号，输出逐字节相同。

数据目录默认是仓库里的 data/。报告写在 reports/ 下，不进 git。`;

interface Args {
  positional: string[];
  flags: Map<string, string | true>;
}

function parseArgs(argv: string[]): Args {
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--') continue;
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) flags.set(a.slice(2, eq), a.slice(eq + 1));
      else if (['no-dup', 'exit-code', 'help', 'default-levels'].includes(a.slice(2))) flags.set(a.slice(2), true);
      else {
        const v = argv[i + 1];
        if (v === undefined || v.startsWith('--')) throw new Error(`${a} 后面要跟一个值`);
        flags.set(a.slice(2), v);
        i++;
      }
    } else positional.push(a);
  }
  return { positional, flags };
}

function flag(args: Args, name: string): string | undefined {
  const v = args.flags.get(name);
  return typeof v === 'string' ? v : undefined;
}

function dataDir(env: Env, args: Args): string {
  const d = flag(args, 'data');
  return d === undefined ? join(env.root, 'data') : userPath(d);
}

function writeOut(path: string, text: string | Uint8Array): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function count<T>(items: readonly T[], key: (x: T) => string | undefined): string {
  const m = new Map<string, number>();
  for (const x of items) {
    const k = key(x) ?? '（空）';
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return [...m].map(([k, v]) => `${k} ${v}`).join('，');
}

export function datasetSummary(ds: Dataset): string[] {
  const terminal = new Set<string>();
  for (const d of ds.endings) for (const n of (d.nodes as string[] | undefined) ?? []) terminal.add(n);
  const groups = new Set(ds.nodes.map((n) => getStr(n, 'group')));
  return [
    `节点 ${ds.nodes.length}，连线 ${ds.edges.length}，组 ${groups.size}，终局 ${ds.endings.length}，终点节点 ${terminal.size}，墓碑记录 ${ds.tombstones.length}`,
    `节点类型：${count(ds.nodes, (n: Rec) => getStr(n, 'node_type'))}`,
    `关系：${count(ds.edges, (e: Rec) => getStr(e, 'relation'))}`,
    `存档表：${ds.archive.map((a) => a.name).join('、') || '无'}`,
  ];
}

function cmdImport(env: Env, args: Args): number {
  const file = args.positional[0];
  if (!file) throw new Error('要给出 xlsx 文件：pnpm cli import <工作簿.xlsx>');
  const t0 = performance.now();
  const wb = readXlsx(new Uint8Array(readFileSync(userPath(file))));
  const t1 = performance.now();
  const { dataset, warnings } = importWorkbook(wb, env.schema);
  const files = writeDataset(dataset, env.schema, { parts: ['graph', 'archive'] });
  const dir = dataDir(env, args);
  // 文献不来自 Excel：保留已有的，没有就建空文件。
  const existing = readDataDir(dir);
  for (const p of ['refs/sources.jsonl', 'refs/citations.jsonl']) files.set(p, existing.get(p) ?? '');
  const stats = writeDataDir(dir, files, ['graph', 'archive']);
  const t2 = performance.now();
  console.log(`导入 ${relative(env.root, userPath(file))} → ${relative(env.root, dir) || '.'}`);
  for (const l of datasetSummary(dataset)) console.log(`  ${l}`);
  console.log(`  写入 ${stats.written.length} 个文件，未变 ${stats.unchanged} 个，删除 ${stats.removed.length} 个`);
  for (const r of stats.removed) console.log(`    删除 ${r}`);
  console.log(`  用时 ${((t2 - t0) / 1000).toFixed(2)} 秒（其中读 xlsx ${((t1 - t0) / 1000).toFixed(2)} 秒）`);
  if (warnings.length > 0) {
    console.log(`导入提示 ${warnings.length} 条：`);
    for (const w of warnings) console.log(`  [${w.sheet}${w.row ? ` 第 ${w.row} 行` : ''}${w.id ? ` ${w.id}` : ''}] ${w.message}`);
  }
  return 0;
}

function cmdExport(env: Env, args: Args): number {
  const out = args.positional[0];
  if (!out) throw new Error('要给出输出文件：pnpm cli export <输出.xlsx>');
  const { dataset } = loadDataDir(dataDir(env, args), env.schema);
  const bytes = writeXlsx(exportWorkbook(dataset, env.schema));
  writeOut(userPath(out), bytes);
  console.log(`导出 → ${userPath(out)}（${(bytes.length / 1024 / 1024).toFixed(1)} MB）`);
  for (const l of datasetSummary(dataset)) console.log(`  ${l}`);
  return 0;
}

function cmdValidate(env: Env, args: Args): number {
  const xlsx = flag(args, 'xlsx');
  let dataset: Dataset;
  let label: string;
  let fileProblems: ReturnType<typeof checkCanonical> | undefined;
  if (xlsx !== undefined) {
    dataset = importWorkbook(readXlsx(new Uint8Array(readFileSync(userPath(xlsx)))), env.schema).dataset;
    label = relative(env.root, userPath(xlsx));
  } else {
    const dir = dataDir(env, args);
    const loaded = loadDataDir(dir, env.schema);
    dataset = loaded.dataset;
    fileProblems = checkCanonical(loaded.files, env.schema);
    label = `${relative(env.root, dir) || '.'}/（数据文件）`;
  }
  const t0 = performance.now();
  const report = validate(dataset, env.schema, {
    taxonomy: env.taxonomy,
    timeline: env.timeline,
    inputLabel: label,
    duplicates: !args.flags.has('no-dup'),
    fileProblems,
    // 项目设置只管仓库里的数据文件；体检外来的工作簿（或带 --default-levels 的数据目录）按默认级别（和复现原表检查总览的口径一致）。
    ruleLevels: xlsx === undefined && !args.flags.has('default-levels') ? env.ruleLevels : undefined,
  });
  const ms = performance.now() - t0;
  const outMd = userPath(flag(args, 'out') ?? join(env.root, 'reports/体检报告.md'));
  const outJson = userPath(flag(args, 'json') ?? outMd.replace(/\.md$/, '') + '.json');
  const preface = [`- 数据：${label}`, `- 生成时间：${new Date().toISOString()}`, `- 用时：${(ms / 1000).toFixed(2)} 秒`];
  writeOut(outMd, renderMarkdown(report, { preface }) + '\n');
  writeOut(outJson, JSON.stringify(report, null, 2) + '\n');
  console.log(renderConsole(report));
  console.log('');
  console.log(`完整报告：${outMd}`);
  console.log(`JSON 版：${outJson}`);
  return report.ok ? 0 : 1;
}

function cmdDiff(env: Env, args: Args): number {
  const [a, b] = args.positional;
  if (!a || !b) throw new Error('要给出两个图状态：pnpm cli diff <甲> <乙>');
  const sa = loadSource(env, a);
  const sb = loadSource(env, b);
  const d = diffGraphs(sa.dataset, sb.dataset, env.schema);
  console.log(`甲：${sa.label}`);
  console.log(`乙：${sb.label}`);
  console.log(renderDiff(d));
  const json = flag(args, 'json');
  if (json !== undefined) writeOut(userPath(json), JSON.stringify({ summary: summarizeDiff(d), diff: d }, null, 2) + '\n');
  return args.flags.has('exit-code') && !isEmptyDiff(d) ? 1 : 0;
}

function cmdRoundtrip(env: Env, args: Args): number {
  const file = args.positional[0];
  if (!file) throw new Error('要给出 xlsx 文件：pnpm cli roundtrip <工作簿.xlsx>');
  const result = runRoundtrip(env, new Uint8Array(readFileSync(userPath(file))));
  const text = renderRoundtrip(result, relative(env.root, userPath(file)));
  const out = userPath(flag(args, 'out') ?? join(env.root, 'reports/往返报告.md'));
  writeOut(out, text + '\n');
  console.log(text);
  console.log('');
  console.log(`报告：${out}`);
  return result.ok ? 0 : 1;
}

function cmdRelease(env: Env, args: Args): number {
  const version = flag(args, 'version');
  if (version === undefined) throw new Error('要给出版本号：pnpm cli release --version <版本号>');
  const t0 = performance.now();
  const { pkg, commit, commitDate } = makeRelease({ root: env.root, version, ref: flag(args, 'ref'), repository: flag(args, 'repository') });
  const out = flag(args, 'out');
  const outDir = out === undefined ? join(env.root, 'dist', 'release', version) : userPath(out);
  writeRelease(pkg, outDir);
  const c = pkg.counts;
  console.log(`发布包 ${version} → ${outDir}`);
  console.log(`  提交 ${commit}（${commitDate}）`);
  console.log(`  节点 ${c.nodes}，连线 ${c.edges}，终局 ${c.endings}，终点节点 ${c.terminal_nodes}，墓碑记录 ${c.tombstones}`);
  const x = c.taxonomy_extension;
  console.log(`  平台扩展的分类：主线 ${x.sectors}，方向 ${x.directions}，学科 ${x.disciplines}，技能 ${x.skills}，旧编号 ${x.legacy_codes}`);
  const g = pkg.graph as { license: { spdx: string; copyright: string }; attribution: { source: string; copyright: string; license: string }[] };
  console.log(`  许可证 ${g.license.spdx}，${g.license.copyright}`);
  for (const a of g.attribution) console.log(`  上游署名：${a.source}，${a.copyright}，${a.license}`);
  console.log(`  内容校验值 ${pkg.contentSha256}`);
  for (const f of pkg.files) console.log(`  ${f.path}  ${(f.bytes.length / 1024).toFixed(0)} KB  ${f.sha256}`);
  console.log(`  用时 ${((performance.now() - t0) / 1000).toFixed(2)} 秒`);
  return 0;
}

function cmdFmt(env: Env, args: Args): number {
  const dir = dataDir(env, args);
  const files = readDataDir(dir);
  const ds = readDataset(files, env.schema);
  // 词表登记的别名（旧写法）改成规范写法。
  const aliases = normalizeAliases(ds, env.schema);
  const stats = writeDataDir(dir, writeDataset(ds, env.schema), ['graph', 'refs', 'archive']);
  console.log(`整理 ${relative(env.root, dir) || '.'}：改写 ${stats.written.length} 个文件，删除 ${stats.removed.length} 个，未变 ${stats.unchanged} 个`);
  for (const p of [...stats.written, ...stats.removed]) console.log(`  ${p}`);
  for (const u of aliases) console.log(`  统一别名：${describeAliasUse(u, env.schema)}，已改为“${u.canonical}”`);
  return 0;
}

export function main(argv: string[]): number {
  const args = parseArgs(argv);
  const cmd = args.positional.shift();
  if (!cmd || cmd === 'help' || args.flags.has('help')) {
    console.log(HELP);
    return 0;
  }
  const env = loadEnv();
  switch (cmd) {
    case 'import':
      return cmdImport(env, args);
    case 'export':
      return cmdExport(env, args);
    case 'validate':
      return cmdValidate(env, args);
    case 'diff':
      return cmdDiff(env, args);
    case 'changes':
      return cmdChanges(env, args.positional, (n) => flag(args, n));
    case 'roundtrip':
      return cmdRoundtrip(env, args);
    case 'fmt':
      return cmdFmt(env, args);
    case 'release':
      return cmdRelease(env, args);
    default:
      console.error(`不认识的命令：${cmd}\n`);
      console.log(HELP);
      return 2;
  }
}

const isEntry = process.argv[1] !== undefined && /main\.ts$/.test(process.argv[1]);
if (isEntry) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    console.error(`出错：${(e as Error).message}`);
    process.exitCode = 2;
  }
}
