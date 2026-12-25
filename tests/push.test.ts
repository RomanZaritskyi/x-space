import { strict as assert } from 'node:assert'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { allowedPushEndpoint, sendPush } from '../supabase/functions/send-push/delivery.js'

function keys() {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const { x, y, d } = privateKey.export({ format: 'jwk' })
  return {
    publicKey: Buffer.concat([Buffer.from([4]), Buffer.from(x!, 'base64url'), Buffer.from(y!, 'base64url')]).toString('base64url'),
    privateKey: d!,
  }
}

test('push delivers an encrypted payload only to a supported provider', async () => {
  const vapid = { ...keys(), subject: 'https://xspace.example' }
  const job = {
    id: 1, attempts: 1, ttl: 300, kind: 'test', tag: 'xspace-test',
    endpoint: 'https://fcm.googleapis.com/fcm/send/test',
    p256dh: keys().publicKey, auth_key: randomBytes(16).toString('base64url'),
  }
  const send = async (_url: string, init: RequestInit) => {
    assert.equal(new Headers(init.headers).get('content-encoding'), 'aes128gcm')
    assert.match(new Headers(init.headers).get('authorization') ?? '', /^vapid t=/)
    assert.equal(new Headers(init.headers).get('ttl'), '300')
    assert.equal(init.redirect, 'error')
    assert.equal(Buffer.from(init.body as Uint8Array).includes(Buffer.from('X-space')), false)
    return new Response(null, { status: 201 })
  }
  assert.equal((await sendPush(job, vapid, send)).outcome, 'sent')
  assert.equal((await sendPush({ ...job, kind: 'comment', tag: 'comment-2026-12-08-7' }, vapid, send)).outcome, 'sent')
  assert.equal((await sendPush(job, vapid, async () => new Response(null, { status: 410 }))).outcome, 'gone')
  assert.equal((await sendPush(job, vapid, async () => new Response(null, { status: 429 }))).outcome, 'retry')
  assert.equal(allowedPushEndpoint('https://web.push.apple.com/token'), true)
  assert.equal(allowedPushEndpoint('https://fcm.googleapis.com.evil.test/token'), false)
  assert.equal(allowedPushEndpoint('https://user@fcm.googleapis.com/token'), false)
  const rejected = await sendPush({ ...job, endpoint: 'https://example.com/local' }, vapid, async () => {
    assert.fail('Untrusted destination was contacted')
  })
  assert.equal(rejected.outcome, 'failed')
})

test('notification click opens the comment day and keeps other notifications on the calendar', async () => {
  const origin = 'https://xspace.example'
  const dayUrl = origin + '/?comments=2026-12-08'
  const clients = [{ url: origin + '/', focus: () => 'focused calendar' }]
  let click: ((event: { notification: { tag: string; close: () => void }; waitUntil: (result: Promise<string>) => void }) => void) | undefined
  runInNewContext(readFileSync(new URL('../public/push-sw.js', import.meta.url), 'utf8'), {
    URL, self: {
      location: { origin },
      clients: { matchAll: async () => clients, openWindow: async (url: string) => url },
      addEventListener(name: string, listener: typeof click) {
        if (name === 'notificationclick') click = listener
      },
    },
  })
  assert.ok(click)
  const handleClick = (tag: string) => new Promise<string>(resolve => {
    click!({ notification: { tag, close() {} }, waitUntil: resolve })
  })
  assert.equal(await handleClick('comment-2026-12-08-7'), dayUrl)
  clients.push({ url: dayUrl, focus: () => 'focused comments' })
  assert.equal(await handleClick('comment-2026-12-08-7'), 'focused comments')
  assert.equal(await handleClick('test-7'), 'focused calendar')
  clients.length = 0
  assert.equal(await handleClick('comment-//example.com'), origin + '/')
})
