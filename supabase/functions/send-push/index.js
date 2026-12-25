import { sendPush } from './delivery.js'

function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function decode(value) {
  return Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0))
}

async function generateVapid() {
  const { privateKey } = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const { x, y, d } = await crypto.subtle.exportKey('jwk', privateKey)
  const point = new Uint8Array(65)
  point[0] = 4
  point.set(decode(x), 1)
  point.set(decode(y), 33)
  return { p_public_key: base64url(point), p_private_key: d }
}

Deno.serve(async request => {
  const token = request.headers.get('x-xspace-push') ?? ''
  if (request.method !== 'POST' || !/^[a-f0-9]{64}$/.test(token)) return new Response(null, { status: 401 })

  const url = Deno.env.get('SUPABASE_URL')
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!url || !key) return new Response(null, { status: 503 })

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
    let keys = await rpc('push_runtime_keys', { p_token: token })
    if (!keys) return new Response(null, { status: 401 })
    if (!keys.public_key) keys = await rpc('push_runtime_keys', { p_token: token, ...await generateVapid() })
    if (!keys?.public_key || !keys.private_key) throw new Error('VAPID setup failed')

    const jobs = await rpc('claim_push_deliveries', {})
    if (!jobs.length) return Response.json({ sent: 0 })
    const vapid = {
      subject: new URL(url).origin,
      publicKey: keys.public_key,
      privateKey: keys.private_key,
    }
    const results = await Promise.all(jobs.map(job => sendPush(job, vapid)))
    await rpc('finish_push_deliveries', { p_results: results })
    const sent = results.filter(result => result.outcome === 'sent').length
    console.log(JSON.stringify({ event: 'push_batch', total: results.length, sent }))
    return Response.json({ sent })
  } catch (error) {
    console.error('Push processing failed', error.message)
    return new Response(null, { status: 503 })
  }
})
