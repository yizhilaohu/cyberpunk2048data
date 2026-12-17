-- 第五份迁移（2026-12-17）：管理员钥匙和改图的草稿。
-- 在已经执行过前四份的库上追加执行；空库上一到五依次执行也行。
-- 整个文件可以一次贴进 Supabase 的 SQL 编辑器执行；重复执行不报错；不动已有的评论、表态、接入点的账本和它们的规则。
-- 不要再执行前四份。
--
-- 这一份加的：
--   1. 管理员钥匙 app_private.admin_keys：管理员在网站的管理页（用账号密码登录后）生成，钥匙在浏览器里生成、只显示一次，
--      库里只存散列（SHA-256，十六进制）；还存一段用钥匙加密过的会话（管理员另登录一次得到的，库里没有钥匙，解不开），
--      接入点拿它以管理员自己的身份写评论（数据库照旧按 is_admin() 标 by_admin）；还有名字、创建时间、最后使用时间、作废时间。
--      钥匙只在「没作废、主人还在 public.admins 里」时有效：每次请求都由下面的函数现查。
--   2. 改图的草稿 public.graph_drafts：一份草稿是一串按编号定位的修改操作（ops，JSON 数组），记下起点版本（main 的提交号）、
--      说明、回应了哪些评论（这一轮只存不用）、创建和更新时间。同时只有一份进行中的（status = 'open'），发布或丢弃后留档。
--      管理员在网页上能读写（行级权限按 public.admins），接入点经下面的函数读写。
--   3. 函数：
--      - 管理员在网页上调（登录的人，函数里再查 is_admin()）：生成、列出、作废管理员钥匙；读、存、丢弃、标记发布草稿；列出最近的草稿。
--      - 只有服务端密钥能调（接入点用）：凭钥匙的散列查管理员和会话、存回续期后的会话、读写丢弃草稿。每次都现查钥匙和 admins。
--
-- 管理员钥匙的表在 app_private 模式里（接口上本来就看不到），打开了行级权限、没有任何策略，并且收回了全部授权：
-- 网页的两种身份（没登录的 anon、登录的 authenticated）和服务端密钥都直接碰不到，只能经函数。
-- 草稿表没登录的读不到；登录的人只有在 public.admins 里才读得到、写得进；服务端密钥也只能经函数（函数里先核对钥匙）。

-- ---------------------------------------------------------------- 1. 管理员钥匙

create table if not exists app_private.admin_keys (
  id bigint generated always as identity primary key,
  key_hash text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  user_id uuid not null,
  label text not null default '' check (length(label) <= 40),
  session_box text not null check (length(session_box) between 1 and 12000),
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
create index if not exists admin_keys_user on app_private.admin_keys (user_id);

alter table app_private.admin_keys enable row level security;
revoke all on app_private.admin_keys from public, anon, authenticated, service_role;

-- 钥匙的主人：没作废、主人还在 public.admins 里才算数；否则回 null（当作没有钥匙）。
create or replace function app_private.admin_key_owner(p_key_hash text)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select k.user_id
  from app_private.admin_keys k
  join public.admins a on a.user_id = k.user_id
  where k.key_hash = p_key_hash and k.revoked_at is null
$$;
revoke all on function app_private.admin_key_owner(text) from public, anon, authenticated;

-- ---------------------------------------------------------------- 2. 草稿

create table if not exists public.graph_drafts (
  id bigint generated always as identity primary key,
  status text not null default 'open' check (status in ('open', 'published', 'discarded')),
  -- 起点版本：开草稿时网站数据的提交号（main 上的完整提交号；本机开发时可能为空）。
  base_commit text not null default '' check (base_commit ~ '^([0-9a-f]{7,40})?$'),
  ops jsonb not null default '[]'::jsonb check (jsonb_typeof(ops) = 'array' and jsonb_array_length(ops) <= 2000 and octet_length(ops::text) <= 2000000),
  note text not null default '' check (length(note) <= 2000),
  -- 这份草稿回应了哪些评论（评论的编号）。这一轮只存不用，下一轮评论闭环用。
  responds_to uuid[] not null default '{}' check (cardinality(responds_to) <= 200),
  -- 每存一次加一：两边同时改时，后存的那个发现版本对不上，不会悄悄盖掉前一个。
  rev int not null default 0,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  closed_at timestamptz,
  published_commit text check (published_commit is null or published_commit ~ '^[0-9a-f]{7,40}$'),
  check ((status = 'open') = (closed_at is null))
);
create unique index if not exists graph_drafts_one_open on public.graph_drafts ((true)) where status = 'open';

alter table public.graph_drafts enable row level security;
revoke all on public.graph_drafts from public, anon, authenticated, service_role;
grant select, insert, update on public.graph_drafts to authenticated;
drop policy if exists graph_drafts_admin_read on public.graph_drafts;
create policy graph_drafts_admin_read on public.graph_drafts for select to authenticated using (app_private.is_admin());
drop policy if exists graph_drafts_admin_insert on public.graph_drafts;
create policy graph_drafts_admin_insert on public.graph_drafts for insert to authenticated with check (app_private.is_admin());
drop policy if exists graph_drafts_admin_update on public.graph_drafts;
create policy graph_drafts_admin_update on public.graph_drafts for update to authenticated using (app_private.is_admin()) with check (app_private.is_admin());

-- 草稿的一行 → JSON（函数回给调用方的样子）。
create or replace function app_private.draft_json(d public.graph_drafts)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', d.id, 'status', d.status, 'base_commit', d.base_commit, 'ops', d.ops, 'note', d.note,
    'responds_to', to_jsonb(d.responds_to), 'rev', d.rev, 'created_by', d.created_by,
    'created_at', d.created_at, 'updated_at', d.updated_at, 'closed_at', d.closed_at, 'published_commit', d.published_commit)
$$;
revoke all on function app_private.draft_json(public.graph_drafts) from public, anon, authenticated;

-- 进行中的草稿（没有回 null）。
create or replace function app_private.draft_current()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select app_private.draft_json(d) from public.graph_drafts d where d.status = 'open'
$$;
revoke all on function app_private.draft_current() from public, anon, authenticated;

-- 存草稿：还没有进行中的就新建（p_expected_rev 给 null）；有的话，版本对上才改（不然报 draft_conflict）。
create or replace function app_private.draft_save(p_user uuid, p_base_commit text, p_ops jsonb, p_note text, p_responds_to uuid[], p_expected_rev int)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  d public.graph_drafts;
begin
  perform pg_advisory_xact_lock(hashtext('qidian.graph_draft'));
  select * into d from public.graph_drafts where status = 'open';
  if not found then
    if p_expected_rev is not null then
      raise exception 'draft_conflict: 进行中的草稿已经不在了（可能刚被发布或丢弃）。' using errcode = 'P0001';
    end if;
    insert into public.graph_drafts (base_commit, ops, note, responds_to, created_by)
    values (coalesce(p_base_commit, ''), coalesce(p_ops, '[]'::jsonb), coalesce(p_note, ''), coalesce(p_responds_to, '{}'), p_user)
    returning * into d;
    return app_private.draft_json(d);
  end if;
  if p_expected_rev is null or d.rev <> p_expected_rev then
    raise exception 'draft_conflict: 草稿刚被别处改过（版本 % ，你手上的是 %），请重新读一遍再改。', d.rev, coalesce(p_expected_rev::text, '新建') using errcode = 'P0001';
  end if;
  update public.graph_drafts set
    base_commit = coalesce(p_base_commit, base_commit),
    ops = coalesce(p_ops, ops),
    note = coalesce(p_note, note),
    responds_to = coalesce(p_responds_to, responds_to),
    rev = rev + 1,
    updated_at = now()
  where id = d.id
  returning * into d;
  return app_private.draft_json(d);
end;
$$;
revoke all on function app_private.draft_save(uuid, text, jsonb, text, uuid[], int) from public, anon, authenticated;

-- 关掉进行中的草稿：丢弃（discarded），或发布成功后标记（published，记下提交号）。
create or replace function app_private.draft_close(p_status text, p_expected_rev int, p_commit text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  d public.graph_drafts;
begin
  if p_status not in ('published', 'discarded') then
    raise exception 'draft_bad_status' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtext('qidian.graph_draft'));
  select * into d from public.graph_drafts where status = 'open';
  if not found then
    raise exception 'draft_conflict: 没有进行中的草稿。' using errcode = 'P0001';
  end if;
  if p_expected_rev is null or d.rev <> p_expected_rev then
    raise exception 'draft_conflict: 草稿刚被别处改过（版本 % ，你手上的是 %），请重新读一遍。', d.rev, coalesce(p_expected_rev::text, '空') using errcode = 'P0001';
  end if;
  update public.graph_drafts set
    status = p_status,
    closed_at = now(),
    updated_at = now(),
    published_commit = case when p_status = 'published' then p_commit else null end,
    rev = rev + 1
  where id = d.id
  returning * into d;
  return app_private.draft_json(d);
end;
$$;
revoke all on function app_private.draft_close(text, int, text) from public, anon, authenticated;

-- ---------------------------------------------------------------- 3a. 管理员在网页上调（登录的人；函数里再查 is_admin()）

create or replace function app_private.require_admin()
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if not app_private.is_admin() then
    raise exception 'not_admin: 只有管理员能做这件事。' using errcode = '42501';
  end if;
end;
$$;
revoke all on function app_private.require_admin() from public, anon;
grant execute on function app_private.require_admin() to authenticated;

-- 生成管理员钥匙：钥匙在浏览器里生成，这里只收散列和用钥匙加密过的会话。回新钥匙的编号。
create or replace function public.admin_key_create(p_key_hash text, p_session_box text, p_label text default '')
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  new_id bigint;
begin
  perform app_private.require_admin();
  if (select count(*) from app_private.admin_keys k where k.user_id = auth.uid() and k.revoked_at is null) >= 5 then
    raise exception 'admin_key_limit: 有效的管理员钥匙最多 5 把，先作废不用的。' using errcode = 'P0001';
  end if;
  insert into app_private.admin_keys (key_hash, user_id, label, session_box)
  values (p_key_hash, auth.uid(), btrim(coalesce(p_label, '')), p_session_box)
  returning id into new_id;
  return new_id;
end;
$$;

-- 列出自己的管理员钥匙（不回散列和会话）。
create or replace function public.admin_key_list()
returns table (id bigint, label text, created_at timestamptz, last_used_at timestamptz, revoked_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform app_private.require_admin();
  return query select k.id, k.label, k.created_at, k.last_used_at, k.revoked_at
    from app_private.admin_keys k where k.user_id = auth.uid() order by k.created_at desc, k.id desc;
end;
$$;

-- 作废自己的一把管理员钥匙（作废了就不能再用，也不能恢复；会话缓存一并清掉）。
create or replace function public.admin_key_revoke(p_id bigint)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app_private.require_admin();
  update app_private.admin_keys k set revoked_at = now(), session_box = 'revoked'
  where k.id = p_id and k.user_id = auth.uid() and k.revoked_at is null;
  return found;
end;
$$;

create or replace function public.graph_draft_current()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform app_private.require_admin();
  return app_private.draft_current();
end;
$$;

create or replace function public.graph_draft_save(p_base_commit text, p_ops jsonb, p_note text, p_responds_to uuid[], p_expected_rev int)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app_private.require_admin();
  return app_private.draft_save(auth.uid(), p_base_commit, p_ops, p_note, p_responds_to, p_expected_rev);
end;
$$;

create or replace function public.graph_draft_close(p_status text, p_expected_rev int, p_commit text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app_private.require_admin();
  return app_private.draft_close(p_status, p_expected_rev, p_commit);
end;
$$;

-- 最近的草稿（进行中的和留档的），给管理页列表用。
create or replace function public.graph_draft_list(p_limit int default 20)
returns setof jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform app_private.require_admin();
  return query select app_private.draft_json(d) - 'ops' || jsonb_build_object('op_count', jsonb_array_length(d.ops))
    from public.graph_drafts d order by d.created_at desc, d.id desc limit least(greatest(coalesce(p_limit, 20), 1), 100);
end;
$$;

revoke all on function public.admin_key_create(text, text, text) from public, anon;
revoke all on function public.admin_key_list() from public, anon;
revoke all on function public.admin_key_revoke(bigint) from public, anon;
revoke all on function public.graph_draft_current() from public, anon;
revoke all on function public.graph_draft_save(text, jsonb, text, uuid[], int) from public, anon;
revoke all on function public.graph_draft_close(text, int, text) from public, anon;
revoke all on function public.graph_draft_list(int) from public, anon;
grant execute on function public.admin_key_create(text, text, text) to authenticated;
grant execute on function public.admin_key_list() to authenticated;
grant execute on function public.admin_key_revoke(bigint) to authenticated;
grant execute on function public.graph_draft_current() to authenticated;
grant execute on function public.graph_draft_save(text, jsonb, text, uuid[], int) to authenticated;
grant execute on function public.graph_draft_close(text, int, text) to authenticated;
grant execute on function public.graph_draft_list(int) to authenticated;

-- ---------------------------------------------------------------- 3b. 只有服务端密钥能调（接入点用；每次都现查钥匙和 admins）

-- 凭钥匙的散列查管理员：有效就回主人和会话缓存，顺手记最后使用时间（一分钟内不重复写）；无效回空。
create or replace function public.admin_key_check(p_key_hash text)
returns table (user_id uuid, session_box text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  owner uuid := app_private.admin_key_owner(p_key_hash);
begin
  if owner is null then
    return;
  end if;
  update app_private.admin_keys k set last_used_at = now()
  where k.key_hash = p_key_hash and (k.last_used_at is null or k.last_used_at < now() - interval '1 minute');
  return query select k.user_id, k.session_box from app_private.admin_keys k where k.key_hash = p_key_hash;
end;
$$;

-- 存回续期后的会话缓存（钥匙无效时不存，回 false）。
create or replace function public.admin_key_put_session(p_key_hash text, p_session_box text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if app_private.admin_key_owner(p_key_hash) is null then
    return false;
  end if;
  update app_private.admin_keys k set session_box = p_session_box where k.key_hash = p_key_hash and k.revoked_at is null;
  return found;
end;
$$;

-- 凭钥匙读写草稿：钥匙无效一律报 admin_key_invalid。
create or replace function app_private.require_key(p_key_hash text)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  owner uuid := app_private.admin_key_owner(p_key_hash);
begin
  if owner is null then
    raise exception 'admin_key_invalid: 管理员钥匙无效（作废了，或主人已不是管理员）。' using errcode = '42501';
  end if;
  return owner;
end;
$$;
revoke all on function app_private.require_key(text) from public, anon, authenticated;

create or replace function public.admin_draft_get(p_key_hash text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform app_private.require_key(p_key_hash);
  return app_private.draft_current();
end;
$$;

create or replace function public.admin_draft_save(p_key_hash text, p_base_commit text, p_ops jsonb, p_note text, p_responds_to uuid[], p_expected_rev int)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  return app_private.draft_save(app_private.require_key(p_key_hash), p_base_commit, p_ops, p_note, p_responds_to, p_expected_rev);
end;
$$;

-- 接入点只能丢弃草稿，不能标记发布（发布只在网站上做）。
create or replace function public.admin_draft_discard(p_key_hash text, p_expected_rev int)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app_private.require_key(p_key_hash);
  return app_private.draft_close('discarded', p_expected_rev, null);
end;
$$;

revoke all on function public.admin_key_check(text) from public, anon, authenticated;
revoke all on function public.admin_key_put_session(text, text) from public, anon, authenticated;
revoke all on function public.admin_draft_get(text) from public, anon, authenticated;
revoke all on function public.admin_draft_save(text, text, jsonb, text, uuid[], int) from public, anon, authenticated;
revoke all on function public.admin_draft_discard(text, int) from public, anon, authenticated;
grant execute on function public.admin_key_check(text) to service_role;
grant execute on function public.admin_key_put_session(text, text) to service_role;
grant execute on function public.admin_draft_get(text) to service_role;
grant execute on function public.admin_draft_save(text, text, jsonb, text, uuid[], int) to service_role;
grant execute on function public.admin_draft_discard(text, int) to service_role;

notify pgrst, 'reload schema';
