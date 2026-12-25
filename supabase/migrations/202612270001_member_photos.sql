create table public.member_photos (
  family_id uuid not null,
  parent smallint not null,
  photo text not null check (
    length(photo) <= 120000 and photo ~ '^data:image/jpeg;base64,/9j/[A-Za-z0-9+/]+={0,2}$'
  ),
  primary key (family_id, parent),
  foreign key (family_id, parent) references public.family_members (family_id, parent) on delete cascade
);

alter table public.member_photos enable row level security;
create policy member_photos_read on public.member_photos for select to authenticated
  using (xspace_private.is_member(family_id));
revoke all on public.member_photos from public, anon, authenticated;
grant select on public.member_photos to authenticated;

create function public.set_member_photo(p_family uuid, p_photo text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  actor smallint := public.my_parent(p_family);
begin
  if actor is null then raise exception 'Доступ до календаря відсутній.'; end if;
  if p_photo is null then
    delete from public.member_photos where family_id = p_family and parent = actor;
    return;
  end if;
  if length(p_photo) > 120000 or p_photo !~ '^data:image/jpeg;base64,/9j/[A-Za-z0-9+/]+={0,2}$' then
    raise exception 'Це фото не підходить. Вибери інше.';
  end if;
  insert into public.member_photos (family_id, parent, photo)
  values (p_family, actor, p_photo)
  on conflict (family_id, parent) do update set photo = excluded.photo;
end;
$$;

revoke all on function public.set_member_photo(uuid,text) from public, anon;
grant execute on function public.set_member_photo(uuid,text) to authenticated;
