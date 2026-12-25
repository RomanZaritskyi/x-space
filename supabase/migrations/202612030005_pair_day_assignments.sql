create or replace function public.edit_calendar_days(
  p_family uuid, p_from date, p_to date, p_part text, p_parent smallint
) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  actor smallint := public.my_parent(p_family);
  target_day date;
  baseline record;
  previous public.calendar_day_overrides%rowtype;
  selected_morning smallint;
  selected_evening smallint;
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

  selected_morning := case when p_part = 'evening' then 3 - p_parent else p_parent end;
  selected_evening := case when p_part = 'morning' then 3 - p_parent else p_parent end;

  perform 1 from public.families where id = p_family for update;
  for target_day in select p_from + d from generate_series(0, p_to - p_from) d loop
    select * into baseline from xspace_private.baseline_day(p_family, target_day);
    select * into previous from public.calendar_day_overrides
      where family_id = p_family and day = target_day;

    before_morning := coalesce(previous.morning_parent, baseline.morning);
    before_evening := coalesce(previous.evening_parent, baseline.evening);
    next_morning := nullif(selected_morning, baseline.morning);
    next_evening := nullif(selected_evening, baseline.evening);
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

comment on function public.edit_calendar_days(uuid, date, date, text, smallint) is
  'Assigns both parts of the day and records the edit atomically.';
