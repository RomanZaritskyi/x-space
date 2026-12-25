-- Retain the reference after deletion so replies can show a deleted original.
alter table public.calendar_comments add column reply_to bigint;
grant select (reply_to) on public.calendar_comments to authenticated;

create function public.add_calendar_comment(p_family uuid, p_day date, p_body text, p_request uuid, p_reply_to bigint)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  actor smallint := public.my_parent(p_family);
  content text := regexp_replace(p_body, '^[[:space:]]+|[[:space:]]+$', '', 'g');
  saved public.calendar_comments%rowtype;
begin
  if actor is null then raise exception 'Доступ до календаря відсутній.'; end if;
  if p_day is null or not isfinite(p_day) or p_request is null then
    raise exception 'Не вдалося визначити день для коментаря.';
  end if;
  if content is null or content = '' or char_length(content) > 2000 then
    raise exception 'Коментар має містити від 1 до 2000 символів.';
  end if;

  select * into saved from public.calendar_comments
  where family_id = p_family and author = actor and request_id = p_request;
  if not found then
    if p_reply_to is not null then
      perform id from public.calendar_comments
      where family_id = p_family and day = p_day and id = p_reply_to
      for key share;
      if not found then raise exception 'Коментар, на який ти відповідаєш, більше недоступний.'; end if;
    end if;

    insert into public.calendar_comments (family_id, day, author, body, request_id, reply_to)
    values (p_family, p_day, actor, content, p_request, p_reply_to)
    on conflict (family_id, author, request_id) do nothing
    returning * into saved;
    if not found then
      select * into saved from public.calendar_comments
      where family_id = p_family and author = actor and request_id = p_request;
    end if;
  end if;

  if saved.id is null or saved.day <> p_day or saved.body <> content or saved.reply_to is distinct from p_reply_to then
    raise exception 'Цей запит уже використано для іншого коментаря.';
  end if;

  return jsonb_build_object('id', saved.id, 'author', saved.author, 'body', saved.body, 'created_at', saved.created_at);
end;
$$;

create or replace function public.add_calendar_comment(p_family uuid, p_day date, p_body text, p_request uuid)
returns jsonb
language sql set search_path = ''
as $$
  select public.add_calendar_comment(p_family, p_day, p_body, p_request, null);
$$;

revoke all on function public.add_calendar_comment(uuid,date,text,uuid,bigint) from public, anon;
grant execute on function public.add_calendar_comment(uuid,date,text,uuid,bigint) to authenticated;
