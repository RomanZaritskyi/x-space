\set ON_ERROR_STOP on
\set QUIET on
\pset tuples_only on
\pset format unaligned

begin;

create function pg_temp.check_that(p_ok boolean, p_message text) returns void
language plpgsql
as $$
begin
  if p_ok is not true then raise exception 'Перевірка не пройдена: %', p_message; end if;
end;
$$;

create function pg_temp.expect_error(p_sql text, p_state text, p_text text, p_message text) returns void
language plpgsql
as $$
declare
  failed boolean := false;
begin
  begin
    execute p_sql;
  exception when others then
    if sqlstate <> p_state or (p_text is not null and sqlerrm <> p_text) then
      raise exception 'Перевірка не пройдена: % (інша помилка: % %)', p_message, sqlstate, sqlerrm;
    end if;
    failed := true;
  end;
  if not failed then raise exception 'Перевірка не пройдена: % (помилки не було)', p_message; end if;
end;
$$;

create function pg_temp.act_as(p_user uuid) returns void
language sql
as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user)::text, true);
$$;

create function pg_temp.halves(p_family uuid, p_day date) returns text
language sql
as $$
  select coalesce((
    select coalesce(morning_parent::text, '-') || '/' || coalesce(evening_parent::text, '-')
    from public.calendar_day_overrides where family_id = p_family and day = p_day
  ), 'none');
$$;

insert into auth.users (id) values
  ('c0000000-0000-4000-8000-000000000001'), ('c0000000-0000-4000-8000-000000000002'),
  ('c0000000-0000-4000-8000-000000000003');
insert into public.families (id, child_label, first_friday, first_parent) values
  ('f0000000-0000-4000-8000-000000000001', 'A', '2026-12-04', 1),
  ('f0000000-0000-4000-8000-000000000002', 'B', '2026-12-04', 1);
insert into public.family_members (family_id, user_id, parent, label) values
  ('f0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001', 1, 'P1'),
  ('f0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000002', 2, 'P2'),
  ('f0000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000003', 1, 'Q1');
insert into xspace_private.telegram_links (user_id, chat_id) values
  ('c0000000-0000-4000-8000-000000000002', 990000000000001);

do $$
declare
  fam constant uuid := 'f0000000-0000-4000-8000-000000000001';
  other_fam constant uuid := 'f0000000-0000-4000-8000-000000000002';
  dad constant uuid := 'c0000000-0000-4000-8000-000000000001';
  mom constant uuid := 'c0000000-0000-4000-8000-000000000002';
  stranger constant uuid := 'c0000000-0000-4000-8000-000000000003';
  d date := date '2027-03-02';
  base smallint;
  alt smallint;
  result jsonb;
  edit_id bigint;
  edits bigint;
  queued bigint;
  comment_id bigint;
  comment_row record;
  fn text;
  body text;
begin
  select b.morning into base from xspace_private.baseline_day(fam, d) b;
  alt := 3 - base;

  set local role authenticated;
  perform pg_temp.act_as(dad);

  perform public.change_calendar_days(fam, d, d, 'evening', alt);
  perform pg_temp.check_that(pg_temp.halves(fam, d) = '-/' || alt, '1: evening чіпає лише вечір');
  perform public.change_calendar_days(fam, d, d, 'morning', alt);
  perform pg_temp.check_that(pg_temp.halves(fam, d) = alt || '/' || alt, '1: morning лишає змінений вечір');
  perform public.change_calendar_days(fam, d, d, 'evening', base);
  perform pg_temp.check_that(pg_temp.halves(fam, d) = alt || '/-', '1: evening лишає змінений ранок');

  perform public.change_calendar_days(fam, d, d, 'evening', alt);
  result := public.change_calendar_days(fam, d, d, 'morning', null);
  perform pg_temp.check_that(pg_temp.halves(fam, d) = '-/' || alt, '2: null повертає лише ранок');
  perform pg_temp.check_that(
    result -> 'changes' -> 0 = jsonb_build_object('day', d, 'before_morning', alt, 'after_morning', base,
      'before_evening', alt, 'after_evening', alt), '2: форма відповіді');
  perform public.change_calendar_days(fam, d, d, 'all', null);
  perform pg_temp.check_that(pg_temp.halves(fam, d) = 'none', '2: all з null видаляє виняток');

  reset role;
  select count(*) into edits from public.calendar_edits where family_id = fam;
  select count(*) into queued from xspace_private.telegram_deliveries where user_id = mom;
  select (3 - b.morning)::smallint into alt from xspace_private.baseline_day(fam, d + 7) b;
  set local role authenticated;

  result := public.change_calendar_days(fam, d + 7, d + 9, 'all', alt);
  reset role;
  perform pg_temp.check_that(jsonb_array_length(result -> 'changes') >= 2, '3: змінено кілька днів');
  perform pg_temp.check_that(
    (select count(*) from public.calendar_edits where family_id = fam) = edits + 1, '3: один запис');
  perform pg_temp.check_that(
    (select count(*) from xspace_private.telegram_deliveries where user_id = mom) = queued + 1,
    '3: один рядок у черзі');
  perform pg_temp.check_that(
    (select count(*) from xspace_private.telegram_deliveries
     where user_id = mom and tag = 'edit-' || (result ->> 'edit_id')) = 1, '3: тег запису');
  perform pg_temp.check_that(
    not exists (select from xspace_private.telegram_deliveries where user_id = dad), '3: автор без сповіщення');
  set local role authenticated;

  reset role;
  select (3 - b.morning)::smallint into alt from xspace_private.baseline_day(fam, d + 14) b;
  set local role authenticated;
  perform public.change_calendar_days(fam, d + 14, d + 14, 'morning', alt);
  result := public.change_calendar_days(fam, d + 14, d + 14, 'morning', alt);
  perform pg_temp.check_that(result = '{"edit_id": null, "changes": []}'::jsonb, '4: порожня відповідь');
  reset role;
  perform pg_temp.check_that(
    (select count(*) from public.calendar_edits where family_id = fam) = edits + 2, '4: без другого запису');

  d := date '2027-03-30';
  select b.morning into base from xspace_private.baseline_day(fam, d) b;
  alt := 3 - base;
  perform pg_temp.check_that(
    (select b.morning = base and b.evening = base from xspace_private.baseline_day(fam, d) b),
    '5: вівторок з однаковими половинами');
  set local role authenticated;
  perform public.change_calendar_days(fam, d, d, 'morning', alt);
  result := public.change_calendar_days(fam, d, d + 7, 'all', alt);
  edit_id := (result ->> 'edit_id')::bigint;
  perform pg_temp.act_as(mom);
  perform public.change_calendar_days(fam, d, d, 'morning', base);
  perform pg_temp.act_as(dad);
  result := public.undo_calendar_edit(fam, edit_id);
  perform pg_temp.check_that((result ->> 'edit_id')::bigint > edit_id, '5: undo створює новий запис');
  perform pg_temp.check_that(pg_temp.halves(fam, d) = 'none', '5: чужа зміна іншої половини лишилась');
  perform pg_temp.check_that(pg_temp.halves(fam, d + 7) = 'none', '5: другий день повернено точно');
  perform pg_temp.check_that(
    not exists (select from public.calendar_day_overrides where family_id = fam and day between d and d + 7),
    '5: усі дні повернено');
  reset role;
  perform pg_temp.check_that(
    (select count(*) from xspace_private.telegram_deliveries
     where user_id = mom and tag = 'edit-' || (result ->> 'edit_id')) = 1, '5: undo сповіщає');
  set local role authenticated;
  select count(*) into edits from public.calendar_edits where family_id = fam;
  perform pg_temp.check_that(
    public.undo_calendar_edit(fam, edit_id) = '{"edit_id": null, "changes": []}'::jsonb,
    '6: повторне undo порожнє');
  perform pg_temp.check_that(
    (select count(*) from public.calendar_edits where family_id = fam) = edits, '6: повторне undo без запису');

  d := date '2027-05-25';
  reset role;
  select b.morning into base from xspace_private.baseline_day(fam, d) b;
  alt := 3 - base;
  set local role authenticated;
  result := public.change_calendar_days(fam, d, d + 1, 'all', alt);
  edit_id := (result ->> 'edit_id')::bigint;
  perform pg_temp.act_as(mom);
  perform public.change_calendar_days(fam, d + 1, d + 1, 'morning', base);
  perform pg_temp.act_as(dad);
  body := pg_temp.halves(fam, d) || ' ' || pg_temp.halves(fam, d + 1);
  select count(*) into edits from public.calendar_edits where family_id = fam;
  perform pg_temp.check_that(jsonb_array_length(result -> 'changes') = 2, '6: запис на два дні');
  perform pg_temp.expect_error(
    format('select public.undo_calendar_edit(%L, %s)', fam, edit_id), 'P0001',
    'Графік уже змінився, тому скасувати не можна. Перевір ці дні й зміни їх вручну.', '6: відмова');
  perform pg_temp.check_that(
    pg_temp.halves(fam, d) || ' ' || pg_temp.halves(fam, d + 1) = body, '6: жоден день не змінено');
  perform pg_temp.check_that(
    (select count(*) from public.calendar_edits where family_id = fam) = edits, '6: без запису');

  perform pg_temp.act_as(mom);
  perform pg_temp.expect_error(format('select public.undo_calendar_edit(%L, %s)', fam, edit_id),
    'P0001', 'Цю зміну не можна скасувати.', '7: чужий автор');
  perform pg_temp.act_as(stranger);
  perform pg_temp.expect_error(format('select public.undo_calendar_edit(%L, %s)', fam, edit_id),
    'P0001', 'Доступ до календаря відсутній.', '7: чужа сім''я');
  perform pg_temp.expect_error(format('select public.undo_calendar_edit(%L, %s)', other_fam, edit_id),
    'P0001', 'Цю зміну не можна скасувати.', '7: чужий запис через свою сім''ю');
  perform pg_temp.expect_error(format('select public.change_calendar_days(%L, %L, %L, %L, 1::smallint)',
    fam, d, d, 'all'), 'P0001', 'Доступ до календаря відсутній.', '7: чужа зміна графіка');
  perform pg_temp.check_that(
    not exists (select from public.calendar_day_overrides where family_id = fam), '7: чужі дні невидимі');
  set local role anon;
  perform pg_temp.expect_error(format('select public.undo_calendar_edit(%L, %s)', fam, edit_id),
    '42501', null, '7: anon undo');
  perform pg_temp.expect_error(format('select public.change_calendar_days(%L, %L, %L, %L, 1::smallint)',
    fam, d, d, 'all'), '42501', null, '7: anon change');
  perform pg_temp.expect_error(format('select public.calendar_comment_summary(%L, %L, %L)', fam, d, d),
    '42501', null, '7: anon summary');
  set local role authenticated;
  perform pg_temp.act_as(dad);
  perform pg_temp.expect_error(format('select public.change_calendar_days(%L, %L, %L, %L, 3::smallint)',
    fam, d, d, 'all'), 'P0001', 'Оберіть дати в правильному порядку, до 366 днів за раз.', '7: невідомий з батьків');
  perform pg_temp.expect_error(format('select public.change_calendar_days(%L, %L, %L, %L, 1::smallint)',
    fam, d, d - 1, 'all'), 'P0001', 'Оберіть дати в правильному порядку, до 366 днів за раз.', '7: порядок дат');

  comment_id := (public.add_calendar_comment(fam, d, 'from dad', gen_random_uuid()) ->> 'id')::bigint;
  select * into comment_row from public.calendar_comment_summary(fam, d, d);
  perform pg_temp.check_that(comment_row.total = 1 and comment_row.unread = 0, '8: свій не unread');
  perform pg_temp.act_as(mom);
  select * into comment_row from public.calendar_comment_summary(fam, d, d);
  perform pg_temp.check_that(comment_row.total = 1 and comment_row.unread = 1, '8: чужий unread');
  perform public.confirm_calendar_comment_read(fam, comment_id, null::timestamptz);
  select * into comment_row from public.calendar_comment_summary(fam, d, d);
  perform pg_temp.check_that(comment_row.total = 1 and comment_row.unread = 0, '8: прочитаний не unread');
  perform pg_temp.act_as(dad);
  perform public.edit_calendar_comment(fam, comment_id, 'edited', null);
  perform pg_temp.act_as(mom);
  select * into comment_row from public.calendar_comment_summary(fam, d, d);
  perform pg_temp.check_that(comment_row.unread = 1, '8: відредагований знову unread');
  perform pg_temp.check_that(
    not exists (select from public.calendar_comment_summary(fam, d + 1, d + 30)), '8: поза періодом порожньо');
  perform pg_temp.act_as(stranger);
  perform pg_temp.check_that(
    not exists (select from public.calendar_comment_summary(fam, d, d)), '8: чужа сім''я порожньо');

  d := date '2027-06-22';
  reset role;
  select b.morning into base from xspace_private.baseline_day(fam, d) b;
  alt := 3 - base;
  set local role authenticated;
  perform pg_temp.act_as(dad);
  perform public.edit_calendar_days(fam, d, d, 'morning', alt);
  perform pg_temp.check_that(pg_temp.halves(fam, d) = alt || '/-', '9: стара функція ранок');
  perform public.edit_calendar_days(fam, d, d, 'morning', base);
  perform pg_temp.check_that(pg_temp.halves(fam, d) = '-/' || alt, '9: друга половина переходить іншому');
  reset role;

  foreach fn in array array[
    'public.change_calendar_days(uuid,date,date,text,smallint)', 'public.undo_calendar_edit(uuid,bigint)'
  ] loop
    select substring(p.prosrc from position(E'\nbegin' in p.prosrc)) into body
    from pg_proc p where p.oid = fn::regprocedure;
    perform pg_temp.check_that(
      position('where id = p_family for update' in body) > 0
      and position('where id = p_family for update' in body) < position('calendar_day_overrides' in body)
      and position('where id = p_family for update' in body) < position('baseline_day' in body),
      'блокування families має бути до читання: ' || fn);
    perform pg_temp.check_that(
      has_function_privilege('authenticated', fn, 'execute') and not has_function_privilege('anon', fn, 'execute'),
      'права на ' || fn);
  end loop;
end;
$$;

rollback;

select 'calm_calendar: all checks passed';
