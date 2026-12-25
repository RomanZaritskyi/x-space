import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { messages } from '../supabase/functions/_shared/messages.js'
import { calendarUrl, sendTelegram, setupBot } from '../supabase/functions/send-telegram/delivery.js'
import { parseUpdate, reply, sameSecret } from '../supabase/functions/telegram-webhook/update.js'

const botToken = '123456:secret-bot-token'
const appUrl = 'https://xspace.example'
const job = { id: 7, attempts: 2, chat_id: 4503599627370000, kind: 'change', tag: 'edit-1' }
const answer = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status })

test('telegram sends the generic text with a calendar button', async () => {
  const calls: { url: string; init: RequestInit }[] = []
  const result = await sendTelegram({ ...job, kind: 'comment', tag: 'comment-2026-12-08-7' }, botToken, appUrl,
    async (url: string, init: RequestInit) => {
      calls.push({ url, init })
      return new Response('{"ok":true}')
    })
  assert.deepEqual(result, { id: 7, attempts: 2, outcome: 'sent' })
  assert.equal(calls[0].url, 'https://api.telegram.org/bot' + botToken + '/sendMessage')
  assert.equal(calls[0].init.redirect, 'error')
  assert.ok(calls[0].init.signal)
  assert.deepEqual(JSON.parse(calls[0].init.body as string), {
    chat_id: job.chat_id,
    text: messages.comment,
    reply_markup: { inline_keyboard: [[{ text: 'Відкрити календар', url: appUrl + '/?comments=2026-12-08' }]] },
  })
  assert.equal(calendarUrl(appUrl, job), appUrl + '/')
  assert.equal(calendarUrl(appUrl, { kind: 'comment', tag: 'comment-//example.com' }), appUrl + '/')
  assert.equal(calendarUrl(appUrl, { kind: 'change', tag: 'comment-2026-12-08-7' }), appUrl + '/')
})

test('telegram maps every response to an outcome without exposing the token', async () => {
  const cases: [number, unknown, string, number?][] = [
    [200, { ok: true }, 'sent'],
    [200, { ok: false }, 'failed'],
    [400, { ok: false }, 'failed'],
    [400, { ok: false, description: 'Bad Request: message text is empty' }, 'failed'],
    [400, { ok: false, description: 'Bad Request: chat not found' }, 'gone'],
    [400, { ok: false, description: 'Bad Request: private chat not found' }, 'gone'],
    [401, { ok: false }, 'retry'],
    [403, { ok: false }, 'gone'],
    [404, { ok: false }, 'retry'],
    [408, { ok: false }, 'retry'],
    [409, { ok: false }, 'failed'],
    [429, { ok: false, parameters: { retry_after: 30 } }, 'retry', 30],
    [429, { ok: false }, 'retry'],
    [500, { ok: false }, 'retry'],
    [502, null, 'retry'],
  ]
  for (const [status, body, outcome, retryAfter] of cases) {
    const result = await sendTelegram(job, botToken, appUrl, answer(status, body))
    assert.deepEqual(result, { id: 7, attempts: 2, outcome, ...retryAfter && { retry_after: retryAfter } }, String(status))
  }
  assert.equal((await sendTelegram(job, botToken, appUrl, async () => new Response('<html>'))).outcome, 'retry')
  const broken = await sendTelegram(job, botToken, appUrl, async (url: string) => { throw new Error(url) })
  assert.equal(broken.outcome, 'retry')
  assert.equal(JSON.stringify(broken).includes(botToken), false)
  const unknown = await sendTelegram({ ...job, kind: 'toString' }, botToken, appUrl, async () => {
    assert.fail('Unknown kind was sent')
  })
  assert.equal(unknown.outcome, 'failed')
})

test('bot setup registers the webhook and returns the username', async () => {
  const calls: [string, unknown][] = []
  const username = await setupBot(botToken, 'hook-secret', 'https://db.example/functions/v1/telegram-webhook',
    async (url: string, init: RequestInit) => {
      calls.push([url.split('/').at(-1)!, JSON.parse(init.body as string)])
      return Response.json({ ok: true, result: { username: 'xspace_bot' } })
    })
  assert.equal(username, 'xspace_bot')
  assert.deepEqual(calls, [
    ['setWebhook', {
      url: 'https://db.example/functions/v1/telegram-webhook', secret_token: 'hook-secret',
      allowed_updates: ['message', 'my_chat_member'],
    }],
    ['getMe', {}],
  ])
  for (const send of [answer(401, { ok: false }), async (url: string) => { throw new Error(url) }]) {
    await assert.rejects(setupBot(botToken, 's', 'https://db.example', send), (error: Error) =>
      error.message.startsWith('setWebhook') && !error.message.includes(botToken))
  }
})

test('webhook reads private starts and blocks and ignores everything else', () => {
  const message = (text?: string, chat = { id: 5, type: 'private' }) =>
    ({ message: { chat, text, from: { first_name: 'Ім’я' } } })
  assert.deepEqual(parseUpdate(message('/start abc_-9')), { action: 'start', code: 'abc_-9', chatId: 5, label: 'Ім’я' })
  for (const text of ['/start', '/start a b', '/start bad!', '/start ' + 'a'.repeat(65), 'abc', undefined]) {
    assert.equal(parseUpdate(message(text))?.code, null, String(text))
  }
  assert.equal(parseUpdate({ message: { chat: { id: 5, type: 'private' }, from: { username: 'u', first_name: 'f' } } })?.label, 'u')
  for (const type of ['group', 'supergroup', 'channel']) {
    assert.equal(parseUpdate(message('/start abc', { id: -5, type })), null)
  }
  const member = (status: string, type = 'private') =>
    ({ my_chat_member: { chat: { id: 5, type }, date: 1798200000, new_chat_member: { status } } })
  assert.deepEqual(parseUpdate(member('kicked')), { action: 'drop', chatId: 5, at: new Date(1798200000000).toISOString() })
  assert.equal(parseUpdate(member('member')), null)
  assert.equal(parseUpdate(member('kicked', 'group')), null)
  for (const update of [null, 1, {}, { edited_message: {} }]) assert.equal(parseUpdate(update), null)
})

test('webhook replies by result and compares the secret exactly', () => {
  const texts = ['linked', 'already_linked', 'chat_taken', 'invalid'].map(result => {
    const body = reply(result, 5)
    assert.equal(body?.method, 'sendMessage')
    assert.equal(body?.chat_id, 5)
    return body!.text
  })
  assert.equal(new Set(texts).size, 4)
  assert.equal(reply('toString', 5), null)
  assert.equal(sameSecret('secret', 'secret'), true)
  for (const value of ['', 'secre', 'secrets', 'Secret']) assert.equal(sameSecret(value, 'secret'), false, value)
})

async function serve(path: string, respond: (url: string, body: any) => Response) {
  const env: Record<string, string> = {
    SUPABASE_URL: 'https://db.example', SUPABASE_SERVICE_ROLE_KEY: 'service-key',
    TELEGRAM_BOT_TOKEN: botToken, TELEGRAM_WEBHOOK_SECRET: 'hook-secret', XSPACE_APP_URL: appUrl,
  }
  let handler: ((request: Request) => Promise<Response>) | undefined
  const scope = globalThis as any
  scope.Deno = {
    env: { get: (name: string) => env[name] },
    serve: (value: typeof handler) => { handler = value },
  }
  await import(path)
  const calls: string[] = []
  return {
    calls, env,
    async request(init: RequestInit) {
      const original = globalThis.fetch
      globalThis.fetch = (async (url: string, options: RequestInit) => {
        calls.push(url.split('/').at(-1)!)
        return respond(url, JSON.parse(options.body as string))
      }) as typeof fetch
      try {
        return await handler!(new Request('https://db.example/function', init))
      } finally {
        globalThis.fetch = original
      }
    },
  }
}

test('webhook checks the secret and answers in the response body', async () => {
  let failing = false
  const webhook = await serve('../supabase/functions/telegram-webhook/index.js', () =>
    failing ? new Response(null, { status: 500 }) : Response.json('linked'))
  const post = (body: string, secret = 'hook-secret') => webhook.request({
    method: 'POST', body, headers: { 'x-telegram-bot-api-secret-token': secret },
  })
  const start = JSON.stringify({ message: { chat: { id: 5, type: 'private' }, text: '/start abc' } })

  assert.equal((await webhook.request({ method: 'GET' })).status, 405)
  assert.equal((await post(start, 'wrong')).status, 401)
  assert.equal((await post('not json')).status, 200)
  assert.deepEqual(webhook.calls, [])
  assert.deepEqual(await (await post(start)).json(), reply('linked', 5))
  assert.deepEqual(webhook.calls, ['accept_telegram_start'])
  failing = true
  const error = console.error
  console.error = () => {}
  try {
    assert.equal((await post(start)).status, 500)
  } finally {
    console.error = error
  }
  delete webhook.env.TELEGRAM_WEBHOOK_SECRET
  assert.equal((await post(start)).status, 503)
})

test('sender checks the cron token before contacting telegram and records results', async () => {
  const token = 'a'.repeat(64)
  let results: unknown
  const sender = await serve('../supabase/functions/send-telegram/index.js', (url, body) => {
    if (url.endsWith('/telegram_runtime_config')) {
      return Response.json(body.p_token === token ? { bot_username: null } : null)
    }
    if (url.endsWith('/claim_telegram_deliveries')) return Response.json([job])
    if (url.endsWith('/finish_telegram_deliveries')) {
      results = body.p_results
      return new Response(null, { status: 204 })
    }
    return Response.json({ ok: true, result: { username: 'xspace_bot' } })
  })
  const post = (value: string, body = '{}') => sender.request({
    method: 'POST', body, headers: { 'x-xspace-telegram': value },
  })

  assert.equal((await post('short')).status, 401)
  assert.equal((await post('b'.repeat(64), '{"action":"setup"}')).status, 401)
  assert.deepEqual(sender.calls, ['telegram_runtime_config'])
  const log = console.log
  const lines: string[] = []
  console.log = (line: string) => { lines.push(line) }
  try {
    assert.deepEqual(await (await post(token)).json(), { sent: 1 })
  } finally {
    console.log = log
  }
  assert.deepEqual(results, [{ id: 7, attempts: 2, outcome: 'sent' }])
  assert.equal(lines.join().includes(botToken), false)
  sender.calls.length = 0
  assert.deepEqual(await (await post(token, '{"action":"setup"}')).json(), { bot_username: 'xspace_bot' })
  assert.deepEqual(sender.calls, ['telegram_runtime_config', 'setWebhook', 'getMe', 'telegram_runtime_config'])
  delete sender.env.TELEGRAM_BOT_TOKEN
  assert.equal((await post(token)).status, 503)
})
