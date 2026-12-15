-- 评论的第四份迁移（2026-12-16）：远程接入点——访客把一个网址交给自己的 AI 助手就能读图、写评论。
-- 在已经执行过前三份的库上追加执行；空库上一、二、三、四依次执行也行。
-- 整个文件可以一次贴进 Supabase 的 SQL 编辑器执行；重复执行不报错；不动已有的评论、表态和它们的规则。
-- 不要再执行前三份。
--
-- 这一份加的（只给接入点那个 Edge Function 用，网页用不到）：
--   1. 「钥匙 ↔ 身份」这本账 app_private.agent_identities：专属网址里的钥匙只存散列（SHA-256，十六进制）；
--      对应一个普通的游客身份（匿名用户）；会话缓存是用钥匙加密过的一段密文（库里没有钥匙，解不开）；
--      还有创建时间、最后一次续期和最后一次使用的时间。
--   2. 新建身份的记录 app_private.agent_signups：只为限频用。来访 IP 只存加盐的散列，超过保留期（2 天）的在下一次新建时清掉。
--   3. 配置 app_private.agent_config（只有一行）：盐、每个 IP 每小时和每天能新建几个身份、全站每天能新建几个。
--      要调数值，在 SQL 编辑器里改这一行就行，例如：update app_private.agent_config set global_day = 500;
--   4. 四个函数（public 模式，接口上能调到）：只有服务端密钥（service_role）能调，没登录的和登录的都调不了。
--
-- 三张表都在 app_private 模式里（接口上本来就看不到），打开了行级权限、没有任何策略，并且收回了全部授权：
-- 网页的两种身份（没登录的 anon、登录的 authenticated）读不到也写不了。
-- 写评论、表态仍然只能用游客自己的令牌，走原来的行级权限、限频和暂停开关；这里的函数碰不到评论和表态。

-- ---------------------------------------------------------------- 1. 表

create table if not exists app_private.agent_config (
  id int primary key default 1 check (id = 1),
  -- 给来访 IP 做散列用的盐：建表时随机生成，只在库里。
  ip_salt text not null check (length(ip_salt) >= 32),
  per_ip_hour int not null default 5 check (per_ip_hour >= 0),
  per_ip_day int not null default 20 check (per_ip_day >= 0),
  global_day int not null default 300 check (global_day >= 0),
  -- 新建身份的记录留多久：至少一天（要数「最近 24 小时」），最多两天。
  keep interval not null default interval '2 days' check (keep >= interval '1 day' and keep <= interval '2 days')
);

insert into app_private.agent_config (id, ip_salt)
values (1, replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
on conflict (id) do nothing;

create table if not exists app_private.agent_identities (
  key_hash text primary key check (key_hash ~ '^[0-9a-f]{64}$'),
  user_id uuid not null unique,
  session_box text not null check (length(session_box) between 1 and 12000),
  created_at timestamptz not null default now(),
  refreshed_at timestamptz not null default now(),
  last_used_at timestamptz not null default now()
);

create table if not exists app_private.agent_signups (
  id bigint generated always as identity primary key,
  ip_hash text not null check (ip_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now()
);
create index if not exists agent_signups_ip on app_private.agent_signups (ip_hash, created_at);
create index if not exists agent_signups_at on app_private.agent_signups (created_at);

alter table app_private.agent_config enable row level security;
alter table app_private.agent_identities enable row level security;
alter table app_private.agent_signups enable row level security;

revoke all on app_private.agent_config from public, anon, authenticated, service_role;
revoke all on app_private.agent_identities from public, anon, authenticated, service_role;
revoke all on app_private.agent_signups from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------- 2. 函数（只有服务端密钥能调）

-- 按钥匙的散列找身份。顺手记「最后使用时间」（一小时内不重复写）。
create or replace function public.agent_identity_get(p_key_hash text)
returns table (user_id uuid, session_box text)
language plpgsql
security definer
set search_path = ''
as $$
begin
  update app_private.agent_identities i set last_used_at = now()
  where i.key_hash = p_key_hash and i.last_used_at < now() - interval '1 hour';
  return query select i.user_id, i.session_box from app_private.agent_identities i where i.key_hash = p_key_hash;
end;
$$;

-- 新建身份之前先来这里占一个名额。回 'ok' 才能建；超了回是哪一道：
--   'global_day' 全站最近 24 小时建满了；'ip_day' 这个 IP 最近 24 小时建满了；'ip_hour' 这个 IP 最近一小时建满了。
-- 来访 IP 只在这里用一下：存下来的是加盐的散列。拿不到 IP 的（空串）算同一个来源，一起限。
create or replace function public.agent_signup_claim(p_ip text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  c app_private.agent_config;
  h text;
  n int;
begin
  select * into strict c from app_private.agent_config where id = 1;
  -- 一次只让一个请求数数和占名额，免得同时来的几个都数到「还没满」。
  perform pg_advisory_xact_lock(hashtext('qidian.agent_signup_claim'));
  delete from app_private.agent_signups s where s.created_at < now() - c.keep;
  h := encode(sha256(convert_to(c.ip_salt || '|' || coalesce(btrim(p_ip), ''), 'UTF8')), 'hex');
  select count(*) into n from app_private.agent_signups s where s.created_at > now() - interval '1 day';
  if n >= c.global_day then return 'global_day'; end if;
  select count(*) into n from app_private.agent_signups s where s.ip_hash = h and s.created_at > now() - interval '1 day';
  if n >= c.per_ip_day then return 'ip_day'; end if;
  select count(*) into n from app_private.agent_signups s where s.ip_hash = h and s.created_at > now() - interval '1 hour';
  if n >= c.per_ip_hour then return 'ip_hour'; end if;
  insert into app_private.agent_signups (ip_hash) values (h);
  return 'ok';
end;
$$;

-- 记下或更新一把钥匙的身份和会话缓存。回这把钥匙现在对应的那一行：
--   这把钥匙还没有身份：记下，created 为 true；
--   已经有、而且是同一个身份：换成新的会话缓存（续期之后存回来）；
--   已经有、但是另一个身份（两个请求同时第一次写）：不动，回已有的那一行，调用方改用它。
create or replace function public.agent_identity_put(p_key_hash text, p_user_id uuid, p_session_box text)
returns table (user_id uuid, session_box text, created boolean)
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into app_private.agent_identities (key_hash, user_id, session_box)
  values (p_key_hash, p_user_id, p_session_box)
  on conflict (key_hash) do nothing;
  if found then
    return query select p_user_id, p_session_box, true;
    return;
  end if;
  update app_private.agent_identities i
  set session_box = p_session_box, refreshed_at = now(), last_used_at = now()
  where i.key_hash = p_key_hash and i.user_id = p_user_id;
  return query select i.user_id, i.session_box, false from app_private.agent_identities i where i.key_hash = p_key_hash;
end;
$$;

-- 给项目负责人自查用的几个数（也只有服务端密钥和数据库的主人能调）。
create or replace function public.agent_stats()
returns table (identities bigint, used_last_day bigint, signups_last_day bigint, signups_last_hour bigint)
language sql
security definer
set search_path = ''
as $$
  select
    (select count(*) from app_private.agent_identities),
    (select count(*) from app_private.agent_identities i where i.last_used_at > now() - interval '1 day'),
    (select count(*) from app_private.agent_signups s where s.created_at > now() - interval '1 day'),
    (select count(*) from app_private.agent_signups s where s.created_at > now() - interval '1 hour');
$$;

revoke all on function public.agent_identity_get(text) from public, anon, authenticated;
revoke all on function public.agent_signup_claim(text) from public, anon, authenticated;
revoke all on function public.agent_identity_put(text, uuid, text) from public, anon, authenticated;
revoke all on function public.agent_stats() from public, anon, authenticated;
grant execute on function public.agent_identity_get(text) to service_role;
grant execute on function public.agent_signup_claim(text) to service_role;
grant execute on function public.agent_identity_put(text, uuid, text) to service_role;
grant execute on function public.agent_stats() to service_role;

notify pgrst, 'reload schema';
