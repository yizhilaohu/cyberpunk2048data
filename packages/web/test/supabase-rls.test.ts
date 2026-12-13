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

/** Supabase 才有的最小桩。auth.uid() 的写法照 Supabase 的。 */
const STUB = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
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

let dir = '';
let port = 0;

interface Result {
  ok: boolean;
  out: string;
  err: string;
}

function psql(sql: string): Result {
  const r = spawnSync(join(BIN!, 'psql'), ['-h', dir, '-p', String(port), '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'], { input: sql, encoding: 'utf8' });
  return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
}

/** 以某个身份执行：uid 为 null 是没登录（anon），否则是登录的人（authenticated）。 */
function as(uid: string | null, sql: string): Result {
  const role = uid ? 'authenticated' : 'anon';
  return psql(`begin;\nset local role ${role};\nselect set_config('request.jwt.claim.sub', '${uid ?? ''}', true) \\g /dev/null\n${sql}\ncommit;`);
}

/** 以邮箱注册用户的身份执行：照 Supabase 密码登录后的令牌内容设 request.jwt.claims（不是匿名、有邮箱）。 */
function asEmailUser(sql: string): Result {
  const claims = JSON.stringify({ sub: EMAIL_USER, role: 'authenticated', aud: 'authenticated', email: 'someone@example.org', is_anonymous: false, aal: 'aal1', amr: [{ method: 'password', timestamp: 1765620000 }] });
  return psql(`begin;\nset local role authenticated;\nselect set_config('request.jwt.claims', '${claims}', true) \\g /dev/null\n${sql}\ncommit;`);
}

function runMigrations(): Result {
  const files = readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    const r = psql(readFileSync(join(MIGRATIONS, f), 'utf8'));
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
    const stub = psql(STUB);
    if (!stub.ok) throw new Error(stub.err);
    psql(`insert into auth.users (id, is_anonymous) values ('${GUEST}', true), ('${OTHER}', true), ('${SPAMMER}', true); insert into auth.users (id, email) values ('${ADMIN}', 'admin@example.org'), ('${EMAIL_USER}', 'someone@example.org');`);
  });

  afterAll(() => {
    if (!dir) return;
    try {
      execFileSync(join(BIN!, 'pg_ctl'), ['-D', join(dir, 'data'), '-m', 'immediate', '-w', 'stop'], { stdio: 'ignore' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('迁移脚本连续执行两次都不报错', () => {
    const first = runMigrations();
    expect(first.err).toBe('');
    expect(first.ok).toBe(true);
    const second = runMigrations();
    expect(second.err).toBe('');
    expect(second.ok).toBe(true);
    // 管理员只能由数据库的主人加（项目负责人在 SQL 编辑器里加）。
    expect(psql(`insert into public.admins (user_id, note) values ('${ADMIN}', '测试管理员');`).ok).toBe(true);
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
});
