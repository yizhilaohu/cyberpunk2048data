/**
 * 数据库权限测试：在本机临时目录起一个 Postgres 实例（用完删掉），补上 Supabase 才有的最小桩
 * （auth 模式、auth.users、auth.uid()、anon 和 authenticated 角色、Supabase 默认给的表和函数权限），
 * 执行 supabase/migrations/ 下的 SQL（连续两次），再以「没登录」「游客」「管理员」的身份逐条验证权限。
 *
 * 本机找不到 Postgres（initdb、pg_ctl、psql）时整组跳过，并打印一行说明。
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { targetKey } from '../src/comments/types.ts';
import { repoRoot } from './fixtures.ts';

function findPgBin(): string | null {
  const candidates = [
    process.env.PG_BIN,
    ...(process.env.PATH ?? '').split(':'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    ...['/opt/homebrew/opt', '/usr/local/opt'].flatMap((d) => (existsSync(d) ? readdirSync(d).filter((x) => x.startsWith('postgresql')).map((x) => join(d, x, 'bin')) : [])),
    ...(existsSync('/usr/lib/postgresql') ? readdirSync('/usr/lib/postgresql').map((v) => join('/usr/lib/postgresql', v, 'bin')) : []),
  ];
  for (const dir of candidates) {
    if (dir && ['initdb', 'pg_ctl', 'psql'].every((b) => existsSync(join(dir, b)))) return dir;
  }
  return null;
}

const BIN = findPgBin();
if (!BIN) console.warn('本机找不到 Postgres（initdb、pg_ctl、psql），跳过数据库权限测试。');

const MIGRATIONS = join(repoRoot, 'supabase', 'migrations');

/** Supabase 才有的最小桩：角色（整个实例一份）和每个库里的 auth 模式。auth.uid() 的写法照 Supabase 的。 */
const STUB_ROLES = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
`;
const STUB = `
create schema auth;
create table auth.users (id uuid primary key, email text, is_anonymous boolean not null default false);
create function auth.uid() returns uuid language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''), (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid
$$;
grant usage on schema auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;
-- Supabase 默认把 public 模式里新建的表和函数的全部权限给 anon、authenticated：迁移脚本必须自己收回。
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
`;

const GUEST = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const ADMIN = '33333333-3333-4333-8333-333333333333';
const SPAMMER = '44444444-4444-4444-8444-444444444444';
/** 用邮箱注册的普通用户（项目开着邮箱注册：关掉注册会连匿名登录一起关）。 */
const EMAIL_USER = '55555555-5555-4555-8555-555555555555';
/** 逐段看用的两个游客（另开身份，免得和前面的测试共用限频）。 */
const SEG_A = '66666666-6666-4666-8666-666666666666';
const SEG_B = '77777777-7777-4777-8777-777777777777';
/** 第二份迁移之前就在线上写过评论和表态的游客。 */
const LEGACY = '88888888-8888-4888-8888-888888888888';
/** 第三份迁移：经 MCP 接入工具写的游客（来源、文献建议各用各的，免得共用限频）。 */
const AGENT_A = '99999999-9999-4999-8999-999999999999';
const AGENT_B = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const REF_A = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const REF_B = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
/** 第四份迁移：经远程接入点（专属网址）拿到身份的游客。 */
const REMOTE_A = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const REMOTE_B = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
/** 第六份迁移：评论闭环里写评论的游客和别的游客。 */
const LOOP_A = 'f0f0f0f0-f0f0-4f0f-8f0f-f0f0f0f0f0f0';
const LOOP_B = 'f1f1f1f1-f1f1-4f1f-8f1f-f1f1f1f1f1f1';
/** 第八份迁移：次数限制的开关关着、开着时各用一个游客。 */
const FREE_A = 'f2f2f2f2-f2f2-4f2f-8f2f-f2f2f2f2f2f2';
const FREE_B = 'f3f3f3f3-f3f3-4f3f-8f3f-f3f3f3f3f3f3';

let dir = '';
let port = 0;

interface Result {
  ok: boolean;
  out: string;
  err: string;
}

function psql(sql: string, db = 'postgres'): Result {
  const r = spawnSync(join(BIN!, 'psql'), ['-h', dir, '-p', String(port), '-U', 'postgres', '-d', db, '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'], { input: sql, encoding: 'utf8' });
  return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
}

/** 以某个身份执行：uid 为 null 是没登录（anon），否则是登录的人（authenticated）。 */
function as(uid: string | null, sql: string): Result {
  const role = uid ? 'authenticated' : 'anon';
  return psql(`begin;\nset local role ${role};\nselect set_config('request.jwt.claim.sub', '${uid ?? ''}', true) \\g /dev/null\n${sql}\ncommit;`);
}

/** 以服务端密钥的身份执行（远程接入点管「钥匙 ↔ 身份」这本账时用的就是它）。 */
function asService(sql: string): Result {
  return psql(`begin;\nset local role service_role;\n${sql}\ncommit;`);
}

/** 以邮箱注册用户的身份执行：照 Supabase 密码登录后的令牌内容设 request.jwt.claims（不是匿名、有邮箱）。 */
function asEmailUser(sql: string): Result {
  const claims = JSON.stringify({ sub: EMAIL_USER, role: 'authenticated', aud: 'authenticated', email: 'someone@example.org', is_anonymous: false, aal: 'aal1', amr: [{ method: 'password', timestamp: 1765620000 }] });
  return psql(`begin;\nset local role authenticated;\nselect set_config('request.jwt.claims', '${claims}', true) \\g /dev/null\n${sql}\ncommit;`);
}

/** 迁移文件，按文件名排：第一份是线上已经执行过的，后面的是追加的。 */
const FILES = existsSync(MIGRATIONS) ? readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort() : [];
// 「不存在，跳过」这类 NOTICE 不算报错；真正的报错照样会出来。
const runFile = (f: string, db = 'postgres') => psql('set client_min_messages = warning;\n' + readFileSync(join(MIGRATIONS, f), 'utf8'), db);

function runMigrations(db = 'postgres', files = FILES): Result {
  for (const f of files) {
    const r = runFile(f, db);
    if (!r.ok) return r;
  }
  return { ok: true, out: '', err: '' };
}

const insertComment = (body = '这条线的年份偏早', extra = '') =>
  `insert into public.comments (target_kind, target_ids, type, body, nickname, author_directions, data_version${extra ? ', ' + extra.split('=')[0] : ''}) values ('node', '{N001}', '年份偏早', '${body}', '小王', '{D1}', 'abc1234'${extra ? ', ' + extra.split('=')[1] : ''}) returning id;`;

describe.skipIf(!BIN)('数据库权限（本机临时 Postgres；找不到 Postgres 时跳过）', () => {
  beforeAll(() => {
    dir = mkdtempSync('/tmp/qdpg-');
    port = 20000 + Math.floor(Math.random() * 20000);
    execFileSync(join(BIN!, 'initdb'), ['-D', join(dir, 'data'), '-U', 'postgres', '--auth=trust', '--no-locale', '-E', 'UTF8'], { stdio: 'ignore' });
    execFileSync(join(BIN!, 'pg_ctl'), ['-D', join(dir, 'data'), '-o', `-k ${dir} -p ${port} -c listen_addresses=''`, '-l', join(dir, 'log'), '-w', 'start'], { stdio: 'ignore' });
    const stub = psql(STUB_ROLES + STUB);
    if (!stub.ok) throw new Error(stub.err);
    psql(`insert into auth.users (id, is_anonymous) values ('${GUEST}', true), ('${OTHER}', true), ('${SPAMMER}', true), ('${SEG_A}', true), ('${SEG_B}', true), ('${LEGACY}', true), ('${AGENT_A}', true), ('${AGENT_B}', true), ('${REF_A}', true), ('${REF_B}', true), ('${REMOTE_A}', true), ('${REMOTE_B}', true), ('${LOOP_A}', true), ('${LOOP_B}', true), ('${FREE_A}', true), ('${FREE_B}', true); insert into auth.users (id, email) values ('${ADMIN}', 'admin@example.org'), ('${EMAIL_USER}', 'someone@example.org');`);
  });

  afterAll(() => {
    if (!dir) return;
    try {
      execFileSync(join(BIN!, 'pg_ctl'), ['-D', join(dir, 'data'), '-m', 'immediate', '-w', 'stop'], { stdio: 'ignore' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('有八份迁移：前七份是线上已经执行过的，第八份是追加的', () => {
    expect(FILES).toEqual(['20261213000000_comments.sql', '20261214000000_segments_admin_badge_versions.sql', '20261215000000_agent_source_references.sql', '20261216000000_agent_remote_identities.sql', '20261217000000_admin_keys_graph_drafts.sql', '20261218000000_comment_loop.sql', '20261226000000_review_marks_hints.sql', '20261227000000_rate_limit_switch.sql']);
  });

  it('线上的情况：只跑过第一份、库里已经有评论和表态时，再跑第二份能跑通，老数据一点不变；第二份重复执行也不报错', () => {
    const first = runFile(FILES[0]!);
    expect(first.err).toBe('');
    // 管理员只能由数据库的主人加（项目负责人在 SQL 编辑器里加）。
    expect(psql(`insert into public.admins (user_id, note) values ('${ADMIN}', '测试管理员');`).ok).toBe(true);
    // 第一份上线以后写进来的数据：游客的评论（那时称呼还能写「管理员」）、管理员的回复、表态（老的三参数）。
    const c = as(LEGACY, `insert into public.comments (target_kind, target_ids, type, body, nickname) values ('node', '{N900}', '质疑', '上线第一天的评论', '管理员') returning id;`);
    expect(c.err).toBe('');
    const legacyId = c.out.split('\n')[0]!;
    expect(as(ADMIN, `insert into public.comments (parent_id, body, nickname) values ('${legacyId}', '管理员的回复', '管理员');`).err).toBe('');
    expect(as(LEGACY, `select public.react('node', '{N900}', '合理');`).err).toBe('');
    const snap = () =>
      psql(`select id, author_id, target_key, body, nickname, status, hidden, deleted, created_at, updated_at from public.comments where target_key = 'node:N900' order by created_at;
            select user_id, target_key, value, created_at, updated_at from public.reactions where target_key = 'node:N900';`).out;
    const before = snap();
    const second = runFile(FILES[1]!);
    expect(second.err).toBe('');
    expect(second.ok).toBe(true);
    expect(runFile(FILES[1]!).err).toBe(''); // 重复执行
    expect(snap()).toBe(before); // 老数据一点不变
    // 新栏给老数据填了默认值
    expect(psql(`select bool_or(by_admin)::text || '|' || max(cardinality(members)) || '|' || max(target_fp) || '|' from public.comments where target_key = 'node:N900';`).out).toBe('false|0||');
    expect(psql(`select data_version || '|' || target_fp || '|' || cardinality(members) from public.reactions where target_key = 'node:N900';`).out).toBe('||0');
    // 第一份里没起名字的约束换掉了；只留一个 react（没留下旧的三参数版本），老的三参数调用照样能用
    expect(psql(`select count(*) from pg_constraint where conname in ('comments_target_kind_check', 'reactions_target_kind_check');`).out).toBe('0');
    expect(psql(`select count(*) from pg_proc where proname = 'react';`).out).toBe('1');
    expect(as(LEGACY, `select public.react('node', '{N900}', '存疑');`).err).toBe('');
    expect(psql(`select value from public.reactions where target_key = 'node:N900';`).out).toBe('存疑');
    expect(as(LEGACY, `select public.react('node', '{N900}', null);`).err).toBe('');
    // 交付说明里给的补标管理员评论的那一句
    expect(psql(`update public.comments set by_admin = true where author_id in (select user_id from public.admins) and not by_admin;`).err).toBe('');
    expect(psql(`select string_agg(by_admin::text, ',' order by created_at) from public.comments where target_key = 'node:N900';`).out).toBe('false,true');
  });

  it('线上的情况：跑过前两份、库里已经有评论和表态时，再跑第三份能跑通，老数据一点不变；第三份重复执行也不报错；老的三参数、六参数表态照样能用', () => {
    // 第二份上线以后写进来的数据：带指纹的评论、带数据版本的票。
    expect(as(LEGACY, `insert into public.comments (target_kind, target_ids, type, body, nickname, target_fp) values ('node', '{N901}', '质疑', '第二份之后的评论', '老游客', 'abc123');`).err).toBe('');
    expect(as(LEGACY, `select public.react('node', '{N901}', '合理', '{}', 'v1', 'abc123');`).err).toBe('');
    const snap = () =>
      psql(`select id, author_id, target_key, body, nickname, status, hidden, deleted, by_admin, target_fp, created_at, updated_at from public.comments where target_key in ('node:N900', 'node:N901') order by created_at;
            select user_id, target_key, value, data_version, target_fp, created_at, updated_at from public.reactions where target_key in ('node:N900', 'node:N901') order by target_key;`).out;
    const before = snap();
    const third = runFile(FILES[2]!);
    expect(third.err).toBe('');
    expect(third.ok).toBe(true);
    expect(runFile(FILES[2]!).err).toBe(''); // 重复执行
    expect(snap()).toBe(before); // 老数据一点不变
    // 新栏给老数据填了默认值：来源是空串，没有文献建议
    expect(psql(`select coalesce(string_agg(distinct source, ','), '?') || '|' || count(reference) from public.comments;`).out).toBe('|0');
    expect(psql(`select coalesce(string_agg(distinct source, ','), '?') from public.reactions;`).out).toBe('');
    // 只留一个 react；老的三参数、六参数（按位置、按参数名）调用照样能用，来源记成空串
    expect(psql(`select count(*) from pg_proc where proname = 'react';`).out).toBe('1');
    expect(as(LEGACY, `select public.react('node', '{N901}', '存疑');`).err).toBe('');
    expect(as(LEGACY, `select public.react('node', '{N901}', '合理', '{}', 'v2', 'abc123');`).err).toBe('');
    expect(psql(`select value || '|' || data_version || '|' || source from public.reactions where target_key = 'node:N901';`).out).toBe('合理|v2|');
    expect(as(LEGACY, `select public.react(p_kind => 'node', p_ids => '{N901}', p_value => '合理', p_version => 'v3');`).err).toBe('');
    // 表态明细多一栏来源
    expect(as(ADMIN, `select data_version || '|' || source from public.reaction_details() where target_key = 'node:N901';`).out).toBe('v3|');
  });

  it('跑过前三份、库里已经有评论和表态时，再跑第四份能跑通，老数据一点不变；第四份重复执行也不报错，盐和已有的身份都不变', () => {
    const snap = () =>
      psql(`select id, author_id, target_key, body, nickname, status, hidden, deleted, by_admin, source, target_fp, created_at, updated_at from public.comments order by created_at, id;
            select user_id, target_key, value, data_version, source, created_at, updated_at from public.reactions order by target_key, user_id;
            select count(*) from pg_proc where proname in ('react', 'reaction_details', 'comment_stats', 'segment_reasons');`).out;
    const before = snap();
    const fourth = runFile(FILES[3]!);
    expect(fourth.err).toBe('');
    expect(fourth.ok).toBe(true);
    const salt = psql(`select ip_salt from app_private.agent_config;`).out;
    expect(salt).toMatch(/^[0-9a-f]{64}$/);
    expect(asService(`select created from public.agent_identity_put('${'a'.repeat(64)}', '${REMOTE_B}', 'box-1');`).out).toBe('t');
    expect(runFile(FILES[3]!).err).toBe(''); // 重复执行
    expect(snap()).toBe(before); // 老数据一点不变
    expect(psql(`select ip_salt from app_private.agent_config;`).out).toBe(salt);
    expect(psql(`select per_ip_hour || '|' || per_ip_day || '|' || global_day || '|' || keep from app_private.agent_config;`).out).toBe('5|20|300|2 days');
    expect(psql(`select user_id || '|' || session_box from app_private.agent_identities;`).out).toBe(`${REMOTE_B}|box-1`);
    psql(`delete from app_private.agent_identities;`);
  });

  it('空库：一、二、三、四依次跑能跑通，第三、第四份再跑一遍也不报错', () => {
    expect(psql(`create database fresh;`).err).toBe('');
    expect(psql(STUB, 'fresh').err).toBe('');
    const once = runMigrations('fresh');
    expect(once.err).toBe('');
    // 跑过第三份以后不能再跑前两份（文件开头写明了）：第二份里的表态明细函数是旧的返回栏，会被数据库拒绝。只重复第三份。
    const again = runFile(FILES[2]!, 'fresh');
    expect(again.err).toBe('');
    expect(runFile(FILES[3]!, 'fresh').err).toBe('');
    expect(psql(`select count(*) from pg_tables where schemaname = 'app_private' and tablename in ('agent_config', 'agent_identities', 'agent_signups');`, 'fresh').out).toBe('3');
    expect(psql(`select count(*) from pg_proc where proname in ('agent_identity_get', 'agent_identity_put', 'agent_signup_claim', 'agent_stats');`, 'fresh').out).toBe('4');
    const cols = psql(`select string_agg(column_name, ',' order by column_name) from information_schema.columns where table_schema = 'public' and table_name = 'comments' and column_name in ('by_admin', 'flagged_ids', 'members', 'tags', 'target_fp', 'source', 'reference');`, 'fresh');
    expect(cols.out).toBe('by_admin,flagged_ids,members,reference,source,tags,target_fp');
    expect(psql(`select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'reactions' and column_name = 'source';`, 'fresh').out).toBe('1');
    expect(psql(`select count(*) from pg_proc where proname in ('react', 'segment_reasons', 'reaction_details', 'comment_stats');`, 'fresh').out).toBe('4');
  });

  let guestComment = '';
  let hiddenComment = '';

  it('游客能以自己的身份写评论；作者、状态、隐藏都从默认值开始', () => {
    const r = as(GUEST, insertComment());
    expect(r.err).toBe('');
    guestComment = r.out.split('\n')[0]!;
    const row = psql(`select author_id, status, hidden, target_key from public.comments where id = '${guestComment}';`).out;
    expect(row).toBe(`${GUEST}|待处理|f|node:N001`);
  });

  it('没登录不能写评论，也不能表态', () => {
    const w = as(null, insertComment());
    expect(w.ok).toBe(false);
    expect(w.err).toMatch(/permission denied/);
    const r = as(null, `select public.react('node', '{N001}', '合理');`);
    expect(r.ok).toBe(false);
    expect(r.err).toMatch(/permission denied/);
  });

  it('游客不能冒用别人的身份写评论', () => {
    const r = as(GUEST, insertComment('冒名', `author_id='${OTHER}'`));
    expect(r.ok).toBe(false);
    expect(r.err).toMatch(/permission denied/);
    // 写不进状态和隐藏这两栏。
    const s = as(GUEST, insertComment('想直接写成已采纳', `status='已采纳'`));
    expect(s.ok).toBe(false);
    expect(s.err).toMatch(/permission denied/);
  });

  it('游客能改、能删自己的评论（软删除，内容清空）', () => {
    const r = as(GUEST, `update public.comments set body = '改过的内容' where id = '${guestComment}' returning body, edited_at is not null;`);
    expect(r.err).toBe('');
    expect(r.out).toBe('改过的内容|t');
    const own = as(GUEST, insertComment('要删的'));
    const id = own.out.split('\n')[0]!;
    const d = as(GUEST, `update public.comments set deleted = true where id = '${id}' returning body, deleted;`);
    expect(d.out).toBe('|t');
    // 删了以后不能再改回来。
    const back = as(GUEST, `update public.comments set body = '复活' where id = '${id}';`);
    expect(back.ok).toBe(false);
    // 没有人能真删。
    const del = as(GUEST, `delete from public.comments where id = '${id}';`);
    expect(del.ok).toBe(false);
  });

  it('游客改不了别人的评论', () => {
    const r = as(OTHER, `update public.comments set body = '改别人的' where id = '${guestComment}' returning id;`);
    // 行级权限下别人的评论对他来说「没有可改的行」：不报错，但一行也没改。
    expect(r.out).toBe('');
    expect(psql(`select body from public.comments where id = '${guestComment}';`).out).toBe('改过的内容');
    const d = as(OTHER, `update public.comments set deleted = true where id = '${guestComment}' returning id;`);
    expect(d.out).toBe('');
  });

  it('游客改不了自己评论的状态和隐藏栏，也改不了对象、类型、称呼', () => {
    const s = as(GUEST, `update public.comments set status = '已采纳' where id = '${guestComment}';`);
    expect(s.ok).toBe(false);
    expect(s.err).toContain('只有管理员能改状态和隐藏');
    const h = as(GUEST, `update public.comments set hidden = true where id = '${guestComment}';`);
    expect(h.ok).toBe(false);
    const t = as(GUEST, `update public.comments set type = '质疑' where id = '${guestComment}';`);
    expect(t.ok).toBe(false);
    expect(t.err).toMatch(/permission denied/);
    const n = as(GUEST, `update public.comments set nickname = '换个名字' where id = '${guestComment}';`);
    expect(n.ok).toBe(false);
  });

  it('管理员能改状态、能隐藏；但改不了别人的内容', () => {
    const s = as(ADMIN, `update public.comments set status = '已采纳' where id = '${guestComment}' returning status;`);
    expect(s.err).toBe('');
    expect(s.out).toBe('已采纳');
    const other = as(OTHER, insertComment('要被隐藏的'));
    hiddenComment = other.out.split('\n')[0]!;
    const h = as(ADMIN, `update public.comments set hidden = true where id = '${hiddenComment}' returning hidden;`);
    expect(h.out).toBe('t');
    const b = as(ADMIN, `update public.comments set body = '管理员改内容' where id = '${guestComment}';`);
    expect(b.ok).toBe(false);
    expect(b.err).toContain('只能改自己的评论');
  });

  it('没登录能读没隐藏的评论，读不到隐藏的；作者本人和管理员看得到隐藏的', () => {
    const anon = as(null, `select id from public.comments where id in ('${guestComment}', '${hiddenComment}');`);
    expect(anon.err).toBe('');
    expect(anon.out.split('\n')).toEqual([guestComment]);
    const guest = as(GUEST, `select count(*) from public.comments where id = '${hiddenComment}';`);
    expect(guest.out).toBe('0');
    const author = as(OTHER, `select count(*) from public.comments where id = '${hiddenComment}';`);
    expect(author.out).toBe('1');
    const admin = as(ADMIN, `select count(*) from public.comments where id = '${hiddenComment}';`);
    expect(admin.out).toBe('1');
  });

  it('非管理员往管理员表里插自己会被拒绝；也看不到别人是不是管理员', () => {
    const r = as(GUEST, `insert into public.admins (user_id) values ('${GUEST}');`);
    expect(r.ok).toBe(false);
    expect(r.err).toMatch(/permission denied/);
    expect(as(GUEST, `select count(*) from public.admins;`).out).toBe('0');
    expect(as(ADMIN, `select count(*) from public.admins;`).out).toBe('1');
  });

  it('邮箱注册的普通用户不是管理员：是不是管理员只看管理员表；改不了状态和隐藏，也改不了全站开关、看不到别人被隐藏的评论', () => {
    expect(asEmailUser(`select auth.uid();`).out).toBe(EMAIL_USER);
    expect(asEmailUser(`select app_private.is_admin();`).out).toBe('f');
    // 和游客一样能写自己的评论
    const mine = asEmailUser(insertComment('邮箱用户的评论'));
    expect(mine.err).toBe('');
    const mineId = mine.out.split('\n')[0]!;
    // 自己的评论：改状态、隐藏都被触发器拒绝
    const s1 = asEmailUser(`update public.comments set status = '已采纳' where id = '${mineId}';`);
    expect(s1.ok).toBe(false);
    expect(s1.err).toContain('只有管理员能改状态和隐藏');
    const h1 = asEmailUser(`update public.comments set hidden = true where id = '${mineId}';`);
    expect(h1.ok).toBe(false);
    expect(h1.err).toContain('只有管理员能改状态和隐藏');
    // 别人的评论：行级权限下一行也改不到
    const before = psql(`select status || '|' || hidden from public.comments where id = '${guestComment}';`).out;
    expect(asEmailUser(`update public.comments set status = '不采纳' where id = '${guestComment}' returning id;`).out).toBe('');
    expect(asEmailUser(`update public.comments set hidden = true where id = '${guestComment}' returning id;`).out).toBe('');
    expect(psql(`select status || '|' || hidden from public.comments where id = '${guestComment}';`).out).toBe(before);
    // 全站开关改不了，管理员表看不到也写不进，别人被隐藏的评论看不到
    expect(asEmailUser(`update public.site_settings set comments_paused = true returning id;`).out).toBe('');
    expect(psql(`select comments_paused from public.site_settings;`).out).toBe('f');
    expect(asEmailUser(`select count(*) from public.admins;`).out).toBe('0');
    expect(asEmailUser(`insert into public.admins (user_id) values ('${EMAIL_USER}');`).err).toMatch(/permission denied/);
    expect(asEmailUser(`select count(*) from public.comments where id = '${hiddenComment}';`).out).toBe('0');
    // 自己的评论能删（软删除），和游客一样
    expect(asEmailUser(`update public.comments set deleted = true where id = '${mineId}' returning deleted, body;`).out).toBe('t|');
  });

  it('回复只有一层，跟随原评论的对象', () => {
    const r = as(OTHER, `insert into public.comments (parent_id, body) values ('${guestComment}', '同意') returning id, target_key, type is null;`);
    expect(r.err).toBe('');
    const [replyId, key, noType] = r.out.split('|');
    expect(key).toBe('node:N001');
    expect(noType).toBe('t');
    const deeper = as(GUEST, `insert into public.comments (parent_id, body) values ('${replyId}', '回复的回复');`);
    expect(deeper.ok).toBe(false);
    expect(deeper.err).toContain('回复不能再被回复');
  });

  it('表态：一人一个对象一票，可改可撤；直接写表态表被拒绝；汇总只给数字', () => {
    expect(as(GUEST, `select public.react('node', '{N001}', '合理');`).err).toBe('');
    expect(as(OTHER, `select public.react('node', '{N001}', '存疑');`).err).toBe('');
    expect(as(GUEST, `select public.react('node', '{N001}', '存疑');`).err).toBe('');
    const stats = as(null, `select comments, agree, doubt from public.comment_stats() where target_key = 'node:N001';`);
    // 评论：游客那条 + 回复（隐藏的和已删除的不算）；表态：两人都是存疑。
    expect(stats.out).toBe('2|0|2');
    expect(as(GUEST, `select public.react('node', '{N001}', null);`).err).toBe('');
    expect(as(null, `select agree, doubt from public.comment_stats() where target_key = 'node:N001';`).out).toBe('0|1');
    const direct = as(GUEST, `insert into public.reactions (user_id, target_key, target_kind, value) values ('${GUEST}', 'node:N002', 'node', '合理');`);
    expect(direct.ok).toBe(false);
    expect(direct.err).toMatch(/permission denied/);
    // 只看得到自己的票。
    expect(as(GUEST, `select count(*) from public.reactions;`).out).toBe('0');
    expect(as(OTHER, `select count(*) from public.reactions;`).out).toBe('1');
    // 一组节点：编号去重、排好序后是同一个对象。
    expect(as(GUEST, `select public.react('group', '{N3,N1,N3}', '合理');`).err).toBe('');
    expect(as(null, `select agree from public.comment_stats() where target_key = 'group:N1,N3';`).out).toBe('1');
  });

  it('一组节点的评论：编号去重排序；少于 2 个被拒绝', () => {
    const ok = as(GUEST, `insert into public.comments (target_kind, target_ids, type, body) values ('group', '{N9,N2,N9}', '疑似重复', '这两个像是一回事') returning target_key;`);
    expect(ok.err).toBe('');
    expect(ok.out).toBe('group:N2,N9');
    const one = as(GUEST, `insert into public.comments (target_kind, target_ids, type, body) values ('group', '{N9,N9}', '疑似重复', '只有一个');`);
    expect(one.ok).toBe(false);
  });

  it('对象的规范写法和前端的 targetKey 完全一致（大小写、数字位数混排也一样）', () => {
    const cases: [string, string[]][] = [
      ['group', ['N10', 'N2', 'a1', 'N2', 'B7', 'N100']],
      ['group', ['Z01', 'N1']],
      ['node', ['N10']],
      ['edge', ['E3']],
    ];
    for (const [kind, ids] of cases) {
      const r = psql(`select app_private.target_key_of('${kind}', '{${ids.join(',')}}');`);
      expect(r.err).toBe('');
      expect(r.out).toBe(targetKey({ kind: kind as 'group', ids }));
    }
  });

  it('一段：能写带成员快照、原因、点出的节点的评论；选了原因可以不写内容；格式不对的都被拒绝', () => {
    const seg = (cols: string, vals: string, who = SEG_A) => as(who, `insert into public.comments (target_kind, target_ids, type, data_version, ${cols}) values ('segment', ${vals}) returning id, target_key, cardinality(tags), flagged_ids;`);
    const ok = seg('body, members, tags, flagged_ids', `'{T:N013}', '质疑', 'v1', '', '{N3100,N3101,N3102,N013}', '{先后顺序不对,缺了关键一步,先后顺序不对}', '{N3101}'`);
    expect(ok.err).toBe('');
    const [id, key, nTags, flagged] = ok.out.split('|');
    expect([key, nTags, flagged]).toEqual(['segment:T:N013', '2', '{N3101}']); // 原因去重
    expect(psql(`select members from public.comments where id = '${id}';`).out).toBe('{N3100,N3101,N3102,N013}'); // 成员快照照原样留着
    // 时间线段的编号
    expect(seg('body, members', `'{L:D08:mid}', '质疑', 'v1', '中期这段缺一步', '{N1,N2}'`).err).toBe('');
    // 什么原因都没选、也没点节点，内容不能空
    expect(seg('body, members', `'{T:N013}', '质疑', 'v1', '', '{N013}'`).ok).toBe(false);
    // 原因只能从六个里选
    expect(seg('body, members, tags', `'{T:N013}', '质疑', 'v1', '', '{N013}', '{随便写的原因}'`).ok).toBe(false);
    // 点出的节点必须是成员
    expect(seg('body, members, flagged_ids', `'{T:N013}', '质疑', 'v1', '', '{N013}', '{N999}'`).ok).toBe(false);
    // 不带成员快照
    expect(seg('body', `'{T:N013}', '质疑', 'v1', '没带成员'`).ok).toBe(false);
    // 编号格式不对
    expect(seg('body, members', `'{X:N013}', '质疑', 'v1', '编号不对', '{N013}'`).ok).toBe(false);
    expect(seg('body, members', `'{L:D08:soon}', '质疑', 'v1', '阶段不对', '{N013}'`).ok).toBe(false);
    // 节点评论不能带快照和原因
    const node = as(SEG_A, `insert into public.comments (target_kind, target_ids, type, body, tags) values ('node', '{N013}', '质疑', '节点评论', '{因果牵强}');`);
    expect(node.ok).toBe(false);
    // 回复一段的评论：跟随对象，不带快照和原因（就算送了也清空）
    const reply = as(SEG_B, `insert into public.comments (parent_id, body, members, tags) values ('${id}', '同意顺序不对', '{N013}', '{因果牵强}') returning target_key, cardinality(members), cardinality(tags);`);
    expect(reply.err).toBe('');
    expect(reply.out).toBe('segment:T:N013|0|0');
    // 被选的原因：同一个人选两次只算一次，两个人各算一次；隐藏的不算
    expect(seg('body, members, tags', `'{T:N013}', '质疑', 'v1', '', '{N013}', '{先后顺序不对}'`).err).toBe('');
    expect(seg('body, members, tags', `'{T:N013}', '质疑', 'v1', '', '{N013}', '{先后顺序不对,因果牵强}'`, SEG_B).err).toBe('');
    const reasons = as(null, `select tag || ':' || n from public.segment_reasons() where target_key = 'segment:T:N013' order by tag;`);
    expect(reasons.err).toBe('');
    expect(reasons.out.split('\n').sort()).toEqual(['先后顺序不对:2', '因果牵强:1', '缺了关键一步:1'].sort());
    expect(as(ADMIN, `update public.comments set hidden = true where id = '${id}' returning id;`).err).toBe('');
    expect(as(null, `select n from public.segment_reasons() where target_key = 'segment:T:N013' and tag = '缺了关键一步';`).out).toBe('');
    // 评论数照常算（不含隐藏的）
    expect(as(null, `select comments from public.comment_stats() where target_key = 'segment:T:N013';`).out).toBe('3');
  });

  it('一段：表态要带成员快照和数据版本，改投时快照跟着换；不带成员被拒；汇总照常', () => {
    const r1 = as(SEG_A, `select public.react('segment', '{T:N013}', '合理', '{N3100,N013}', 'v1');`);
    expect(r1.err).toBe('');
    expect(psql(`select value || '|' || members::text || '|' || data_version from public.reactions where user_id = '${SEG_A}' and target_key = 'segment:T:N013';`).out).toBe('合理|{N3100,N013}|v1');
    const r2 = as(SEG_A, `select public.react('segment', '{T:N013}', '存疑', '{N3100,N3101,N013}', 'v2');`);
    expect(r2.err).toBe('');
    expect(psql(`select value || '|' || members::text || '|' || data_version from public.reactions where user_id = '${SEG_A}' and target_key = 'segment:T:N013';`).out).toBe('存疑|{N3100,N3101,N013}|v2');
    expect(as(SEG_B, `select public.react('segment', '{T:N013}', '存疑');`).ok).toBe(false); // 没带成员
    expect(as(SEG_B, `select public.react('segment', '{T:N013,T:N014}', '存疑', '{N013}', 'v1');`).ok).toBe(false); // 一段只有一个编号
    expect(as(SEG_B, `select public.react('segment', '{T:N013}', '合理', '{N013}', 'v1');`).err).toBe('');
    expect(as(null, `select agree || '|' || doubt from public.comment_stats() where target_key = 'segment:T:N013';`).out).toBe('1|1');
    // 节点的表态不记快照
    expect(as(SEG_B, `select public.react('node', '{N013}', '合理', '{N013}', 'v1');`).err).toBe('');
    expect(psql(`select cardinality(members) || '|' || data_version from public.reactions where user_id = '${SEG_B}' and target_key = 'node:N013';`).out).toBe('0|v1');
    // 撤回
    expect(as(SEG_A, `select public.react('segment', '{T:N013}', null);`).err).toBe('');
    expect(as(null, `select agree || '|' || doubt from public.comment_stats() where target_key = 'segment:T:N013';`).out).toBe('1|0');
  });

  it('管理员的评论由数据库标上「管理员」：网页写不进 by_admin、也改不了；游客的评论一律是 false', () => {
    const a = as(ADMIN, `insert into public.comments (target_kind, target_ids, type, body, nickname) values ('node', '{N950}', '其他', '管理员说一句', '管理员') returning by_admin;`);
    expect(a.err).toBe('');
    expect(a.out.split('\n')[0]).toBe('t');
    const g = as(SEG_A, `insert into public.comments (target_kind, target_ids, type, body) values ('node', '{N950}', '其他', '游客说一句') returning id, by_admin;`);
    expect(g.err).toBe('');
    const [gid, gAdmin] = g.out.split('\n')[0]!.split('|');
    expect(gAdmin).toBe('f');
    // 直接写 by_admin：没有这一栏的写权限
    const forge = as(SEG_A, `insert into public.comments (target_kind, target_ids, type, body, by_admin) values ('node', '{N950}', '其他', '冒充', true);`);
    expect(forge.ok).toBe(false);
    expect(forge.err).toMatch(/permission denied/);
    // 改 by_admin：作者自己、管理员都不行
    expect(as(SEG_A, `update public.comments set by_admin = true where id = '${gid}';`).ok).toBe(false);
    expect(as(ADMIN, `update public.comments set by_admin = true where id = '${gid}';`).ok).toBe(false);
    expect(psql(`select by_admin from public.comments where id = '${gid}';`).out).toBe('f');
    // 回复也一样：管理员回复是 true
    const r = as(ADMIN, `insert into public.comments (parent_id, body) values ('${gid}', '管理员回复') returning by_admin;`);
    expect(r.out.split('\n')[0]).toBe('t');
    // 读得到这一栏
    expect(as(null, `select count(*) from public.comments where target_key = 'node:N950' and by_admin;`).out).toBe('2');
  });

  it('不是管理员的人，称呼里不能有「管理员」「官方」「admin」这类字样（大小写、全角、夹空格都算）；管理员可以', () => {
    for (const nick of ['管理员', '网站管理员小王', '官方', 'Admin', 'ＡＤＭＩＮ', 'a d m i n', 'site-admin', '站长']) {
      const r = as(SEG_B, `insert into public.comments (target_kind, target_ids, type, body, nickname) values ('node', '{N951}', '其他', '内容', '${nick}');`);
      expect(r.ok, nick).toBe(false);
      expect(r.err).toContain('称呼里不能有');
    }
    expect(as(SEG_B, `insert into public.comments (target_kind, target_ids, type, body, nickname) values ('node', '{N951}', '其他', '内容', '管理学爱好者');`).err).toBe('');
    expect(as(ADMIN, `insert into public.comments (target_kind, target_ids, type, body, nickname) values ('node', '{N951}', '其他', '内容', '官方 Admin');`).err).toBe('');
    // 改称呼本来就不行（第一份的规则），这里确认一下没被放开
    const id = psql(`select id from public.comments where author_id = '${SEG_B}' and target_key = 'node:N951' limit 1;`).out;
    expect(as(SEG_B, `update public.comments set nickname = '管理员' where id = '${id}';`).ok).toBe(false);
  });

  it('评论和表态记下对象内容的指纹；回复跟随原评论的指纹；表态改投时数据版本和指纹跟着换；老网页的三参数调用照样能用（版本和指纹记成空）', () => {
    const c = as(SEG_A, `insert into public.comments (target_kind, target_ids, type, body, data_version, target_fp) values ('node', '{N952}', '其他', '内容', 'v1', 'abcd1234') returning id;`);
    expect(c.err).toBe('');
    const cid = c.out.split('\n')[0]!;
    const rep = as(SEG_B, `insert into public.comments (parent_id, body, target_fp) values ('${cid}', '回复', 'zzzz') returning target_fp;`);
    expect(rep.out.split('\n')[0]).toBe('abcd1234');
    expect(as(SEG_A, `update public.comments set target_fp = 'x' where id = '${cid}';`).ok).toBe(false);
    expect(as(SEG_A, `insert into public.comments (target_kind, target_ids, type, body, target_fp) values ('node', '{N952}', '其他', '内容', '${'f'.repeat(17)}');`).ok).toBe(false);
    expect(as(SEG_A, `select public.react('node', '{N952}', '合理', '{}', 'v1', 'abcd1234');`).err).toBe('');
    const row = () => psql(`select value || '|' || data_version || '|' || target_fp || '|' || (updated_at >= created_at)::text from public.reactions where user_id = '${SEG_A}' and target_key = 'node:N952';`).out;
    expect(row()).toBe('合理|v1|abcd1234|true');
    expect(as(SEG_A, `select public.react('node', '{N952}', '存疑', '{}', 'v2', 'ef567890');`).err).toBe('');
    expect(row()).toBe('存疑|v2|ef567890|true');
    // 老网页的三参数调用照样能用
    expect(as(SEG_A, `select public.react('node', '{N952}', '合理');`).err).toBe('');
    expect(row().split('|')[0]).toBe('合理');
    expect(as(SEG_A, `select public.react('node', '{N952}', '合理', '{}', 'v1', '${'f'.repeat(17)}');`).ok).toBe(false);
  });

  it('表态明细只有管理员能看：投票人只给短代号，不给账号；表态表本身照旧读不到别人的', () => {
    const notAdmin = as(SEG_A, `select count(*) from public.reaction_details();`);
    expect(notAdmin.ok).toBe(false);
    expect(notAdmin.err).toContain('只有管理员能看表态明细');
    expect(as(EMAIL_USER, `select count(*) from public.reaction_details();`).ok).toBe(false);
    expect(as(null, `select count(*) from public.reaction_details();`).ok).toBe(false);
    const rows = as(ADMIN, `select target_key || '|' || value || '|' || voter || '|' || data_version || '|' || target_fp from public.reaction_details() where target_key = 'node:N952';`);
    expect(rows.err).toBe('');
    const code = '游客-' + SEG_A.replace(/-/g, '').slice(-4).toUpperCase();
    expect(rows.out).toBe(`node:N952|合理|${code}||`);
    expect(rows.out).not.toContain(SEG_A);
    const seg = as(ADMIN, `select members::text from public.reaction_details() where target_key = 'segment:T:N013' order by seq limit 1;`);
    expect(seg.out).toMatch(/^\{.*N013.*\}$/);
    expect(as(SEG_B, `select count(*) from public.reactions where user_id <> auth.uid();`).out).toBe('0');
  });

  it('超长内容、超长称呼、太多方向被拒绝', () => {
    const long = as(GUEST, insertComment('字'.repeat(2001)));
    expect(long.ok).toBe(false);
    expect(long.err).toContain('comments_body_len');
    const nick = as(GUEST, `insert into public.comments (target_kind, target_ids, type, body, nickname) values ('node', '{N1}', '其他', '内容', '${'名'.repeat(25)}');`);
    expect(nick.ok).toBe(false);
    const dirs = as(GUEST, `insert into public.comments (target_kind, target_ids, type, body, author_directions) values ('node', '{N1}', '其他', '内容', '{${Array.from({ length: 31 }, (_, i) => `D${i}`).join(',')}}');`);
    expect(dirs.ok).toBe(false);
    const empty = as(GUEST, insertComment(''));
    expect(empty.ok).toBe(false);
  });

  it('超过限频被拒绝（评论每 10 分钟 10 条）；管理员不受限', () => {
    for (let i = 0; i < 10; i++) expect(as(SPAMMER, insertComment(`第 ${i + 1} 条`)).ok).toBe(true);
    const over = as(SPAMMER, insertComment('第 11 条'));
    expect(over.ok).toBe(false);
    expect(over.err).toContain('每 10 分钟最多 10 次');
    for (let i = 0; i < 12; i++) expect(as(ADMIN, insertComment(`管理员第 ${i + 1} 条`)).ok).toBe(true);
  });

  it('全站暂停开关：只有管理员能开；开了以后游客写评论和表态都被拒绝，管理员照常', () => {
    const guestTry = as(GUEST, `update public.site_settings set comments_paused = true returning id;`);
    expect(guestTry.out).toBe('');
    expect(psql(`select comments_paused from public.site_settings;`).out).toBe('f');
    expect(as(ADMIN, `update public.site_settings set comments_paused = true returning comments_paused;`).out).toBe('t');
    const w = as(OTHER, insertComment('暂停时写'));
    expect(w.ok).toBe(false);
    expect(w.err).toContain('暂停');
    const r = as(OTHER, `select public.react('node', '{N005}', '合理');`);
    expect(r.ok).toBe(false);
    expect(r.err).toContain('暂停');
    expect(as(ADMIN, insertComment('管理员发公告')).ok).toBe(true);
    // 任何人都读得到开关。
    expect(as(null, `select comments_paused, invite_only from public.site_settings;`).out).toBe('t|f');
    as(ADMIN, `update public.site_settings set comments_paused = false;`);
  });

  it('只允许持邀请码的人评论：开关打开后没用过邀请码的游客被拒绝，用过的可以', () => {
    psql(`insert into public.invite_codes (code, label) values ('invite-2026', '测试') on conflict do nothing; update public.site_settings set invite_only = true;`);
    expect(as(OTHER, insertComment('没有邀请码')).ok).toBe(false);
    expect(as(OTHER, `select public.redeem_invite('wrong-code');`).out).toBe('f');
    expect(as(OTHER, `select public.redeem_invite('invite-2026');`).out).toBe('t');
    expect(as(OTHER, insertComment('有邀请码了')).ok).toBe(true);
    psql(`update public.site_settings set invite_only = false;`);
  });

  it('接口上读不到邀请码、受邀名单和写入记录', () => {
    for (const t of ['invite_codes', 'invitees', 'write_log']) {
      const r = as(GUEST, `select count(*) from public.${t};`);
      expect(r.ok).toBe(false);
      expect(r.err).toMatch(/permission denied/);
    }
    // 辅助函数在私有模式里：限频函数不能被没登录的人调用。
    expect(as(null, `select app_private.check_rate('comment');`).ok).toBe(false);
  });
  // ---------------------------------------------------------------- 第三份迁移：来源、文献建议

  it('评论的来源：写的时候可以带 agent 或 web，不带就是空串，别的值被拒；回复也能带；写进去以后作者、管理员、数据库的主人都改不了', () => {
    const a = as(AGENT_A, `insert into public.comments (target_kind, target_ids, type, body, nickname, source) values ('node', '{N010}', '质疑', '经由 AI 助手写的', '', 'agent') returning id;`);
    expect(a.err).toBe('');
    const id = a.out.split('\n')[0]!;
    expect(psql(`select source from public.comments where id = '${id}';`).out).toBe('agent');
    expect(as(AGENT_A, `insert into public.comments (target_kind, target_ids, type, body, nickname, source) values ('node', '{N010}', '质疑', '网页写的', '', 'web');`).err).toBe('');
    expect(as(AGENT_A, `insert into public.comments (target_kind, target_ids, type, body, nickname, source) values ('node', '{N010}', '质疑', '乱写的来源', '', 'robot');`).err).toMatch(/comments_source/);
    const plain = as(AGENT_A, `insert into public.comments (target_kind, target_ids, type, body, nickname) values ('node', '{N010}', '质疑', '老网页写的', '') returning source;`);
    expect(plain.err).toBe('');
    expect(plain.out.split('\n')[0]).toBe('');
    const reply = as(AGENT_A, `insert into public.comments (parent_id, body, nickname, source) values ('${id}', '补一句', '', 'agent') returning source;`);
    expect(reply.out.split('\n')[0]).toBe('agent');
    // 改不了：网页上没有改这一栏的权限，数据库的主人改也被触发器拦下
    expect(as(AGENT_A, `update public.comments set source = 'web' where id = '${id}';`).err).toMatch(/permission denied/);
    expect(as(ADMIN, `update public.comments set source = 'web' where id = '${id}';`).err).toMatch(/permission denied/);
    expect(psql(`update public.comments set source = 'web' where id = '${id}';`).err).toContain('不能改');
    // 改正文、管理员改状态，来源都不变
    expect(as(AGENT_A, `update public.comments set body = '改过的' where id = '${id}' returning source;`).out.split('\n')[0]).toBe('agent');
    expect(as(ADMIN, `update public.comments set status = '已解决' where id = '${id}' returning source;`).out.split('\n')[0]).toBe('agent');
  });

  it('表态的来源：p_source 写进表态，改投时跟着最后一次；不认识的来源被拒；对一段表态也能带；表态明细给管理员看来源', () => {
    expect(as(AGENT_B, `select public.react(p_kind => 'node', p_ids => '{N011}', p_value => '存疑', p_version => 'v1', p_source => 'agent');`).err).toBe('');
    const mine = () => psql(`select value || '|' || source from public.reactions where target_key = 'node:N011' and user_id = '${AGENT_B}';`).out;
    expect(mine()).toBe('存疑|agent');
    expect(as(ADMIN, `select value || '|' || source from public.reaction_details() where target_key = 'node:N011';`).out).toBe('存疑|agent');
    expect(as(AGENT_B, `select public.react('node', '{N011}', '合理');`).err).toBe(''); // 从网页改投
    expect(mine()).toBe('合理|');
    expect(as(AGENT_B, `select public.react(p_kind => 'node', p_ids => '{N011}', p_value => '合理', p_source => 'bot');`).err).toContain('来源只能是');
    expect(mine()).toBe('合理|');
    expect(as(AGENT_B, `select public.react('segment', '{T:N013}', '存疑', '{N001,N002}', 'v1', '', 'agent');`).err).toBe('');
    expect(psql(`select source || '|' || members::text from public.reactions where target_key = 'segment:T:N013' and user_id = '${AGENT_B}';`).out).toBe('agent|{N001,N002}');
    // 直接写表态表照旧被拒，改来源也一样
    expect(as(AGENT_B, `update public.reactions set source = 'web' where user_id = '${AGENT_B}';`).ok).toBe(false);
  });

  const REF = { kind: '证据', title: 'Scaling Laws for Neural Language Models', authors: 'Kaplan 等', year: 2020, venue: 'arXiv', url: 'https://arxiv.org/abs/2001.08361', claim: '算力和数据增长带来能力的平稳提升', note: '' };
  const refSql = (o: unknown) => `'${JSON.stringify(o).replace(/'/g, "''")}'::jsonb`;
  const insertRef = (uid: string, r: unknown, type = '补充文献') =>
    as(uid, `insert into public.comments (target_kind, target_ids, type, body, nickname, source, reference) values ('node', '{N012}', '${type}', '【文献建议·待核实】', '', 'agent', ${refSql(r)}) returning id;`);
  let refComment = '';

  it('文献建议：只有「补充文献」的顶层评论能带，写得进、谁都读得到；回复带不了（数据库清掉）；不带文献建议的「补充文献」照常', () => {
    const ok = insertRef(REF_A, REF);
    expect(ok.err).toBe('');
    refComment = ok.out.split('\n')[0]!;
    expect(as(null, `select reference ->> 'title' from public.comments where id = '${refComment}';`).out).toBe(REF.title);
    expect(insertRef(REF_A, REF, '质疑').err).toMatch(/comments_reference/);
    const reply = as(REF_A, `insert into public.comments (parent_id, body, nickname, reference) values ('${refComment}', '谢谢', '', ${refSql(REF)}) returning (reference is null)::text;`);
    expect(reply.err).toBe('');
    expect(reply.out.split('\n')[0]).toBe('true');
    expect(as(REF_A, `insert into public.comments (target_kind, target_ids, type, body, nickname) values ('node', '{N012}', '补充文献', '手写的文献', '');`).err).toBe('');
  });

  it('文献建议的约束：缺标题或说法、种类不对、网址出处 DOI 一样都没有、网址不是 http(s)、年份不对、DOI 不像、多出来的键、空值、太长、不是对象，都被拒绝', () => {
    const bad: unknown[] = [
      { ...REF, title: '' },
      { ...REF, title: '   ' },
      { ...REF, title: undefined },
      { ...REF, claim: undefined },
      { ...REF, kind: '其他' },
      { ...REF, kind: undefined },
      { ...REF, url: undefined, venue: undefined },
      { ...REF, url: '', venue: ' ' },
      { ...REF, url: 'javascript:alert(1)' },
      { ...REF, url: 'ftp://example.org/x' },
      { ...REF, url: 'https://exa mple.org' },
      { ...REF, year: 1200 },
      { ...REF, year: 2030.5 },
      { ...REF, year: '2020' },
      { ...REF, doi: 'not-a-doi' },
      { ...REF, extra: 'x' },
      { ...REF, authors: null },
      { ...REF, authors: ['A', 'B'] },
      { ...REF, title: 'x'.repeat(301) },
      { ...REF, claim: 'x'.repeat(301) },
      { ...REF, authors: 'x'.repeat(201) },
      { ...REF, venue: 'x'.repeat(201) },
      { ...REF, note: 'x'.repeat(301) },
      { ...REF, doi: `10.1000/${'x'.repeat(100)}` },
      { ...REF, url: `https://example.org/${'x'.repeat(500)}` },
      ['不是', '对象'],
    ];
    for (const r of bad) expect(insertRef(REF_B, r).ok, JSON.stringify(r).slice(0, 90)).toBe(false);
    // 各栏刚好到上限的写得进
    expect(insertRef(REF_B, { kind: '证据', title: 't'.repeat(300), claim: 'c'.repeat(300), authors: 'a'.repeat(200), venue: 'v'.repeat(200), year: 2100, url: `https://e.org/${'u'.repeat(486)}`, doi: `10.1000/${'d'.repeat(92)}`, note: 'n'.repeat(300) }).err).toBe('');
    // 只有 DOI、只有出处也行
    expect(insertRef(REF_B, { kind: '设想出处', title: 'Deep learning', claim: '深度学习的综述', doi: '10.1038/nature14539' }).err).toBe('');
    expect(insertRef(REF_B, { kind: '设想出处', title: '神经漫游者', claim: '赛博空间的设想', venue: 'Ace Books', year: 1984 }).err).toBe('');
    expect(insertRef(REF_B, { kind: '证据', title: 'HTTP 大写也行', claim: '网址前缀不分大小写', url: 'HTTPS://example.org/a' }).err).toBe('');
  });

  it('文献建议写进去以后改不了：作者、管理员、数据库的主人都改不了；改正文、改状态不动它；删评论时和正文一起清空', () => {
    expect(as(REF_A, `update public.comments set reference = null where id = '${refComment}';`).err).toMatch(/permission denied/);
    expect(as(ADMIN, `update public.comments set reference = null where id = '${refComment}';`).err).toMatch(/permission denied/);
    expect(psql(`update public.comments set reference = '{}'::jsonb where id = '${refComment}';`).err).toContain('不能改');
    expect(as(REF_A, `update public.comments set body = '改了说明' where id = '${refComment}' returning reference ->> 'title';`).out.split('\n')[0]).toBe(REF.title);
    expect(as(ADMIN, `update public.comments set status = '已采纳' where id = '${refComment}' returning reference ->> 'kind';`).out.split('\n')[0]).toBe('证据');
    expect(as(REF_A, `update public.comments set deleted = true where id = '${refComment}' returning (reference is null)::text || '|' || body;`).out.split('\n')[0]).toBe('true|');
  });
  // ---------------------------------------------------------------- 第四份迁移：远程接入点的「钥匙 ↔ 身份」和新建身份的限频

  const KEY_A = '1'.repeat(64);
  const KEY_B = '2'.repeat(64);

  it('接入点的三张表和四个函数：没登录的、登录的都读不到、写不了、调不了；服务端密钥只能经函数用，直接碰表也不行', () => {
    for (const who of [null, GUEST, ADMIN]) {
      for (const t of ['agent_config', 'agent_identities', 'agent_signups']) {
        expect(as(who, `select count(*) from app_private.${t};`).err, `${who} 读 ${t}`).toMatch(/permission denied/);
      }
      expect(as(who, `insert into app_private.agent_identities (key_hash, user_id, session_box) values ('${KEY_A}', '${GUEST}', 'x');`).err).toMatch(/permission denied/);
      expect(as(who, `update app_private.agent_config set global_day = 100000;`).err).toMatch(/permission denied/);
      expect(as(who, `delete from app_private.agent_signups;`).err).toMatch(/permission denied/);
      expect(as(who, `select * from public.agent_identity_get('${KEY_A}');`).err).toMatch(/permission denied/);
      expect(as(who, `select public.agent_signup_claim('203.0.113.9');`).err).toMatch(/permission denied/);
      expect(as(who, `select * from public.agent_identity_put('${KEY_A}', '${GUEST}', 'x');`).err).toMatch(/permission denied/);
      expect(as(who, `select * from public.agent_stats();`).err).toMatch(/permission denied/);
    }
    expect(asService(`select count(*) from app_private.agent_identities;`).err).toMatch(/permission denied/);
    expect(asService(`select identities from public.agent_stats();`).out).toBe('0');
  });

  it('钥匙 ↔ 身份：没记过的查不到；记下以后查得到；同一个身份能换会话缓存；同一把钥匙来了另一个身份不覆盖，回已有的；钥匙散列格式不对被拒', () => {
    expect(asService(`select count(*) from public.agent_identity_get('${KEY_A}');`).out).toBe('0');
    expect(asService(`select user_id || '|' || session_box || '|' || created from public.agent_identity_put('${KEY_A}', '${REMOTE_A}', 'box-1');`).out).toBe(`${REMOTE_A}|box-1|true`);
    expect(asService(`select user_id || '|' || session_box from public.agent_identity_get('${KEY_A}');`).out).toBe(`${REMOTE_A}|box-1`);
    // 续期以后存回来
    expect(asService(`select session_box || '|' || created from public.agent_identity_put('${KEY_A}', '${REMOTE_A}', 'box-2');`).out).toBe('box-2|false');
    // 两个请求同时第一次写：后到的那个身份不覆盖先到的
    expect(asService(`select user_id || '|' || session_box || '|' || created from public.agent_identity_put('${KEY_A}', '${REMOTE_B}', 'box-other');`).out).toBe(`${REMOTE_A}|box-2|false`);
    expect(asService(`select * from public.agent_identity_put('不是散列', '${REMOTE_B}', 'x');`).ok).toBe(false);
    expect(asService(`select * from public.agent_identity_put('${KEY_B}', '${REMOTE_B}', '');`).ok).toBe(false);
    // 最后使用时间：一小时内不重复写，过了一小时再用会记
    psql(`update app_private.agent_identities set last_used_at = now() - interval '3 hours' where key_hash = '${KEY_A}';`);
    asService(`select count(*) from public.agent_identity_get('${KEY_A}');`);
    expect(psql(`select (last_used_at > now() - interval '1 minute')::text from app_private.agent_identities where key_hash = '${KEY_A}';`).out).toBe('true');
    expect(asService(`select identities || '|' || used_last_day from public.agent_stats();`).out).toBe('1|1');
  });

  it('新建身份的限频：每个 IP 每小时 5 个、每天 20 个，全站每天 300 个（数值在配置那一行里，能改）；来访 IP 只存加盐的散列；超过 2 天的记录清掉', () => {
    const claim = (ip: string) => asService(`select public.agent_signup_claim('${ip}');`).out;
    const IP = '203.0.113.7';
    for (let i = 0; i < 5; i++) expect(claim(IP)).toBe('ok');
    expect(claim(IP)).toBe('ip_hour');
    expect(claim('203.0.113.8')).toBe('ok'); // 别的 IP 不受影响
    // 存下来的只有散列：和盐、IP 都对得上，但找不到 IP 原文
    expect(psql(`select count(*) from app_private.agent_signups where ip_hash ~ '^[0-9a-f]{64}$' and ip_hash not like '%203%113%';`).out).toBe('6');
    expect(psql(`select count(distinct ip_hash) from app_private.agent_signups;`).out).toBe('2');
    expect(psql(`select count(*) from app_private.agent_signups s, app_private.agent_config c where s.ip_hash = encode(sha256(convert_to(c.ip_salt || '|${IP}', 'UTF8')), 'hex');`).out).toBe('5');
    // 每天 20 个：把刚才的挪到两小时前，再建到 20 个
    psql(`update app_private.agent_signups set created_at = now() - interval '2 hours';`);
    for (let batch = 0; batch < 3; batch++) {
      for (let i = 0; i < 5; i++) expect(claim(IP)).toBe('ok');
      psql(`update app_private.agent_signups set created_at = now() - interval '2 hours' where created_at > now() - interval '1 hour';`);
    }
    expect(claim(IP)).toBe('ip_day');
    // 拿不到 IP 的算同一个来源
    for (let i = 0; i < 5; i++) expect(claim('')).toBe('ok');
    expect(claim(' ')).toBe('ip_hour');
    // 全站每天的总上限：调小了试（数值放在配置那一行）
    expect(psql(`update app_private.agent_config set global_day = 26 returning global_day;`).out.split('\n')[0]).toBe('26');
    expect(claim('198.51.100.1')).toBe('global_day');
    psql(`update app_private.agent_config set global_day = 300;`);
    expect(claim('198.51.100.1')).toBe('ok');
    expect(asService(`select signups_last_day from public.agent_stats();`).out).toBe('27');
    // 超过 2 天的记录，下一次新建时清掉
    psql(`update app_private.agent_signups set created_at = now() - interval '49 hours';`);
    expect(claim(IP)).toBe('ok');
    expect(psql(`select count(*) from app_private.agent_signups;`).out).toBe('1');
    // 保留期不许设得超过 2 天
    expect(psql(`update app_private.agent_config set keep = interval '3 days';`).ok).toBe(false);
  });

  it('经接入点拿到身份的游客写评论、表态：还是游客自己的令牌，行级权限、限频、暂停开关照样管着；服务端的函数碰不到评论', () => {
    // 接入点做的事：给钥匙记一个普通游客身份（REMOTE_A），然后拿这个游客自己的令牌去写。
    const mine = as(REMOTE_A, insertComment('经专属网址写的评论', `source='agent'`));
    expect(mine.err).toBe('');
    const id = mine.out.split('\n')[0]!;
    expect(psql(`select author_id || '|' || source || '|' || by_admin from public.comments where id = '${id}';`).out).toBe(`${REMOTE_A}|agent|false`);
    expect(as(REMOTE_A, `select public.react('node', '{N001}', '合理', '{}', 'abc1234', '', 'agent');`).err).toBe('');
    // 行级权限：改不了别人的评论，冒不了别人的身份，改不了状态
    expect(as(REMOTE_A, `update public.comments set body = '改别人的' where id = '${guestComment}' returning id;`).out).toBe('');
    expect(as(REMOTE_A, `insert into public.comments (author_id, target_kind, target_ids, type, body, nickname) values ('${GUEST}', 'node', '{N001}', '其他', '冒名', '小王');`).ok).toBe(false);
    expect(as(REMOTE_A, `update public.comments set status = '已采纳' where id = '${id}';`).ok).toBe(false);
    // 暂停开关
    as(ADMIN, `update public.site_settings set comments_paused = true;`);
    const paused = as(REMOTE_A, insertComment('暂停时经专属网址写', `source='agent'`));
    expect(paused.ok).toBe(false);
    expect(paused.err).toContain('暂停');
    expect(as(REMOTE_A, `select public.react('node', '{N002}', '合理', '{}', 'abc1234', '', 'agent');`).err).toContain('暂停');
    as(ADMIN, `update public.site_settings set comments_paused = false;`);
    // 限频：评论每 10 分钟 10 条（前面已经写了 1 条）
    for (let i = 0; i < 9; i++) expect(as(REMOTE_A, insertComment(`第 ${i + 2} 条`, `source='agent'`)).ok).toBe(true);
    const over = as(REMOTE_A, insertComment('第 11 条', `source='agent'`));
    expect(over.ok).toBe(false);
    expect(over.err).toContain('每 10 分钟最多 10 次');
    // 服务端密钥能调的那四个函数里没有写评论、表态的路
    expect(psql(`select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'agent\\_%' and (p.prosrc ~* 'comments|reactions|write_log');`).out).toBe('0');
  });

  // ---------------------------------------------------------------- 第五份：管理员钥匙和改图的草稿
  const AK = 'a1'.repeat(32);
  const AK2 = 'b2'.repeat(32);
  const draftOps = `'[{"op":"set_fields","kind":"node","id":"N001","changes":{"name":{"before":"旧","after":"新"}}}]'::jsonb`;

  it('第五份：跑过前四份、库里已经有评论、表态和接入点的账本时能跑通，老数据一点不变；重复执行也不报错', () => {
    asService(`select * from public.agent_identity_put('${'c'.repeat(64)}', '${REMOTE_A}', 'box-keep');`);
    const snap = () =>
      psql(`select id, author_id, target_key, body, by_admin, source, created_at, updated_at from public.comments order by created_at, id;
            select user_id, target_key, value from public.reactions order by target_key, user_id;
            select key_hash, user_id, session_box from app_private.agent_identities order by key_hash;
            select ip_salt, per_ip_hour, global_day from app_private.agent_config;`).out;
    const before = snap();
    const fifth = runFile(FILES[4]!);
    expect(fifth.err).toBe('');
    expect(fifth.ok).toBe(true);
    expect(runFile(FILES[4]!).err).toBe(''); // 重复执行
    expect(snap()).toBe(before);
  });

  it('第五份的表和函数：没登录的、游客碰不到；管理员钥匙的表谁都不能直接碰（包括服务端密钥）；草稿表只有管理员读写得了', () => {
    for (const who of [null, GUEST, ADMIN]) {
      expect(as(who, `select count(*) from app_private.admin_keys;`).err, `${who} 读钥匙表`).toMatch(/permission denied/);
      expect(as(who, `insert into app_private.admin_keys (key_hash, user_id, session_box) values ('${AK}', '${ADMIN}', 'x');`).err).toMatch(/permission denied/);
      for (const f of [`public.admin_key_check('${AK}')`, `public.admin_key_put_session('${AK}', 'x')`, `public.admin_draft_get('${AK}')`, `public.admin_draft_save('${AK}', '', '[]'::jsonb, '', '{}', null)`, `public.admin_draft_discard('${AK}', 0)`]) {
        expect(as(who, `select * from ${f};`).err, `${who} 调 ${f}`).toMatch(/permission denied/);
      }
    }
    expect(asService(`select count(*) from app_private.admin_keys;`).err).toMatch(/permission denied/);
    expect(asService(`select count(*) from public.graph_drafts;`).err).toMatch(/permission denied/);
    // 没登录的读不到草稿表；游客（登录了但不是管理员）读不到、写不进，调网页用的函数被拒
    expect(as(null, `select count(*) from public.graph_drafts;`).err).toMatch(/permission denied/);
    expect(as(GUEST, `select count(*) from public.graph_drafts;`).out).toBe('0');
    expect(as(GUEST, `insert into public.graph_drafts (note) values ('游客的草稿');`).err).toMatch(/row-level security/);
    for (const f of [`public.admin_key_create('${AK}', 'box', '')`, `public.admin_key_list()`, `public.admin_key_revoke(1)`, `public.graph_draft_current()`, `public.graph_draft_save('', '[]'::jsonb, '', '{}', null)`, `public.graph_draft_close('discarded', 0)`, `public.graph_draft_list()`]) {
      expect(as(GUEST, `select * from ${f};`).err, `游客调 ${f}`).toMatch(/not_admin|permission denied/);
      expect(as(null, `select * from ${f};`).err, `没登录调 ${f}`).toMatch(/permission denied/);
    }
  });

  it('管理员钥匙：管理员生成（只收散列和加密过的会话）、列出（不回散列）、作废；接入点凭散列查到主人和会话、记最后使用时间；作废的、主人被移出 admins 的立刻无效', () => {
    expect(as(ADMIN, `select public.admin_key_create('${AK}', 'box-admin', '我的笔记本');`).err).toBe('');
    expect(as(ADMIN, `select public.admin_key_create('不是散列', 'box', '');`).ok).toBe(false);
    expect(as(ADMIN, `select public.admin_key_create('${AK2}', '', '');`).ok).toBe(false); // 会话缓存不能为空
    const list = as(ADMIN, `select label || '|' || (last_used_at is null)::text || '|' || (revoked_at is null)::text from public.admin_key_list();`);
    expect(list.out).toBe('我的笔记本|true|true');
    expect(as(ADMIN, `select * from public.admin_key_list();`).out).not.toContain(AK);
    expect(asService(`select user_id || '|' || session_box from public.admin_key_check('${AK}');`).out).toBe(`${ADMIN}|box-admin`);
    expect(psql(`select (last_used_at > now() - interval '1 minute')::text from app_private.admin_keys where key_hash = '${AK}';`).out).toBe('true');
    expect(asService(`select public.admin_key_put_session('${AK}', 'box-renewed');`).out).toBe('t');
    expect(asService(`select session_box from public.admin_key_check('${AK}');`).out).toBe('box-renewed');
    expect(asService(`select count(*) from public.admin_key_check('${AK2}');`).out).toBe('0'); // 没有的钥匙
    // 主人被移出 admins：钥匙立刻无效；加回来又有效
    psql(`delete from public.admins where user_id = '${ADMIN}';`);
    expect(asService(`select count(*) from public.admin_key_check('${AK}');`).out).toBe('0');
    expect(asService(`select public.admin_key_put_session('${AK}', 'x');`).out).toBe('f');
    expect(asService(`select public.admin_draft_get('${AK}');`).err).toContain('admin_key_invalid');
    psql(`insert into public.admins (user_id, note) values ('${ADMIN}', '测试管理员');`);
    expect(asService(`select count(*) from public.admin_key_check('${AK}');`).out).toBe('1');
    // 作废：只能作废自己的；作废后立刻无效，会话缓存清掉，再作废一次回 false
    expect(as(ADMIN, `select public.admin_key_create('${AK2}', 'box-2', '第二把');`).err).toBe('');
    const id2 = as(ADMIN, `select id from public.admin_key_list() where label = '第二把';`).out;
    expect(as(ADMIN, `select public.admin_key_revoke(${id2});`).out).toBe('t');
    expect(as(ADMIN, `select public.admin_key_revoke(${id2});`).out).toBe('f');
    expect(asService(`select count(*) from public.admin_key_check('${AK2}');`).out).toBe('0');
    expect(psql(`select session_box from app_private.admin_keys where key_hash = '${AK2}';`).out).toBe('revoked');
    expect(as(ADMIN, `select (revoked_at is not null)::text from public.admin_key_list() where label = '第二把';`).out).toBe('true');
  });

  it('草稿：同时只有一份进行中的；按版本号存（对不上报 draft_conflict）；接入点凭钥匙读写、只能丢弃不能标记发布；管理员在网页上读写、发布后标记、留档；钥匙无效时一律拒绝', () => {
    expect(asService(`select public.admin_draft_get('${AK}') is null;`).out).toBe('t');
    const created = asService(`select (public.admin_draft_save('${AK}', 'abc1234', ${draftOps}, '改一个名字', '{}', null)) ->> 'rev';`);
    expect(created.err).toBe('');
    expect(created.out).toBe('0');
    // 再新建一份：已经有进行中的了，要带版本号
    expect(asService(`select public.admin_draft_save('${AK}', '', '[]'::jsonb, '', '{}', null);`).err).toContain('draft_conflict');
    expect(asService(`select (public.admin_draft_save('${AK}', null, null, '改名字，补说明', null, 0)) ->> 'rev';`).out).toBe('1');
    expect(asService(`select public.admin_draft_save('${AK}', null, null, '旧版本号', null, 0);`).err).toContain('draft_conflict');
    // 管理员在网页上看到同一份，带说明和操作
    const cur = as(ADMIN, `select (d ->> 'note') || '|' || jsonb_array_length(d -> 'ops') || '|' || (d ->> 'base_commit') from (select public.graph_draft_current() as d) x;`);
    expect(cur.err).toBe('');
    expect(cur.out).toBe('改名字，补说明|1|abc1234');
    expect(as(ADMIN, `select count(*) from public.graph_drafts where status = 'open';`).out).toBe('1');
    // 回应了哪些评论：存评论编号
    expect(as(ADMIN, `select (public.graph_draft_save(null, null, null, '{${guestComment}}', 1)) -> 'responds_to' ->> 0;`).out).toBe(guestComment);
    // 唯一的进行中草稿：直接插一份新的也不行
    expect(as(ADMIN, `insert into public.graph_drafts (note) values ('第二份');`).err).toMatch(/graph_drafts_one_open|duplicate key/);
    // 格式不对的被拒
    expect(as(ADMIN, `select public.graph_draft_save('不是提交号', null, null, null, 2);`).ok).toBe(false);
    expect(as(ADMIN, `select public.graph_draft_save(null, '{"op":1}'::jsonb, null, null, 2);`).ok).toBe(false);
    // 接入点不能标记发布（没有这样的函数）；只能丢弃
    expect(psql(`select count(*) from pg_proc where proname like 'admin\\_draft\\_%' and pg_get_functiondef(oid) ~ 'published';`).out).toBe('0');
    // 管理员在网页上发布成功后标记：留档，带提交号
    const pub = as(ADMIN, `select (public.graph_draft_close('published', 2, 'deadbeef1234567')) ->> 'status';`);
    expect(pub.out).toBe('published');
    expect(as(ADMIN, `select public.graph_draft_current() is null;`).out).toBe('t');
    expect(as(ADMIN, `select string_agg((x ->> 'status') || ':' || (x ->> 'op_count') || ':' || coalesce(x ->> 'published_commit', ''), ',') from public.graph_draft_list() x;`).out).toBe('published:1:deadbeef1234567');
    // 新开一份，接入点丢弃：留档为 discarded
    expect(asService(`select (public.admin_draft_save('${AK}', '', '[]'::jsonb, '', '{}', null)) ->> 'status';`).out).toBe('open');
    expect(asService(`select (public.admin_draft_discard('${AK}', 0)) ->> 'status';`).out).toBe('discarded');
    expect(as(ADMIN, `select count(*) from public.graph_drafts;`).out).toBe('2');
    // 作废的钥匙读写草稿一律拒绝
    expect(asService(`select public.admin_draft_get('${AK2}');`).err).toContain('admin_key_invalid');
    expect(asService(`select public.admin_draft_save('${AK2}', '', '[]'::jsonb, '', '{}', null);`).err).toContain('admin_key_invalid');
  });

  it('管理员钥匙写评论：拿的是管理员自己另登录的会话，数据库照旧标 by_admin；服务端能调的函数碰不到评论', () => {
    const c = as(ADMIN, insertComment('经管理员钥匙写的评论', `source='agent'`));
    expect(c.err).toBe('');
    expect(psql(`select by_admin || '|' || source from public.comments where id = '${c.out.split('\n')[0]}';`).out).toBe('true|agent');
    expect(psql(`select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and (p.proname like 'admin\\_%' or p.proname like 'graph\\_draft\\_%') and p.prosrc ~* 'comments|reactions|write_log';`).out).toBe('0');
  });
  // ---------------------------------------------------------------- 第六份迁移：评论闭环

  it('第六份迁移：在前五份之上执行、重复执行都不报错；已有的评论和草稿一点不变（只多出默认值）', () => {
    const before = psql(`select count(*) || '|' || string_agg(id::text || status || body, ',' order by id) from public.comments;`).out;
    const drafts = psql(`select string_agg(id || status || rev || note, ',' order by id) from public.graph_drafts;`).out;
    expect(runFile(FILES[5]!).err).toBe('');
    expect(runFile(FILES[5]!).err).toBe('');
    expect(psql(`select count(*) || '|' || string_agg(id::text || status || body, ',' order by id) from public.comments;`).out).toBe(before);
    expect(psql(`select string_agg(id || status || rev || note, ',' order by id) from public.graph_drafts;`).out).toBe(drafts);
    expect(psql(`select count(*) from public.comments where author_ack <> '' or resolved_commit <> '' or status_at is not null;`).out).toBe('0');
    expect(psql(`select count(*) from public.graph_drafts where responses <> '{}'::jsonb;`).out).toBe('0');
  });

  const COMMIT = 'c'.repeat(40);
  const COMMIT2 = 'd'.repeat(40);
  let loopComment = '';

  it('网页写不进新栏：作者不能自己记确认、改状态时间、记回应；管理员能记回应和改状态（状态时间由数据库记）', () => {
    loopComment = as(LOOP_A, insertComment('这个节点的年份应该再晚几年')).out.split('\n')[0]!;
    expect(loopComment).toMatch(/^[0-9a-f-]{36}$/);
    expect(as(LOOP_A, `update public.comments set author_ack = 'confirmed' where id = '${loopComment}';`).err).toMatch(/permission denied/);
    expect(as(LOOP_A, `update public.comments set status_at = now() where id = '${loopComment}';`).err).toMatch(/permission denied/);
    expect(as(LOOP_A, `update public.comments set resolved_commit = '${COMMIT}' where id = '${loopComment}';`).err).toContain('只有管理员能记下回应');
    expect(as(LOOP_B, `insert into public.comments (target_kind, target_ids, type, body, author_ack) values ('node', '{N001}', '其他', 'x', 'confirmed');`).err).toMatch(/permission denied/);
    // 管理员：改状态、记回应（一次改）
    const r = as(ADMIN, `update public.comments set status = '已采纳', resolved_commit = '${COMMIT}', resolved_focus = '{N001,E002}' where id = '${loopComment}' returning status, status_at is not null, resolved_commit = '${COMMIT}', array_to_string(resolved_focus, ',');`);
    expect(r.err).toBe('');
    expect(r.out).toBe('已采纳|t|t|N001,E002');
    // 回应只记在顶层评论上
    const reply = as(ADMIN, `insert into public.comments (parent_id, body) values ('${loopComment}', '已按这条意见修改') returning id;`).out.split('\n')[0];
    expect(as(ADMIN, `update public.comments set resolved_commit = '${COMMIT}' where id = '${reply}';`).err).toContain('回应只记在顶层评论上');
    expect(as(ADMIN, `update public.comments set resolved_commit = 'abc' where id = '${loopComment}';`).err).toMatch(/comments_resolved_commit/);
  });

  it('作者确认：只有作者本人、只在已采纳或已解决时能点；别人、管理员、没登录的都不行；「还有问题」把状态改回待处理', () => {
    expect(as(LOOP_B, `select public.comment_ack('${loopComment}', 'confirmed');`).err).toContain('只有评论的作者本人能确认');
    expect(as(ADMIN, `select public.comment_ack('${loopComment}', 'confirmed');`).err).toContain('只有评论的作者本人能确认');
    expect(as(null, `select public.comment_ack('${loopComment}', 'confirmed');`).err).toMatch(/permission denied/);
    expect(as(LOOP_A, `select public.comment_ack('${loopComment}', 'maybe');`).err).toContain('只能是');
    // 还有问题：状态回到待处理，记下时间；my_comments 不把作者自己点的算成「状态变了」
    const since = psql(`select now() - interval '1 minute';`).out;
    const d = as(LOOP_A, `select (x ->> 'status') || '|' || (x ->> 'author_ack') from public.comment_ack('${loopComment}', 'disputed') x;`);
    expect(d.err).toBe('');
    expect(d.out).toBe('待处理|disputed');
    expect(as(LOOP_A, `select status_changed from public.my_comments('${since}') where id = '${loopComment}';`).out).toBe('f');
    // 待处理时不能再点
    expect(as(LOOP_A, `select public.comment_ack('${loopComment}', 'confirmed');`).err).toContain('只有「已采纳」或「已解决」');
    // 再改再发布：记下新的提交号时确认清空；已解决也能确认
    expect(as(ADMIN, `update public.comments set status = '已解决', resolved_commit = '${COMMIT2}' where id = '${loopComment}' returning author_ack || '|' || (author_ack_at is null);`).out).toBe('|true');
    expect(as(LOOP_A, `select (x ->> 'status') || '|' || (x ->> 'author_ack') from public.comment_ack('${loopComment}', 'confirmed') x;`).out).toBe('已解决|confirmed');
    // 回复不能确认；删掉的不能确认
    const reply = psql(`select id from public.comments where parent_id = '${loopComment}' limit 1;`).out;
    expect(as(LOOP_A, `select public.comment_ack('${reply}', 'confirmed');`).err).toContain('只有评论的作者本人能确认');
  });

  it('作者确认和全站暂停、限频配合：暂停时不能点；按「修改」限频', () => {
    const c = as(LOOP_B, insertComment('另一条意见')).out.split('\n')[0]!;
    as(ADMIN, `update public.comments set status = '已采纳', resolved_commit = '${COMMIT}' where id = '${c}';`);
    psql(`update public.site_settings set comments_paused = true where id = 1;`);
    expect(as(LOOP_B, `select public.comment_ack('${c}', 'confirmed');`).err).toContain('暂停');
    psql(`update public.site_settings set comments_paused = false where id = 1;`);
    psql(`insert into public.write_log (user_id, kind) select '${LOOP_B}', 'edit' from generate_series(1, 30);`);
    expect(as(LOOP_B, `select public.comment_ack('${c}', 'confirmed');`).err).toContain('太频繁');
    psql(`delete from public.write_log where user_id = '${LOOP_B}';`);
    expect(as(LOOP_B, `select (public.comment_ack('${c}', 'confirmed')) ->> 'author_ack';`).out).toBe('confirmed');
  });

  it('我的评论：只回自己的顶层评论，带最新回复、自某时以来别人的新回复和状态变化；只要有动静的；没登录什么也不回', () => {
    const t0 = psql(`select now();`).out;
    const mine = as(LOOP_A, `select count(*) from public.my_comments();`).out;
    expect(Number(mine)).toBeGreaterThan(0);
    expect(as(LOOP_A, `select count(*) from public.my_comments() where id in (select id from public.comments where author_id <> '${LOOP_A}');`).out).toBe('0');
    expect(as(null, `select count(*) from public.my_comments();`).err).toMatch(/permission denied/);
    expect(as(LOOP_A, `select count(*) from public.my_comments('${t0}', true);`).out).toBe('0');
    // 管理员回复一条、改一次状态：都算新动静；作者自己的回复不算
    as(ADMIN, `insert into public.comments (parent_id, body) values ('${loopComment}', '又改了一处');`);
    as(LOOP_A, `insert into public.comments (parent_id, body) values ('${loopComment}', '我自己补一句');`);
    const r = as(LOOP_A, `select jsonb_array_length(new_replies) || '|' || (new_replies -> 0 ->> 'body') || '|' || (new_replies -> 0 ->> 'by_admin') || '|' || (last_reply ->> 'mine') || '|' || reply_count from public.my_comments('${t0}', true) where id = '${loopComment}';`);
    expect(r.err).toBe('');
    expect(r.out).toBe('1|又改了一处|true|true|3');
    expect(as(LOOP_A, `select resolved_commit = '${COMMIT2}' from public.my_comments() where id = '${loopComment}';`).out).toBe('t');
  });

  it('看过的时刻：只能记、读自己的；不能记到将来；只往后挪', () => {
    expect(as(LOOP_A, `select public.my_updates_seen() is null;`).out).toBe('t');
    expect(as(LOOP_A, `select public.my_updates_mark_seen() <= now();`).out).toBe('t');
    expect(as(LOOP_A, `select public.my_updates_mark_seen(now() + interval '1 day') <= now();`).out).toBe('t');
    expect(as(LOOP_A, `select public.my_updates_mark_seen('2020-01-01') > '2020-01-02';`).out).toBe('t');
    expect(as(LOOP_B, `select public.my_updates_seen() is null;`).out).toBe('t');
    expect(as(null, `select public.my_updates_mark_seen();`).err).toMatch(/permission denied/);
    expect(as(LOOP_A, `select count(*) from app_private.comment_seen;`).err).toMatch(/permission denied/);
    expect(asService(`select count(*) from app_private.comment_seen;`).err).toMatch(/permission denied/);
  });

  it('草稿的回应设置：只有管理员能写，只写进行中的草稿、版本对上才写；格式不对被拒；草稿的 JSON 带上它', () => {
    const rev = as(ADMIN, `select (public.graph_draft_save('', '[]'::jsonb, '回应测试', '{${loopComment}}', null)) ->> 'rev';`).out;
    const set = (who: string | null, body: string, r = rev) => as(who, `select (public.graph_draft_set_responses(${r}, '${body}'::jsonb)) -> 'responses';`);
    const ok = set(ADMIN, `{"${loopComment}": {"status": "已解决", "text": "改好了：{链接}"}}`);
    expect(ok.err).toBe('');
    expect(JSON.parse(ok.out)).toEqual({ [loopComment]: { status: '已解决', text: '改好了：{链接}' } });
    expect(as(ADMIN, `select (public.graph_draft_current()) -> 'responses' -> '${loopComment}' ->> 'status';`).out).toBe('已解决');
    expect(set(ADMIN, '{}').err).toContain('draft_conflict');
    const next = String(Number(rev) + 1);
    expect(set(LOOP_A, '{}', next).err).toContain('not_admin');
    expect(set(ADMIN, `{"${loopComment}": {"status": "不采纳"}}`, next).err).toContain('回应的设置不对');
    expect(set(ADMIN, `{"x": {}}`, next).err).toContain('回应的设置不对');
    expect(set(ADMIN, `{"${loopComment}": {"text": 1}}`, next).err).toContain('回应的设置不对');
    expect(set(ADMIN, `{"${loopComment}": {"other": "x"}}`, next).err).toContain('回应的设置不对');
    expect(set(ADMIN, `{"${loopComment}": {"focus": "N1"}}`, next).err).toContain('回应的设置不对');
    expect(set(ADMIN, `{"${loopComment}": {"focus": [1]}}`, next).err).toContain('回应的设置不对');
    expect(set(ADMIN, `{"${loopComment}": {"status": "已采纳", "focus": ["N1", "E2"]}}`, next).err).toBe('');
    const next2 = String(Number(next) + 1);
    expect(as(ADMIN, `select count(*) from public.graph_draft_list() x where x ? 'responses';`).out).not.toBe('0');
    expect(as(ADMIN, `select (public.graph_draft_close('discarded', ${next2})) ->> 'status';`).out).toBe('discarded');
  });

  // ---------------------------------------------------------------- 第七份迁移：审核台的标记和抽查意见

  const ADMIN2 = '12121212-1212-4121-8121-121212121212';
  const fp = (c: string) => c.repeat(22).slice(0, 22);
  const save = (who: string | null, marks: unknown[]) => as(who, `select public.review_marks_save('${JSON.stringify(marks)}'::jsonb);`);
  const get = (who: string | null, fps: string[], records: string[] = []) => as(who, `select public.review_get('{${fps.join(',')}}', '{${records.join(',')}}');`);
  const mark = (f: string, verdict: string | null, extra: Record<string, unknown> = {}) => ({ fingerprint: f, record: 'N9', scope: 'card', verdict, note: '', source_kind: 'draft', source_ref: '7', ...extra });

  it('第七份迁移：在前六份之上执行、重复执行都不报错；已有的评论、草稿、钥匙一点不变；空库一到七依次跑也行', () => {
    const snap = () =>
      psql(`select count(*) || '|' || string_agg(id::text || status || body || author_ack, ',' order by id) from public.comments;
            select string_agg(id || status || rev || note, ',' order by id) from public.graph_drafts;
            select string_agg(key_hash || coalesce(revoked_at::text, ''), ',' order by id) from app_private.admin_keys;`).out;
    const before = snap();
    expect(runFile(FILES[6]!).err).toBe('');
    expect(runFile(FILES[6]!).err).toBe('');
    expect(snap()).toBe(before);
    expect(psql(`create database fresh7;`).err).toBe('');
    expect(psql(STUB, 'fresh7').err).toBe('');
    expect(runMigrations('fresh7').err).toBe('');
    expect(runFile(FILES[6]!, 'fresh7').err).toBe('');
    expect(psql(`select count(*) from pg_tables where schemaname = 'public' and tablename in ('review_marks', 'review_hints');`, 'fresh7').out).toBe('2');
    expect(psql(`select count(*) from pg_proc where proname in ('review_get', 'review_marks_save', 'review_hint_delete', 'admin_review_get', 'admin_review_by_source', 'admin_review_hints_add');`, 'fresh7').out).toBe('6');
    psql(`insert into auth.users (id, email) values ('${ADMIN2}', 'second@example.org'); insert into public.admins (user_id, note) values ('${ADMIN2}', '第二位审核员');`);
  });

  it('第七份的表和函数：没登录的、登录的非管理员读不到、写不进、调不了；服务端密钥直接碰表也不行，只能经三个凭钥匙的函数', () => {
    for (const t of ['review_marks', 'review_hints']) {
      expect(as(null, `select count(*) from public.${t};`).err, `没登录读 ${t}`).toMatch(/permission denied/);
      expect(as(GUEST, `select count(*) from public.${t};`).out, `游客读 ${t}`).toBe('0');
      expect(asService(`select count(*) from public.${t};`).err, `服务端读 ${t}`).toMatch(/permission denied/);
    }
    expect(as(GUEST, `insert into public.review_marks (fingerprint, verdict, source_kind) values ('${fp('a')}', 'ok', 'draft');`).err).toMatch(/row-level security/);
    expect(as(GUEST, `insert into public.review_hints (fingerprint, record, grade, reason, source_kind) values ('${fp('a')}', 'E1', 'weak', '弱', 'draft');`).err).toMatch(/permission denied/);
    expect(as(ADMIN, `insert into public.review_hints (fingerprint, record, grade, reason, source_kind) values ('${fp('a')}', 'E1', 'weak', '弱', 'draft');`).err).toMatch(/permission denied/);
    for (const f of [`public.review_get('{}')`, `public.review_marks_save('[]'::jsonb)`, `public.review_hint_delete(1)`]) {
      expect(as(GUEST, `select ${f};`).err, `游客调 ${f}`).toMatch(/not_admin/);
      expect(as(null, `select ${f};`).err, `没登录调 ${f}`).toMatch(/permission denied/);
    }
    for (const who of [null, GUEST, ADMIN]) {
      for (const f of [`public.admin_review_get('${AK}', '{}')`, `public.admin_review_by_source('${AK}', 'pr', '{10}')`, `public.admin_review_hints_add('${AK}', '[]'::jsonb)`]) {
        expect(as(who, `select ${f};`).err, `${who} 调 ${f}`).toMatch(/permission denied/);
      }
    }
  });

  it('标记：管理员经 review_marks_save 存自己的（新建、改主意就更新、不标也没说明就删掉）；一个人对一个指纹只有一条；库里更新的不被旧的盖', () => {
    const r = save(ADMIN, [mark(fp('a'), 'ok'), mark(fp('b'), 'problem', { note: '年份不对', scope: 'record', record: 'E5' }), mark(fp('c'), null, { note: '只写了说明' })]);
    expect(r.err).toBe('');
    expect(JSON.parse(r.out)).toHaveLength(3);
    expect(save(ADMIN, [mark(fp('a'), 'unsure')]).err).toBe(''); // 改主意
    expect(psql(`select count(*) || '|' || string_agg(verdict, ',') from public.review_marks where fingerprint = '${fp('a')}';`).out).toBe('1|unsure');
    // 本机先存着的旧标记传上来：库里那条更新，不盖
    expect(save(ADMIN, [mark(fp('a'), 'ok', { updated_at: '2020-01-01T00:00:00Z' })]).err).toBe('');
    expect(psql(`select verdict from public.review_marks where fingerprint = '${fp('a')}';`).out).toBe('unsure');
    // 不标、也没说明：删掉
    expect(save(ADMIN, [mark(fp('c'), null)]).err).toBe('');
    expect(psql(`select count(*) from public.review_marks where fingerprint = '${fp('c')}';`).out).toBe('0');
    // 格式不对被拒：指纹、标记、说明太长、来源
    expect(save(ADMIN, [mark('not-a-fingerprint', 'ok')]).ok).toBe(false);
    expect(save(ADMIN, [mark(fp('d'), 'great')]).ok).toBe(false);
    expect(save(ADMIN, [mark(fp('d'), 'ok', { note: '字'.repeat(501) })]).ok).toBe(false);
    expect(save(ADMIN, [mark(fp('d'), 'ok', { source_kind: 'email' })]).ok).toBe(false);
    expect(as(ADMIN, `select public.review_marks_save('{"x":1}'::jsonb);`).err).toContain('review_bad_marks');
  });

  it('标记：几个管理员各标各的，review_get 看得到别人标了什么；谁也改不了、删不了别人的（经函数、直接改表都不行）', () => {
    expect(save(ADMIN2, [mark(fp('a'), 'problem', { note: '我觉得不对' })]).err).toBe('');
    const seen = JSON.parse(get(ADMIN, [fp('a'), fp('b')]).out) as { me: string; marks: { reviewer: string; verdict: string; mine: boolean; reviewer_label: string }[]; hints: unknown[] };
    expect(seen.me).toBe(ADMIN);
    expect(seen.marks.map((m) => [m.verdict, m.mine, m.reviewer_label]).sort()).toEqual([
      ['problem', false, '第二位审核员'],
      ['problem', true, '测试管理员'],
      ['unsure', true, '测试管理员'],
    ]);
    // ADMIN2 的 review_marks_save 只会写到 ADMIN2 自己名下：ADMIN 的那条不变
    expect(psql(`select verdict from public.review_marks where reviewer = '${ADMIN}' and fingerprint = '${fp('a')}';`).out).toBe('unsure');
    // 直接改表、删表：行级权限只放自己的
    expect(as(ADMIN2, `update public.review_marks set verdict = 'ok' where reviewer = '${ADMIN}' returning id;`).out).toBe('');
    expect(as(ADMIN2, `delete from public.review_marks where reviewer = '${ADMIN}' returning id;`).out).toBe('');
    expect(as(ADMIN2, `insert into public.review_marks (reviewer, fingerprint, verdict, source_kind) values ('${ADMIN}', '${fp('e')}', 'ok', 'pr');`).err).toMatch(/row-level security/);
    expect(as(ADMIN2, `update public.review_marks set reviewer = '${ADMIN}' where reviewer = '${ADMIN2}';`).err).toMatch(/row-level security/);
    expect(psql(`select count(*) from public.review_marks where reviewer = '${ADMIN}';`).out).toBe('2');
    // 被移出 admins 的：标记还在，标成「已不是管理员」，自己再也读写不了
    psql(`delete from public.admins where user_id = '${ADMIN2}';`);
    expect(save(ADMIN2, [mark(fp('a'), 'ok')]).err).toContain('not_admin');
    expect((JSON.parse(get(ADMIN, [fp('a')]).out) as { marks: { reviewer_label: string }[] }).marks.map((m) => m.reviewer_label)).toContain('（已不是管理员）');
    psql(`insert into public.admins (user_id, note) values ('${ADMIN2}', '第二位审核员');`);
  });

  it('按来源读（助手读 PR 的意见）：只回有问题、拿不准、只写了说明的；几个编号一起读；写明谁标的；作废的钥匙、不认识的来源、编号给太多都不行', () => {
    const pr = (f: string, verdict: string | null, ref: string, extra = {}) => mark(f, verdict, { source_kind: 'pr', source_ref: ref, record: `E${ref}`, ...extra });
    expect(save(ADMIN, [pr(fp('1'), 'problem', '10', { note: '不成立' }), pr(fp('2'), 'ok', '10'), pr(fp('3'), 'ok', '10', { note: '没问题，但要记一句' }), pr(fp('4'), null, '9', { note: '只写了说明' }), pr(fp('5'), 'unsure', '8')]).err).toBe('');
    expect(save(ADMIN2, [pr(fp('1'), 'unsure', '10')]).err).toBe('');
    const add = [{ fingerprint: fp('1'), record: 'E10', grade: 'weak', reason: '弱', source_kind: 'pr', source_ref: '10' }];
    expect(asService(`select public.admin_review_hints_add('${AK}', '${JSON.stringify(add)}'::jsonb);`).out).toBe('1');
    const by = (kind: string, refs: string) => asService(`select public.admin_review_by_source('${AK}', '${kind}', '{${refs}}');`);
    type R = { me: string; marks: { fingerprint: string; verdict: string | null; reviewer_label: string; mine: boolean }[]; hints: { record: string }[]; marks_total: number; hints_total: number };
    const r = JSON.parse(by('pr', '10,9').out) as R;
    expect(r.marks.map((m) => `${m.fingerprint[0]} ${m.verdict} ${m.reviewer_label} ${m.mine}`).sort()).toEqual(['1 problem 测试管理员 true', '1 unsure 第二位审核员 false', '3 ok 测试管理员 true', '4 null 测试管理员 true']);
    expect([r.me, r.marks_total, r.hints_total, r.hints.map((h) => h.record)]).toEqual([ADMIN, 4, 1, ['E10']]);
    expect((JSON.parse(by('version', '10').out) as R).marks).toEqual([]);
    expect(asService(`select public.admin_review_by_source('${AK2}', 'pr', '{10}');`).err).toContain('admin_key_invalid');
    expect(by('email', '10').err).toContain('review_bad_source');
    expect(by('pr', '').err).toContain('review_too_many');
    expect(by('pr', Array.from({ length: 201 }, (_, i) => i).join(',')).err).toContain('review_too_many');
    // 收拾掉，后面的测试按原来的条数数
    psql(`delete from public.review_marks where source_kind = 'pr'; delete from public.review_hints;`);
  });

  it('标记按指纹认：内容改过（指纹变了）就回到没审，review_get 另回「你以前标过，后来又改了」的旧标记', () => {
    const r = JSON.parse(get(ADMIN, [fp('z')], ['N9', 'E5']).out) as { marks: unknown[]; stale: { record: string; verdict: string }[] };
    expect(r.marks).toEqual([]);
    expect(r.stale.map((x) => `${x.record}:${x.verdict}`).sort()).toEqual(['E5:problem', 'N9:unsure']);
    // 指纹还在这批里的不算旧的
    const r2 = JSON.parse(get(ADMIN, [fp('a'), fp('b')], ['N9', 'E5']).out) as { stale: unknown[] };
    expect(r2.stale).toEqual([]);
  });

  it('抽查意见：只有接入点凭有效的管理员钥匙能加（AI 可以提意见，没有写标记的函数）；作废的钥匙不行；管理员能读、能删', () => {
    const hints = [{ fingerprint: fp('b'), record: 'E5', grade: 'invalid', reason: '前提说不通', issue: '方向反了', source_kind: 'draft', source_ref: '7' }];
    expect(asService(`select public.admin_review_hints_add('${AK}', '${JSON.stringify(hints)}'::jsonb);`).out).toBe('1');
    expect(asService(`select public.admin_review_hints_add('${AK2}', '${JSON.stringify(hints)}'::jsonb);`).err).toContain('admin_key_invalid');
    expect(asService(`select public.admin_review_hints_add('${AK}', '${JSON.stringify([{ ...hints[0], grade: 'maybe' }])}'::jsonb);`).ok).toBe(false);
    expect(asService(`select public.admin_review_hints_add('${AK}', '${JSON.stringify([{ ...hints[0], reason: '' }])}'::jsonb);`).ok).toBe(false);
    const viaKey = JSON.parse(asService(`select public.admin_review_get('${AK}', '{${fp('a')},${fp('b')}}');`).out) as { me: string; marks: unknown[]; hints: { record: string; grade: string }[] };
    expect(viaKey.me).toBe(ADMIN);
    expect(viaKey.marks).toHaveLength(3);
    expect(viaKey.hints.map((h) => `${h.record}:${h.grade}`)).toEqual(['E5:invalid']);
    expect(asService(`select public.admin_review_get('${AK2}', '{}');`).err).toContain('admin_key_invalid');
    expect(psql(`select author from public.review_hints;`).out).toBe(ADMIN);
    // 接入点能调的函数里没有写标记的
    expect(psql(`select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'admin\\_review%' and p.prosrc ~* 'insert into public.review_marks|update public.review_marks';`).out).toBe('0');
    const id = psql(`select id from public.review_hints limit 1;`).out;
    expect(as(GUEST, `select public.review_hint_delete(${id});`).err).toContain('not_admin');
    expect(as(ADMIN2, `select public.review_hint_delete(${id});`).out).toBe('t');
    expect(psql(`select count(*) from public.review_hints;`).out).toBe('0');
  });

  // ---------------------------------------------------------------- 第八份：次数限制的开关

  it('第八份迁移：在前七份之上执行、重复执行都不报错；已有的评论、表态、标记一点不变；空库一到八依次跑也行；重复执行不会把打开的开关关回去', () => {
    const snap = () =>
      psql(`select count(*), max(updated_at), md5(string_agg(id || body || status, ',' order by id)) from public.comments; select count(*), max(updated_at) from public.reactions; select count(*) from public.review_marks; select comments_paused, invite_only from public.site_settings; select per_ip_hour, per_ip_day, global_day from app_private.agent_config;`).out;
    const before = snap();
    expect(runFile(FILES[7]!).err).toBe('');
    expect(runFile(FILES[7]!).err).toBe('');
    expect(snap()).toBe(before);
    expect(psql(`select rate_limited from public.site_settings;`).out).toBe('f');
    psql(`update public.site_settings set rate_limited = true;`);
    expect(runFile(FILES[7]!).err).toBe('');
    expect(psql(`select rate_limited from public.site_settings;`).out).toBe('t');
    psql(`update public.site_settings set rate_limited = false;`);
    psql(`create database fresh8;`);
    expect(psql(STUB, 'fresh8').err).toBe('');
    expect(runMigrations('fresh8').err).toBe('');
    expect(psql(`select rate_limited from public.site_settings;`, 'fresh8').out).toBe('f');
  });

  it('开关关着（平时）：游客写评论、表态、改评论都不限次数，也不留写入记录；别的规矩照旧（字数、暂停、只能改自己的）', () => {
    const many = (n: number, sql: string) => as(FREE_A, Array(n).fill(sql).join('\n'));
    expect(many(70, insertComment('不限次数')).err).toBe('');
    expect(as(FREE_A, `select public.react('node', array['N' || g], '合理') from generate_series(1, 320) g;`).err).toBe('');
    const id = as(FREE_A, insertComment('要改很多次')).out.split('\n')[0]!;
    expect(as(FREE_A, Array.from({ length: 110 }, (_, k) => `update public.comments set body = '第 ${k} 次改' where id = '${id}';`).join('\n')).err).toBe('');
    expect(psql(`select count(*) from public.write_log where user_id = '${FREE_A}';`).out).toBe('0');
    expect(as(FREE_A, insertComment('长'.repeat(2001))).ok).toBe(false);
    expect(as(FREE_B, `update public.comments set body = '改别人的' where id = '${id}' returning id;`).out).toBe('');
    as(ADMIN, `update public.site_settings set comments_paused = true;`);
    expect(as(FREE_A, insertComment('暂停时写')).err).toContain('暂停');
    as(ADMIN, `update public.site_settings set comments_paused = false;`);
  });

  it('开关只有管理员能动：游客、没登录的改不了；打开以后照原来的数限，从打开那一刻起算；管理员自己不受限；关掉又放开', () => {
    expect(as(FREE_B, `update public.site_settings set rate_limited = true returning id;`).out).toBe('');
    expect(as(null, `update public.site_settings set rate_limited = true returning id;`).ok).toBe(false);
    expect(as(null, `select rate_limited from public.site_settings;`).out).toBe('f'); // 谁都读得到
    expect(as(ADMIN, `update public.site_settings set rate_limited = true returning rate_limited;`).out).toBe('t');
    // 刚才已经写了七十多条，开关打开以前的不算
    expect(as(FREE_A, Array(10).fill(insertComment('打开以后')).join('\n')).err).toBe('');
    expect(as(FREE_A, insertComment('第 11 条')).err).toContain('每 10 分钟最多 10 次');
    expect(as(ADMIN, Array(12).fill(insertComment('管理员')).join('\n')).err).toBe('');
    expect(as(ADMIN, `update public.site_settings set rate_limited = false returning rate_limited;`).out).toBe('f');
    expect(as(FREE_A, insertComment('又能写了')).err).toBe('');
  });

  it('接入点新建身份：开关关着不数个数、照样记一笔；打开以后按配置那一行限', () => {
    const claim = (ip: string) => asService(`select public.agent_signup_claim('${ip}');`).out;
    psql(`delete from app_private.agent_signups;`);
    for (let i = 0; i < 8; i++) expect(claim('203.0.113.9')).toBe('ok');
    expect(psql(`select count(*) from app_private.agent_signups;`).out).toBe('8');
    psql(`update public.site_settings set rate_limited = true;`);
    expect(claim('203.0.113.9')).toBe('ip_hour');
    expect(claim('203.0.113.10')).toBe('ok');
    psql(`update public.site_settings set rate_limited = false;`);
    expect(claim('203.0.113.9')).toBe('ok');
  });
});
