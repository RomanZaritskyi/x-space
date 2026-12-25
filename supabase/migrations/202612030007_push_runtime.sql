create table xspace_private.push_runtime (
  singleton boolean primary key default true check (singleton),
  cron_token text not null default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  public_key text,
  private_key text,
  check ((public_key is null) = (private_key is null))
);
insert into xspace_private.push_runtime default values;
revoke all on xspace_private.push_runtime from public, anon, authenticated;

create function public.push_runtime_keys(
  p_token text, p_public_key text default null, p_private_key text default null
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  runtime xspace_private.push_runtime%rowtype;
begin
  select * into runtime from xspace_private.push_runtime
    where singleton and cron_token = p_token for update;
  if not found then return null; end if;

  if runtime.public_key is null and p_public_key ~ '^B[A-Za-z0-9_-]{86}$'
      and p_private_key ~ '^[A-Za-z0-9_-]{43}$' then
    update xspace_private.push_runtime
    set public_key = p_public_key, private_key = p_private_key
    where singleton
    returning * into runtime;
  end if;

  return jsonb_build_object('public_key', runtime.public_key, 'private_key', runtime.private_key);
end;
$$;

create or replace function public.notification_settings(p_endpoint text default null) returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'device_enabled', exists (
      select from xspace_private.push_devices where user_id = auth.uid() and endpoint = p_endpoint
    ),
    'reminder_enabled', coalesce((
      select reminder_enabled from xspace_private.push_preferences where user_id = auth.uid()
    ), false),
    'reminder_time', coalesce((
      select reminder_time from xspace_private.push_preferences where user_id = auth.uid()
    ), time '19:00'),
    'public_key', (select public_key from xspace_private.push_runtime where singleton)
  );
$$;

revoke all on function public.push_runtime_keys(text,text,text) from public, anon, authenticated;
grant execute on function public.push_runtime_keys(text,text,text) to service_role;
