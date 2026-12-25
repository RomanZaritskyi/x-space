create table public.calendar_comments (
  id bigint generated always as identity primary key,
  family_id uuid not null references public.families(id),
  day date not null check (isfinite(day)),
  author smallint not null,
  body text not null check (body ~ '[^[:space:]]' and char_length(body) <= 2000),
  created_at timestamptz not null default now(),
  request_id uuid not null,
  foreign key (family_id, author) references public.family_members(family_id, parent),
  unique (family_id, author, request_id)
);
create index calendar_comments_day on public.calendar_comments (family_id, day, id desc);

alter table public.calendar_comments enable row level security;
revoke all on public.calendar_comments from public, anon, authenticated;
grant select (id, family_id, day, author, body, created_at) on public.calendar_comments to authenticated;
create policy calendar_comments_read on public.calendar_comments for select to authenticated
  using (xspace_private.is_member(family_id));

create function public.calendar_comment_counts(p_family uuid, p_week date)
returns table (day date, count bigint)
language sql stable set search_path = ''
as $$
  select c.day, count(*)
  from public.calendar_comments c
  where c.family_id = p_family and c.day between p_week and p_week + 6
  group by c.day;
$$;

create function public.add_calendar_comment(p_family uuid, p_day date, p_body text, p_request uuid)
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

  insert into public.calendar_comments (family_id, day, author, body, request_id)
  values (p_family, p_day, actor, content, p_request)
  on conflict (family_id, author, request_id) do nothing
  returning * into saved;
  if not found then
    select * into saved from public.calendar_comments
    where family_id = p_family and author = actor and request_id = p_request;
    if saved.day <> p_day or saved.body <> content then
      raise exception 'Цей коментар уже було збережено з іншим текстом або датою.';
    end if;
  end if;

  return jsonb_build_object('id', saved.id, 'author', saved.author, 'body', saved.body, 'created_at', saved.created_at);
end;
$$;

revoke all on function public.calendar_comment_counts(uuid,date), public.add_calendar_comment(uuid,date,text,uuid)
  from public, anon;
grant execute on function public.calendar_comment_counts(uuid,date), public.add_calendar_comment(uuid,date,text,uuid)
  to authenticated;
