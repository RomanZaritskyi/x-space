create table public.calendar_day_overrides (
  family_id uuid not null references public.families(id),
  day date not null,
  morning_parent smallint check (morning_parent in (1, 2)),
  evening_parent smallint check (evening_parent in (1, 2)),
  primary key (family_id, day),
  check (morning_parent is not null or evening_parent is not null)
);

create table public.calendar_edits (
  id bigint generated always as identity primary key,
  family_id uuid not null references public.families(id),
  author smallint not null,
  created_at timestamptz not null default clock_timestamp(),
  changes jsonb not null check (jsonb_array_length(changes) > 0),
  foreign key (family_id, author) references public.family_members(family_id, parent)
);

create index calendar_edits_family_order on public.calendar_edits (family_id, id desc);

alter table public.calendar_day_overrides enable row level security;
alter table public.calendar_edits enable row level security;
revoke all on public.calendar_day_overrides, public.calendar_edits from public, anon, authenticated;
grant select on public.calendar_day_overrides, public.calendar_edits to authenticated;

create policy calendar_days_read on public.calendar_day_overrides for select to authenticated
  using (xspace_private.is_member(family_id));
create policy calendar_edits_read on public.calendar_edits for select to authenticated
  using (xspace_private.is_member(family_id));

create function xspace_private.baseline_day(p_family uuid, p_day date)
returns table (morning smallint, evening smallint)
language sql stable set search_path = ''
as $$
  with moved as (
    select slot_date, starts_at
    from public.schedule_overrides
    where family_id = p_family and starts_at is not null
  ), slots as (
    select p_day - offset_days as slot_date,
           p_day - offset_days + f.school_pickup as starts_at
    from public.families f
    cross join generate_series(0, 7 + 3 * (select count(*)::int from moved)) as offset_days
    where f.id = p_family
      and extract(isodow from p_day - offset_days) in (1, 3, 5)
      and not exists (select from moved where slot_date = p_day - offset_days)
    union all
    select slot_date, starts_at from moved where starts_at < p_day + 1
  )
  select
    (select xspace_private.slot_owner(p_family, slot_date)
     from slots where starts_at < p_day + time '12:00' order by starts_at desc limit 1),
    (select xspace_private.slot_owner(p_family, slot_date)
     from slots where starts_at < p_day + 1 order by starts_at desc limit 1);
$$;

create function public.edit_calendar_days(
  p_family uuid, p_from date, p_to date, p_part text, p_parent smallint
) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  actor smallint := public.my_parent(p_family);
  target_day date;
  baseline record;
  previous public.calendar_day_overrides%rowtype;
  next_morning smallint;
  next_evening smallint;
  before_morning smallint;
  before_evening smallint;
  after_morning smallint;
  after_evening smallint;
  changes jsonb := '[]'::jsonb;
begin
  if actor is null then raise exception 'Доступ до календаря відсутній.'; end if;

  if p_from is null or p_to is null or not isfinite(p_from) or not isfinite(p_to)
     or p_to < p_from or p_to - p_from >= 366
     or p_from < date '1900-01-01' or p_to > date '9999-12-31'
     or p_part is null or p_part not in ('all', 'morning', 'evening')
     or (p_parent is not null and p_parent not in (1, 2)) then
    raise exception 'Оберіть дати в правильному порядку, до 366 днів за раз.';
  end if;

  perform 1 from public.families where id = p_family for update;
  for target_day in select p_from + d from generate_series(0, p_to - p_from) d loop
    select * into baseline from xspace_private.baseline_day(p_family, target_day);
    select * into previous from public.calendar_day_overrides
      where family_id = p_family and day = target_day;

    before_morning := coalesce(previous.morning_parent, baseline.morning);
    before_evening := coalesce(previous.evening_parent, baseline.evening);
    next_morning := case when p_part in ('all', 'morning')
      then nullif(p_parent, baseline.morning) else previous.morning_parent end;
    next_evening := case when p_part in ('all', 'evening')
      then nullif(p_parent, baseline.evening) else previous.evening_parent end;
    after_morning := coalesce(next_morning, baseline.morning);
    after_evening := coalesce(next_evening, baseline.evening);

    if (next_morning, next_evening) is not distinct from (previous.morning_parent, previous.evening_parent) then
      continue;
    end if;

    if next_morning is null and next_evening is null then
      delete from public.calendar_day_overrides where family_id = p_family and day = target_day;
    else
      insert into public.calendar_day_overrides (family_id, day, morning_parent, evening_parent)
      values (p_family, target_day, next_morning, next_evening)
      on conflict (family_id, day) do update
      set morning_parent = excluded.morning_parent, evening_parent = excluded.evening_parent;
    end if;

    changes := changes || jsonb_build_array(jsonb_build_object(
      'day', target_day, 'before_morning', before_morning, 'after_morning', after_morning,
      'before_evening', before_evening, 'after_evening', after_evening
    ));
  end loop;

  if jsonb_array_length(changes) > 0 then
    insert into public.calendar_edits (family_id, author, changes) values (p_family, actor, changes);
  end if;
  return jsonb_array_length(changes);
end;
$$;

revoke all on function xspace_private.baseline_day(uuid, date) from public, anon, authenticated;
revoke all on function public.edit_calendar_days(uuid, date, date, text, smallint) from public, anon;
grant execute on function public.edit_calendar_days(uuid, date, date, text, smallint) to authenticated;

revoke execute on function public.propose_change(uuid, text, date, date, timestamp, text) from authenticated;
revoke execute on function public.resolve_proposal(uuid, text) from authenticated;
