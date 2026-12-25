alter table public.calendar_comments add column read_at timestamptz;
grant select (read_at) on public.calendar_comments to authenticated;

create function public.confirm_calendar_comment_read(p_family uuid, p_comment bigint)
returns timestamptz
language plpgsql security definer set search_path = ''
as $$
declare
  actor smallint := public.my_parent(p_family);
  confirmed_at timestamptz;
begin
  if actor is null then raise exception 'Доступ до календаря відсутній.'; end if;

  update public.calendar_comments
  set read_at = coalesce(read_at, now())
  where family_id = p_family and id = p_comment and author <> actor
  returning read_at into confirmed_at;

  if not found then raise exception 'Цей коментар неможливо позначити прочитаним.'; end if;
  return confirmed_at;
end;
$$;

revoke all on function public.confirm_calendar_comment_read(uuid,bigint) from public, anon;
grant execute on function public.confirm_calendar_comment_read(uuid,bigint) to authenticated;
