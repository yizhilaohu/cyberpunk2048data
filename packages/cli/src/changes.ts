/**
 * pnpm cli changes <甲> <乙> --out <文件> [--hints <抽查意见文件>] [--title <标题>] [--note <说明>]
 *
 * 出一份修改清单（graph-core 的 buildChangeList），在网站管理页「审核」里「打开清单文件」审。用来审还没推送的本地分支。
 * 甲、乙的写法和 diff 一样：数据目录，或 git:<版本>（如 git:main、git:HEAD~1）；也认 xlsx。
 * 两边各用各的字段表、词表、分类表和体检设置（git:<版本> 取那个版本里的；数据目录取它旁边的 schema/，没有就用仓库现在的），
 * 改动里连这些表也改了的，清单的总览里写明。比两个 git 版本时，还列出改动里不是数据的文件。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { buildChangeList, checkForChanges, loadRuleLevels, loadSchema, loadTaxonomy, parseCheckHints, type ChangeList, type Dataset, type Level, type Schema, type TaxonomyIndex } from '@cyberpunk2048data/graph-core';
import { loadSource, userPath, type Env } from './io.ts';

/** 读两边各自的「表」：字段表、词表、分类表，外加体检设置（按规则调整的级别，2026-12-27 以前的提交里没有）。 */
const TABLES = ['schema/fields.json', 'schema/vocab.json', 'data/taxonomy/taxonomy.json', 'schema/validate.json'] as const;
const DATA_PATH = /^data\/(graph|refs)\//;

interface Side {
  label: string;
  dataset: Dataset;
  schema: Schema;
  taxonomy: TaxonomyIndex;
  ruleLevels: Record<string, Level>;
  commit?: string;
  ref?: string;
  /** 各张表的原文（没有的不在里面）。 */
  tables: Map<string, string>;
}

function git(root: string, args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'ignore'] });
}

function readSide(env: Env, arg: string): Side {
  const src = loadSource(env, arg);
  const tables = new Map<string, string>();
  let commit: string | undefined;
  let ref: string | undefined;
  if (arg.startsWith('git:')) {
    ref = arg.slice(4);
    commit = git(env.root, ['rev-parse', `${ref}^{commit}`]).trim();
    for (const t of TABLES) {
      try {
        tables.set(t, git(env.root, ['show', `${commit}:${t}`]));
      } catch {
        // 那个版本里没有这张表（例如还没有体检设置）
      }
    }
  } else {
    // 数据目录：它旁边（上一层）有 schema/ 就用那里的，否则用仓库现在的。
    const p = userPath(arg);
    const top = existsSync(p) && statSync(p).isDirectory() ? dirname(p) : env.root;
    for (const t of TABLES) {
      const local = t.startsWith('data/') ? join(p, t.slice('data/'.length)) : join(top, t);
      const file = existsSync(local) ? local : join(env.root, t);
      if (existsSync(file)) tables.set(t, readFileSync(file, 'utf8'));
    }
  }
  const fields = tables.get('schema/fields.json');
  const vocab = tables.get('schema/vocab.json');
  const schema = fields && vocab ? loadSchema(JSON.parse(fields), JSON.parse(vocab)) : env.schema;
  const tax = tables.get('data/taxonomy/taxonomy.json');
  const taxonomy = tax ? loadTaxonomy(JSON.parse(tax)) : env.taxonomy;
  const settings = tables.get('schema/validate.json');
  const ruleLevels = settings ? loadRuleLevels(JSON.parse(settings), `${src.label} 的 schema/validate.json`, { ignoreUnknown: true }) : {};
  const side: Side = { label: src.label, dataset: src.dataset, schema, taxonomy, ruleLevels, tables };
  if (commit) side.commit = commit;
  if (ref) side.ref = ref;
  return side;
}

export interface ChangesOptions {
  a: string;
  b: string;
  hints?: string | undefined;
  title?: string | undefined;
  note?: string | undefined;
  /** 测试用：固定生成时间。 */
  generatedAt?: string;
}

export function makeChanges(env: Env, o: ChangesOptions): ChangeList {
  const a = readSide(env, o.a);
  const b = readSide(env, o.b);
  const schemaChanged = TABLES.filter((t) => (a.tables.get(t) ?? '') !== (b.tables.get(t) ?? '') && (a.tables.has(t) || b.tables.has(t)));
  let files: string[] = [];
  if (a.commit && b.commit) {
    files = git(env.root, ['diff', '--name-only', '-z', a.commit, b.commit])
      .split('\0')
      .filter((p) => p && !DATA_PATH.test(p));
  }
  const hints = o.hints ? parseCheckHints(readFileSync(userPath(o.hints), 'utf8')) : [];
  // 标题里的写法：提交号直接写短号；分支、HEAD~1 这类写法后面注上提交号；数据目录只写最后两段路径（全路径在「改前、改后」里）。
  const short = (s: Side, arg: string) => {
    if (!s.commit) return userPath(arg).split(/[\\/]/).filter(Boolean).slice(-2).join('/') || s.label;
    const sha = s.commit.slice(0, 7);
    return !s.ref || (/^[0-9a-f]{4,40}$/i.test(s.ref) && s.commit.startsWith(s.ref.toLowerCase())) ? sha : `${s.ref}（${sha}）`;
  };
  const list = buildChangeList({
    before: a.dataset,
    after: b.dataset,
    schema: { before: a.schema, after: b.schema },
    source: {
      kind: 'file',
      ref: `${o.a} → ${o.b}`,
      title: o.title ?? `${short(a, o.a)} → ${short(b, o.b)}`,
      ...(o.note ? { note: o.note } : {}),
      before: { label: a.label, ...(a.commit ? { commit: a.commit } : {}) },
      after: { label: b.label, ...(b.commit ? { commit: b.commit } : {}) },
    },
    ...(o.generatedAt ? { generatedAt: o.generatedAt } : {}),
    files,
    schemaChanged,
    issues: { before: checkForChanges(a.dataset, a.schema, { taxonomy: a.taxonomy, ruleLevels: a.ruleLevels }), after: checkForChanges(b.dataset, b.schema, { taxonomy: b.taxonomy, ruleLevels: b.ruleLevels }) },
    hints,
  });
  return list;
}

/** 控制台上打印的几行摘要。 */
export function changesSummary(l: ChangeList): string[] {
  const c = l.counts;
  const e = (name: string, x: { added: number; modified: number; removed: number }) => `${name} +${x.added} 改 ${x.modified} −${x.removed}`;
  const byType = new Map<string, number>();
  for (const k of l.cards) byType.set(k.type, (byType.get(k.type) ?? 0) + 1);
  const hints = new Map<string, number>();
  for (const k of l.cards) for (const h of k.hints) hints.set(h.code, (hints.get(h.code) ?? 0) + 1);
  return [
    `改前：${l.source.before.label}`,
    `改后：${l.source.after.label}`,
    [e('节点', c.nodes), e('连线', c.edges), e('终局', c.endings), `墓碑 +${c.tombstones.added} −${c.tombstones.removed}`, e('文献', c.sources), e('引用', c.citations)].join('；'),
    `卡片 ${l.cards.length} 张（${[...byType].map(([t, n]) => `${t} ${n}`).join('，')}），盖到 ${l.changed} 条改动`,
    `带提示的卡 ${l.cards.filter((k) => k.hints.length).length} 张；提示：${[...hints].map(([t, n]) => `${t} ${n}`).join('，') || '没有'}`,
    `新带来的体检问题 ${l.issuesTotal} 个；连带走不到所属终局的节点 ${l.cutoff.length} 个；写着「未经独立复核」的节点和连线 ${l.unreviewed} 条`,
    ...l.alerts.map((a) => `${a.level === 'error' ? '【错误】' : a.level === 'warning' ? '【注意】' : '【说明】'}${a.text}`),
    ...(l.files.length ? [`改动里不是数据的文件 ${l.files.length} 个`] : []),
  ];
}

/** 命令本身：main.ts 只管把参数交过来。 */
export function cmdChanges(env: Env, positional: readonly string[], flag: (name: string) => string | undefined): number {
  const [a, b] = positional;
  const out = flag('out');
  if (!a || !b || !out) throw new Error('用法：pnpm cli changes <甲> <乙> --out <清单文件.json> [--hints <抽查意见文件>]');
  const t0 = performance.now();
  const list = makeChanges(env, { a, b, hints: flag('hints'), title: flag('title'), note: flag('note') });
  const path = userPath(out);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(list) + '\n');
  for (const line of changesSummary(list)) console.log(line);
  console.log(`清单：${path}（${(statSync(path).size / 1024 / 1024).toFixed(2)} MB，用时 ${((performance.now() - t0) / 1000).toFixed(1)} 秒）`);
  console.log('在网站的管理页「审核」里点「打开清单文件」审。');
  return list.alerts.some((x) => x.level === 'error') ? 1 : 0;
}
