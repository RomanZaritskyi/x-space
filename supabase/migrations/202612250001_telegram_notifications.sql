create table xspace_private.telegram_runtime (
  singleton boolean primary key default true check (singleton),
  cron_token text not null default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  bot_username text check (bot_username ~ '^[A-Za-z0-9_]{5,32}$')
);
insert into xspace_private.telegram_runtime default values;

create table xspace_private.telegram_links (
  user_id uuid primary key references auth.users(id) on delete cascade,
  chat_id bigint not null unique check (chat_id > 0),
  chat_label text not null default '' check (char_length(chat_label) <= 64),
  linked_at timestamptz not null default now()
);

create table xspace_private.telegram_link_codes (
  user_id uuid primary key references auth.users(id) on delete cascade,
  code_hash bytea not null unique,
  expires_at timestamptz not null
);

create table xspace_private.telegram_deliveries (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  tag text not null,
  kind text not null check (kind in ('change', 'school_morning', 'school_evening', 'school_both', 'test', 'comment')),
  ready_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '1 day',
  attempts smallint not null default 0,
  finished_at timestamptz,
  unique (user_id, tag)
);
create index telegram_deliveries_ready on xspace_private.telegram_deliveries (ready_at, id) where finished_at is null;

revoke all on xspace_private.telegram_runtime, xspace_private.telegram_links,
  xspace_private.telegram_link_codes, xspace_private.telegram_deliveries
  from public, anon, authenticated;

create function xspace_private.copy_telegram_to_push(p_ids bigint[]) returns void
language sql security definer set search_path = ''
as $$
  insert into xspace_private.push_deliveries (endpoint, tag, kind, expires_at)
  select d.endpoint, q.tag, q.kind, q.expires_at
  from xspace_private.telegram_deliveries q
  join xspace_private.push_devices d using (user_id)
  where q.id = any (p_ids) and q.kind <> 'test' and q.expires_at > now()
    and exists (select from public.family_members m where m.user_id = q.user_id)
  on conflict (endpoint, tag) do nothing;
$$;

create function xspace_private.release_telegram_link() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform xspace_private.copy_telegram_to_push(array(
    select q.id from xspace_private.telegram_deliveries q
    where q.user_id = old.user_id and q.finished_at is null
  ));
  delete from xspace_private.telegram_deliveries q where q.user_id = old.user_id and q.finished_at is null;
  return old;
end;
$$;

create trigger telegram_link_removed after delete on xspace_private.telegram_links
for each row execute function xspace_private.release_telegram_link();

create function xspace_private.forget_telegram_member() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if old.user_id is null then return null; end if;
  if tg_op = 'UPDATE' then
    if new.user_id is not distinct from old.user_id and new.family_id = old.family_id then return null; end if;
  end if;
  delete from xspace_private.telegram_deliveries q where q.user_id = old.user_id and q.finished_at is null;
  delete from xspace_private.telegram_link_codes c where c.user_id = old.user_id;
  delete from xspace_private.telegram_links l where l.user_id = old.user_id;
  return null;
end;
$$;

create trigger telegram_member_removed after delete or update of user_id, family_id on public.family_members
for each row execute function xspace_private.forget_telegram_member();

create or replace function xspace_private.notify_calendar_edit() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  with recipients as (
    select m.user_id,
      exists (select from xspace_private.telegram_links l where l.user_id = m.user_id) as linked
    from public.family_members m
    where m.family_id = new.family_id and m.parent <> new.author and m.user_id is not null
  ), telegram as (
    insert into xspace_private.telegram_deliveries (user_id, tag, kind)
    select r.user_id, 'edit-' || new.id, 'change' from recipients r where r.linked
    on conflict (user_id, tag) do nothing
  )
  insert into xspace_private.push_deliveries (endpoint, tag, kind)
  select d.endpoint, 'edit-' || new.id, 'change'
  from recipients r join xspace_private.push_devices d using (user_id)
  where not r.linked
  on conflict (endpoint, tag) do nothing;
  return new;
end;
$$;

create or replace function xspace_private.notify_calendar_comment() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  with recipients as (
    select m.user_id,
      exists (select from xspace_private.telegram_links l where l.user_id = m.user_id) as linked
    from public.family_members m
    where m.family_id = new.family_id and m.parent <> new.author and m.user_id is not null
  ), telegram as (
    insert into xspace_private.telegram_deliveries (user_id, tag, kind)
    select r.user_id, 'comment-' || to_char(new.day, 'YYYY-MM-DD') || '-' || new.id, 'comment'
    from recipients r where r.linked
    on conflict (user_id, tag) do nothing
  )
  insert into xspace_private.push_deliveries (endpoint, tag, kind)
  select d.endpoint, 'comment-' || to_char(new.day, 'YYYY-MM-DD') || '-' || new.id, 'comment'
  from recipients r join xspace_private.push_devices d using (user_id)
  where not r.linked
  on conflict (endpoint, tag) do nothing;
  return new;
end;
$$;

create or replace function xspace_private.queue_school_reminders(p_now timestamptz) returns void
language sql security definer set search_path = ''
as $$
  with clock as (
    select p_now at time zone 'Europe/Kyiv' as local_now
  ), due as (
    select p.user_id, c.local_now::date + 1 as day
    from xspace_private.push_preferences p cross join clock c
    where p.reminder_enabled
      and p.reminder_time <= c.local_now::time
      and c.local_now < c.local_now::date + p.reminder_time + interval '15 minutes'
      and extract(isodow from c.local_now::date + 1) between 1 and 5
  ), school as (
    select due.day, due.user_id,
      coalesce(o.morning_parent, b.morning) = m.parent as morning,
      coalesce(o.evening_parent, b.evening) = m.parent as evening,
      exists (select from xspace_private.telegram_links l where l.user_id = due.user_id) as linked
    from due
    join public.family_members m on m.user_id = due.user_id
    left join public.calendar_day_overrides o on o.family_id = m.family_id and o.day = due.day
    cross join lateral xspace_private.baseline_day(m.family_id, due.day) b
  ), reminders as (
    select s.user_id, s.linked, 'school-' || s.day as tag, case
      when s.morning and s.evening then 'school_both'
      when s.morning then 'school_morning'
      else 'school_evening'
    end as kind, (s.day::timestamp at time zone 'Europe/Kyiv') as expires_at
    from school s where s.morning or s.evening
  ), telegram as (
    insert into xspace_private.telegram_deliveries (user_id, tag, kind, expires_at)
    select r.user_id, r.tag, r.kind, r.expires_at
    from reminders r
    where r.linked and not exists (
      select from xspace_private.push_deliveries q
      join xspace_private.push_devices d using (endpoint)
      where d.user_id = r.user_id and q.tag = r.tag
    )
    on conflict (user_id, tag) do nothing
  )
  insert into xspace_private.push_deliveries (endpoint, tag, kind, expires_at)
  select d.endpoint, r.tag, r.kind, r.expires_at
  from reminders r join xspace_private.push_devices d using (user_id)
  where not r.linked and not exists (
    select from xspace_private.telegram_deliveries q where q.user_id = r.user_id and q.tag = r.tag
  )
  on conflict (endpoint, tag) do nothing;
$$;

create function public.telegram_settings() returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'available',
      exists (select from public.family_members m where m.user_id = auth.uid())
      and exists (select from xspace_private.telegram_runtime r where r.bot_username is not null),
    'connected', l.user_id is not null,
    'chat_label', l.chat_label,
    'linked_at', l.linked_at
  )
  from (select) as one
  left join xspace_private.telegram_links l on l.user_id = auth.uid();
$$;

create function public.create_telegram_link() returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  who uuid := auth.uid();
  bot text;
  code text := replace(gen_random_uuid()::text, '-', '');
  valid_until timestamptz := now() + interval '10 minutes';
begin
  if who is null or not exists (select from public.family_members m where m.user_id = who) then
    raise exception 'Доступ до сімейного календаря відсутній.';
  end if;
  select r.bot_username into bot from xspace_private.telegram_runtime r where r.singleton;
  if bot is null then raise exception 'Telegram-сповіщення ще не налаштовані.'; end if;

  insert into xspace_private.telegram_link_codes (user_id, code_hash, expires_at)
  values (who, sha256(convert_to(code, 'UTF8')), valid_until)
  on conflict (user_id) do update
    set code_hash = excluded.code_hash, expires_at = excluded.expires_at;

  return jsonb_build_object('url', 'https://t.me/' || bot || '?start=' || code, 'expires_at', valid_until);
end;
$$;

create function public.disconnect_telegram() returns void
language sql security definer set search_path = ''
as $$
  delete from xspace_private.telegram_link_codes c where c.user_id = auth.uid();
  delete from xspace_private.telegram_links l where l.user_id = auth.uid();
$$;

create function public.test_telegram() returns void
language plpgsql security definer set search_path = ''
as $$
declare
  who uuid := auth.uid();
begin
  if who is null
     or not exists (select from public.family_members m where m.user_id = who)
     or not exists (select from xspace_private.telegram_links l where l.user_id = who) then
    raise exception 'Спершу підключи Telegram.';
  end if;
  insert into xspace_private.telegram_deliveries (user_id, tag, kind, expires_at)
  values (who, 'test-' || floor(extract(epoch from now()) / 60), 'test', now() + interval '5 minutes')
  on conflict (user_id, tag) do nothing;
end;
$$;

create function public.telegram_runtime_config(p_token text, p_bot_username text default null) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  runtime xspace_private.telegram_runtime%rowtype;
begin
  select * into runtime from xspace_private.telegram_runtime r
    where r.singleton and r.cron_token = p_token for update;
  if not found then return null; end if;

  if p_bot_username is not null then
    update xspace_private.telegram_runtime r set bot_username = p_bot_username
    where r.singleton
    returning r.* into runtime;
  end if;

  return jsonb_build_object('bot_username', runtime.bot_username);
end;
$$;

create function public.accept_telegram_start(p_code text, p_chat_id bigint, p_chat_label text) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  owner uuid;
begin
  if p_chat_id is null or p_chat_id <= 0 then return 'invalid'; end if;

  select c.user_id into owner from xspace_private.telegram_link_codes c
    where c.code_hash = sha256(convert_to(p_code, 'UTF8')) and c.expires_at > now()
      and exists (select from public.family_members m where m.user_id = c.user_id)
    for update;

  if owner is null then
    if exists (select from xspace_private.telegram_links l where l.chat_id = p_chat_id) then
      return 'already_linked';
    end if;
    return 'invalid';
  end if;

  if exists (select from xspace_private.telegram_links l where l.chat_id = p_chat_id and l.user_id <> owner) then
    return 'chat_taken';
  end if;

  begin
    insert into xspace_private.telegram_links (user_id, chat_id, chat_label, linked_at)
    values (owner, p_chat_id, left(coalesce(p_chat_label, ''), 64), now())
    on conflict (user_id) do update
      set chat_id = excluded.chat_id, chat_label = excluded.chat_label, linked_at = excluded.linked_at;
  exception when unique_violation then
    return 'chat_taken';
  end;

  delete from xspace_private.telegram_link_codes c where c.user_id = owner;
  return 'linked';
end;
$$;

create function public.drop_telegram_chat(p_chat_id bigint, p_at timestamptz) returns void
language sql security definer set search_path = ''
as $$
  delete from xspace_private.telegram_links l
  where l.chat_id = p_chat_id and l.linked_at < p_at + interval '1 second';
$$;

create function public.claim_telegram_deliveries()
returns table (id bigint, chat_id bigint, kind text, tag text, attempts smallint)
language plpgsql security definer set search_path = ''
as $$
declare
  abandoned bigint[];
begin
  perform xspace_private.queue_school_reminders(now());
  delete from xspace_private.telegram_deliveries q where q.expires_at < now() - interval '1 day';

  with closed as (
    update xspace_private.telegram_deliveries q set finished_at = now()
    where q.finished_at is null and (
      (q.attempts >= 5 and q.ready_at <= now())
      or not exists (select from xspace_private.telegram_links l where l.user_id = q.user_id)
    )
    returning q.id
  )
  select array_agg(c.id) into abandoned from closed c;
  perform xspace_private.copy_telegram_to_push(abandoned);

  return query
  with batch as (
    select q.id, l.chat_id
    from xspace_private.telegram_deliveries q
    join xspace_private.telegram_links l on l.user_id = q.user_id
    where q.finished_at is null and q.ready_at <= now() and q.expires_at > now() and q.attempts < 5
      and exists (select from public.family_members m where m.user_id = q.user_id)
    order by q.ready_at, q.id
    limit 8 for update of q skip locked
  ), leased as (
    update xspace_private.telegram_deliveries q
    set ready_at = now() + interval '2 minutes', attempts = q.attempts + 1
    from batch b where q.id = b.id
    returning q.id, b.chat_id, q.kind, q.tag, q.attempts
  )
  select s.id, s.chat_id, s.kind, s.tag, s.attempts from leased s order by s.id;
end;
$$;

create or replace function public.claim_push_deliveries()
returns table (id bigint, endpoint text, kind text, tag text, p256dh text, auth_key text, attempts smallint, ttl integer)
language plpgsql security definer set search_path = ''
as $$
declare
  overdue bigint[];
begin
  perform xspace_private.queue_school_reminders(now());

  with stuck as (
    select t.id from xspace_private.telegram_deliveries t
    where t.finished_at is null and t.kind <> 'test'
      and t.ready_at <= now() - interval '5 minutes' and t.expires_at > now()
      and exists (select from xspace_private.push_devices d where d.user_id = t.user_id)
    for update skip locked
  ), closed as (
    update xspace_private.telegram_deliveries t set finished_at = now()
    from stuck s where t.id = s.id
    returning t.id
  )
  select array_agg(c.id) into overdue from closed c;
  perform xspace_private.copy_telegram_to_push(overdue);

  delete from xspace_private.push_deliveries q where q.expires_at < now() - interval '1 day';
  return query
  with batch as (
    select q.id from xspace_private.push_deliveries q
    where q.finished_at is null and q.ready_at <= now() and q.expires_at > now() and q.attempts < 5
    order by q.ready_at, q.id
    limit 8 for update skip locked
  ), leased as (
    update xspace_private.push_deliveries q
    set ready_at = now() + interval '2 minutes', attempts = q.attempts + 1
    from batch where q.id = batch.id
    returning q.*
  )
  select q.id, q.endpoint, q.kind, q.tag, d.p256dh, d.auth_key, q.attempts,
    greatest(1, floor(extract(epoch from q.expires_at - now()))::int)
  from leased q join xspace_private.push_devices d using (endpoint);
end;
$$;

create function public.finish_telegram_deliveries(p_results jsonb) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  exhausted bigint[];
begin
  with results as (
    select q.id, q.attempts, r.outcome,
      now() + greatest(q.attempts * interval '2 minutes', coalesce(r.retry_after, 0) * interval '1 second') as next_try
    from xspace_private.telegram_deliveries q
    join jsonb_to_recordset(p_results) as r(id bigint, attempts smallint, outcome text, retry_after integer)
      on r.id = q.id and r.attempts = q.attempts
    where r.outcome in ('sent', 'retry', 'failed')
  ), done as (
    update xspace_private.telegram_deliveries q
    set finished_at = case when s.outcome = 'retry' and q.attempts < 5 and s.next_try < q.expires_at
          then null else now() end,
        ready_at = case when s.outcome = 'retry' then s.next_try else q.ready_at end
    from results s
    where q.id = s.id and q.attempts = s.attempts and q.finished_at is null
    returning q.id, s.outcome, q.finished_at
  )
  select array_agg(d.id) into exhausted from done d
  where d.outcome = 'failed' or (d.outcome = 'retry' and d.finished_at is not null);
  perform xspace_private.copy_telegram_to_push(exhausted);

  delete from xspace_private.telegram_links l
  using xspace_private.telegram_deliveries q,
    jsonb_to_recordset(p_results) as r(id bigint, attempts smallint, outcome text)
  where l.user_id = q.user_id and q.id = r.id and q.attempts = r.attempts and q.finished_at is null
    and r.outcome = 'gone' and l.linked_at <= q.ready_at - interval '2 minutes';
end;
$$;

revoke all on function public.telegram_settings(), public.create_telegram_link(),
  public.disconnect_telegram(), public.test_telegram()
  from public, anon;
grant execute on function public.telegram_settings(), public.create_telegram_link(),
  public.disconnect_telegram(), public.test_telegram()
  to authenticated;

revoke all on function public.telegram_runtime_config(text,text), public.accept_telegram_start(text,bigint,text),
  public.drop_telegram_chat(bigint,timestamptz), public.claim_telegram_deliveries(),
  public.finish_telegram_deliveries(jsonb)
  from public, anon, authenticated;
grant execute on function public.telegram_runtime_config(text,text), public.accept_telegram_start(text,bigint,text),
  public.drop_telegram_chat(bigint,timestamptz), public.claim_telegram_deliveries(),
  public.finish_telegram_deliveries(jsonb)
  to service_role;

revoke all on function xspace_private.copy_telegram_to_push(bigint[]), xspace_private.release_telegram_link(),
  xspace_private.forget_telegram_member()
  from public, anon, authenticated;
