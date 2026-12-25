import { sendTelegram, setupBot } from './delivery.js'

Deno.serve(async request => {
  const token = request.headers.get('x-xspace-telegram') ?? ''
  if (request.method !== 'POST' || !/^[a-f0-9]{64}$/.test(token)) return new Response(null, { status: 401 })

  const url = Deno.env.get('SUPABASE_URL')
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  const botToken = Deno.env.get('TELEGRAM_BOT_TOKEN')
  const secret = Deno.env.get('TELEGRAM_WEBHOOK_SECRET')
  const appUrl = Deno.env.get('XSPACE_APP_URL')
  if (!url || !key || !botToken || !secret || !appUrl?.startsWith('https://') || !URL.canParse(appUrl)) {
    return new Response(null, { status: 503 })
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

  try {
    if (!await rpc('telegram_runtime_config', { p_token: token })) return new Response(null, { status: 401 })
    const body = await request.json().catch(() => null)

    if (body?.action === 'setup') {
      const username = await setupBot(botToken, secret, url + '/functions/v1/telegram-webhook')
      await rpc('telegram_runtime_config', { p_token: token, p_bot_username: username })
      return Response.json({ bot_username: username })
    }

    const jobs = await rpc('claim_telegram_deliveries', {})
    if (!jobs.length) return Response.json({ sent: 0 })
    const results = await Promise.all(jobs.map(job => sendTelegram(job, botToken, appUrl)))
    await rpc('finish_telegram_deliveries', { p_results: results })
    const sent = results.filter(result => result.outcome === 'sent').length
    console.log(JSON.stringify({ event: 'telegram_batch', total: results.length, sent }))
    return Response.json({ sent })
  } catch (error) {
    console.error('Telegram processing failed', error.message)
    return new Response(null, { status: 503 })
  }
})
