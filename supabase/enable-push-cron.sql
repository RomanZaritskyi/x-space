create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule('xspace-web-push', '* * * * *', format($job$
  select net.http_post(
    url := %L,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-xspace-push', cron_token),
    body := '{}'::jsonb, timeout_milliseconds := 20000
  )
  from xspace_private.push_runtime where singleton;
$job$, :'push_function_url')) as job_id;

select net.http_post(
  url := :'push_function_url',
  headers := jsonb_build_object('Content-Type', 'application/json', 'x-xspace-push', cron_token),
  body := '{}'::jsonb, timeout_milliseconds := 20000
) as request_id
from xspace_private.push_runtime where singleton;
