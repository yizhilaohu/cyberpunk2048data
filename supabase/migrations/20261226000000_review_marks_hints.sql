-- 第七份迁移（2026-12-26）：审核台的标记和抽查意见。
-- 在已经执行过前六份的库上追加执行；空库上一到七依次执行也行。
-- 整个文件可以一次贴进 Supabase 的 SQL 编辑器执行；重复执行不报错；不动已有的任何表、函数和数据。
-- 不要再执行前六份。
--
-- 这一份加的：
--   1. 标记 public.review_marks：审核员（就是 public.admins 里的账号，这一轮不加新角色）对一处改动标的「没问题 / 有问题 / 拿不准」和说明。
--      记：谁、哪条记录、指纹、标的是整张卡还是单条线、标记、说明（最多 500 字）、在哪个来源里标的、时间。
--      一个人对一个指纹只有一条，改主意就是更新。按指纹认，不按来源认：草稿里标过，发布以后在版本页上还在；内容改过，指纹就变了。
--      只有管理员能读；每个管理员只能写、改、删自己的（几个审核员各标各的，卡片上看得到别人标了什么）。
--   2. 抽查意见 public.review_hints：管理员自己的 AI 助手（带管理员钥匙）给改动附上的意见——哪条记录、不成立还是偏弱、一句理由。
--      网站上显示为「抽查意见，只供参考」。只有管理员能读、能删；写只能经接入点（服务端密钥 + 管理员钥匙），网页写不进。
--      AI 可以提意见，不能替人审：没有任何函数让接入点写标记。
--   3. 函数：
--      - 网站上管理员调（登录的人，函数里先查 is_admin()）：review_get 读一批指纹上的全部标记和抽查意见；
--        review_marks_save 一次存一批自己的标记（本机先存着的标记第一次连上时也用它传上来：库里那条更新的就不盖）；
--        review_hint_delete 删一条抽查意见。
--      - 只有服务端密钥能调（接入点用，每次现查钥匙没作废、主人还在 admins 里）：admin_review_get 按指纹读审核意见（给助手的 get_review 读草稿和版本），
--        admin_review_by_source 按来源读（get_review 读 PR：线上的函数算不动整个 PR 的指纹，标记里本来就记着来源），
--        admin_review_hints_add 加抽查意见（add_review_hints）。
--
-- 网页的两种身份：没登录的（anon）什么都碰不到；登录的非管理员表能查但行级权限一行都不给、函数直接拒。

-- ---------------------------------------------------------------- 1. 标记

create table if not exists public.review_marks (
  id bigint generated always as identity primary key,
  reviewer uuid not null default auth.uid(),
  -- 改动的指纹（graph-core 的 changes/fingerprint.ts：22 个 0-9a-z）。
  fingerprint text not null check (fingerprint ~ '^[0-9a-z]{22}$'),
  -- 哪条记录：卡片的主记录或那条线的编号（N123、E456、ending:C6……），给人看、给「你以前标过，后来又改了」找旧标记用。
  record text not null default '' check (length(record) <= 120),
  -- 标的是整张卡（card）还是卡片里的单条线（record）。
  scope text not null default 'card' check (scope in ('card', 'record')),
  -- 没问题 ok、有问题 problem、拿不准 unsure；只写了说明没标的是 null。
  verdict text check (verdict is null or verdict in ('ok', 'problem', 'unsure')),
  note text not null default '' check (length(note) <= 500),
  -- 在哪个来源里标的：草稿（编号）、PR（编号；整摞一起审时记最后动它的那个）、版本（提交号）、清单文件（文件名）。
  source_kind text not null check (source_kind in ('draft', 'pr', 'version', 'file')),
  source_ref text not null default '' check (length(source_ref) <= 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (verdict is not null or note <> '')
);
create unique index if not exists review_marks_one on public.review_marks (reviewer, fingerprint);
create index if not exists review_marks_fp on public.review_marks (fingerprint);
create index if not exists review_marks_record on public.review_marks (reviewer, record);
create index if not exists review_marks_source on public.review_marks (source_kind, source_ref);

alter table public.review_marks enable row level security;
revoke all on public.review_marks from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.review_marks to authenticated;
drop policy if exists review_marks_admin_read on public.review_marks;
create policy review_marks_admin_read on public.review_marks for select to authenticated using (app_private.is_admin());
drop policy if exists review_marks_own_insert on public.review_marks;
create policy review_marks_own_insert on public.review_marks for insert to authenticated with check (app_private.is_admin() and reviewer = auth.uid());
drop policy if exists review_marks_own_update on public.review_marks;
create policy review_marks_own_update on public.review_marks for update to authenticated
  using (app_private.is_admin() and reviewer = auth.uid())
  with check (app_private.is_admin() and reviewer = auth.uid());
drop policy if exists review_marks_own_delete on public.review_marks;
create policy review_marks_own_delete on public.review_marks for delete to authenticated using (app_private.is_admin() and reviewer = auth.uid());

-- ---------------------------------------------------------------- 2. 抽查意见

create table if not exists public.review_hints (
  id bigint generated always as identity primary key,
  -- 挂在哪一处改动上（那条记录在那个来源里的指纹）：内容改过就不再显示。
  fingerprint text not null check (fingerprint ~ '^[0-9a-z]{22}$'),
  record text not null check (length(record) between 1 and 120),
  -- 不成立 invalid、偏弱 weak。
  grade text not null check (grade in ('invalid', 'weak')),
  reason text not null check (length(reason) between 1 and 1000),
  issue text not null default '' check (length(issue) <= 100),
  source_kind text not null check (source_kind in ('draft', 'pr', 'version', 'file')),
  source_ref text not null default '' check (length(source_ref) <= 200),
  -- 用的是哪个管理员的钥匙。
  author uuid,
  created_at timestamptz not null default now()
);
create index if not exists review_hints_fp on public.review_hints (fingerprint);
create index if not exists review_hints_source on public.review_hints (source_kind, source_ref);

alter table public.review_hints enable row level security;
revoke all on public.review_hints from public, anon, authenticated, service_role;
grant select, delete on public.review_hints to authenticated;
drop policy if exists review_hints_admin_read on public.review_hints;
create policy review_hints_admin_read on public.review_hints for select to authenticated using (app_private.is_admin());
drop policy if exists review_hints_admin_delete on public.review_hints;
create policy review_hints_admin_delete on public.review_hints for delete to authenticated using (app_private.is_admin());

-- ---------------------------------------------------------------- 3. 函数

-- 一批指纹上的全部标记（谁标的、是不是我）和抽查意见。p_me 是「我」（网站上是登录的人，接入点是钥匙的主人）。
create or replace function app_private.review_json(p_fps text[], p_me uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'me', p_me,
    'marks', coalesce((
      select jsonb_agg(jsonb_build_object(
        'fingerprint', m.fingerprint, 'record', m.record, 'scope', m.scope, 'verdict', m.verdict, 'note', m.note,
        'source_kind', m.source_kind, 'source_ref', m.source_ref, 'reviewer', m.reviewer,
        'reviewer_label', case when a.user_id is null then '（已不是管理员）' when a.note <> '' then a.note else '管理员 ' || left(m.reviewer::text, 4) end,
        'mine', m.reviewer = p_me, 'updated_at', m.updated_at) order by m.updated_at)
      from public.review_marks m left join public.admins a on a.user_id = m.reviewer
      where m.fingerprint = any (p_fps)), '[]'::jsonb),
    'hints', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', h.id, 'fingerprint', h.fingerprint, 'record', h.record, 'grade', h.grade, 'reason', h.reason, 'issue', h.issue,
        'source_kind', h.source_kind, 'source_ref', h.source_ref, 'created_at', h.created_at) order by h.id)
      from public.review_hints h where h.fingerprint = any (p_fps)), '[]'::jsonb))
$$;
revoke all on function app_private.review_json(text[], uuid) from public, anon, authenticated;

-- 我以前标过、后来内容又改了的：同一条记录上我标过、指纹却不在这批里的标记（「你以前标过，后来又改了」）。
create or replace function app_private.review_stale(p_records text[], p_fps text[], p_me uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('record', m.record, 'fingerprint', m.fingerprint, 'verdict', m.verdict, 'note', m.note, 'source_kind', m.source_kind, 'source_ref', m.source_ref, 'updated_at', m.updated_at) order by m.updated_at desc), '[]'::jsonb)
  from public.review_marks m
  where m.reviewer = p_me and m.record = any (p_records) and not (m.fingerprint = any (p_fps))
$$;
revoke all on function app_private.review_stale(text[], text[], uuid) from public, anon, authenticated;

-- 网站：读一批指纹上的标记和抽查意见；p_records 给了的话，另回我在这些记录上的旧标记（指纹对不上的）。
create or replace function public.review_get(p_fps text[], p_records text[] default '{}')
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform app_private.require_admin();
  if cardinality(p_fps) > 20000 or cardinality(p_records) > 20000 then
    raise exception 'review_too_many: 一次最多读 20000 个指纹。' using errcode = '22023';
  end if;
  return app_private.review_json(p_fps, auth.uid()) || jsonb_build_object('stale', app_private.review_stale(p_records, p_fps, auth.uid()));
end;
$$;

-- 网站：存一批自己的标记。每条 { fingerprint, record, scope, verdict(null 为不标), note, source_kind, source_ref, updated_at }。
-- 不标、也没写说明的就是删掉这条。库里已有、而且比给的更新（别处刚改过），就不盖。回存完以后这些指纹上我的标记。
create or replace function public.review_marks_save(p_marks jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  x jsonb;
  v text;
  n text;
  at timestamptz;
  fps text[] := '{}';
begin
  perform app_private.require_admin();
  if jsonb_typeof(p_marks) <> 'array' or jsonb_array_length(p_marks) > 5000 then
    raise exception 'review_bad_marks: 要一个数组，一次最多 5000 条。' using errcode = '22023';
  end if;
  for x in select * from jsonb_array_elements(p_marks) loop
    v := nullif(x ->> 'verdict', '');
    n := coalesce(x ->> 'note', '');
    at := least(coalesce((x ->> 'updated_at')::timestamptz, now()), now());
    fps := fps || (x ->> 'fingerprint');
    if v is null and n = '' then
      delete from public.review_marks where reviewer = me and fingerprint = x ->> 'fingerprint' and updated_at <= at;
      continue;
    end if;
    insert into public.review_marks (reviewer, fingerprint, record, scope, verdict, note, source_kind, source_ref, created_at, updated_at)
    values (me, x ->> 'fingerprint', coalesce(x ->> 'record', ''), coalesce(x ->> 'scope', 'card'), v, n, x ->> 'source_kind', coalesce(x ->> 'source_ref', ''), at, at)
    on conflict (reviewer, fingerprint) do update set
      record = excluded.record, scope = excluded.scope, verdict = excluded.verdict, note = excluded.note,
      source_kind = excluded.source_kind, source_ref = excluded.source_ref, updated_at = excluded.updated_at
    where public.review_marks.updated_at <= excluded.updated_at;
  end loop;
  return coalesce((
    select jsonb_agg(jsonb_build_object('fingerprint', m.fingerprint, 'record', m.record, 'scope', m.scope, 'verdict', m.verdict, 'note', m.note, 'source_kind', m.source_kind, 'source_ref', m.source_ref, 'updated_at', m.updated_at))
    from public.review_marks m where m.reviewer = me and m.fingerprint = any (fps)), '[]'::jsonb);
end;
$$;

-- 网站：删一条抽查意见（管理员都能删）。
create or replace function public.review_hint_delete(p_id bigint)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app_private.require_admin();
  delete from public.review_hints where id = p_id;
  return found;
end;
$$;

revoke all on function public.review_get(text[], text[]) from public, anon;
revoke all on function public.review_marks_save(jsonb) from public, anon;
revoke all on function public.review_hint_delete(bigint) from public, anon;
grant execute on function public.review_get(text[], text[]) to authenticated;
grant execute on function public.review_marks_save(jsonb) to authenticated;
grant execute on function public.review_hint_delete(bigint) to authenticated;

-- 接入点（服务端密钥 + 管理员钥匙）：读审核意见。
create or replace function public.admin_review_get(p_key_hash text, p_fps text[])
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if cardinality(p_fps) > 20000 then
    raise exception 'review_too_many: 一次最多读 20000 个指纹。' using errcode = '22023';
  end if;
  return app_private.review_json(p_fps, app_private.require_key(p_key_hash));
end;
$$;

-- 接入点：按来源读审核意见——在这些来源里标的、不只是「没问题」的（有问题、拿不准、只写了说明的），和给这些来源附的抽查意见。
-- 只按标记时记下的来源找，不核对内容后来改没改过。各回最新的 2000 条，另给总数（多出来的调用方要说明）。
create or replace function public.admin_review_by_source(p_key_hash text, p_kind text, p_refs text[])
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  me uuid := app_private.require_key(p_key_hash);
begin
  if p_kind is null or p_kind not in ('draft', 'pr', 'version', 'file') then
    raise exception 'review_bad_source: 来源的种类不认识。' using errcode = '22023';
  end if;
  if coalesce(cardinality(p_refs), 0) not between 1 and 200 then
    raise exception 'review_too_many: 一次给 1 到 200 个来源编号。' using errcode = '22023';
  end if;
  return (
    with m as (
      select x.* from public.review_marks x
      where x.source_kind = p_kind and x.source_ref = any (p_refs) and (x.verdict is distinct from 'ok' or x.note <> '')
    ), h as (
      select x.* from public.review_hints x where x.source_kind = p_kind and x.source_ref = any (p_refs)
    )
    select jsonb_build_object(
      'me', me,
      'marks_total', (select count(*) from m),
      'hints_total', (select count(*) from h),
      'marks', coalesce((
        select jsonb_agg(jsonb_build_object(
          'fingerprint', t.fingerprint, 'record', t.record, 'scope', t.scope, 'verdict', t.verdict, 'note', t.note,
          'source_kind', t.source_kind, 'source_ref', t.source_ref, 'reviewer', t.reviewer,
          'reviewer_label', case when a.user_id is null then '（已不是管理员）' when a.note <> '' then a.note else '管理员 ' || left(t.reviewer::text, 4) end,
          'mine', t.reviewer = me, 'updated_at', t.updated_at) order by t.updated_at desc, t.id desc)
        from (select * from m order by updated_at desc, id desc limit 2000) t left join public.admins a on a.user_id = t.reviewer), '[]'::jsonb),
      'hints', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', t.id, 'fingerprint', t.fingerprint, 'record', t.record, 'grade', t.grade, 'reason', t.reason, 'issue', t.issue,
          'source_kind', t.source_kind, 'source_ref', t.source_ref, 'created_at', t.created_at) order by t.id desc)
        from (select * from h order by id desc limit 2000) t), '[]'::jsonb))
  );
end;
$$;

-- 接入点：加抽查意见。每条 { fingerprint, record, grade, reason, issue?, source_kind, source_ref }，一次最多 200 条。回加了几条。
create or replace function public.admin_review_hints_add(p_key_hash text, p_hints jsonb)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  owner uuid := app_private.require_key(p_key_hash);
  x jsonb;
  k int := 0;
begin
  if jsonb_typeof(p_hints) <> 'array' or jsonb_array_length(p_hints) > 200 then
    raise exception 'review_bad_hints: 要一个数组，一次最多 200 条。' using errcode = '22023';
  end if;
  for x in select * from jsonb_array_elements(p_hints) loop
    insert into public.review_hints (fingerprint, record, grade, reason, issue, source_kind, source_ref, author)
    values (x ->> 'fingerprint', x ->> 'record', x ->> 'grade', x ->> 'reason', coalesce(x ->> 'issue', ''), x ->> 'source_kind', coalesce(x ->> 'source_ref', ''), owner);
    k := k + 1;
  end loop;
  return k;
end;
$$;

revoke all on function public.admin_review_get(text, text[]) from public, anon, authenticated;
revoke all on function public.admin_review_by_source(text, text, text[]) from public, anon, authenticated;
revoke all on function public.admin_review_hints_add(text, jsonb) from public, anon, authenticated;
grant execute on function public.admin_review_get(text, text[]) to service_role;
grant execute on function public.admin_review_by_source(text, text, text[]) to service_role;
grant execute on function public.admin_review_hints_add(text, jsonb) to service_role;

notify pgrst, 'reload schema';
