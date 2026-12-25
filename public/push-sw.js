self.addEventListener('install', event => event.waitUntil(self.skipWaiting()))

function commentDay(tag) {
  return /^comment-(\d{4}-\d{2}-\d{2})-\d+$/.exec(tag ?? '')?.[1]
}

self.addEventListener('push', event => {
  let message
  try { message = event.data?.json() } catch { message = null }
  event.waitUntil(self.registration.showNotification('X-space', {
    body: typeof message?.body === 'string' ? message.body : 'Є оновлення в календарі.',
    tag: typeof message?.tag === 'string' ? message.tag : 'xspace',
    icon: '/icon-192.png',
  }))
})

self.addEventListener('notificationclick', event => {
  event.notification.close()
  event.waitUntil((async () => {
    const day = commentDay(event.notification.tag)
    const target = new URL('/', self.location.origin)
    if (day) target.searchParams.set('comments', day)
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const existing = clients.find(client => day ? client.url === target.href : new URL(client.url).origin === target.origin)
    if (existing) return existing.focus()
    return self.clients.openWindow(target.href)
  })())
})
