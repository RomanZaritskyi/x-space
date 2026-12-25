create function public.change_calendar_days(
  p_family uuid, p_from date, p_to date, p_part text, p_parent smallint
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  actor smallint := public.my_parent(p_family);
  target_day date;
  baseline record;
  previous public.calendar_day_overrides%rowtype;
  next_morning smallint;
  next_evening smallint;
  changes jsonb := '[]'::jsonb;
  saved_id bigint;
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
  for target_day in select p_from + d from generate_series(0, p_to - p_from) d order by d loop
    select * into baseline from xspace_private.baseline_day(p_family, target_day);
    select * into previous from public.calendar_day_overrides
      where family_id = p_family and day = target_day;

    next_morning := case when p_part in ('all', 'morning')
      then nullif(p_parent, baseline.morning) else previous.morning_parent end;
    next_evening := case when p_part in ('all', 'evening')
      then nullif(p_parent, baseline.evening) else previous.evening_parent end;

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
      'day', target_day,
      'before_morning', coalesce(previous.morning_parent, baseline.morning),
      'after_morning', coalesce(next_morning, baseline.morning),
      'before_evening', coalesce(previous.evening_parent, baseline.evening),
      'after_evening', coalesce(next_evening, baseline.evening)
    ));
  end loop;

  if jsonb_array_length(changes) > 0 then
    insert into public.calendar_edits (family_id, author, changes)
    values (p_family, actor, changes)
    returning id into saved_id;
  end if;
  return jsonb_build_object('edit_id', saved_id, 'changes', changes);
end;
$$;

create function public.undo_calendar_edit(p_family uuid, p_edit bigint) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  actor smallint := public.my_parent(p_family);
  original jsonb;
  item jsonb;
  target_day date;
  baseline record;
  previous public.calendar_day_overrides%rowtype;
  current_morning smallint;
  current_evening smallint;
  target_morning smallint;
  target_evening smallint;
  touched_morning boolean;
  touched_evening boolean;
  next_morning smallint;
  next_evening smallint;
  all_reverted boolean := true;
  conflicting boolean := false;
  changes jsonb := '[]'::jsonb;
  saved_id bigint;
begin
  if actor is null then raise exception 'Доступ до календаря відсутній.'; end if;

  perform 1 from public.families where id = p_family for update;
  select e.changes into original from public.calendar_edits e
    where e.id = p_edit and e.family_id = p_family and e.author = actor;
  if not found then raise exception 'Цю зміну не можна скасувати.'; end if;

  for item in select c.value from jsonb_array_elements(original) c order by (c.value ->> 'day')::date loop
    target_day := (item ->> 'day')::date;
    select * into baseline from xspace_private.baseline_day(p_family, target_day);
    select * into previous from public.calendar_day_overrides
      where family_id = p_family and day = target_day;

    current_morning := coalesce(previous.morning_parent, baseline.morning);
    current_evening := coalesce(previous.evening_parent, baseline.evening);
    touched_morning := (item ->> 'before_morning') is distinct from (item ->> 'after_morning');
    touched_evening := (item ->> 'before_evening') is distinct from (item ->> 'after_evening');
    target_morning := case when touched_morning then (item ->> 'before_morning')::smallint else current_morning end;
    target_evening := case when touched_evening then (item ->> 'before_evening')::smallint else current_evening end;

    if (touched_morning and current_morning is distinct from (item ->> 'after_morning')::smallint)
       or (touched_evening and current_evening is distinct from (item ->> 'after_evening')::smallint) then
      conflicting := true;
    end if;

    if (target_morning, target_evening) is not distinct from (current_morning, current_evening) then
      continue;
    end if;
    all_reverted := false;

    next_morning := case when touched_morning
      then nullif(target_morning, baseline.morning) else previous.morning_parent end;
    next_evening := case when touched_evening
      then nullif(target_evening, baseline.evening) else previous.evening_parent end;

    if next_morning is null and next_evening is null then
      delete from public.calendar_day_overrides where family_id = p_family and day = target_day;
    else
      insert into public.calendar_day_overrides (family_id, day, morning_parent, evening_parent)
      values (p_family, target_day, next_morning, next_evening)
      on conflict (family_id, day) do update
      set morning_parent = excluded.morning_parent, evening_parent = excluded.evening_parent;
    end if;

    changes := changes || jsonb_build_array(jsonb_build_object(
      'day', target_day,
      'before_morning', current_morning, 'after_morning', target_morning,
      'before_evening', current_evening, 'after_evening', target_evening
    ));
  end loop;

  if all_reverted then
    return jsonb_build_object('edit_id', null, 'changes', '[]'::jsonb);
  end if;
  if conflicting then
    raise exception 'Графік уже змінився, тому скасувати не можна. Перевір ці дні й зміни їх вручну.';
  end if;

  insert into public.calendar_edits (family_id, author, changes)
  values (p_family, actor, changes)
  returning id into saved_id;
  return jsonb_build_object('edit_id', saved_id, 'changes', changes);
end;
$$;

create function public.calendar_comment_summary(p_family uuid, p_from date, p_to date)
returns table (day date, total bigint, unread bigint)
language sql stable security invoker set search_path = ''
as $$
  select c.day, count(*),
    count(*) filter (where c.author <> public.my_parent(p_family) and c.read_at is null)
  from public.calendar_comments c
  where c.family_id = p_family and c.day between p_from and p_to
  group by c.day;
$$;

revoke all on function public.change_calendar_days(uuid,date,date,text,smallint),
  public.undo_calendar_edit(uuid,bigint), public.calendar_comment_summary(uuid,date,date)
  from public, anon;
grant execute on function public.change_calendar_days(uuid,date,date,text,smallint),
  public.undo_calendar_edit(uuid,bigint), public.calendar_comment_summary(uuid,date,date)
  to authenticated;
