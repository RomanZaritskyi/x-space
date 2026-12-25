import { buildPushPayload } from '@block65/webcrypto-web-push'

const messages = {
  change: 'Графік оновлено.',
  comment: 'Новий коментар у календарі.',
  school_morning: 'Завтра зранку ти відвозиш дитину до школи.',
  school_evening: 'Завтра ввечері ти забираєш дитину зі школи.',
  school_both: 'Завтра ти відвозиш дитину до школи й забираєш її ввечері.',
  test: 'Сповіщення X-space працюють.',
}

export function allowedPushEndpoint(value) {
  const url = URL.canParse(value) ? new URL(value) : null
  return Boolean(url && url.protocol === 'https:' && !url.port && !url.username && !url.password && !url.hash &&
    (['fcm.googleapis.com', 'updates.push.services.mozilla.com'].includes(url.hostname) ||
     url.hostname.endsWith('.push.apple.com') || url.hostname.endsWith('.notify.windows.com')))
}

export async function sendPush(job, vapid, send = fetch) {
  const result = { id: job.id, attempts: job.attempts, outcome: 'failed' }
  if (!allowedPushEndpoint(job.endpoint) || !Object.hasOwn(messages, job.kind)) return result

  let payload
  try {
    payload = await buildPushPayload({
      data: { body: messages[job.kind], tag: job.tag },
      options: { ttl: job.ttl },
    }, {
      endpoint: job.endpoint,
      expirationTime: null,
      keys: { p256dh: job.p256dh, auth: job.auth_key },
    }, vapid)
  } catch {
    return result
  }

  try {
    const response = await send(job.endpoint, { ...payload, redirect: 'error', signal: AbortSignal.timeout(8000) })
    if (response.body) await response.body.cancel().catch(() => {})
    if (response.ok) result.outcome = 'sent'
    else if (response.status === 404 || response.status === 410) result.outcome = 'gone'
    else if (response.status === 408 || response.status === 429 || response.status >= 500) result.outcome = 'retry'
  } catch {
    result.outcome = 'retry'
  }
  return result
}

