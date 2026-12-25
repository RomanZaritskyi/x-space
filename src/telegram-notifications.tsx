import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from './api.ts'
import { actionError, isTelegramUrl, linkCompleted, linkDeadline, telegramCheckAfterError, telegramCheckFrom } from './notification-state.ts'
import type { DeviceState, TelegramCheck, TelegramSettings } from './notification-state.ts'

const linkLifetime = 10 * 60_000
const linkErrorText = 'Не вдалося створити посилання. Перевір інтернет і спробуй ще раз.'

type PendingLink = { url: string; expiresAt: string; previousLinkedAt: string | null; expired: boolean }

async function telegramRpc<T>(name: string): Promise<T> {
  const { data, error } = await supabase!.rpc(name)
  if (error) throw error
  return data as T
}

export function useTelegram(enabled: boolean) {
  const [check, setCheck] = useState<TelegramCheck>({ state: 'loading' })
  const [pending, setPending] = useState<PendingLink>()
  const [connections, setConnections] = useState(0)
  const issued = useRef(0)
  const applied = useRef(0)

  const refresh = useCallback(async () => {
    const request = ++issued.current
    try {
      const settings = await telegramRpc<TelegramSettings>('telegram_settings')
      if (request <= applied.current) return
      applied.current = request
      setCheck(telegramCheckFrom(settings))
    } catch (error) {
      if (request <= applied.current) return
      setCheck(current => telegramCheckAfterError(current, error))
    }
  }, [])

  useEffect(() => {
    if (!enabled) return
    void refresh()
    const interval = window.setInterval(refresh, 15_000)
    window.addEventListener('focus', refresh)
    return () => {
      applied.current = issued.current
      window.clearInterval(interval)
      window.removeEventListener('focus', refresh)
    }
  }, [enabled, refresh])

  const waiting = Boolean(pending && !pending.expired)
  const expiresAt = pending?.expiresAt

  useEffect(() => {
    if (!waiting || !expiresAt) return
    const interval = window.setInterval(refresh, 3_000)
    const timeout = window.setTimeout(() => {
      setPending(current => current && { ...current, expired: true })
      void refresh()
    }, linkLifetime)
    return () => {
      window.clearInterval(interval)
      window.clearTimeout(timeout)
    }
  }, [waiting, expiresAt, refresh])

  useEffect(() => {
    if (!pending || !linkCompleted(pending.previousLinkedAt, check)) return
    setPending(undefined)
    setConnections(count => count + 1)
  }, [check, pending])

  async function createLink() {
    const previousLinkedAt = check.state === 'ready' ? check.settings.linked_at : null
    const link = await telegramRpc<{ url: string; expires_at: string }>('create_telegram_link')
    if (!isTelegramUrl(link.url)) throw new Error(linkErrorText)
    setPending({ url: link.url, expiresAt: link.expires_at, previousLinkedAt, expired: false })
  }

  async function disconnect() {
    await telegramRpc('disconnect_telegram')
    applied.current = issued.current
    setPending(undefined)
    setCheck({ state: 'ready', settings: { available: true, connected: false, chat_label: null, linked_at: null } })
    void refresh()
  }

  return {
    check, pending, waiting, connections, refresh, createLink, disconnect,
    cancelLink: () => setPending(undefined),
    test: () => telegramRpc<void>('test_telegram'),
  }
}

export type Telegram = ReturnType<typeof useTelegram>

type FocusTarget = 'connect' | 'link' | 'keep' | 'disconnect' | 'test' | 'confirm'

export function TelegramChannel({ telegram, device }: { telegram: Telegram; device: DeviceState }) {
  const [busy, setBusy] = useState<'link' | 'test' | 'disconnect' | 'check'>()
  const [confirming, setConfirming] = useState(false)
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean }>()
  const focusNext = useRef<FocusTarget>(undefined)
  const targets = {
    connect: useRef<HTMLButtonElement>(null),
    link: useRef<HTMLAnchorElement>(null),
    keep: useRef<HTMLButtonElement>(null),
    disconnect: useRef<HTMLButtonElement>(null),
    test: useRef<HTMLButtonElement>(null),
    confirm: useRef<HTMLButtonElement>(null),
  }
  const { check, pending, waiting } = telegram
  const unlinked = check.state === 'ready' && !check.settings.connected

  useEffect(() => {
    if (!unlinked) return
    setConfirming(false)
    setFeedback(undefined)
  }, [unlinked])

  useEffect(() => {
    const node = focusNext.current && targets[focusNext.current].current
    if (!node || node.matches(':disabled')) return
    focusNext.current = undefined
    node.focus()
  })

  async function run(kind: NonNullable<typeof busy>, action: () => Promise<void>, fallback: string, back?: FocusTarget) {
    setBusy(kind)
    setFeedback(undefined)
    try {
      await action()
    } catch (error) {
      focusNext.current = back
      setFeedback({ text: actionError(error, fallback), error: true })
    } finally {
      setBusy(undefined)
    }
  }

  function connect() {
    void run('link', async () => {
      focusNext.current = 'link'
      await telegram.createLink()
    }, linkErrorText, 'connect')
  }

  function cancel() {
    focusNext.current = 'connect'
    telegram.cancelLink()
  }

  function disconnect() {
    void run('disconnect', async () => {
      focusNext.current = 'connect'
      await telegram.disconnect()
      setConfirming(false)
    }, 'Не вдалося відключити Telegram. Спробуй ще раз.', 'confirm')
  }

  function test() {
    void run('test', async () => {
      focusNext.current = 'test'
      await telegram.test()
      setFeedback({ text: 'Тест у черзі. Прийде в Telegram протягом хвилини.' })
    }, 'Не вдалося надіслати тест. Спробуй ще раз.', 'test')
  }

  const message = feedback && <p role={feedback.error ? 'alert' : 'status'} className={feedback.error ? 'error' : 'done'}>{feedback.text}</p>

  if (check.state === 'error') {
    return <section className="channel">
      <h3>Telegram</h3>
      <p className="error" role="alert">Не вдалося перевірити Telegram.</p>
      <div className="row"><button type="button" className="primary wide" disabled={busy !== undefined}
        onClick={() => void run('check', telegram.refresh, 'Не вдалося перевірити Telegram.')}>Спробувати ще раз</button></div>
    </section>
  }
  if (check.state !== 'ready') return null

  const { connected } = check.settings
  const privacy = <p className="muted">Telegram може читати повідомлення бота. Імен і тексту коментарів там немає, але є нагадування про школу й дати.</p>

  if (waiting && pending) {
    return <section className="channel">
      {connected && <h3>Інший Telegram</h3>}
      <ol className="steps">
        <li><span className="num" aria-hidden="true">1</span><div>
          <a ref={targets.link} className="button primary wide" href={pending.url} target="_blank" rel="noopener"><span>Відкрити Telegram <span aria-hidden="true">↗</span></span></a>
        </div></li>
        <li><span className="num" aria-hidden="true">2</span><div>У Telegram натисни <b>Start</b>. Потім повернись у X-space, він сам помітить підключення.</div></li>
      </ol>
      <p className="waiting" role="status"><span className="spinner" aria-hidden="true" />Чекаємо на підключення. Посилання діє до {linkDeadline(pending.expiresAt)}.</p>
      <p className="muted">Бот відповів, що не вийшло? Скасуй і спробуй ще раз.</p>
      <div className="row"><button type="button" className="quiet" onClick={cancel}>Скасувати</button></div>
      {connected && <p>Старий Telegram лишається підключеним, доки не натиснеш Start.</p>}
    </section>
  }

  const expired = pending?.expired && <p role="status">Посилання вже не діє: минуло 10 хвилин.</p>

  if (!connected) {
    return <section className="channel">
      {expired || <p>Нагадування, зміни графіка й нові коментарі приходитимуть у чат із ботом X-space.</p>}
      <div className="row"><button ref={targets.connect} type="button" className="primary wide" disabled={busy !== undefined} onClick={connect}>
        {busy === 'link' ? 'Створюємо посилання…' : expired ? 'Створити нове посилання' : 'Підключити Telegram'}
      </button></div>
      {message}
      {privacy}
    </section>
  }

  if (confirming) {
    return <section className="channel">
      <h3>Відключити Telegram?</h3>
      {device === 'on'
        ? <p>Сповіщення знову приходитимуть на цей пристрій.</p>
        : <p className="risk">{device === 'off' ? 'Тут сповіщення вимкнені.' : 'Тут сповіщення не працюють.'} Якщо вони не ввімкнені на іншому твоєму пристрої, після відключення <b>не прийде нічого</b>, навіть нагадування про школу.</p>}
      <div className="row">
        <button ref={targets.confirm} type="button" className="danger" disabled={busy !== undefined} onClick={disconnect}>Відключити</button>
        <button ref={targets.keep} type="button" className="quiet" disabled={busy !== undefined} onClick={() => {
          focusNext.current = 'disconnect'
          setFeedback(undefined)
          setConfirming(false)
        }}>Залишити</button>
      </div>
      {message}
    </section>
  }

  return <section className="channel">
    <h3>Telegram</h3>
    <div className="row">
      <button ref={targets.test} type="button" className="quiet" disabled={busy !== undefined} onClick={test}>Надіслати тест</button>
      <button ref={targets.disconnect} type="button" className="quiet" disabled={busy !== undefined} onClick={() => {
        focusNext.current = 'keep'
        setFeedback(undefined)
        setConfirming(true)
      }}>Відключити</button>
    </div>
    {message}
    {expired}
    <button ref={targets.connect} type="button" className="textbtn" disabled={busy !== undefined} onClick={connect}>
      {busy === 'link' ? 'Створюємо посилання…' : expired ? 'Створити нове посилання' : 'Підключити інший Telegram'}
    </button>
    <p className="muted">Вихід із X-space Telegram не відключає.</p>
  </section>
}
