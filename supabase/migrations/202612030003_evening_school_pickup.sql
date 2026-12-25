alter table public.families alter column school_pickup set default '18:00';

-- Preserve the ordering of transfers in calendars with recorded moves.
update public.families f
set school_pickup = '18:00'
where school_pickup = '15:00'
  and not exists (
    select 1 from public.schedule_overrides o where o.family_id = f.id and o.starts_at is not null
  )
  and not exists (
    select 1 from public.proposals p where p.family_id = f.id and p.kind = 'move' and p.status = 'pending'
  );
