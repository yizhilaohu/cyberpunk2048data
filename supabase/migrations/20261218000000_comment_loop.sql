-- 第六份迁移（2026-12-18）：评论闭环——按评论改了图、发布以后，评论的作者看到差异并确认。
-- 在已经执行过前五份的库上追加执行；空库上一到六依次执行也行。
-- 整个文件可以一次贴进 Supabase 的 SQL 编辑器执行；重复执行不报错；不删、不改已有的数据（新栏给老数据填默认值）。
-- 不要再执行前五份。
--
-- 这一份加的：
--   1. 评论上的几栏（只对顶层评论有意义）：
--      - status_at：状态最后一次变的时间（触发器记，谁都不能直接写）。「我的评论的新动静」按它算。
--      - resolved_commit、resolved_focus：管理员发布草稿后记下「这条评论由哪个提交回应、差异页标出哪些编号」。只有管理员能写。
--        记下新的提交号时，作者的确认从头算（清空）。
--      - author_ack、author_ack_at：作者本人的确认（'confirmed' 确认没问题、'disputed' 还有问题）和时间。
--        只能经 comment_ack() 写：函数里核对调用者就是作者、状态是「已采纳」或「已解决」、全站没暂停、限频（按「修改」算）。
--        「还有问题」同时把状态改回「待处理」。管理员不能替作者点。
--   2. my_comments()：只返回调用者自己写的顶层评论，带最新回复、自某个时刻以来别人的新回复和状态变化。网站顶栏的提醒和
--      MCP 的 list_my_comments、my_updates 用它，不用拉全站评论。
--   3. 「看过了」的时刻 app_private.comment_seen：MCP 的 my_updates 标记已看用（网站按这台设备自己记）。经两个函数读写，只能读写自己的。
--   4. 草稿上加 responses：管理员给这份草稿回应的每条评论选的发布后状态和改过的回复文字，发布时接入点再记下差异页标出的编号
--      （经 graph_draft_set_responses() 写，只有管理员）。
--      草稿的 JSON 多带这一栏。线上那份测试草稿只会多一个空的 responses，别的不动。
--
-- 网页的两种身份仍然不能直接写 status_at、author_ack、author_ack_at（没给这几栏的写权限，触发器也拦）；
-- resolved_commit、resolved_focus 给了写权限，但触发器只放管理员过。

-- ---------------------------------------------------------------- 1. 评论上的新栏

alter table public.comments add column if not exists status_at timestamptz;
alter table public.comments add column if not exists resolved_commit text not null default '';
alter table public.comments add column if not exists resolved_focus text[] not null default '{}';
alter table public.comments add column if not exists author_ack text not null default '';
alter table public.comments add column if not exists author_ack_at timestamptz;

alter table public.comments drop constraint if exists comments_resolved_commit;
alter table public.comments add constraint comments_resolved_commit check (resolved_commit ~ '^([0-9a-f]{40})?$');
alter table public.comments drop constraint if exists comments_resolved_focus;
alter table public.comments add constraint comments_resolved_focus check (cardinality(resolved_focus) <= 300 and app_private.text_items_ok(resolved_focus, 40));
alter table public.comments drop constraint if exists comments_author_ack;
alter table public.comments add constraint comments_author_ack check (author_ack in ('', 'confirmed', 'disputed') and ((author_ack = '') = (author_ack_at is null)));

create index if not exists comments_author_top_idx on public.comments (author_id, created_at desc) where parent_id is null;

-- 改动前（第二个触发器，和原来那个并排；原来那个不动）：
-- 状态变了记 status_at；回应（resolved_*）只有管理员能记，只记在顶层评论上，记下新的提交号时作者的确认清空；
-- 作者的确认只能经 comment_ack()（网页直接改一律拒绝）。
create or replace function app_private.comments_loop_before_update()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if app_private.from_client() then
    if new.status_at is distinct from old.status_at then
      raise exception using errcode = 'QD003', message = '这些栏不能改。';
    end if;
    if new.author_ack is distinct from old.author_ack or new.author_ack_at is distinct from old.author_ack_at then
      raise exception using errcode = 'QD003', message = '确认只能由评论的作者本人点。';
    end if;
    if (new.resolved_commit is distinct from old.resolved_commit or new.resolved_focus is distinct from old.resolved_focus) and not app_private.is_admin() then
      raise exception using errcode = 'QD003', message = '只有管理员能记下回应。';
    end if;
  end if;
  if (new.resolved_commit is distinct from old.resolved_commit or new.resolved_focus is distinct from old.resolved_focus) and new.parent_id is not null then
    raise exception using errcode = 'QD005', message = '回应只记在顶层评论上。';
  end if;
  if new.status is distinct from old.status then
    new.status_at := now();
  end if;
  if new.resolved_commit is distinct from old.resolved_commit and new.resolved_commit <> '' then
    new.author_ack := '';
    new.author_ack_at := null;
  end if;
  return new;
end;
$$;
revoke all on function app_private.comments_loop_before_update() from public;

drop trigger if exists comments_loop_before_update on public.comments;
create trigger comments_loop_before_update before update on public.comments
  for each row execute function app_private.comments_loop_before_update();

-- 写入时这几栏一律从默认值开始（网页写不进去，这里再保一道）。
create or replace function app_private.comments_loop_before_insert()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if app_private.from_client() then
    new.status_at := null;
    new.resolved_commit := '';
    new.resolved_focus := '{}';
    new.author_ack := '';
    new.author_ack_at := null;
  end if;
  return new;
end;
$$;
revoke all on function app_private.comments_loop_before_insert() from public;

drop trigger if exists comments_loop_before_insert on public.comments;
create trigger comments_loop_before_insert before insert on public.comments
  for each row execute function app_private.comments_loop_before_insert();

-- 管理员能经行级权限写回应的两栏（触发器里再核对是管理员）。
grant update (resolved_commit, resolved_focus) on public.comments to authenticated;

-- ---------------------------------------------------------------- 2. 作者确认

-- 作者本人对一条已采纳或已解决的顶层评论点「确认，没问题」（confirmed）或「还有问题」（disputed）。
-- 「还有问题」把状态改回「待处理」。全站暂停时不能点；按「修改」限频。回这条评论现在的状态和确认。
create or replace function public.comment_ack(p_id uuid, p_ack text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c public.comments;
begin
  if auth.uid() is null then
    raise exception using errcode = '42501', message = '要先有身份。';
  end if;
  if p_ack is null or p_ack not in ('confirmed', 'disputed') then
    raise exception using errcode = 'QD005', message = '只能是「确认，没问题」或「还有问题」。';
  end if;
  select * into c from public.comments where id = p_id for update;
  if not found or (c.hidden and c.author_id <> auth.uid()) then
    raise exception using errcode = 'QD003', message = '找不到这条评论。';
  end if;
  if c.author_id <> auth.uid() then
    raise exception using errcode = 'QD003', message = '只有评论的作者本人能确认。';
  end if;
  if c.parent_id is not null then
    raise exception using errcode = 'QD005', message = '只能对顶层评论确认（回复没有状态）。';
  end if;
  if c.deleted then
    raise exception using errcode = 'QD003', message = '已删除的评论不能确认。';
  end if;
  if c.status not in ('已采纳', '已解决') then
    raise exception using errcode = 'QD005', message = format('这条评论现在是「%s」：只有「已采纳」或「已解决」的评论能确认。', c.status);
  end if;
  if not app_private.can_write() then
    raise exception using errcode = 'QD002', message = '评论现在暂停了，过一阵再来。';
  end if;
  perform app_private.check_rate('edit');
  update public.comments set
    author_ack = p_ack,
    author_ack_at = now(),
    status = case when p_ack = 'disputed' then '待处理' else status end
  where id = p_id
  returning * into c;
  return jsonb_build_object('id', c.id, 'status', c.status, 'author_ack', c.author_ack, 'author_ack_at', c.author_ack_at);
end;
$$;

-- ---------------------------------------------------------------- 3. 我的评论和新动静

-- 调用者自己写的顶层评论（没删的），新的动静在前：
--   reply_count、last_reply：回复数和最新一条回复（摘要）；
--   new_replies：p_since 以后别人的回复（最多 10 条，摘要）；status_changed：p_since 以后状态变过（作者自己点「还有问题」改的不算）。
--   p_only_changed 为 true 时只回有新动静的。p_since 为空时 new_replies 为空、status_changed 为 false。
-- 按调用者的身份读（行级权限照旧：被隐藏的回复看不到）。没有身份时什么也不回。
create or replace function public.my_comments(p_since timestamptz default null, p_only_changed boolean default false, p_limit int default 50)
returns table (
  id uuid, target_kind text, target_ids text[], target_key text, type text, body text, status text, status_at timestamptz,
  author_ack text, author_ack_at timestamptz, resolved_commit text, resolved_focus text[], members text[], nickname text,
  created_at timestamptz, reply_count int, last_reply jsonb, new_replies jsonb, status_changed boolean, last_activity timestamptz
)
language sql
stable
security invoker
set search_path = ''
as $$
  with mine as (
    select c.* from public.comments c
    where c.author_id = auth.uid() and c.parent_id is null and not c.deleted
  ),
  x as (
    select m.*,
      (select count(*)::int from public.comments r where r.parent_id = m.id and not r.deleted) as n_replies,
      (select max(r.created_at) from public.comments r where r.parent_id = m.id and not r.deleted) as last_reply_at,
      (select jsonb_build_object('id', r.id, 'body', left(r.body, 300), 'by_admin', r.by_admin, 'nickname', r.nickname, 'mine', r.author_id = m.author_id, 'created_at', r.created_at)
         from public.comments r where r.parent_id = m.id and not r.deleted order by r.created_at desc, r.id desc limit 1) as last_r,
      coalesce((
        select jsonb_agg(s.j order by s.at desc) from (
          select r.created_at as at, jsonb_build_object('id', r.id, 'body', left(r.body, 300), 'by_admin', r.by_admin, 'nickname', r.nickname, 'created_at', r.created_at) as j
          from public.comments r
          where p_since is not null and r.parent_id = m.id and not r.deleted and r.author_id <> m.author_id and r.created_at > p_since
          order by r.created_at desc limit 10
        ) s
      ), '[]'::jsonb) as fresh,
      (p_since is not null and m.status_at is not null and m.status_at > p_since and m.status_at is distinct from m.author_ack_at) as changed
    from mine m
  )
  select x.id, x.target_kind, x.target_ids, x.target_key, x.type, left(x.body, 300), x.status, x.status_at,
    x.author_ack, x.author_ack_at, x.resolved_commit, x.resolved_focus, x.members, x.nickname,
    x.created_at, x.n_replies, x.last_r, x.fresh, x.changed,
    greatest(x.created_at, coalesce(x.status_at, x.created_at), coalesce(x.last_reply_at, x.created_at)) as last_activity
  from x
  where not coalesce(p_only_changed, false) or x.changed or jsonb_array_length(x.fresh) > 0
  order by 20 desc, x.id
  limit least(greatest(coalesce(p_limit, 50), 1), 200)
$$;

-- ---------------------------------------------------------------- 4. 「看过了」的时刻（MCP 的 my_updates 用）

create table if not exists app_private.comment_seen (
  user_id uuid primary key references auth.users (id) on delete cascade,
  seen_at timestamptz not null
);
alter table app_private.comment_seen enable row level security;
revoke all on app_private.comment_seen from public, anon, authenticated, service_role;

-- 自己上次标记看过的时刻（没标过回 null）。
create or replace function public.my_updates_seen()
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select s.seen_at from app_private.comment_seen s where s.user_id = auth.uid()
$$;

-- 标记看过：记到 p_at（不给就是现在；不能晚于现在）。回记下的时刻。
create or replace function public.my_updates_mark_seen(p_at timestamptz default null)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  t timestamptz := least(coalesce(p_at, now()), now());
begin
  if auth.uid() is null then
    raise exception using errcode = '42501', message = '要先有身份。';
  end if;
  insert into app_private.comment_seen (user_id, seen_at) values (auth.uid(), t)
  on conflict (user_id) do update set seen_at = greatest(app_private.comment_seen.seen_at, excluded.seen_at);
  return (select s.seen_at from app_private.comment_seen s where s.user_id = auth.uid());
end;
$$;

-- ---------------------------------------------------------------- 5. 草稿：回应的设置

alter table public.graph_drafts add column if not exists responses jsonb not null default '{}'::jsonb;
alter table public.graph_drafts drop constraint if exists graph_drafts_responses;
alter table public.graph_drafts add constraint graph_drafts_responses check (jsonb_typeof(responses) = 'object' and octet_length(responses::text) <= 400000);

-- 草稿的 JSON（换成新版）：多带 responses。
create or replace function app_private.draft_json(d public.graph_drafts)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', d.id, 'status', d.status, 'base_commit', d.base_commit, 'ops', d.ops, 'note', d.note,
    'responds_to', to_jsonb(d.responds_to), 'responses', d.responses, 'rev', d.rev, 'created_by', d.created_by,
    'created_at', d.created_at, 'updated_at', d.updated_at, 'closed_at', d.closed_at, 'published_commit', d.published_commit)
$$;
revoke all on function app_private.draft_json(public.graph_drafts) from public, anon, authenticated;

-- 存回应的设置：{ "<评论编号>": { "status": "已采纳"|"已解决", "text": "回复文字（可含 {链接}）", "focus": ["N1", "E2", …] }, … }，
-- 只对进行中的草稿，版本对上才改。focus（差异页标出的编号）由接入点在发布时算好写进来，发布后补做回应时还用得上。
create or replace function public.graph_draft_set_responses(p_expected_rev int, p_responses jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  d public.graph_drafts;
  k text;
  v jsonb;
begin
  perform app_private.require_admin();
  if p_responses is null or jsonb_typeof(p_responses) <> 'object' then
    raise exception using errcode = '22023', message = '回应的设置要是一个对象。';
  end if;
  for k, v in select * from jsonb_each(p_responses) loop
    if k !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' or jsonb_typeof(v) <> 'object'
      or (v ? 'status' and coalesce(v ->> 'status', '') not in ('已采纳', '已解决'))
      or (v ? 'text' and (jsonb_typeof(v -> 'text') <> 'string' or char_length(v ->> 'text') > 1500))
      or (v ? 'focus' and (jsonb_typeof(v -> 'focus') <> 'array' or jsonb_array_length(v -> 'focus') > 300
          or exists (select 1 from jsonb_array_elements(v -> 'focus') as f where jsonb_typeof(f) <> 'string' or char_length(f #>> '{}') not between 1 and 40)))
      or exists (select 1 from jsonb_object_keys(v) as kk where kk not in ('status', 'text', 'focus'))
    then
      raise exception using errcode = '22023', message = format('回应的设置不对：%s', k);
    end if;
  end loop;
  perform pg_advisory_xact_lock(hashtext('qidian.graph_draft'));
  select * into d from public.graph_drafts where status = 'open';
  if not found then
    raise exception 'draft_conflict: 没有进行中的草稿。' using errcode = 'P0001';
  end if;
  if p_expected_rev is null or d.rev <> p_expected_rev then
    raise exception 'draft_conflict: 草稿刚被别处改过（版本 % ，你手上的是 %），请重新读一遍再改。', d.rev, coalesce(p_expected_rev::text, '空') using errcode = 'P0001';
  end if;
  update public.graph_drafts set responses = p_responses, rev = rev + 1, updated_at = now() where id = d.id returning * into d;
  return app_private.draft_json(d);
end;
$$;

-- ---------------------------------------------------------------- 6. 授权

revoke all on function public.comment_ack(uuid, text) from public, anon;
revoke all on function public.my_comments(timestamptz, boolean, int) from public, anon;
revoke all on function public.my_updates_seen() from public, anon;
revoke all on function public.my_updates_mark_seen(timestamptz) from public, anon;
revoke all on function public.graph_draft_set_responses(int, jsonb) from public, anon;
grant execute on function public.comment_ack(uuid, text) to authenticated;
grant execute on function public.my_comments(timestamptz, boolean, int) to authenticated;
grant execute on function public.my_updates_seen() to authenticated;
grant execute on function public.my_updates_mark_seen(timestamptz) to authenticated;
grant execute on function public.graph_draft_set_responses(int, jsonb) to authenticated;

notify pgrst, 'reload schema';
