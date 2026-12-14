-- 评论的第二份迁移（2026-12-14）。
-- 在已经执行过 20261213000000_comments.sql 的库上追加执行（线上就是这个状态）。
-- 整个文件可以一次贴进 Supabase 的 SQL 编辑器执行；重复执行不报错；不删、不改已有的数据（新栏给老数据填默认值）。
-- 不要再执行第一份：第一份里的同名函数会把这里改过的函数换回旧版。
--
-- 这一份加的：
--   1. 对象种类「段」（逐段看）：对一段的评论记下当时这一段的成员、选的原因、在小图上点出的节点；表态也记下成员快照。
--   2. 表态记下当时的数据版本（改票时一起更新）；react() 多三个可选参数，老的三参数调用照样能用。
--   3. 管理员的评论由数据库标上 by_admin（网页写不进去、改不了）；不是管理员的人，称呼里不许有「管理员」「官方」「admin」这类字样。
--   4. 评论和表态写入时带上对象内容的短指纹 target_fp，之后对象内容改了，网页上才标「写这条评论之后，这个节点改过」。
--   5. 只给管理员的表态明细（导出用）；每一段被选的原因汇总。

-- ---------------------------------------------------------------- 1. 新栏（老数据取默认值）

alter table public.comments add column if not exists members text[] not null default '{}';
alter table public.comments add column if not exists tags text[] not null default '{}';
alter table public.comments add column if not exists flagged_ids text[] not null default '{}';
alter table public.comments add column if not exists by_admin boolean not null default false;
alter table public.comments add column if not exists target_fp text not null default '';

alter table public.reactions add column if not exists members text[] not null default '{}';
alter table public.reactions add column if not exists data_version text not null default '';
alter table public.reactions add column if not exists target_fp text not null default '';

-- ---------------------------------------------------------------- 2. 约束：先删再加（重复执行一样；老数据都满足新约束）

-- 对象种类加「段」。第一份里这条约束没起名字，Postgres 自动叫它 comments_target_kind_check。
alter table public.comments drop constraint if exists comments_target_kind_check;
alter table public.comments drop constraint if exists comments_target_kind;
alter table public.comments add constraint comments_target_kind check (target_kind in ('node', 'edge', 'ending', 'direction', 'group', 'segment'));

-- 内容 1–2000 字；删了以后清空。对一段的评论选了原因或点了节点时，内容可以不写。
alter table public.comments drop constraint if exists comments_body_len;
alter table public.comments add constraint comments_body_len check (
  case
    when deleted then body = ''
    when target_kind = 'segment' and parent_id is null and (cardinality(tags) > 0 or cardinality(flagged_ids) > 0) then char_length(body) <= 2000
    else char_length(body) between 1 and 2000
  end
);

-- 对象编号：一组节点 2–50 个；一段的编号只能是 T:门槛编号 或 L:方向编号:near|mid|far；其它对象 1 个。
alter table public.comments drop constraint if exists comments_target_ids;
alter table public.comments add constraint comments_target_ids check (
  app_private.text_items_ok(target_ids, 40)
  and case
    when target_kind = 'group' then cardinality(target_ids) between 2 and 50
    when target_kind = 'segment' then cardinality(target_ids) = 1 and target_ids[1] ~ '^(T:[A-Za-z0-9_.-]{1,30}|L:[A-Za-z0-9_.-]{1,30}:(near|mid|far))$'
    else cardinality(target_ids) = 1
  end
);

-- 一段的快照、原因、点出的节点：只有对一段的顶层评论能带；成员 1–60 个，原因只能从六个里选，点出的节点必须是成员。
alter table public.comments drop constraint if exists comments_segment_fields;
alter table public.comments add constraint comments_segment_fields check (
  case
    when target_kind = 'segment' and parent_id is null then
      cardinality(members) between 1 and 60
      and app_private.text_items_ok(members, 40)
      and cardinality(tags) <= 6
      and tags <@ array['缺了关键一步', '先后顺序不对', '年份整体偏早', '年份整体偏晚', '因果牵强', '有重复的节点']::text[]
      and cardinality(flagged_ids) <= 60
      and flagged_ids <@ members
    else cardinality(members) = 0 and cardinality(tags) = 0 and cardinality(flagged_ids) = 0
  end
);

alter table public.comments drop constraint if exists comments_target_fp_len;
alter table public.comments add constraint comments_target_fp_len check (char_length(target_fp) <= 16);

alter table public.reactions drop constraint if exists reactions_target_kind_check;
alter table public.reactions drop constraint if exists reactions_target_kind;
alter table public.reactions add constraint reactions_target_kind check (target_kind in ('node', 'edge', 'ending', 'direction', 'group', 'segment'));

alter table public.reactions drop constraint if exists reactions_snapshot;
alter table public.reactions add constraint reactions_snapshot check (
  char_length(data_version) <= 64
  and char_length(target_fp) <= 16
  and case when target_kind = 'segment' then cardinality(members) <= 60 and app_private.text_items_ok(members, 40) else cardinality(members) = 0 end
);

-- ---------------------------------------------------------------- 3. 写入前的触发器（换成新版，触发器本身不用重建）

-- 称呼里有没有冒充管理员的字样（不分大小写，全角半角、中间加空格都算）。
create or replace function app_private.nickname_reserved(p_nickname text)
returns boolean
language sql
immutable
set search_path = pg_catalog
as $$
  select lower(regexp_replace(normalize(coalesce(p_nickname, ''), NFKC), '[[:space:]·._-]', '', 'g'))
    ~ '(管理员|管理員|官方|admin|版主|站长|站長|moderator)'
$$;

grant execute on function app_private.nickname_reserved(text) to anon, authenticated;

-- 写入前：算对象的规范写法；回复跟随它回复的那条评论的对象（不带一段的快照和原因）；只能回复顶层评论；
-- 网页写入时：状态和隐藏一律从默认值开始，按 is_admin() 标上 by_admin，不是管理员的称呼不许冒充管理员，限频。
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

-- 改动前（换成新版）：比第一份多管三栏，by_admin、指纹、一段的快照和原因网页上都改不了。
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

-- 表态：p_value 为「合理」「存疑」，或 null（撤回）。一人一个对象一票。
-- 可选：p_members（对一段表态时这一段的成员，按显示的先后）、p_version（当时的数据版本）、p_fp（对象内容的短指纹）。
-- 改票时这三样跟着换。老的三参数调用照样能用（后三个取默认值）。
-- 先删掉第一份里的三参数版本，免得留下两个同名函数。
drop function if exists public.react(text, text[], text);
create or replace function public.react(p_kind text, p_ids text[], p_value text, p_members text[] default '{}', p_version text default '', p_fp text default '')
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
  k := app_private.target_key_of(p_kind, ids);
  perform app_private.check_rate('reaction');
  if p_value is null then
    delete from public.reactions where user_id = uid and target_key = k;
  else
    insert into public.reactions (user_id, target_key, target_kind, value, members, data_version, target_fp)
      values (uid, k, p_kind, p_value, case when p_kind = 'segment' then coalesce(p_members, '{}') else '{}' end, coalesce(p_version, ''), coalesce(p_fp, ''))
      on conflict (user_id, target_key) do update
        set value = excluded.value,
            members = excluded.members,
            data_version = excluded.data_version,
            target_fp = excluded.target_fp,
            updated_at = now();
  end if;
end;
$$;

-- 每一段被选的原因：每个原因有几个人选了（同一个人对同一段多次选同一个原因只算一次；不含隐藏和已删除的）。
create or replace function public.segment_reasons()
returns table (target_key text, tag text, n bigint)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select c.target_key, t.tag, count(distinct c.author_id)
  from public.comments c
  cross join lateral unnest(c.tags) as t(tag)
  where c.target_kind = 'segment' and c.parent_id is null and not c.hidden and not c.deleted
  group by c.target_key, t.tag
$$;

-- 表态明细（导出用）：只有管理员能调，不是管理员就报没有权限。一行一票；投票人只给短编号
-- （「游客-」加身份编号去掉横线后的最后四位，大写，和网页上「游客-XXXX」同一个算法），不给完整的身份编号。
create or replace function public.reaction_details()
returns table (seq bigint, target_key text, target_kind text, value text, voter text, created_at timestamptz, updated_at timestamptz, data_version text, target_fp text, members text[])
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
           r.created_at, r.updated_at, r.data_version, r.target_fp, r.members
    from public.reactions r
    order by 1;
end;
$$;

revoke all on function public.react(text, text[], text, text[], text, text) from public, anon, authenticated;
revoke all on function public.segment_reasons() from public, anon, authenticated;
revoke all on function public.reaction_details() from public, anon, authenticated;
grant execute on function public.react(text, text[], text, text[], text, text) to authenticated;
grant execute on function public.segment_reasons() to anon, authenticated;
grant execute on function public.reaction_details() to authenticated;

-- ---------------------------------------------------------------- 5. 写权限：网页能写的栏多了一段的快照、原因、点出的节点和指纹（by_admin 不在里面）

grant insert (target_kind, target_ids, target_directions, parent_id, type, body, nickname, author_directions, data_version, members, tags, flagged_ids, target_fp) on public.comments to authenticated;
