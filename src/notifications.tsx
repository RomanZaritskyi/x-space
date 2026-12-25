import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { messageOf, supabase } from './api.ts'
import { summaryLine, whereStatus } from './notification-state.ts'
import type { DeviceState } from './notification-state.ts'
import { TelegramChannel } from './telegram-notifications.tsx'
import type { Telegram } from './telegram-notifications.tsx'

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

type Feedback = { text: string; error?: boolean }

function FeedbackMessage({ feedback, plain }: { feedback?: Feedback; plain?: boolean }) {
  return feedback ? <p role={feedback.error ? 'alert' : 'status'} className={feedback.error ? 'error' : plain ? undefined : 'done'}>{feedback.text}</p> : null
}

export function useNotifications(telegram: Telegram, enabled: boolean, open: boolean) {
  const [registration, setRegistration] = useState<ServiceWorkerRegistration>()
  const [active, setActive] = useState<boolean>()
  const [loaded, setLoaded] = useState(false)
  const [applicationKey, setApplicationKey] = useState('')
  const [reminders, setReminders] = useState(false)
  const [time, setTime] = useState('19:00')
  const [busy, setBusy] = useState<'enable' | 'device' | 'reminder'>()
  const [loadFailed, setLoadFailed] = useState(false)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [deviceFeedback, setDeviceFeedback] = useState<Feedback>()
  const [reminderFeedback, setReminderFeedback] = useState<Feedback>()
  const reminderEdited = useRef(false)
  const reminderVersion = useRef(0)
  const deviceVersion = useRef(0)
  const ios = isIOS()
  const onHomeScreen = window.matchMedia('(display-mode: standalone)').matches ||
    ('standalone' in navigator && navigator.standalone === true)
  const supported = hasWebPush() && (!ios || onHomeScreen)
  const device: DeviceState = !supported ? 'unsupported' : active === undefined ? 'unknown' : active ? 'on' : 'off'

  useEffect(() => {
    if (!enabled) return
    let current = true

    async function load() {
      const version = deviceVersion.current
      const reminderStart = reminderVersion.current
      let subscription: PushSubscription | null | undefined
      if (supported) {
        try {
          const existing = await navigator.serviceWorker.getRegistration('/')
          subscription = await existing?.pushManager.getSubscription()
        } catch {
          subscription = undefined
        }
      }
      const settings = await notificationRpc<NotificationSettings>('notification_settings', {
        p_endpoint: subscription?.endpoint ?? null,
      })
      if (!current) return
      setLoadFailed(false)
      setLoaded(true)
      setApplicationKey(settings.public_key ?? localApplicationKey ?? '')
      if (version === deviceVersion.current) setActive(settings.device_enabled)
      if (!reminderEdited.current && reminderStart === reminderVersion.current) {
        setReminders(settings.reminder_enabled)
        setTime(settings.reminder_time.slice(0, 5))
      }
    }

    void load().catch(() => {
      if (current) setLoadFailed(true)
    })
    return () => { current = false }
  }, [enabled, supported, open, loadAttempt])

  useEffect(() => {
    if (!supported || !open) return
    let current = true

    async function register() {
      const sw = await navigator.serviceWorker.register('/push-sw.js')
      const ready = sw.active ? sw : await navigator.serviceWorker.ready
      if (current) setRegistration(ready)
    }

    void register().catch(error => {
      if (current) setDeviceFeedback({ text: messageOf(error), error: true })
    })
    return () => { current = false }
  }, [supported, open])

  async function run(kind: NonNullable<typeof busy>, report: (feedback?: Feedback) => void, action: () => Promise<void>, success: string) {
    setBusy(kind)
    report(undefined)
    try {
      await action()
      report({ text: success })
    } catch (error) {
      report({ text: messageOf(error), error: true })
    } finally {
      setBusy(undefined)
    }
  }

  function changeActive(value: boolean) {
    deviceVersion.current++
    setActive(value)
  }

  async function toggleDevice() {
    if (!registration || !applicationKey) return

    if (active) {
      await run('device', setDeviceFeedback, async () => {
        const subscription = await registration.pushManager.getSubscription()
        if (subscription) {
          try { await disconnectDevice(subscription) }
          finally { changeActive(false) }
        } else {
          changeActive(false)
        }
      }, 'Сповіщення на цьому пристрої вимкнено.')
      return
    }

    await run('enable', setDeviceFeedback, async () => {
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
      changeActive(true)
    }, 'Сповіщення на цьому пристрої ввімкнено.')
  }

  async function testNotification() {
    if (!registration) return
    await run('device', setDeviceFeedback, async () => {
      const subscription = await registration.pushManager.getSubscription()
      if (!subscription) throw new Error('Увімкни сповіщення на цьому пристрої.')
      await notificationRpc('test_push_device', { p_endpoint: subscription.endpoint })
    }, 'Тестове сповіщення в черзі. Зазвичай воно приходить протягом хвилини.')
  }

  async function saveReminder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    await run('reminder', setReminderFeedback, async () => {
      const version = reminderVersion.current
      await notificationRpc('save_school_reminders', { p_enabled: reminders, p_time: time })
      if (version === reminderVersion.current) reminderEdited.current = false
      reminderVersion.current++
    }, 'Налаштування нагадувань збережено.')
  }

  function editReminder() {
    reminderEdited.current = true
    reminderVersion.current++
    setReminderFeedback(undefined)
  }

  const { check } = telegram

  return {
    ios, onHomeScreen, supported, device, registration, active, loaded, applicationKey, reminders, time, busy,
    loadFailed, deviceFeedback, reminderFeedback, toggleDevice, testNotification, saveReminder,
    summary: summaryLine(check, device, telegram.waiting),
    changeReminders(value: boolean) {
      editReminder()
      setReminders(value)
    },
    changeTime(value: string) {
      editReminder()
      setTime(value)
    },
    retry() {
      setLoadFailed(false)
      setLoadAttempt(attempt => attempt + 1)
    },
  }
}

export function NotificationSettingsView({ telegram, notifications }: {
  telegram: Telegram
  notifications: ReturnType<typeof useNotifications>
}) {
  const {
    ios, onHomeScreen, supported, device, registration, active, loaded, applicationKey, reminders, time, busy,
    loadFailed, deviceFeedback, reminderFeedback, toggleDevice, testNotification, saveReminder,
  } = notifications
  const where = useRef<HTMLDivElement>(null)
  const seenConnections = useRef(telegram.connections)

  useEffect(() => {
    if (seenConnections.current === telegram.connections) return
    seenConnections.current = telegram.connections
    if (!document.activeElement?.matches('input, textarea, select')) where.current?.focus()
  }, [telegram.connections])

  const { check } = telegram
  const connected = check.state === 'ready' && check.settings.connected
  const status = check.state === 'ready' ? whereStatus(check.settings, device, telegram.waiting) : undefined
  const loading = check.state === 'loading' || (!loaded && !loadFailed)
  const deviceDisabled = busy !== undefined || !registration || !applicationKey

  const toggleButton = <button className="quiet" type="button" disabled={deviceDisabled} onClick={() => void toggleDevice()}>
    {busy === 'enable' ? 'Вмикаємо…' : active ? 'Вимкнути тут' : 'Увімкнути на цьому пристрої'}
  </button>
  const testButton = <button className="quiet" type="button" disabled={busy !== undefined || !registration} onClick={() => void testNotification()}>Тест на пристрій</button>

  const unsupportedText = ios && !onHomeScreen
    ? 'Щоб отримувати сповіщення ще й на iPhone або iPad, додай X-space на початковий екран і відкрий звідти. Для Telegram це не потрібно.'
    : 'Цей браузер не показує сповіщень. Telegram працює й без цього.'

  const deviceChannel = (device !== 'unknown' || deviceFeedback) && <section className="channel">
    {(connected || device !== 'off') && <h3>{connected && device !== 'unsupported' ? 'Цей пристрій: про запас' : 'Цей пристрій'}</h3>}
    {device === 'unsupported' && <p>{unsupportedText}</p>}
    {(device === 'on' || device === 'off') && <>
      {!applicationKey && <p role="status">Служба сповіщень ще налаштовується.</p>}
      {connected && <p>{active
        ? 'Зараз сюди нічого не надходить, бо все йде в Telegram. Якщо повідомлення не дійде в Telegram або ти його відключиш, воно прийде сюди.'
        : 'Вимкнено. Якщо повідомлення не дійде в Telegram, тут ти його теж не отримаєш.'}</p>}
      {check.state === 'error' && active && <p>Увімкнено. Якщо Telegram підключений, сповіщення йдуть туди, а не сюди.</p>}
      <div className="row">{toggleButton}{active && !connected && testButton}</div>
    </>}
    <FeedbackMessage feedback={deviceFeedback} />
  </section>

  const currentDevice = <>
    {!supported && <p>{ios && !onHomeScreen
      ? 'На iPhone або iPad додай X-space на початковий екран і відкрий його звідти.'
      : 'На цьому пристрої або в цьому браузері вебсповіщення недоступні.'}</p>}
    {supported && (registration && active !== undefined ? <div className="notification-actions">
      {!applicationKey && <p role="status">Служба сповіщень ще налаштовується.</p>}
      {applicationKey && <p>{active
        ? 'Цей пристрій отримує сповіщення про зміни графіка й нові коментарі.'
        : 'Увімкни сповіщення про зміни графіка й нові коментарі на цьому пристрої.'}</p>}
      <div>
        <button className={active ? 'quiet' : 'primary'} type="button" disabled={deviceDisabled} onClick={() => void toggleDevice()}>
          {active ? 'Вимкнути на цьому пристрої' : 'Увімкнути сповіщення'}
        </button>
        {active && <button className="quiet" type="button" disabled={busy !== undefined} onClick={() => void testNotification()}>Надіслати тест</button>}
      </div>
    </div> : !deviceFeedback && !loadFailed && <p role="status">Завантажуємо налаштування…</p>)}
    <FeedbackMessage feedback={deviceFeedback} plain />
  </>

  return <div className="notifications">
    {loading && check.state !== 'hidden' ? <>
      <p role="status">Завантажуємо налаштування…</p>
      <div className="skeleton" aria-hidden="true"><i /><i /><i /></div>
    </> : <>
      {check.state === 'ready' && <div ref={where} className={status ? (status.ok ? 'where ok' : 'where warn') : undefined} role="status" tabIndex={-1}>
        {status && <>
          <span className="where-mark" aria-hidden="true">{status.ok ? '✓' : '!'}</span>
          <div>
            <strong>{status.title}</strong>
            {status.detail && <span className="where-detail">{status.detail}</span>}
            {status.chat && <span className="where-detail">Чат: <b>{status.chat}</b></span>}
          </div>
        </>}
      </div>}
      <TelegramChannel telegram={telegram} device={device} />
      {check.state === 'hidden' ? currentDevice : deviceChannel}
      {loaded && <form className="notification-form" onSubmit={saveReminder}>
        <label className="reminder-toggle"><input type="checkbox" role="switch" checked={reminders} onChange={event => notifications.changeReminders(event.target.checked)} />
          Нагадувати напередодні про школу
        </label>
        {reminders && <label>Час за Києвом<input type="time" value={time} onChange={event => notifications.changeTime(event.target.value)} required /></label>}
        <button className="quiet" disabled={busy !== undefined}>Зберегти нагадування</button>
        <FeedbackMessage feedback={reminderFeedback} plain={check.state === 'hidden'} />
      </form>}
      {loadFailed && <>
        <p role="alert" className="error">Не вдалося завантажити налаштування. Перевір інтернет.</p>
        <div className="row"><button type="button" className="quiet" onClick={notifications.retry}>Спробувати ще раз</button></div>
      </>}
    </>}
  </div>
}
