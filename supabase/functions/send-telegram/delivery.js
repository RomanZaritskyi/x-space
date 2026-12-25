import { messages } from '../_shared/messages.js'

export function calendarUrl(appUrl, job) {
  const url = new URL('/', appUrl)
  const day = job.kind === 'comment' && /^comment-(\d{4}-\d{2}-\d{2})-\d+$/.exec(job.tag)?.[1]
  if (day) url.searchParams.set('comments', day)
  return url.href
}

function callTelegram(token, method, data, send) {
  return send('https://api.telegram.org/bot' + token + '/' + method, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  })
}

export async function sendTelegram(job, token, appUrl, send = fetch) {
  const result = { id: job.id, attempts: job.attempts, outcome: 'failed' }
  if (!Object.hasOwn(messages, job.kind)) return result

  try {
    const response = await callTelegram(token, 'sendMessage', {
      chat_id: job.chat_id,
      text: messages[job.kind],
      reply_markup: { inline_keyboard: [[{ text: 'Відкрити календар', url: calendarUrl(appUrl, job) }]] },
    }, send)
    const body = await response.json().catch(() => null)
    if (response.ok && body?.ok) result.outcome = 'sent'
    else if (response.status === 403 ||
        (response.status === 400 && /\bchat not found$/i.test(body?.description ?? ''))) result.outcome = 'gone'
    else if (response.status === 429) {
      result.outcome = 'retry'
      const wait = body?.parameters?.retry_after
      if (Number.isInteger(wait) && wait > 0) result.retry_after = wait
    } else if ((response.ok && !body) || [401, 404, 408].includes(response.status) || response.status >= 500) {
      result.outcome = 'retry'
    }
  } catch {
    result.outcome = 'retry'
  }
  return result
}

export async function setupBot(token, secret, webhookUrl, send = fetch) {
  async function call(method, data) {
    let response
    try {
      response = await callTelegram(token, method, data, send)
    } catch {
      throw new Error(method + ' request failed')
    }
    const body = await response.json().catch(() => null)
    if (!response.ok || !body?.ok) throw new Error(method + ' HTTP ' + response.status)
    return body.result
  }

  await call('setWebhook', {
    url: webhookUrl, secret_token: secret, allowed_updates: ['message', 'my_chat_member'],
  })
  const bot = await call('getMe', {})
  if (!bot?.username) throw new Error('getMe returned no username')
  return bot.username
}
