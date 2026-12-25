alter table public.calendar_comments add column edited_at timestamptz;
grant select (edited_at) on public.calendar_comments to authenticated;

create function public.edit_calendar_comment(p_family uuid, p_comment bigint, p_body text, p_edited_at timestamptz)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  actor smallint := public.my_parent(p_family);
  content text := regexp_replace(p_body, '^[[:space:]]+|[[:space:]]+$', '', 'g');
  saved public.calendar_comments%rowtype;
begin
  if actor is null then raise exception 'Доступ до календаря відсутній.'; end if;
  if content is null or content = '' or char_length(content) > 2000 then
    raise exception 'Коментар має містити від 1 до 2000 символів.';
  end if;

  select * into saved from public.calendar_comments
  where family_id = p_family and id = p_comment and author = actor
  for update;

  if not found then raise exception 'Цей коментар неможливо редагувати.'; end if;
  if saved.body = content then return; end if;
  if saved.edited_at is distinct from p_edited_at then
    raise exception 'Коментар уже змінився. Відкрий редагування ще раз.';
  end if;

  update public.calendar_comments
  set body = content, edited_at = clock_timestamp(), read_at = null
  where id = saved.id;
end;
$$;

create function public.delete_calendar_comment(p_family uuid, p_comment bigint, p_edited_at timestamptz)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  actor smallint := public.my_parent(p_family);
begin
  if actor is null then raise exception 'Доступ до календаря відсутній.'; end if;

  delete from public.calendar_comments
  where family_id = p_family and id = p_comment and author = actor
    and edited_at is not distinct from p_edited_at;

  if not found then raise exception 'Не вдалося видалити коментар. Можливо, його вже змінено або видалено.'; end if;
end;
$$;

create function public.confirm_calendar_comment_read(p_family uuid, p_comment bigint, p_edited_at timestamptz)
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
    and edited_at is not distinct from p_edited_at
  returning read_at into confirmed_at;

  if not found then raise exception 'Не вдалося підтвердити прочитання. Можливо, коментар змінився.'; end if;
  return confirmed_at;
end;
$$;

create or replace function public.confirm_calendar_comment_read(p_family uuid, p_comment bigint)
returns timestamptz
language sql set search_path = ''
as $$
  select public.confirm_calendar_comment_read(p_family, p_comment, null);
$$;

revoke all on function public.edit_calendar_comment(uuid,bigint,text,timestamptz),
  public.delete_calendar_comment(uuid,bigint,timestamptz),
  public.confirm_calendar_comment_read(uuid,bigint,timestamptz) from public, anon;
grant execute on function public.edit_calendar_comment(uuid,bigint,text,timestamptz),
  public.delete_calendar_comment(uuid,bigint,timestamptz),
  public.confirm_calendar_comment_read(uuid,bigint,timestamptz) to authenticated;
