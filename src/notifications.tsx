import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { messageOf, supabase } from './api.ts'

const localApplicationKey = import.meta.env.DEV ? import.meta.env.VITE_VAPID_PUBLIC_KEY?.trim() : ''
const hasWebPush = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)

type NotificationSettings = {
  device_enabled: boolean
  reminder_enabled: boolean
  reminder_time: string
  public_key?: string | null
}

async function notificationRpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase!.rpc(name, args)
  if (error) throw error
  return data as T
}

async function disconnectDevice(subscription: PushSubscription) {
  try {
    await notificationRpc('disable_push_device', { p_endpoint: subscription.endpoint })
  } finally {
    await subscription.unsubscribe()
  }
}

export async function disconnectPushOnSignOut() {
  if (!hasWebPush()) return
  try {
    const registration = await navigator.serviceWorker.getRegistration('/')
    const subscription = await registration?.pushManager.getSubscription()
    if (subscription) await disconnectDevice(subscription)
  } catch {
    // Notification cleanup must not prevent sign-out.
  }
}

export async function updatePushWorker() {
  if (!hasWebPush()) return
  try {
    const registration = await navigator.serviceWorker.getRegistration('/')
    await registration?.update()
  } catch {
    // Browsers retry service worker updates when the app is next loaded.
  }
}

export function NotificationPanel() {
  const [expanded, setExpanded] = useState(false)
  const [registration, setRegistration] = useState<ServiceWorkerRegistration>()
  const [active, setActive] = useState(false)
  const [applicationKey, setApplicationKey] = useState('')
  const [reminders, setReminders] = useState(false)
  const [time, setTime] = useState('19:00')
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean }>()
  const ios = isIOS()
  const onHomeScreen = window.matchMedia('(display-mode: standalone)').matches ||
    ('standalone' in navigator && navigator.standalone === true)
  const supported = hasWebPush() && (!ios || onHomeScreen)

  useEffect(() => {
    if (!supported || !expanded) return
    let current = true

    async function load() {
      const sw = await navigator.serviceWorker.register('/push-sw.js')
      const ready = sw.active ? sw : await navigator.serviceWorker.ready
      const subscription = await ready.pushManager.getSubscription()
      const settings = await notificationRpc<NotificationSettings>('notification_settings', {
        p_endpoint: subscription?.endpoint ?? null,
      })
      if (!current) return
      setRegistration(ready)
      setApplicationKey(settings.public_key ?? localApplicationKey ?? '')
      setActive(settings.device_enabled)
      setReminders(settings.reminder_enabled)
      setTime(settings.reminder_time.slice(0, 5))
    }

    void load().catch(error => {
      if (current) setFeedback({ text: messageOf(error), error: true })
    })
    return () => { current = false }
  }, [supported, expanded])

  async function run(action: () => Promise<void>, success: string) {
    setBusy(true)
    setFeedback(undefined)
    try {
      await action()
      setFeedback({ text: success })
    } catch (error) {
      setFeedback({ text: messageOf(error), error: true })
    } finally {
      setBusy(false)
    }
  }

  async function toggleDevice() {
    if (!registration || !applicationKey) return

    if (active) {
      await run(async () => {
        const subscription = await registration.pushManager.getSubscription()
        if (subscription) {
          try { await disconnectDevice(subscription) }
          finally { setActive(false) }
        } else {
          setActive(false)
        }
      }, 'Сповіщення на цьому пристрої вимкнено.')
      return
    }

    await run(async () => {
      if (await Notification.requestPermission() !== 'granted') {
        throw new Error('Дозволь сповіщення в налаштуваннях цього сайту й спробуй знову.')
      }
      const previous = await registration.pushManager.getSubscription()
      if (previous) await previous.unsubscribe()
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: applicationKey,
      })
      const { keys } = subscription.toJSON()
      if (!keys?.p256dh || !keys.auth) throw new Error('Не вдалося отримати ключі пристрою.')
      await notificationRpc('enable_push_device', {
        p_endpoint: subscription.endpoint, p_p256dh: keys.p256dh, p_auth: keys.auth,
      })
      setActive(true)
    }, 'Сповіщення на цьому пристрої ввімкнено.')
  }

  async function testNotification() {
    if (!registration) return
    await run(async () => {
      const subscription = await registration.pushManager.getSubscription()
      if (!subscription) throw new Error('Увімкни сповіщення на цьому пристрої.')
      await notificationRpc('test_push_device', { p_endpoint: subscription.endpoint })
    }, 'Тестове сповіщення в черзі. Зазвичай воно приходить протягом хвилини.')
  }

  async function saveReminder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    await run(async () => {
      await notificationRpc('save_school_reminders', { p_enabled: reminders, p_time: time })
    }, 'Налаштування нагадувань збережено.')
  }

  return <details className="card notification-panel" onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>Сповіщення</summary>
    {expanded && <>
      {!supported && <p>{ios && !onHomeScreen
        ? 'На iPhone або iPad додай X-space на початковий екран і відкрий його звідти.'
        : 'На цьому пристрої або в цьому браузері вебсповіщення недоступні.'}</p>}
      {supported && <>
        {registration ? <div className="notification-actions">
          {!applicationKey && <p role="status">Служба сповіщень ще налаштовується.</p>}
          {applicationKey && <p>{active
            ? 'Цей пристрій отримує сповіщення про зміни графіка й нові коментарі.'
            : 'Увімкни сповіщення про зміни графіка й нові коментарі на цьому пристрої.'}</p>}
          <div>
            <button className={active ? 'quiet' : 'primary'} type="button" disabled={busy || !applicationKey} onClick={() => void toggleDevice()}>
              {active ? 'Вимкнути на цьому пристрої' : 'Увімкнути сповіщення'}
            </button>
            {active && <button className="quiet" type="button" disabled={busy} onClick={() => void testNotification()}>Надіслати тест</button>}
          </div>
        </div> : !feedback && <p role="status">Завантажуємо налаштування…</p>}
        {registration && <form className="notification-form" onSubmit={saveReminder}>
          <label className="reminder-toggle"><input type="checkbox" checked={reminders} onChange={event => setReminders(event.target.checked)} />
            Нагадувати напередодні про школу
          </label>
          {reminders && <label>Час за Києвом<input type="time" value={time} onChange={event => setTime(event.target.value)} required /></label>}
          <button className="quiet" disabled={busy}>Зберегти нагадування</button>
        </form>}
        {feedback && <p role={feedback.error ? 'alert' : 'status'} className={feedback.error ? 'error' : undefined}>{feedback.text}</p>}
      </>}
    </>}
  </details>
}
