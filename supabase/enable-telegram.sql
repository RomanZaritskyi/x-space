create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule('xspace-telegram', '* * * * *', format($job$
  select net.http_post(
    url := %L,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-xspace-telegram', cron_token),
    body := '{}'::jsonb, timeout_milliseconds := 20000
  )
  from xspace_private.telegram_runtime where singleton;
$job$, :'send_telegram_url')) as job_id;

select net.http_post(
  url := :'send_telegram_url',
  headers := jsonb_build_object('Content-Type', 'application/json', 'x-xspace-telegram', cron_token),
  body := '{"action":"setup"}'::jsonb, timeout_milliseconds := 20000
) as request_id
from xspace_private.telegram_runtime where singleton;
