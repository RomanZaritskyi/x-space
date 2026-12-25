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

create function pg_temp.refused(p_sql text, p_state text) returns boolean
language plpgsql
as $$
begin
  execute p_sql;
  return false;
exception when others then
  return sqlstate = p_state;
end;
$$;

create function pg_temp.act_as(p_user uuid) returns void
language sql
as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user)::text, true);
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

do $$
declare
  fam constant uuid := 'f0000000-0000-4000-8000-000000000001';
  dad constant uuid := 'c0000000-0000-4000-8000-000000000001';
  mom constant uuid := 'c0000000-0000-4000-8000-000000000002';
  stranger constant uuid := 'c0000000-0000-4000-8000-000000000003';
  first_photo constant text := 'data:image/jpeg;base64,/9j/AAAA';
  next_photo constant text := 'data:image/jpeg;base64,/9j/BBBB';
  bad text;
begin
  set local role authenticated;
  perform pg_temp.act_as(dad);
  perform public.set_member_photo(fam, first_photo);
  perform public.set_member_photo(fam, next_photo);

  perform pg_temp.act_as(mom);
  perform pg_temp.check_that(
    (select array_agg(parent || photo) from public.member_photos where family_id = fam) = array['1' || next_photo],
    'другий з батьків бачить останнє фото');
  perform public.set_member_photo(fam, first_photo);
  perform public.set_member_photo(fam, null);
  perform pg_temp.check_that((select count(*) from public.member_photos where family_id = fam and parent = 1) = 1,
    'видалення свого фото не чіпає чужого');
  perform pg_temp.check_that((select count(*) from public.member_photos where family_id = fam and parent = 2) = 0,
    'своє фото видалено');

  foreach bad in array array['', 'data:image/svg+xml;base64,/9j/AAAA', 'data:image/jpeg;base64,PHN2Zz4=',
    first_photo || '" onerror="x', 'https://example.com/a.jpg', first_photo || repeat('A', 120000)] loop
    perform pg_temp.check_that(
      pg_temp.refused(format('select public.set_member_photo(%L, %L)', fam, bad), 'P0001'), 'хибне фото відхилено');
  end loop;

  perform pg_temp.check_that(pg_temp.refused(
    format('insert into public.member_photos values (%L, 2, %L)', fam, first_photo), '42501'), 'прямий запис закрито');
  perform pg_temp.check_that(pg_temp.refused('delete from public.member_photos', '42501'), 'пряме видалення закрито');

  perform pg_temp.act_as(stranger);
  perform pg_temp.check_that((select count(*) from public.member_photos where family_id = fam) = 0,
    'чужа сім''я не бачить фото');
  perform pg_temp.check_that(pg_temp.refused(
    format('select public.set_member_photo(%L, %L)', fam, first_photo), 'P0001'), 'чужа сім''я не змінює фото');
  reset role;

  set local role anon;
  perform pg_temp.check_that(pg_temp.refused('select * from public.member_photos', '42501'), 'anon не читає фото');
  perform pg_temp.check_that(pg_temp.refused(
    format('select public.set_member_photo(%L, null)', fam), '42501'), 'anon не викликає функцію');
  reset role;
end;
$$;

rollback;
\echo member_photos: all checks passed
