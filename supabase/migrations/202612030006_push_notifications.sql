create table xspace_private.push_devices (
  endpoint text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  p256dh text not null,
  auth_key text not null
);
create index push_devices_user on xspace_private.push_devices (user_id);

create table xspace_private.push_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  reminder_enabled boolean not null default false,
  reminder_time time not null default '19:00'
);

create table xspace_private.push_deliveries (
  id bigint generated always as identity primary key,
  endpoint text not null references xspace_private.push_devices(endpoint) on delete cascade,
  tag text not null,
  kind text not null check (kind in ('change', 'school_morning', 'school_evening', 'school_both', 'test')),
  ready_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '1 day',
  attempts smallint not null default 0,
  finished_at timestamptz,
  unique (endpoint, tag)
);
create index push_deliveries_ready on xspace_private.push_deliveries (ready_at, id) where finished_at is null;

revoke all on xspace_private.push_devices, xspace_private.push_preferences, xspace_private.push_deliveries
  from public, anon, authenticated;

create function public.notification_settings(p_endpoint text default null) returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'device_enabled', exists (
      select from xspace_private.push_devices where user_id = auth.uid() and endpoint = p_endpoint
    ),
    'reminder_enabled', coalesce((
      select reminder_enabled from xspace_private.push_preferences where user_id = auth.uid()
    ), false),
    'reminder_time', coalesce((
      select reminder_time from xspace_private.push_preferences where user_id = auth.uid()
    ), time '19:00')
  );
$$;

create function public.enable_push_device(p_endpoint text, p_p256dh text, p_auth text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  who uuid := auth.uid();
begin
  if who is null or not exists (select from public.family_members where user_id = who) then
    raise exception 'Доступ до сімейного календаря відсутній.';
  end if;
  if p_endpoint is null or length(p_endpoint) > 2048
     or p_endpoint !~ '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)+push\.apple\.com|([a-z0-9-]+\.)+notify\.windows\.com)/[^[:space:]]+$'
     or p_p256dh is null or p_p256dh !~ '^[A-Za-z0-9_-]{87}$'
     or p_auth is null or p_auth !~ '^[A-Za-z0-9_-]{22}$' then
    raise exception 'Цей браузер не надав підтримувану підписку на сповіщення.';
  end if;

  insert into xspace_private.push_devices (endpoint, user_id, p256dh, auth_key)
  values (p_endpoint, who, p_p256dh, p_auth)
  on conflict (endpoint) do update
    set p256dh = excluded.p256dh, auth_key = excluded.auth_key
    where push_devices.user_id = excluded.user_id;
  if not found then raise exception 'Цей пристрій уже підписано з іншого акаунта.'; end if;
end;
$$;

create function public.disable_push_device(p_endpoint text) returns void
language sql security definer set search_path = ''
as $$
  delete from xspace_private.push_devices where user_id = auth.uid() and endpoint = p_endpoint;
$$;

create function public.save_school_reminders(p_enabled boolean, p_time time) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  who uuid := auth.uid();
begin
  if who is null or not exists (select from public.family_members where user_id = who) then
    raise exception 'Доступ до сімейного календаря відсутній.';
  end if;
  if p_enabled is null or p_time is null or p_time = time '24:00' then
    raise exception 'Оберіть час нагадування.';
  end if;
  insert into xspace_private.push_preferences (user_id, reminder_enabled, reminder_time)
    values (who, p_enabled, p_time)
    on conflict (user_id) do update
    set reminder_enabled = excluded.reminder_enabled, reminder_time = excluded.reminder_time;
end;
$$;

create function public.test_push_device(p_endpoint text) returns void
language sql security definer set search_path = ''
as $$
  insert into xspace_private.push_deliveries (endpoint, tag, kind, expires_at)
  select d.endpoint, 'test-' || floor(extract(epoch from now()) / 60), 'test', now() + interval '5 minutes'
  from xspace_private.push_devices d
  where user_id = auth.uid() and endpoint = p_endpoint
  on conflict (endpoint, tag) do nothing;
$$;

create function xspace_private.notify_calendar_edit() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into xspace_private.push_deliveries (endpoint, tag, kind)
  select d.endpoint, 'edit-' || new.id, 'change'
  from public.family_members m join xspace_private.push_devices d using (user_id)
  where m.family_id = new.family_id and m.parent <> new.author
  on conflict (endpoint, tag) do nothing;
  return new;
end;
$$;

create trigger calendar_edit_push after insert on public.calendar_edits
for each row execute function xspace_private.notify_calendar_edit();

create function xspace_private.queue_school_reminders(p_now timestamptz) returns void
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
    select due.day, m.parent, d.endpoint,
      coalesce(o.morning_parent, b.morning) = m.parent as morning,
      coalesce(o.evening_parent, b.evening) = m.parent as evening
    from due
    join public.family_members m on m.user_id = due.user_id
    join xspace_private.push_devices d on d.user_id = due.user_id
    left join public.calendar_day_overrides o on o.family_id = m.family_id and o.day = due.day
    cross join lateral xspace_private.baseline_day(m.family_id, due.day) b
  )
  insert into xspace_private.push_deliveries (endpoint, tag, kind, expires_at)
  select endpoint, 'school-' || day, case
    when morning and evening then 'school_both'
    when morning then 'school_morning'
    else 'school_evening'
  end, (day::timestamp at time zone 'Europe/Kyiv')
  from school where morning or evening
  on conflict (endpoint, tag) do nothing;
$$;

create function public.claim_push_deliveries()
returns table (id bigint, endpoint text, kind text, tag text, p256dh text, auth_key text, attempts smallint, ttl integer)
language plpgsql security definer set search_path = ''
as $$
begin
  perform xspace_private.queue_school_reminders(now());
  delete from xspace_private.push_deliveries where expires_at < now() - interval '1 day';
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

create function public.finish_push_deliveries(p_results jsonb) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  update xspace_private.push_deliveries q
  set finished_at = case when r.outcome = 'retry' and q.attempts < 5 then null else now() end,
      ready_at = now() + q.attempts * interval '2 minutes'
  from jsonb_to_recordset(p_results) as r(id bigint, attempts smallint, outcome text)
  where q.id = r.id and q.attempts = r.attempts and q.finished_at is null
    and r.outcome in ('sent', 'retry', 'gone', 'failed');

  delete from xspace_private.push_devices d
  using xspace_private.push_deliveries q,
    jsonb_to_recordset(p_results) as r(id bigint, attempts smallint, outcome text)
  where d.endpoint = q.endpoint and q.id = r.id and q.attempts = r.attempts and r.outcome = 'gone';
end;
$$;

revoke all on function public.notification_settings(text), public.enable_push_device(text,text,text),
  public.disable_push_device(text), public.save_school_reminders(boolean,time), public.test_push_device(text)
  from public, anon;
grant execute on function public.notification_settings(text), public.enable_push_device(text,text,text),
  public.disable_push_device(text), public.save_school_reminders(boolean,time), public.test_push_device(text)
  to authenticated;

revoke all on function public.claim_push_deliveries(), public.finish_push_deliveries(jsonb) from public, anon, authenticated;
grant execute on function public.claim_push_deliveries(), public.finish_push_deliveries(jsonb) to service_role;
revoke all on function xspace_private.notify_calendar_edit(), xspace_private.queue_school_reminders(timestamptz)
  from public, anon, authenticated;
