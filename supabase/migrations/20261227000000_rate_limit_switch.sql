-- 第八份迁移（2026-12-27）：游客写的次数限制改成一个开关，平时关着（不限次数）。
-- 在已经执行过前七份的库上追加执行；空库上一到八依次执行也行。
-- 整个文件可以一次贴进 Supabase 的 SQL 编辑器执行；重复执行不报错，也不会把已经打开的开关关回去；不动已有的评论和表态。
-- 不要再执行前七份。
--
-- 这一份改的：
--   1. 全站开关那一行 public.site_settings 加一栏 rate_limited，默认关。管理员在网站「管理 → 评论」里能开能关，别人改不了。
--   2. app_private.check_rate：开关关着就放行；打开以后照原来的数限——
--      评论每 10 分钟 10 条、每天 60 条；表态每 10 分钟 60 次、每天 300 次；改评论每 10 分钟 30 次、每天 100 次。从打开那一刻起算。
--   3. public.agent_signup_claim（接入点给新的专属网址建身份以前来占名额）：开关关着就不数个数，照样记一笔。
-- 不变的：正文和称呼的字数上限、只能改自己的、「暂停所有评论」、不许冒充管理员。

alter table public.site_settings add column if not exists rate_limited boolean not null default false;
comment on column public.site_settings.rate_limited is '限不限游客写的次数：平时关着，有人刷屏时打开';

-- 行级权限照旧（settings_admin_change：只有管理员能改），这里只放开这一栏。
grant update (rate_limited) on public.site_settings to authenticated;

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
  if not coalesce((select rate_limited from public.site_settings where id = 1), false) then
    return;
  end if;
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
  if coalesce((select x.rate_limited from public.site_settings x where x.id = 1), false) then
    select count(*) into n from app_private.agent_signups s where s.created_at > now() - interval '1 day';
    if n >= c.global_day then return 'global_day'; end if;
    select count(*) into n from app_private.agent_signups s where s.ip_hash = h and s.created_at > now() - interval '1 day';
    if n >= c.per_ip_day then return 'ip_day'; end if;
    select count(*) into n from app_private.agent_signups s where s.ip_hash = h and s.created_at > now() - interval '1 hour';
    if n >= c.per_ip_hour then return 'ip_hour'; end if;
  end if;
  insert into app_private.agent_signups (ip_hash) values (h);
  return 'ok';
end;
$$;

notify pgrst, 'reload schema';
