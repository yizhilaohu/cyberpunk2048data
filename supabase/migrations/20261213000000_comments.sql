-- 奇点纪元图谱：评论、表态、管理员、全站开关、限频。
--
-- 整个文件可以一次贴进 Supabase 的 SQL 编辑器执行；重复执行不报错，也不会删已有的数据。
-- 真正的把关都在这里：行级权限（谁能读、谁能写）、触发器（哪些栏能改、限频）、约束（长度）。
-- 网页上的检查只是为了体验，绕过网页直接调接口也过不了这里。
--
-- 身份：游客用 Supabase 的匿名登录，管理员用邮箱加密码登录，两者在数据库里都是 authenticated 角色；
-- 是不是管理员只看 public.admins 表里有没有这个人。没登录的访客是 anon 角色，只能读。

-- ---------------------------------------------------------------- 私有模式：辅助函数放这里，不会被接口当成可调用的函数暴露出去

create schema if not exists app_private;
revoke all on schema app_private from public;
grant usage on schema app_private to anon, authenticated;

-- ---------------------------------------------------------------- 表

-- 管理员：由项目负责人在 Supabase 后台建好账号后，把账号的编号加进来。任何人都不能从网页往这里写。
create table if not exists public.admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  note text not null default '' check (char_length(note) <= 100),
  created_at timestamptz not null default now()
);

-- 全站开关：只有一行。默认都关。
create table if not exists public.site_settings (
  id smallint primary key default 1 check (id = 1),
  -- 暂停所有评论和表态（管理员不受影响）。
  comments_paused boolean not null default false,
  -- 只允许持邀请码的人评论和表态（邀请码这一段只有表和开关，没有界面）。
  invite_only boolean not null default false,
  updated_at timestamptz not null default now()
);
insert into public.site_settings (id) values (1) on conflict (id) do nothing;

-- 邀请码和用过邀请码的人（只留字段，界面以后再做）。
create table if not exists public.invite_codes (
  code text primary key check (char_length(code) between 6 and 64),
  label text not null default '' check (char_length(label) <= 40),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.invitees (
  user_id uuid primary key references auth.users (id) on delete cascade,
  code text not null references public.invite_codes (code),
  created_at timestamptz not null default now()
);

-- 文本数组里每一项都不空、不超过 maxlen 个字。
create or replace function app_private.text_items_ok(items text[], maxlen int)
returns boolean
language sql
immutable
set search_path = pg_catalog
as $$
  select coalesce(bool_and(char_length(x) between 1 and maxlen), true) from unnest(items) as x
$$;

-- 对象的规范写法：类型加编号；一组节点的编号去重、排好序后用逗号连起来。
create or replace function app_private.target_key_of(kind text, ids text[])
returns text
language sql
immutable
set search_path = pg_catalog
as $$
  select kind || ':' || coalesce((select string_agg(x, ',' order by x collate "C") from (select distinct x from unnest(ids) as x) as d), '')
$$;

-- 评论。永远挂在编号上（target_kind + target_ids），并记下当时的数据版本。
create table if not exists public.comments (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  target_kind text not null check (target_kind in ('node', 'edge', 'ending', 'direction', 'group')),
  target_ids text[] not null,
  -- 由触发器按 target_kind 和 target_ids 算出来，查某个对象的评论用它。
  target_key text not null,
  -- 对象的主方向（写入时由网页带上，只用于筛选）。
  target_directions text[] not null default '{}',
  -- 回复只有一层：回复的 parent_id 指向一条顶层评论。
  parent_id uuid references public.comments (id) on delete cascade,
  -- 顶层评论必须有类型，回复没有类型。
  type text check (type in ('修改建议', '质疑', '年份偏早', '年份偏晚', '疑似重复', '建议新增', '补充文献', '其他')),
  body text not null,
  nickname text not null default '',
  author_directions text[] not null default '{}',
  data_version text not null default '',
  status text not null default '待处理' check (status in ('待处理', '已采纳', '不采纳', '已解决')),
  hidden boolean not null default false,
  -- 软删除：删了以后内容清空，有回复时网页上显示「已删除」占位。
  deleted boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  edited_at timestamptz,
  constraint comments_body_len check (case when deleted then body = '' else char_length(body) between 1 and 2000 end),
  constraint comments_nickname_len check (char_length(nickname) <= 24),
  constraint comments_author_directions check (cardinality(author_directions) <= 30 and app_private.text_items_ok(author_directions, 40)),
  constraint comments_target_directions check (cardinality(target_directions) <= 50 and app_private.text_items_ok(target_directions, 40)),
  constraint comments_target_ids check (
    app_private.text_items_ok(target_ids, 40)
    and case when target_kind = 'group' then cardinality(target_ids) between 2 and 50 else cardinality(target_ids) = 1 end
  ),
  constraint comments_target_key_len check (char_length(target_key) <= 2100),
  constraint comments_version_len check (char_length(data_version) <= 64),
  constraint comments_type_top check ((parent_id is null) = (type is not null))
);

create index if not exists comments_target_key_idx on public.comments (target_key, created_at);
create index if not exists comments_created_idx on public.comments (created_at desc);
create index if not exists comments_parent_idx on public.comments (parent_id);
create index if not exists comments_author_idx on public.comments (author_id);
create index if not exists comments_target_ids_idx on public.comments using gin (target_ids);

-- 表态：每人对每个对象一票（合理或存疑），可改可撤。只能经下面的 react() 函数写。
create table if not exists public.reactions (
  user_id uuid not null references auth.users (id) on delete cascade,
  target_key text not null check (char_length(target_key) <= 2100),
  target_kind text not null check (target_kind in ('node', 'edge', 'ending', 'direction', 'group')),
  value text not null check (value in ('合理', '存疑')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, target_key)
);

create index if not exists reactions_target_idx on public.reactions (target_key);

-- 限频用的写入记录：谁、写了什么、什么时候。没有人能从接口读写它。
create table if not exists public.write_log (
  user_id uuid not null,
  kind text not null,
  at timestamptz not null default now()
);

create index if not exists write_log_user_idx on public.write_log (user_id, kind, at);

-- ---------------------------------------------------------------- 辅助函数

-- 当前登录的人是不是管理员。
create or replace function app_private.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (select 1 from public.admins where user_id = auth.uid())
$$;

-- 当前登录的人现在能不能写评论和表态：要有身份；管理员总能写；其他人看两个全站开关。
create or replace function app_private.can_write()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select auth.uid() is not null and (
    app_private.is_admin()
    or (
      not coalesce((select comments_paused from public.site_settings where id = 1), false)
      and (
        not coalesce((select invite_only from public.site_settings where id = 1), false)
        or exists (select 1 from public.invitees where user_id = auth.uid())
      )
    )
  )
$$;

-- 限频：评论每 10 分钟 10 条、每天 60 条；表态每 10 分钟 60 次、每天 300 次；改评论每 10 分钟 30 次、每天 100 次。
-- 管理员不限。超过时报错（错误码 QD001），这次写入整个作废。
create or replace function app_private.check_rate(p_kind text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  lim10 int;
  limday int;
  n10 int;
  nday int;
  what text;
begin
  if uid is null or app_private.is_admin() then
    return;
  end if;
  case p_kind
    when 'comment' then lim10 := 10; limday := 60; what := '评论';
    when 'reaction' then lim10 := 60; limday := 300; what := '表态';
    when 'edit' then lim10 := 30; limday := 100; what := '修改';
    else raise exception 'unknown rate kind %', p_kind;
  end case;
  select count(*) filter (where at > now() - interval '10 minutes'), count(*)
    into n10, nday
    from public.write_log
    where user_id = uid and kind = p_kind and at > now() - interval '1 day';
  if n10 >= lim10 then
    raise exception using errcode = 'QD001', message = format('%s太频繁了：每 10 分钟最多 %s 次，请过一会儿再试。', what, lim10);
  end if;
  if nday >= limday then
    raise exception using errcode = 'QD001', message = format('今天的%s次数到上限了（每天 %s 次），明天再来。', what, limday);
  end if;
  insert into public.write_log (user_id, kind) values (uid, p_kind);
  delete from public.write_log where user_id = uid and at < now() - interval '2 days';
end;
$$;

-- 当前会话是不是网页那边来的（anon 或 authenticated）。在 SQL 编辑器里以 postgres 身份直接改数据时不走下面这些检查。
create or replace function app_private.from_client()
returns boolean
language sql
stable
set search_path = pg_catalog
as $$
  select current_user in ('anon', 'authenticated')
$$;

revoke all on all functions in schema app_private from public;
grant execute on function app_private.text_items_ok(text[], int) to anon, authenticated;
grant execute on function app_private.target_key_of(text, text[]) to anon, authenticated;
grant execute on function app_private.is_admin() to anon, authenticated;
grant execute on function app_private.can_write() to anon, authenticated;
grant execute on function app_private.check_rate(text) to authenticated;
grant execute on function app_private.from_client() to anon, authenticated;

-- ---------------------------------------------------------------- 触发器：评论

-- 写入前：算对象的规范写法；回复跟随它回复的那条评论的对象；只能回复顶层评论；状态和隐藏一律从默认值开始；限频。
create or replace function app_private.comments_before_insert()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  p public.comments%rowtype;
begin
  if new.parent_id is not null then
    select * into p from public.comments where id = new.parent_id;
    if not found or p.parent_id is not null then
      raise exception using errcode = 'QD004', message = '只能回复一条评论，回复不能再被回复。';
    end if;
    new.target_kind := p.target_kind;
    new.target_ids := p.target_ids;
    new.target_directions := p.target_directions;
    new.type := null;
  elsif new.target_kind = 'group' then
    new.target_ids := array(select x from (select distinct x from unnest(new.target_ids) as x) as d order by x collate "C");
  end if;
  new.target_key := app_private.target_key_of(new.target_kind, new.target_ids);
  if app_private.from_client() then
    if not app_private.can_write() then
      raise exception using errcode = 'QD002', message = '评论现在暂停了，过一阵再来。';
    end if;
    new.status := '待处理';
    new.hidden := false;
    new.deleted := false;
    new.created_at := now();
    new.updated_at := now();
    new.edited_at := null;
    perform app_private.check_rate('comment');
  end if;
  return new;
end;
$$;

-- 改动前：对象、作者、类型、称呼这些栏谁都不能改；状态和隐藏只有管理员能改；内容只有作者本人能改；
-- 已删除的不能再改；删除时把内容清空；改内容也限频。
create or replace function app_private.comments_before_update()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  admin boolean;
  me uuid := auth.uid();
begin
  if not app_private.from_client() then
    new.updated_at := now();
    if new.deleted and not old.deleted then
      new.body := '';
    end if;
    return new;
  end if;
  admin := app_private.is_admin();
  if new.id <> old.id
    or new.author_id <> old.author_id
    or new.target_kind <> old.target_kind
    or new.target_ids <> old.target_ids
    or new.target_key <> old.target_key
    or new.target_directions <> old.target_directions
    or new.parent_id is distinct from old.parent_id
    or new.type is distinct from old.type
    or new.nickname <> old.nickname
    or new.author_directions <> old.author_directions
    or new.data_version <> old.data_version
    or new.created_at <> old.created_at
  then
    raise exception using errcode = 'QD003', message = '这些栏不能改。';
  end if;
  if (new.status is distinct from old.status or new.hidden is distinct from old.hidden) and not admin then
    raise exception using errcode = 'QD003', message = '只有管理员能改状态和隐藏。';
  end if;
  if (new.body is distinct from old.body or new.deleted is distinct from old.deleted) and old.author_id is distinct from me then
    raise exception using errcode = 'QD003', message = '只能改自己的评论。';
  end if;
  if old.deleted and (not new.deleted or new.body <> '') then
    raise exception using errcode = 'QD003', message = '已删除的评论不能再改。';
  end if;
  if new.deleted and not old.deleted then
    new.body := '';
    new.edited_at := now();
  elsif new.body is distinct from old.body then
    new.edited_at := now();
    perform app_private.check_rate('edit');
  end if;
  new.updated_at := now();
  return new;
end;
$$;

revoke all on function app_private.comments_before_insert() from public;
revoke all on function app_private.comments_before_update() from public;

drop trigger if exists comments_before_insert on public.comments;
create trigger comments_before_insert before insert on public.comments
  for each row execute function app_private.comments_before_insert();

drop trigger if exists comments_before_update on public.comments;
create trigger comments_before_update before update on public.comments
  for each row execute function app_private.comments_before_update();

-- ---------------------------------------------------------------- 接口函数（网页通过 rpc 调用）

-- 表态：p_value 为「合理」「存疑」，或 null（撤回）。一人一个对象一票。
create or replace function public.react(p_kind text, p_ids text[], p_value text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  ids text[];
  k text;
begin
  if uid is null then
    raise exception using errcode = 'QD005', message = '要先有身份才能表态。';
  end if;
  if not app_private.can_write() then
    raise exception using errcode = 'QD002', message = '评论现在暂停了，过一阵再来。';
  end if;
  if p_kind not in ('node', 'edge', 'ending', 'direction', 'group') then
    raise exception using errcode = 'QD006', message = '对象类型不对。';
  end if;
  ids := array(select x from (select distinct x from unnest(p_ids) as x) as d order by x collate "C");
  if not app_private.text_items_ok(ids, 40)
    or (p_kind = 'group' and cardinality(ids) not between 2 and 50)
    or (p_kind <> 'group' and cardinality(ids) <> 1)
  then
    raise exception using errcode = 'QD006', message = '对象编号不对。';
  end if;
  if p_value is not null and p_value not in ('合理', '存疑') then
    raise exception using errcode = 'QD006', message = '表态只能是「合理」或「存疑」。';
  end if;
  k := app_private.target_key_of(p_kind, ids);
  perform app_private.check_rate('reaction');
  if p_value is null then
    delete from public.reactions where user_id = uid and target_key = k;
  else
    insert into public.reactions (user_id, target_key, target_kind, value)
      values (uid, k, p_kind, p_value)
      on conflict (user_id, target_key) do update set value = excluded.value, updated_at = now();
  end if;
end;
$$;

-- 每个对象的评论数（不含隐藏和已删除的）和表态汇总。任何人都能调，只给数字，不给是谁投的。
create or replace function public.comment_stats()
returns table (target_key text, comments bigint, agree bigint, doubt bigint)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with c as (
    select target_key, count(*) as n from public.comments where not hidden and not deleted group by target_key
  ),
  r as (
    select target_key, count(*) filter (where value = '合理') as a, count(*) filter (where value = '存疑') as d
    from public.reactions group by target_key
  )
  select coalesce(c.target_key, r.target_key), coalesce(c.n, 0), coalesce(r.a, 0), coalesce(r.d, 0)
  from c full join r on c.target_key = r.target_key
$$;

-- 用邀请码（界面以后再做）：码有效就把自己记为受邀的人。
create or replace function public.redeem_invite(p_code text)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null then
    return false;
  end if;
  if not exists (select 1 from public.invite_codes where code = p_code and active) then
    return false;
  end if;
  insert into public.invitees (user_id, code) values (auth.uid(), p_code) on conflict (user_id) do nothing;
  return true;
end;
$$;

-- Supabase 默认把 public 模式里新建函数的执行权直接给 anon 和 authenticated，这里先全收回再按需给。
revoke all on function public.react(text, text[], text) from public, anon, authenticated;
revoke all on function public.comment_stats() from public, anon, authenticated;
revoke all on function public.redeem_invite(text) from public, anon, authenticated;
grant execute on function public.react(text, text[], text) to authenticated;
grant execute on function public.comment_stats() to anon, authenticated;
grant execute on function public.redeem_invite(text) to authenticated;

-- ---------------------------------------------------------------- 行级权限和授权
-- 先把 Supabase 默认给的权限全收回，再只给需要的。

alter table public.comments enable row level security;
alter table public.reactions enable row level security;
alter table public.admins enable row level security;
alter table public.site_settings enable row level security;
alter table public.invite_codes enable row level security;
alter table public.invitees enable row level security;
alter table public.write_log enable row level security;

revoke all on public.comments, public.reactions, public.admins, public.site_settings, public.invite_codes, public.invitees, public.write_log from anon, authenticated;

-- 评论：任何人能读没隐藏的；被隐藏的只有作者本人和管理员看得到。
grant select on public.comments to anon, authenticated;
drop policy if exists comments_read on public.comments;
create policy comments_read on public.comments for select to anon, authenticated
  using (not hidden or author_id = auth.uid() or app_private.is_admin());

-- 评论：要有身份，只能以自己的身份写；只给这些栏的写权限（作者、状态、隐藏这些栏写不进去）。
grant insert (target_kind, target_ids, target_directions, parent_id, type, body, nickname, author_directions, data_version) on public.comments to authenticated;
drop policy if exists comments_write on public.comments;
create policy comments_write on public.comments for insert to authenticated
  with check (author_id = auth.uid() and app_private.can_write());

-- 评论：作者能改自己的（内容和删除），管理员能改状态和隐藏；哪些栏谁能改由上面的触发器细管。没有人能真删。
grant update (body, deleted, status, hidden) on public.comments to authenticated;
drop policy if exists comments_change on public.comments;
create policy comments_change on public.comments for update to authenticated
  using (author_id = auth.uid() or app_private.is_admin())
  with check (author_id = auth.uid() or app_private.is_admin());

-- 表态：只能读自己的那几票（汇总数经 comment_stats() 读）；写只能经 react()。
grant select on public.reactions to authenticated;
drop policy if exists reactions_read_own on public.reactions;
create policy reactions_read_own on public.reactions for select to authenticated
  using (user_id = auth.uid());

-- 管理员表：只能看自己在不在里面；任何人都不能从接口往里写。
grant select on public.admins to authenticated;
drop policy if exists admins_read_self on public.admins;
create policy admins_read_self on public.admins for select to authenticated
  using (user_id = auth.uid());

-- 全站开关：任何人能读；只有管理员能改。
grant select on public.site_settings to anon, authenticated;
grant update (comments_paused, invite_only, updated_at) on public.site_settings to authenticated;
drop policy if exists settings_read on public.site_settings;
create policy settings_read on public.site_settings for select to anon, authenticated
  using (true);
drop policy if exists settings_admin_change on public.site_settings;
create policy settings_admin_change on public.site_settings for update to authenticated
  using (app_private.is_admin())
  with check (app_private.is_admin());

-- 邀请码、受邀的人、写入记录：接口上谁都读写不了（只经上面的函数用）。
