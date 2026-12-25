# Telegram notifications

Status: implemented and checked locally on 2026-12-25, not deployed. Not checked with a real bot, in Deno, or with Supabase Cron. The mockup (`design/telegram-notifications.html`) is the source for layout, states, and interface text.

## 1. Goal and scope

Each parent links their Telegram account to their X-space account once. The bot then sends notifications to that private chat.

**Scope, confirmed by the user on 2026-12-25:**

- All existing kinds move to Telegram: school reminders, calendar changes, comments, test.
- Web Push stays as a fallback until the bot is proven stable.

Out of scope: bot commands that read or edit the calendar, group chats, Mini App, `/stop`, per-kind channel preferences, removing Web Push now.

## 2. Decisions

### 2.1 Queue: a separate `telegram_deliveries` table

The current queue cannot hold Telegram rows:

- `push_deliveries.endpoint` is a foreign key to `push_devices(endpoint)` (`supabase/migrations/202612030006_push_notifications.sql:17`), and `push_devices` requires `p256dh` and `auth_key` (same file, lines 4-5).
- `claim_push_deliveries` inner-joins `push_devices` after leasing rows (lines 168-176), so a row without a device would use up attempts and never be returned.

| Option | Verdict |
|---|---|
| New `telegram_deliveries` keyed by `(user_id, tag)`, with its own claim/finish RPCs | **Chosen.** Push code paths keep their signatures. Removing push later means deleting whole objects. |
| Make `push_deliveries.endpoint` nullable and add `channel` | Rejected. Changes the contract of the running `send-push`. |
| One channel-neutral outbox that picks the channel at claim time | Rejected. Rewrites the working push path for two users. |

### 2.2 No duplicates: the channel is chosen in SQL at enqueue time

- A user **with** a Telegram link gets rows only in `telegram_deliveries`.
- A user **without** a link gets rows only in `push_deliveries`, as today.
- School reminders are queued repeatedly during a 15-minute window (`202612030006:132-133`), so linking inside the window could send the same reminder twice. Therefore each insert also skips a user who already has a row with that `tag` in the other queue.
- **Fallback:** if a Telegram delivery fails permanently, or the link is removed, the unsent rows are copied into `push_deliveries` (section 3.3). The `unique (endpoint, tag)` constraint prevents repeats.
- `test_push_device` and `test_telegram` stay independent, so each channel can be tested on its own.

Rejected: sending to both channels (duplicates), and a user-facing channel switch (an extra setting nobody asked for).

### 2.3 Two new Edge Functions

- `telegram-webhook`: receives updates from Telegram. Answers through the webhook response body, so it needs no bot token. Telegram gives no result for such replies; the app learns the link state from the database.
- `send-telegram`: drains the Telegram queue and also performs one-time bot setup (`setWebhook`, `getMe`) from the cloud.

`send-telegram` is separate from `send-push` so a Telegram bug cannot break the fallback channel. Running setup in the cloud means the user never handles the token in a shell, and nobody needs to reach `api.telegram.org` from this network, where it is blocked.

Rejected: long polling with `getUpdates` (needs a permanently running process, and cannot be used while a webhook is set).

### 2.4 Signing out keeps the Telegram link

Push is tied to one browser, so it is disconnected on sign-out (`src/notifications.tsx:31-40`, `src/main.tsx:202-206`). The Telegram link belongs to the account and the person's own Telegram, so sign-out does not touch it. It is removed by: the "Disconnect" button, blocking the bot, or losing family membership. `disconnectPushOnSignOut` does not change.

### 2.5 Rejected: school reminders only

Changes and comments would stay in push, so Web Push could never be removed and the user would have to keep both channels.

## 3. Data

Migration: `supabase/migrations/202612250001_telegram_notifications.sql`. It only adds objects and replaces three private functions.

### 3.1 Tables (schema `xspace_private`)

All have `revoke all ... from public, anon, authenticated`. Access is only through RPCs.

`telegram_runtime` (one row, inserted by the migration)

| Column | Definition |
|---|---|
| `singleton` | `boolean primary key default true check (singleton)` |
| `cron_token` | `text not null`, 64 hex, same default as `push_runtime.cron_token` (`202612030007:3`) |
| `bot_username` | `text check (bot_username ~ '^[A-Za-z0-9_]{5,32}$')`, null until setup |

It is separate from `push_runtime` so that push can be dropped without touching Telegram.

`telegram_links`

| Column | Definition |
|---|---|
| `user_id` | `uuid primary key references auth.users(id) on delete cascade` |
| `chat_id` | `bigint not null unique check (chat_id > 0)` |
| `chat_label` | `text not null default ''`, max 64 characters (Telegram username or first name) |
| `linked_at` | `timestamptz not null default now()` |

`telegram_link_codes`

| Column | Definition |
|---|---|
| `user_id` | `uuid primary key references auth.users(id) on delete cascade` (one pending code per user) |
| `code_hash` | `bytea not null unique`, `sha256` of the code |
| `expires_at` | `timestamptz not null`, now + 10 minutes |

`telegram_deliveries`

| Column | Definition |
|---|---|
| `id` | `bigint generated always as identity primary key` |
| `user_id` | `uuid not null references auth.users(id) on delete cascade` |
| `tag` | `text not null` |
| `kind` | `text not null check (kind in ('change','school_morning','school_evening','school_both','test','comment'))` |
| `ready_at` | `timestamptz not null default now()` |
| `expires_at` | `timestamptz not null default now() + interval '1 day'` |
| `attempts` | `smallint not null default 0` |
| `finished_at` | `timestamptz` |

`unique (user_id, tag)`; partial index `(ready_at, id) where finished_at is null`.

`user_id` references `auth.users`, not `telegram_links`, so sent rows survive a disconnect and still block a second copy by push.

`chat_id` has up to 52 significant bits: `bigint` in SQL, a safe integer in JavaScript.

Reminder settings stay in `push_preferences` and are shared by both channels. The name is now slightly misleading; do not rename it (old clients use the RPCs on top of it).

### 3.2 Changes to existing producers

Latest versions: `notify_calendar_edit` (`202612030006:107-118`), `queue_school_reminders` (`202612030006:123-153`), `notify_calendar_comment` (`202612080003:5-18`). All three currently take recipients from `push_devices`.

Each becomes two inserts with the same `tag`, `kind`, and `expires_at`:

1. `telegram_deliveries` for recipients in `family_members` that have a `telegram_links` row (**no** join with `push_devices`, so a user without a push device still gets the message).
2. `push_deliveries` as today, for recipients **without** a `telegram_links` row.

In `queue_school_reminders` the per-user computation must no longer join `push_devices` before the split, and:

- the Telegram insert skips users who have a `push_deliveries` row with that `tag` on any of their devices;
- the push insert skips users who have a `telegram_deliveries` row with that `tag`.

`claim_push_deliveries` keeps its signature and gets one more step: it takes over Telegram rows that nobody picked up for 5 minutes (`ready_at` in the past, not expired, not `test`), closes them and copies them to push. It leaves the row alone if the user has no push device, so Telegram can still send it later. This covers a stopped or broken `send-telegram`.

`finish_push_deliveries`, `notification_settings`, and all push client RPCs are not changed.

Both inserts of a producer run in one SQL statement, so they see the same snapshot and a link created between them cannot lose a message.

### 3.3 Triggers

**`telegram_links` AFTER DELETE** (covers disconnect, block, 403, membership loss). If `old.user_id` is still in `family_members`: copy the user's rows with `finished_at is null and expires_at > now() and kind <> 'test'` into `push_deliveries` for each of their devices (same `tag`, `kind`, `expires_at`; `on conflict do nothing`). Then delete all the user's unfinished Telegram rows.

Replacing a chat (reconnect) is an update, not a delete: pending rows go to the new chat.

**`family_members` AFTER DELETE OR UPDATE OF `user_id`, `family_id`**, when the value really changes and `old.user_id` is not null: delete that user's unfinished Telegram rows, then their link code and link. Queued messages from the old family are never sent.

Trigger functions are `security definer set search_path = ''`, with `revoke all` from `public, anon, authenticated`.

## 4. Contract

### 4.1 RPCs for the app (`grant execute` to `authenticated`, revoke from `public, anon`)

All are `security definer set search_path = ''`. All errors are raised with `raise exception` (PostgREST returns HTTP 400 with the text in `message`).

**`telegram_settings() returns jsonb`** (stable)

```json
{ "available": true, "connected": true, "chat_label": "name", "linked_at": "2026-12-25T10:00:00+00:00" }
```

- `available`: the caller is a family member and `bot_username` is set.
- When not connected: `connected` is `false`, `chat_label` and `linked_at` are `null`.
- No errors.

**`create_telegram_link() returns jsonb`**

```json
{ "url": "https://t.me/<bot_username>?start=<32 hex characters>", "expires_at": "2026-12-25T10:10:00+00:00" }
```

- Generates a random code (`gen_random_uuid()` without hyphens), stores only its hash, replaces the caller's previous code. Allowed while already connected (reconnect).
- Errors: `Доступ до сімейного календаря відсутній.`; `Telegram-сповіщення ще не налаштовані.`

**`disconnect_telegram() returns void`**

Deletes the caller's link and pending code. Idempotent. No errors.

**`test_telegram() returns void`**

Queues `kind = 'test'`, `tag = 'test-<epoch minute>'`, expiry 5 minutes, `on conflict do nothing` (so at most one per minute, like `202612030006:97-105`).

- Error: `Спершу підключи Telegram.`

Unchanged and still used: `notification_settings(p_endpoint => null)` for `reminder_enabled` and `reminder_time`, and `save_school_reminders(p_enabled, p_time)`.

### 4.2 RPCs for Edge Functions (`grant execute` to `service_role` only)

**`telegram_runtime_config(p_token text, p_bot_username text default null) returns jsonb`**

Returns SQL `null` if `p_token` does not match `cron_token`. Otherwise saves `p_bot_username` when not null and returns `{ "bot_username": "..." | null }`.

**`accept_telegram_start(p_code text, p_chat_id bigint, p_chat_label text) returns text`**

`p_code` may be null. One transaction. Result:

| Value | Condition | Effect |
|---|---|---|
| `linked` | Code is valid, unexpired, its owner is still a family member, and the chat is free or already belongs to that owner | Upsert the link (`chat_id`, `chat_label`, `linked_at = now()`), delete the code |
| `chat_taken` | Code is valid but `chat_id` belongs to another user | Nothing |
| `already_linked` | No valid code and `chat_id` is linked | Nothing |
| `invalid` | No valid code and `chat_id` is not linked | Nothing |

Lock the code row (`for update`) so two parallel calls cannot both consume it. A unique violation on `chat_id` is caught and returned as `chat_taken`. `p_chat_label` is truncated to 64 characters.

**`drop_telegram_chat(p_chat_id bigint, p_at timestamptz) returns void`**

Deletes the link with this `chat_id` only if `linked_at < p_at + interval '1 second'`. A late redelivery of an old "blocked" update then cannot remove a newer link.

**`claim_telegram_deliveries() returns table (id bigint, chat_id bigint, kind text, tag text, attempts smallint)`**

Mirrors `claim_push_deliveries` (`202612030006:155-178`):

1. Call `queue_school_reminders(now())` (needed once push is removed; a second caller is harmless because of `on conflict`).
2. Delete rows with `expires_at < now() - interval '1 day'`.
3. Close abandoned rows: `finished_at is null`, `attempts >= 5`, `ready_at <= now()`. These are rows whose fifth run crashed before it saved a result. Treat them as `failed`: set `finished_at` and apply the push fallback from `finish_telegram_deliveries`. Without this step they would never be sent and never reach push. Unfinished rows whose user no longer has a link are closed the same way: a link can be removed in the moment a notification is being queued.
4. Take up to 8 rows with `finished_at is null`, `ready_at <= now()`, `expires_at > now()`, `attempts < 5`, whose user has a link and is in `family_members`, `for update skip locked`.
5. Lease: `ready_at = now() + 2 minutes`, `attempts + 1`.

`chat_id` is read from `telegram_links` at claim time.

**`finish_telegram_deliveries(p_results jsonb) returns void`**

`p_results`: `[{ "id": 1, "attempts": 1, "outcome": "sent" | "retry" | "gone" | "failed", "retry_after": 30 }]`, `retry_after` optional, in seconds.

- Apply only when `id` and `attempts` match and `finished_at is null` (as `202612030006:184-189`).
- `retry` with `attempts < 5`: keep unfinished, `ready_at = now() + greatest(attempts * 2 minutes, retry_after)`. If that time is not before `expires_at`, the row is exhausted and goes to push at once.
- Otherwise set `finished_at = now()`.
- Fallback: a row that ends as `failed`, or as an exhausted `retry` (fifth attempt or no time left), and is not `test`, is copied to `push_deliveries` for the user's devices (same `tag`, `kind`, `expires_at`).
- `gone`: do not mark the row finished. Delete the user's link, unless it was created after this row was claimed (a 403 from an old chat must not remove a new link; the row is then retried in the new chat); the delete trigger (section 3.3) copies this and all other pending rows to push and removes them.

### 4.3 Edge Function `telegram-webhook`

`supabase/config.toml`: `[functions.telegram-webhook]`, `verify_jwt = false` (Telegram sends no Supabase JWT), same pattern as `send-push` (`supabase/config.toml:41-42`).

Secrets: `TELEGRAM_WEBHOOK_SECRET`; default `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` (as `supabase/functions/send-push/index.js:26`).

Request: `POST`, `Content-Type: application/json`, `X-Telegram-Bot-Api-Secret-Token: <secret>`, body is a Telegram `Update`.

| Status | When |
|---|---|
| 405 | Method is not POST |
| 503 | A required variable is missing |
| 401 | Header is missing or wrong (constant-time comparison) |
| 200 | Processed or deliberately ignored, including an unreadable body |
| 500 | The database RPC failed; Telegram will redeliver |

Handling:

| Update | Action | Response body |
|---|---|---|
| `message` with `chat.type = "private"` and text `/start <code>` | `accept_telegram_start(code, chat.id, from.username or from.first_name)` | `sendMessage` reply by result |
| Other private message, including bare `/start` | `accept_telegram_start(null, ...)` | `sendMessage` reply by result |
| Any message from a group, supergroup, or channel | None | Empty |
| `my_chat_member`, private chat, `new_chat_member.status = "kicked"` | `drop_telegram_chat(chat.id, date)` | Empty |
| Anything else | None | Empty |

A payload that does not match `^[A-Za-z0-9_-]{1,64}$` is treated as no code.

Reply body: `{ "method": "sendMessage", "chat_id": <chat.id>, "text": "..." }`.

| Result | Text |
|---|---|
| `linked` | `Telegram підключено до X-space. Сповіщення приходитимуть сюди.` |
| `already_linked` | `Telegram уже підключено до X-space.` |
| `chat_taken` | `Цей Telegram уже підключено до іншого акаунта X-space. Спершу відключи його там.` |
| `invalid` | `Щоб підключити сповіщення, відкрий X-space → «Сповіщення» → «Підключити Telegram». Посилання діє 10 хвилин.` |

Never log the update body, the code, or headers.

`update_id` is not stored. Repeats are harmless: a repeated `/start` returns `already_linked` or `invalid`, and a repeated block update is guarded by `p_at`.

### 4.4 Edge Function `send-telegram`

`supabase/config.toml`: `verify_jwt = false`.

Secrets: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `XSPACE_APP_URL` (public app origin, `https`).

Request: `POST`, `Content-Type: application/json`, `x-xspace-telegram: <cron_token>`, body `{}` (send) or `{"action":"setup"}`.

| Status | Body | When |
|---|---|---|
| 200 | `{"sent": n}` | Send run |
| 200 | `{"bot_username": "..."}` | Setup succeeded |
| 401 | empty | Not POST, malformed token, or `telegram_runtime_config` returned null |
| 503 | empty | Missing variable, RPC failure, or setup call to Telegram failed |

The token check runs before any call to Telegram.

Setup: `setWebhook` with `url = SUPABASE_URL + "/functions/v1/telegram-webhook"`, `secret_token`, `allowed_updates = ["message","my_chat_member"]`; then `getMe`; then save the username through `telegram_runtime_config`.

Send: claim, send the batch **in parallel** with an 8-second timeout each, then finish, the same way as `supabase/functions/send-push/index.js`. The batch has at most 8 messages. The Cron call waits only 20 seconds (`supabase/enable-push-cron.sql:8`), so sending one at a time with pauses could outlast it. Telegram allows short bursts above one message per second in a chat. If it answers 429, the row is retried after `retry_after`. Messages of one batch may arrive out of order. `sendMessage` parameters: `chat_id`, `text`, and `reply_markup` with one inline URL button `Відкрити календар`. The URL is `XSPACE_APP_URL/`, or for `comment` `XSPACE_APP_URL/?comments=YYYY-MM-DD`, parsed from the tag with the same pattern as `public/push-sw.js:3-4`.

| Telegram result | Outcome |
|---|---|
| `ok: true` | `sent` |
| 403; 400 with `chat not found` or `private chat not found` | `gone` |
| Other 400, unknown `kind` | `failed` |
| 429 | `retry`, `retry_after` = `parameters.retry_after` |
| 401, 404, 408, 5xx, network error, timeout | `retry` |
| Anything else | `failed` |

Logs: counts and status codes only. The request URL contains the token, so never log URLs or raw fetch errors.

Texts are the existing generic ones (`supabase/functions/send-push/delivery.js:3-10`). Move them to `supabase/functions/_shared/messages.js` and import them from both functions.

**Privacy change.** Messages still contain no names or comment text. But unlike Web Push, which is encrypted for the browser, Telegram can read bot messages, and it also receives the app address and, for comments, the day in the button URL.

### 4.5 `supabase/enable-telegram.sql`

Run once, with psql variable `send_telegram_url`, following `supabase/enable-push-cron.sql`:

- `cron.schedule('xspace-telegram', '* * * * *', ...)` calling the function with body `{}` and header `x-xspace-telegram` from `telegram_runtime`;
- one immediate `net.http_post` with body `{"action":"setup"}`.

Setup is the feature switch: until `bot_username` is saved, `available` is false, nobody can link, and all notifications go through push.

## 5. Flows

**Linking**

1. The app calls `telegram_settings` when the calendar loads, because the collapsed "Сповіщення" card already shows where notifications arrive. It reads the device state with `getRegistration('/')` and `notification_settings`, without registering the service worker.
2. "Підключити Telegram" calls `create_telegram_link`. The app remembers the current `linked_at`, then shows a normal link "Відкрити Telegram" (a link the user taps, not `window.open` after an await, which popup blockers may stop).
3. The parent presses Start. Telegram sends `/start <code>` to `telegram-webhook`.
4. The bot replies. The app re-reads `telegram_settings` on window focus and every 3 seconds until `connected` is true and `linked_at` differs from the remembered value, or the code expires. Outside linking it re-reads them every 15 seconds and on focus, to notice a blocked bot or a late Start. Checking `connected` alone is not enough when a parent replaces an already connected chat.
5. The app shows the connected `chat_label`, "Надіслати тест", "Відключити", "Підключити інший Telegram".

"Скасувати" during linking only hides the steps. The code stays valid until it expires, so pressing Start later still links the chat, and the app must show that on the next refresh.

The app counts the 10 minutes from the moment it receives the link, so a wrong device clock does not matter; `expires_at` is only shown.

The link and `expires_at` are kept outside the collapsible content, so closing the card does not lose them. After a page reload the parent creates a new link.

**Notification**

1. A calendar edit, comment, or due reminder puts a row in one of the two queues.
2. Within a minute Cron calls `send-telegram`, which claims, sends, and records.

## 6. Failures and security

| Case | Behaviour |
|---|---|
| Someone else gets the link before it is used | Their chat is bound to your account and gets generic notices. Limited by one-time use and 10 minutes; the app shows `chat_label`, so you can disconnect. |
| Someone sends you their link | Your chat gets their generic notices and no calendar data. The bot confirms the link; you can block it. |
| Code reused or expired | `invalid` or `already_linked`; nothing changes. |
| One chat, two accounts | Refused (`chat_taken`), like the push device rule (`202612030006:65-68`). |
| Reconnect from another Telegram | New link code replaces the chat; the old chat gets nothing more. |
| Bot blocked | `my_chat_member` removes the link; a 403 on send does the same. Push takes over. Unblocking does not restore the link. |
| Membership lost | Trigger removes link and queue. |
| Webhook redelivered | Harmless (section 4.3). |
| Sent, but the result was not saved | The lease expires and the message is sent again. After the fifth attempt the row goes to push. Accepted: a rare duplicate. No idempotency key for `sendMessage` was found. |
| 429 | Retried no sooner than `retry_after`. |
| Telegram down or wrong token | 5 attempts over about 20 minutes, then push fallback. A timeout after a successful send can produce one copy in each channel. |
| `send-telegram` or its Cron stopped | `claim_push_deliveries` moves waiting rows to push after 5 minutes. A user without a push device gets nothing until Telegram works again. |
| Bot replaced | Old chats are unknown to the new bot. The first failed message removes the link and goes to push. |
| Forged webhook or cron call | Rejected by the secret headers. |
| Another family | Recipients always come from `family_members` of the event's family; RPCs use `auth.uid()`; tables are closed to clients. |

**Compatibility**

- Old app, new database: unchanged behaviour until someone links, and linking needs the new app. A still-open old tab may say this device receives notifications although the user has moved to Telegram.
- New app, old database: if `telegram_settings` fails with "function not found", hide the Telegram block without an error.
- Old `send-push` keeps working: its RPCs keep their signatures.

**Rollback:** `delete from xspace_private.telegram_links;` moves pending rows back to push and restores push for everyone. Also set `bot_username = null` to block new links and unschedule `xspace-telegram`.

**In-app browser risk.** The button may open the app inside Telegram's browser, where the user is signed out and Google sign-in may be refused in embedded views. Not verified; test in the cloud. If it fails, the workaround is opening in the system browser.

## 7. Work split

The contract in section 4 is enough for both to work in parallel.

**backend** (`supabase/`, `scripts/`, tests of functions)

1. Migration `202612250001_telegram_notifications.sql`.
2. Add it to `scripts/setup-local.mjs` with `applyMigration`, check `select to_regclass('xspace_private.telegram_links') is not null`. After migrations, set the local `bot_username` to `local_test` where null. This is only a placeholder: the local link must not be opened, take the code from the returned URL instead.
3. `functions/_shared/messages.js`; `functions/send-telegram/{index.js,delivery.js,deno.json}`; `functions/telegram-webhook/{index.js,update.js,deno.json}`; `config.toml` entries. Keep pure logic in `delivery.js` / `update.js` so Node tests can import it.
4. `supabase/enable-telegram.sql`; `tests/telegram.test.ts`.

**frontend** (`src/`)

1. `src/telegram-notifications.tsx`, rendered inside `NotificationPanel`. It must work on browsers without Web Push.
2. Move the school reminder form out of the push-only branch: today it renders only when a service worker registration exists (`src/notifications.tsx:174`). Load reminder settings with `notification_settings` and `p_endpoint: null` independently of the service worker.
3. Take all texts and states from the mockup. When Telegram is connected, the device block becomes the reserve: keep the push toggle, hide the push test. Show each success or error next to its own block. When `available` is false, the panel looks and reads as it does today.
4. Sign-out code and `push-sw.js` do not change. No new `VITE_` variables.

The mockup passed a UI/UX review. Frontend work starts after the user approves it.

**Main session:** update `README.md` and `CLAUDE.md` (new notification kinds live in `_shared/messages.js` and both `check` constraints).

**Deployment order**

1. Apply the migration (no visible change).
2. User: create the bot with `@BotFather` in Telegram. Optionally disallow adding it to groups.
3. User: set `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` (a long random string of `A-Z a-z 0-9 _ -`), `XSPACE_APP_URL` as Supabase Edge Function secrets, in the Dashboard. The token never goes into chat, git, logs, or `VITE_` variables.
4. Deploy `telegram-webhook`, `send-telegram`, and `send-push` (changed import).
5. User: run `enable-telegram.sql`, then check `select bot_username from xspace_private.telegram_runtime;` is not null.
6. Deploy the frontend.
7. Each parent links and sends a test.

### Removing Web Push later

Once both parents are linked and the user judges the bot stable. After removal there is no fallback, and an unlinked parent gets nothing.

1. Release a frontend without the push controls, which also unsubscribes existing browser subscriptions. Keep `push-sw.js` for that release.
2. `cron.unschedule('xspace-web-push')`, delete `send-push` and `enable-push-cron.sql`.
3. New migration: remove push inserts and cross-queue checks from the producers, remove the fallback code and copy step; drop `push_devices`, `push_deliveries`, `push_runtime` and the push RPCs. Keep `push_preferences`, `save_school_reminders`, and `notification_settings` (reminder fields only, `device_enabled` false).

## 8. Verification

**Local** (Docker has no Cron or Edge Functions; nothing calls Telegram)

- `npm test`, with fake `fetch`: every row of the outcome table, `retry_after`, button URL for comments, token not present in logs or results; update parsing (`/start` with and without code, group message, kicked); replies by result.
- `npm run build`.
- Against the local database with the local service key, imitating the functions:
  - link: `create_telegram_link`, then `accept_telegram_start` with the code from the URL; repeat it; use an expired code; use one `chat_id` for both demo parents;
  - routing: with one parent linked, edit a day and comment; each recipient has rows in exactly one queue;
  - a linked parent without any push device gets a school reminder row;
  - link during the reminder window after push was queued: no Telegram row;
  - `claim` then `finish` with each outcome; check fallback rows;
  - a row with five attempts and no saved result moves to push on the next `claim`;
  - `disconnect_telegram` with pending rows moves them to push;
  - as `authenticated`, the `xspace_private` tables and service RPCs are denied.

**Cloud only**

- Setup succeeds and the webhook answers.
- Both parents link; test, edit, comment, and reminder arrive exactly once.
- Block the bot: link disappears, push resumes.
- Comment button opens the right day, including inside Telegram's browser with Google sign-in.

## 9. Verification status of external facts

Checked against `core.telegram.org` (search and Context7; the site itself is blocked in this network):

- `getUpdates` and webhooks are mutually exclusive; updates are kept at most 24 hours.
- A non-2xx webhook response causes redelivery, a limited but unspecified number of times.
- `update_id` can be used to ignore repeats.
- `setWebhook` `secret_token` arrives in `X-Telegram-Bot-Api-Secret-Token`.
- `?start=` allows up to 64 characters of `A-Z a-z 0-9 _ -`; a Start button must be pressed.
- About one message per second per chat, short bursts allowed, then 429.
- User identifiers have up to 52 significant bits.
- `my_chat_member` for private chats arrives when the bot is blocked or unblocked.
- A method call can be returned in the webhook response; its result is unknown.
- Errors carry `ok`, `description`, `error_code`, optional `parameters`; `parameters.retry_after` is the wait in seconds after flood control.
- Bots cannot start conversations with users: the user must write first or add the bot to a group (https://core.telegram.org/bots).

Checked against the grammY documentation, not an official Telegram page: sending to a user who blocked the bot returns 403 `Forbidden: bot was blocked by the user` (https://grammy.dev/resources/faq).

Checked in the source of Telegram's Bot API server (https://github.com/tdlib/telegram-bot-api, `Client.cpp`): an unknown chat returns 400 `Bad Request: chat not found` or `Bad Request: private chat not found`.

Supabase docs (Context7): `verify_jwt = false` for third-party webhooks, `supabase secrets set` and Dashboard secrets, default `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` (now listed as legacy next to `SUPABASE_SECRET_KEYS`; this plan follows the existing code).

**Not verified:**

- The value `new_chat_member.status = "kicked"` for a block in a private chat. If it differs, the link is still removed by the 403 on the next message.
- The BotFather setting for disallowing groups.
- Behaviour of Google sign-in inside Telegram's in-app browser.
- That bot usernames must end in `bot` (the local placeholder relies on it only to be unregistrable).
