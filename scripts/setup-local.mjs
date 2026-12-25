import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { createClient } from '@supabase/supabase-js'

const output = parseEnv(readFileSync('.xspace-local.env', 'utf8'))
const api = output.API_URL
const db = output.DB_URL
const publicKey = output.ANON_KEY
const adminKey = output.SERVICE_ROLE_KEY
const isLocal = (address) => address && ['127.0.0.1', 'localhost'].includes(new URL(address).hostname)
if (!isLocal(api) || !isLocal(db) || !adminKey || !publicKey) {
  throw new Error('Потрібен локальний Supabase. Запустіть npm run prepare:local і Docker Compose.')
}

const googleEnabled = (process.env.XSPACE_GOOGLE_ENABLED ?? output.XSPACE_GOOGLE_ENABLED) === 'true'
const googleEmails = ['XSPACE_GOOGLE_PARENT_1_EMAIL', 'XSPACE_GOOGLE_PARENT_2_EMAIL'].map(
  key => (process.env[key] ?? output[key] ?? '').trim().toLowerCase(),
)
const demoEmails = ['tato@xspace.test', 'mama@xspace.test']
if (googleEnabled) {
  for (const name of ['XSPACE_GOOGLE_CLIENT_ID', 'XSPACE_GOOGLE_CLIENT_SECRET']) {
    if (!(process.env[name] ?? output[name])?.trim()) {
      throw new Error('Заповніть ' + name + ' у .xspace-local.env.')
    }
  }
  if (!googleEmails[0] || googleEmails[0] === googleEmails[1] ||
      googleEmails.filter(Boolean).some(email => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || demoEmails.includes(email))) {
    throw new Error('Для Google-входу вкажіть адресу першого з батьків. Для спільного календаря додайте другу, відмінну адресу.')
  }
}

const client = createClient(api, adminKey, { auth: { persistSession: false, autoRefreshToken: false } })
let users
for (let attempt = 0; attempt < 30; ++attempt) {
  users = await client.auth.admin.listUsers()
  if (!users.error) break
  await new Promise(resolve => setTimeout(resolve, 1000))
}
if (users.error) throw users.error

function applyMigration(filename, appliedQuery) {
  const applied = execFileSync('psql', [db, '-XAtc', appliedQuery], { encoding: 'utf8' })
  if (applied.trim() !== 't') {
    execFileSync('psql', [db, '-X', '-v', 'ON_ERROR_STOP=1', '--single-transaction', '-f', 'supabase/migrations/' + filename])
  }
}

applyMigration('202612030001_xspace.sql', "select to_regclass('public.families') is not null")
applyMigration('202612030002_unclaimed_second_parent.sql', `
  select exists (
    select from pg_constraint
    where conrelid = 'public.family_members'::regclass
      and conname = 'family_members_first_parent_signed_in'
  )`)
applyMigration('202612030003_evening_school_pickup.sql', `
  select column_default = '''18:00:00''::time without time zone'
  from information_schema.columns
  where table_schema = 'public' and table_name = 'families' and column_name = 'school_pickup'
`)
applyMigration('202612030004_direct_calendar_edits.sql', "select to_regclass('public.calendar_day_overrides') is not null")
applyMigration('202612030005_pair_day_assignments.sql', `
  select obj_description('public.edit_calendar_days(uuid, date, date, text, smallint)'::regprocedure, 'pg_proc')
    = 'Assigns both parts of the day and records the edit atomically.'
`)
applyMigration('202612030006_push_notifications.sql', "select to_regclass('xspace_private.push_devices') is not null")
applyMigration('202612030007_push_runtime.sql', "select to_regclass('xspace_private.push_runtime') is not null")
applyMigration('202612070001_calendar_comments.sql', "select to_regclass('public.calendar_comments') is not null")
applyMigration('202612070002_comment_read_receipts.sql', "select to_regprocedure('public.confirm_calendar_comment_read(uuid,bigint)') is not null")
applyMigration('202612080001_edit_calendar_comments.sql', "select to_regprocedure('public.edit_calendar_comment(uuid,bigint,text,timestamptz)') is not null")
applyMigration('202612080002_calendar_comment_replies.sql', "select to_regprocedure('public.add_calendar_comment(uuid,date,text,uuid,bigint)') is not null")
applyMigration('202612080003_calendar_comment_push.sql', "select to_regprocedure('xspace_private.notify_calendar_comment()') is not null")
applyMigration('202612250001_telegram_notifications.sql', "select to_regclass('xspace_private.telegram_links') is not null")
applyMigration('202612260001_calm_calendar.sql',
  "select to_regprocedure('public.change_calendar_days(uuid,date,date,text,smallint)') is not null")
applyMigration('202612270001_member_photos.sql', "select to_regclass('public.member_photos') is not null")
execFileSync('psql', [db, '-X', '-v', 'ON_ERROR_STOP=1', '-c',
  "update xspace_private.telegram_runtime set bot_username = 'local_test' where bot_username is null"])
execFileSync('psql', [db, '-Xc', "notify pgrst, 'reload schema'"])

async function ensureUser(email, password) {
  const existing = users.data.users.find(user => user.email?.toLowerCase() === email)
  if (existing) return existing.id
  const { data, error } = await client.auth.admin.createUser({
    email, password: password ?? randomBytes(32).toString('base64url'), email_confirm: true,
  })
  if (error) throw error
  return data.user.id
}

async function ensureFamily(family, emails, demoPassword) {
  const previous = JSON.parse(execFileSync('psql', [db, '-XAt', '-v', 'ON_ERROR_STOP=1', '-v', 'family=' + family], {
    encoding: 'utf8',
    input: `
      select coalesce(json_object_agg(m.parent, lower(u.email)), '{}'::json)
      from public.family_members m
      left join auth.users u on u.id = m.user_id
      where m.family_id = :'family';
    `,
  }))
  if (emails.some((email, index) => email && previous[index + 1] && previous[index + 1] !== email)) {
    throw new Error('Цей календар уже прив’язано до інших адрес. Вкажіть ті самі адреси або змініть прив’язку через адміністратора бази.')
  }

  const ids = await Promise.all(emails.map(email => email ? ensureUser(email, demoPassword) : ''))

  execFileSync('psql', [db, '-X', '-v', 'ON_ERROR_STOP=1', '-v', 'family=' + family,
    '-v', 'tato=' + ids[0], '-v', 'mama=' + ids[1]], {
    encoding: 'utf8',
    input: `
      begin;
      insert into public.families (id, child_label, first_friday, first_parent)
      values (:'family', 'Дитина', '2026-12-04', 1)
      on conflict (id) do nothing;

      insert into public.family_members (family_id, user_id, parent, label) values
        (:'family', :'tato', 1, 'Тато'),
        (:'family', nullif(:'mama', '')::uuid, 2, 'Мама')
      on conflict (family_id, parent) do update set user_id = excluded.user_id
      where family_members.user_id is null and excluded.user_id is not null;
      commit;
    `,
  })
}

await ensureFamily('20261204-0000-4000-8000-000000000001', demoEmails, 'Xspace-local-2026!')
if (googleEnabled) {
  // Keep Google testing isolated from the shared password fixtures.
  await ensureFamily('20261204-0000-4000-8000-000000000002', googleEmails)
}

writeFileSync('.env.local', [
  'VITE_SUPABASE_URL=' + api,
  'VITE_SUPABASE_PUBLISHABLE_KEY=' + publicKey,
  'VITE_GOOGLE_SIGN_IN_ENABLED=' + googleEnabled,
  'VITE_VAPID_PUBLIC_KEY=' + (output.XSPACE_VAPID_PUBLIC_KEY ?? ''),
  '',
].join('\n'))
console.log('Локальні тестові акаунти готові. Запустіть npm run dev.')
