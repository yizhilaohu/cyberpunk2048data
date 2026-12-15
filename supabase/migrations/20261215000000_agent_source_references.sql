-- 评论的第三份迁移（2026-12-15）：MCP 接入——访客自己的 AI 助手经接入工具读图、写评论、表态、建议文献。
-- 在已经执行过前两份（20261213…、20261214…）的库上追加执行（线上就是这个状态）；空库上一、二、三依次执行也行。
-- 整个文件可以一次贴进 Supabase 的 SQL 编辑器执行；重复执行不报错；不删、不改已有的数据（新栏给老数据填默认值）。
-- 不要再执行前两份：前两份里的同名函数会把这里改过的函数换回旧版。
--
-- 这一份加的：
--   1. 评论、表态各加「来源」source：网页来的为空串（老数据也是空串）或 'web'，经 MCP 接入工具来的为 'agent'。
--      来源由写的一方自己声明，方便筛选和统计，不是防伪。写进去以后谁都改不了；
--      表态改投时来源跟着最后一次（那一票是从哪里投的）。react() 多一个可选参数 p_source，老的调用照样能用。
--   2. 评论加 reference：文献建议的结构化内容（jsonb）。只有类型是「补充文献」的顶层评论能带；
--      各字段的长度、年份范围、网址只能以 http:// 或 https:// 开头都有约束；写进去以后改不了（改评论只改正文），删评论时一起清空。
--   3. 表态明细 reaction_details() 多回一栏 source。
--   4. 网页能写的栏多了 source 和 reference。

-- ---------------------------------------------------------------- 1. 新栏（老数据取默认值）

alter table public.comments add column if not exists source text not null default '';
alter table public.comments add column if not exists reference jsonb;
alter table public.reactions add column if not exists source text not null default '';

-- ---------------------------------------------------------------- 2. 约束：先删再加（重复执行一样；老数据都满足新约束）

alter table public.comments drop constraint if exists comments_source;
alter table public.comments add constraint comments_source check (source in ('', 'web', 'agent'));

alter table public.reactions drop constraint if exists reactions_source;
alter table public.reactions add constraint reactions_source check (source in ('', 'web', 'agent'));

-- 文献建议的结构：一个对象，只认这几个键：
--   kind（必填，「设想出处」或「证据」）、title（必填，1–300 字）、claim（必填：它支持对象里的哪句话，1–300 字）、
--   authors（≤200 字）、year（1500–2100 的整数）、venue（出处：期刊、会议、机构、书，≤200 字）、
--   url（≤500 字，只能以 http:// 或 https:// 开头，中间不能有空白）、doi（≤100 字，10.xxxx/… 的样子）、note（补充说明，≤300 字）。
--   url、doi、venue 至少要有一样。各栏上限加起来，按固定格式生成的评论正文也不会超过 2000 字。
-- 用 plpgsql 一条条判断：先后次序确定，不会对不是数字的年份做转换；任何一条不合都明确返回 false（检查约束遇到 null 会放行）。
create or replace function app_private.reference_ok(r jsonb)
returns boolean
language plpgsql
immutable
set search_path = pg_catalog
as $$
declare
  k text;
  y numeric;
begin
  if r is null or jsonb_typeof(r) <> 'object' then
    return false;
  end if;
  for k in select jsonb_object_keys(r) loop
    if k not in ('kind', 'title', 'authors', 'year', 'venue', 'url', 'doi', 'claim', 'note') then
      return false;
    end if;
    if k <> 'year' and jsonb_typeof(r -> k) <> 'string' then
      return false;
    end if;
  end loop;
  if coalesce(r ->> 'kind', '') not in ('设想出处', '证据') then
    return false;
  end if;
  if char_length(btrim(coalesce(r ->> 'title', ''))) not between 1 and 300 or char_length(r ->> 'title') > 300 then
    return false;
  end if;
  if char_length(btrim(coalesce(r ->> 'claim', ''))) not between 1 and 300 or char_length(r ->> 'claim') > 300 then
    return false;
  end if;
  if char_length(coalesce(r ->> 'authors', '')) > 200
    or char_length(coalesce(r ->> 'venue', '')) > 200
    or char_length(coalesce(r ->> 'doi', '')) > 100
    or char_length(coalesce(r ->> 'note', '')) > 300
    or char_length(coalesce(r ->> 'url', '')) > 500
  then
    return false;
  end if;
  if r ? 'year' then
    if jsonb_typeof(r -> 'year') <> 'number' then
      return false;
    end if;
    y := (r ->> 'year')::numeric;
    if y <> trunc(y) or y not between 1500 and 2100 then
      return false;
    end if;
  end if;
  if coalesce(r ->> 'url', '') <> '' and (r ->> 'url') !~* '^https?://[^[:space:]]+$' then
    return false;
  end if;
  if coalesce(r ->> 'doi', '') <> '' and (r ->> 'doi') !~* '^10\.[0-9]{4,9}/[^[:space:]]+$' then
    return false;
  end if;
  if btrim(coalesce(r ->> 'url', '')) = '' and btrim(coalesce(r ->> 'doi', '')) = '' and btrim(coalesce(r ->> 'venue', '')) = '' then
    return false;
  end if;
  return true;
end;
$$;

revoke all on function app_private.reference_ok(jsonb) from public;
grant execute on function app_private.reference_ok(jsonb) to anon, authenticated;

alter table public.comments drop constraint if exists comments_reference;
alter table public.comments add constraint comments_reference check (
  reference is null
  or (parent_id is null and type = '补充文献' and app_private.reference_ok(reference))
);

-- ---------------------------------------------------------------- 3. 写入前的触发器（换成新版，触发器本身不用重建）

-- 写入前（换成新版）：比第二份多一条——回复不带文献建议（和一段的快照、原因一样，跟随原评论的只有对象和指纹）。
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
    new.members := '{}';
    new.tags := '{}';
    new.flagged_ids := '{}';
    new.target_fp := p.target_fp;
    new.reference := null;
  elsif new.target_kind = 'group' then
    new.target_ids := array(select x from (select distinct x from unnest(new.target_ids) as x) as d order by x collate "C");
  elsif new.target_kind = 'segment' then
    new.tags := array(select distinct x from unnest(new.tags) as x order by x);
    new.flagged_ids := array(select distinct x from unnest(new.flagged_ids) as x order by x);
  end if;
  new.target_key := app_private.target_key_of(new.target_kind, new.target_ids);
  if app_private.from_client() then
    if not app_private.can_write() then
      raise exception using errcode = 'QD002', message = '评论现在暂停了，过一阵再来。';
    end if;
    new.by_admin := app_private.is_admin();
    if not new.by_admin and app_private.nickname_reserved(new.nickname) then
      raise exception using errcode = 'QD006', message = '称呼里不能有「管理员」「官方」「admin」这类字样。';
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

revoke all on function app_private.comments_before_insert() from public;

-- 改动前（换成新版）：比第二份多管两栏。来源和文献建议写进去以后谁都改不了（数据库的主人在 SQL 编辑器里也改不了，
-- 真要改得先停掉这个触发器）；删评论时内容清空，文献建议也一起清空。
create or replace function app_private.comments_before_update()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  admin boolean;
  me uuid := auth.uid();
begin
  if new.source <> old.source or new.reference is distinct from old.reference then
    raise exception using errcode = 'QD003', message = '来源和文献建议写进去以后不能改。';
  end if;
  if not app_private.from_client() then
    new.updated_at := now();
    if new.deleted and not old.deleted then
      new.body := '';
      new.reference := null;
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
    or new.by_admin <> old.by_admin
    or new.target_fp <> old.target_fp
    or new.members <> old.members
    or new.tags <> old.tags
    or new.flagged_ids <> old.flagged_ids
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
    new.reference := null;
    new.edited_at := now();
  elsif new.body is distinct from old.body then
    new.edited_at := now();
    perform app_private.check_rate('edit');
  end if;
  new.updated_at := now();
  return new;
end;
$$;

revoke all on function app_private.comments_before_update() from public;

-- ---------------------------------------------------------------- 4. 接口函数

-- 表态（换成新版）：比第二份多一个可选参数 p_source（来源：空串、'web' 或 'agent'，不给就是空串）。
-- 改投时来源跟着最后一次。老的三参数、六参数调用照样能用。
-- 先删掉第二份里的六参数版本，免得留下两个同名函数（那样按参数名调用时接口分不清该用哪个）。
drop function if exists public.react(text, text[], text, text[], text, text);
create or replace function public.react(p_kind text, p_ids text[], p_value text, p_members text[] default '{}', p_version text default '', p_fp text default '', p_source text default '')
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid uuid := auth.uid();
  ids text[];
  k text;
  src text := coalesce(p_source, '');
begin
  if uid is null then
    raise exception using errcode = 'QD005', message = '要先有身份才能表态。';
  end if;
  if not app_private.can_write() then
    raise exception using errcode = 'QD002', message = '评论现在暂停了，过一阵再来。';
  end if;
  if p_kind not in ('node', 'edge', 'ending', 'direction', 'group', 'segment') then
    raise exception using errcode = 'QD006', message = '对象类型不对。';
  end if;
  ids := array(select x from (select distinct x from unnest(p_ids) as x) as d order by x collate "C");
  if not app_private.text_items_ok(ids, 40)
    or (p_kind = 'group' and cardinality(ids) not between 2 and 50)
    or (p_kind <> 'group' and cardinality(ids) <> 1)
    or (p_kind = 'segment' and ids[1] !~ '^(T:[A-Za-z0-9_.-]{1,30}|L:[A-Za-z0-9_.-]{1,30}:(near|mid|far))$')
  then
    raise exception using errcode = 'QD006', message = '对象编号不对。';
  end if;
  if p_value is not null and p_value not in ('合理', '存疑') then
    raise exception using errcode = 'QD006', message = '表态只能是「合理」或「存疑」。';
  end if;
  if p_kind = 'segment' and p_value is not null
    and (cardinality(coalesce(p_members, '{}')) not between 1 and 60 or not app_private.text_items_ok(p_members, 40))
  then
    raise exception using errcode = 'QD006', message = '对一段表态要带上这一段的成员（1–60 个）。';
  end if;
  if char_length(coalesce(p_version, '')) > 64 or char_length(coalesce(p_fp, '')) > 16 then
    raise exception using errcode = 'QD006', message = '数据版本或指纹太长。';
  end if;
  if src not in ('', 'web', 'agent') then
    raise exception using errcode = 'QD006', message = '来源只能是 web 或 agent。';
  end if;
  k := app_private.target_key_of(p_kind, ids);
  perform app_private.check_rate('reaction');
  if p_value is null then
    delete from public.reactions where user_id = uid and target_key = k;
  else
    insert into public.reactions (user_id, target_key, target_kind, value, members, data_version, target_fp, source)
      values (uid, k, p_kind, p_value, case when p_kind = 'segment' then coalesce(p_members, '{}') else '{}' end, coalesce(p_version, ''), coalesce(p_fp, ''), src)
      on conflict (user_id, target_key) do update
        set value = excluded.value,
            members = excluded.members,
            data_version = excluded.data_version,
            target_fp = excluded.target_fp,
            source = excluded.source,
            updated_at = now();
  end if;
end;
$$;

-- 表态明细（换成新版）：多回一栏 source。返回的栏变了，只能先删再建。
drop function if exists public.reaction_details();
create function public.reaction_details()
returns table (seq bigint, target_key text, target_kind text, value text, voter text, created_at timestamptz, updated_at timestamptz, data_version text, target_fp text, members text[], source text)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not app_private.is_admin() then
    raise exception using errcode = 'QD003', message = '只有管理员能看表态明细。';
  end if;
  return query
    select row_number() over (order by r.target_key, r.created_at, r.user_id),
           r.target_key, r.target_kind, r.value,
           '游客-' || upper(right(replace(r.user_id::text, '-', ''), 4)),
           r.created_at, r.updated_at, r.data_version, r.target_fp, r.members, r.source
    from public.reactions r
    order by 1;
end;
$$;

revoke all on function public.react(text, text[], text, text[], text, text, text) from public, anon, authenticated;
revoke all on function public.reaction_details() from public, anon, authenticated;
grant execute on function public.react(text, text[], text, text[], text, text, text) to authenticated;
grant execute on function public.reaction_details() to authenticated;

-- ---------------------------------------------------------------- 5. 写权限：网页和接入工具能写的栏多了来源和文献建议（改的权限不变，仍然只有正文、删除、状态、隐藏）

grant insert (target_kind, target_ids, target_directions, parent_id, type, body, nickname, author_directions, data_version, members, tags, flagged_ids, target_fp, source, reference) on public.comments to authenticated;

-- 让 Supabase 的接口马上认得新栏和新参数（Supabase 平时也会自己发现，这一句只是让它别等）。
notify pgrst, 'reload schema';
