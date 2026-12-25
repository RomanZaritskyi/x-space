create schema xspace_private;

create table public.families (
  id uuid primary key default gen_random_uuid(),
  child_label text not null,
  first_friday date not null check (extract(isodow from first_friday) = 5),
  first_parent smallint not null check (first_parent in (1, 2)),
  school_dropoff time not null default '08:00',
  school_pickup time not null default '15:00',
  check (school_dropoff < school_pickup)
);

create table public.family_members (
  family_id uuid not null references public.families(id),
  user_id uuid not null references auth.users(id),
  parent smallint not null check (parent in (1, 2)),
  label text not null,
  primary key (family_id, parent),
  unique (user_id)
);

create table public.proposals (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id),
  author smallint not null,
  kind text not null check (kind in ('move', 'swap')),
  slot_a date not null,
  slot_b date,
  new_at timestamp,
  note text not null default '' check (length(note) <= 280),
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined', 'withdrawn', 'superseded')),
  created_at timestamptz not null default now(),
  foreign key (family_id, author) references public.family_members(family_id, parent),
  check (
    (kind = 'move' and slot_b is null and new_at is not null)
    or (kind = 'swap' and slot_b is not null and new_at is null)
  )
);

create table public.schedule_overrides (
  family_id uuid not null references public.families(id),
  slot_date date not null,
  starts_at timestamp,
  parent smallint check (parent in (1, 2)),
  primary key (family_id, slot_date),
  check (starts_at is not null or parent is not null)
);

create function xspace_private.is_member(p_family uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.family_members where family_id = p_family and user_id = auth.uid()
  );
$$;

alter table public.families enable row level security;
alter table public.family_members enable row level security;
alter table public.proposals enable row level security;
alter table public.schedule_overrides enable row level security;

revoke all on public.families, public.family_members, public.proposals, public.schedule_overrides from public, anon, authenticated;
grant select on public.families, public.proposals, public.schedule_overrides to authenticated;
grant select (family_id, parent, label) on public.family_members to authenticated;
revoke all on function xspace_private.is_member(uuid) from public;
grant usage on schema xspace_private to authenticated;
grant execute on function xspace_private.is_member(uuid) to authenticated;

create policy family_read on public.families for select to authenticated using (xspace_private.is_member(id));
create policy members_read on public.family_members for select to authenticated using (xspace_private.is_member(family_id));
create policy proposals_read on public.proposals for select to authenticated using (xspace_private.is_member(family_id));
create policy schedule_read on public.schedule_overrides for select to authenticated using (xspace_private.is_member(family_id));

create function public.my_parent(p_family uuid) returns smallint
language sql stable security definer set search_path = ''
as $$
  select parent from public.family_members where family_id = p_family and user_id = auth.uid();
$$;

create function xspace_private.slot_owner(p_family uuid, p_slot date) returns smallint
language sql stable set search_path = ''
as $$
  select coalesce(o.parent, (
    case when mod(floor((p_slot - f.first_friday) / 7.0)::int
      + case when extract(isodow from p_slot) = 1 then 1 else 0 end, 2) = 0
      then f.first_parent else 3 - f.first_parent end
  )::smallint)
  from public.families f
  left join public.schedule_overrides o on o.family_id = f.id and o.slot_date = p_slot
  where f.id = p_family;
$$;

create function xspace_private.slot_start(p_family uuid, p_slot date) returns timestamp
language sql stable set search_path = ''
as $$
  select coalesce(o.starts_at, p_slot + f.school_pickup)
  from public.families f
  left join public.schedule_overrides o on o.family_id = f.id and o.slot_date = p_slot
  where f.id = p_family;
$$;

create function xspace_private.validate_change(
  p_family uuid, p_kind text, p_a date, p_b date, p_at timestamp
) returns void
language plpgsql set search_path = ''
as $$
declare
  day_a int := extract(isodow from p_a);
  local_now timestamp := clock_timestamp() at time zone 'Europe/Kyiv';
  monday date := date_trunc('week', local_now)::date;
  before_at timestamp;
  after_at timestamp;
begin
  if p_a is null or p_a < monday or p_a > monday + 365
    or day_a not in (1, 3, 5)
    or xspace_private.slot_start(p_family, p_a) <= local_now then
    raise exception 'Оберіть майбутню передачу в межах року.';
  end if;

  if p_kind = 'move' then
    before_at := xspace_private.slot_start(p_family, p_a - case when day_a = 1 then 3 else 2 end);
    after_at := xspace_private.slot_start(p_family, p_a + case when day_a = 5 then 3 else 2 end);
    if p_b is not null or p_at is null or p_at <= greatest(before_at, local_now) or p_at >= after_at
      or p_at = xspace_private.slot_start(p_family, p_a) then
      raise exception 'Новий час має бути в майбутньому, між сусідніми передачами й відрізнятися від поточного.';
    end if;
  elsif p_kind = 'swap' then
    if p_b is null or p_a = p_b or p_at is not null or day_a <> 5
      or extract(isodow from p_b) <> 5 or p_b > monday + 365 or p_b < monday
      or xspace_private.slot_start(p_family, p_b) <= local_now
      or xspace_private.slot_owner(p_family, p_a) = xspace_private.slot_owner(p_family, p_b) then
      raise exception 'Оберіть два майбутні вихідні різних батьків.';
    end if;
  else
    raise exception 'Невідомий тип зміни.';
  end if;
end;
$$;

create function public.propose_change(
  p_family uuid, p_kind text, p_slot_a date, p_slot_b date default null,
  p_new_at timestamp default null, p_note text default ''
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  actor smallint := public.my_parent(p_family);
  proposal_id uuid;
begin
  if actor is null then raise exception 'Доступ до календаря відсутній.'; end if;
  perform 1 from public.families where id = p_family for update;
  perform xspace_private.validate_change(p_family, p_kind, p_slot_a, p_slot_b, p_new_at);
  insert into public.proposals (family_id, author, kind, slot_a, slot_b, new_at, note)
  values (p_family, actor, p_kind, p_slot_a, p_slot_b, p_new_at, coalesce(trim(p_note), ''))
  returning id into proposal_id;
  return proposal_id;
end;
$$;

create function public.resolve_proposal(p_id uuid, p_action text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  change public.proposals%rowtype;
  actor smallint;
  owner_a smallint;
  owner_b smallint;
begin
  select * into change from public.proposals where id = p_id;
  actor := public.my_parent(change.family_id);
  if actor is null then raise exception 'Доступ до пропозиції відсутній.'; end if;
  perform 1 from public.families where id = change.family_id for update;
  select * into change from public.proposals where id = p_id for update;
  if change.status <> 'pending' then raise exception 'Ця пропозиція вже закрита.'; end if;

  if p_action = 'withdrawn' and actor = change.author then
    update public.proposals set status = 'withdrawn' where id = p_id;
  elsif p_action = 'declined' and actor <> change.author then
    update public.proposals set status = 'declined' where id = p_id;
  elsif p_action = 'accepted' and actor <> change.author then
    perform xspace_private.validate_change(change.family_id, change.kind, change.slot_a, change.slot_b, change.new_at);
    if change.kind = 'move' then
      insert into public.schedule_overrides (family_id, slot_date, starts_at)
      values (change.family_id, change.slot_a, change.new_at)
      on conflict (family_id, slot_date) do update set starts_at = excluded.starts_at;
    else
      owner_a := xspace_private.slot_owner(change.family_id, change.slot_a);
      owner_b := xspace_private.slot_owner(change.family_id, change.slot_b);
      insert into public.schedule_overrides (family_id, slot_date, parent)
      values (change.family_id, change.slot_a, owner_b), (change.family_id, change.slot_b, owner_a)
      on conflict (family_id, slot_date) do update set parent = excluded.parent;
    end if;

    update public.proposals set status = 'accepted' where id = p_id;
    update public.proposals set status = 'superseded'
      where family_id = change.family_id and status = 'pending'
      and (slot_a in (change.slot_a, change.slot_b) or slot_b in (change.slot_a, change.slot_b));
  else
    raise exception 'Ця дія недоступна для цього акаунта.';
  end if;
end;
$$;

revoke all on function public.my_parent(uuid) from public, anon;
revoke all on function public.propose_change(uuid,text,date,date,timestamp,text) from public, anon;
revoke all on function public.resolve_proposal(uuid,text) from public, anon;
grant execute on function public.my_parent(uuid) to authenticated;
grant execute on function public.propose_change(uuid,text,date,date,timestamp,text) to authenticated;
grant execute on function public.resolve_proposal(uuid,text) to authenticated;
