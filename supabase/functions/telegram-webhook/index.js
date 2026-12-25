import { parseUpdate, reply, sameSecret } from './update.js'

Deno.serve(async request => {
  if (request.method !== 'POST') return new Response(null, { status: 405 })

  const url = Deno.env.get('SUPABASE_URL')
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  const secret = Deno.env.get('TELEGRAM_WEBHOOK_SECRET')
  if (!url || !key || !secret) return new Response(null, { status: 503 })
  if (!sameSecret(request.headers.get('x-telegram-bot-api-secret-token') ?? '', secret)) {
    return new Response(null, { status: 401 })
  }

  async function rpc(name, data) {
    const response = await fetch(url + '/rest/v1/rpc/' + name, {
      method: 'POST',
      headers: { apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(8000),
    })
    if (!response.ok) throw new Error(name + ' HTTP ' + response.status)
    return response.status === 204 ? null : response.json()
  }

  const update = parseUpdate(await request.json().catch(() => null))
  if (!update) return new Response(null, { status: 200 })

  try {
    if (update.action === 'drop') {
      await rpc('drop_telegram_chat', { p_chat_id: update.chatId, p_at: update.at })
      return new Response(null, { status: 200 })
    }
    const result = await rpc('accept_telegram_start', {
      p_code: update.code, p_chat_id: update.chatId, p_chat_label: update.label,
    })
    const answer = reply(result, update.chatId)
    return answer ? Response.json(answer) : new Response(null, { status: 200 })
  } catch (error) {
    console.error('Telegram webhook failed', error.message)
    return new Response(null, { status: 500 })
  }
})
