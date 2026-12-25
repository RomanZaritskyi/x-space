alter table xspace_private.push_deliveries drop constraint push_deliveries_kind_check;
alter table xspace_private.push_deliveries add constraint push_deliveries_kind_check
  check (kind in ('change', 'school_morning', 'school_evening', 'school_both', 'test', 'comment'));

create function xspace_private.notify_calendar_comment() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into xspace_private.push_deliveries (endpoint, tag, kind)
  select d.endpoint, 'comment-' || to_char(new.day, 'YYYY-MM-DD') || '-' || new.id, 'comment'
  from public.family_members m join xspace_private.push_devices d using (user_id)
  where m.family_id = new.family_id and m.parent <> new.author
  on conflict (endpoint, tag) do nothing;
  return new;
end;
$$;

revoke all on function xspace_private.notify_calendar_comment() from public, anon, authenticated;

create trigger calendar_comment_push after insert on public.calendar_comments
for each row execute function xspace_private.notify_calendar_comment();
