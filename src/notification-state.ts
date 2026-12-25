export type TelegramSettings = {
  available: boolean
  connected: boolean
  chat_label: string | null
  linked_at: string | null
}

export type TelegramCheck =
  | { state: 'loading' }
  | { state: 'hidden' }
  | { state: 'error' }
  | { state: 'ready'; settings: TelegramSettings }

export type DeviceState = 'unknown' | 'on' | 'off' | 'unsupported'

export function telegramCheckFrom(settings: TelegramSettings): TelegramCheck {
  return settings.available ? { state: 'ready', settings } : { state: 'hidden' }
}

export function telegramCheckAfterError(current: TelegramCheck, error: unknown): TelegramCheck {
  if (errorCode(error) === 'PGRST202') return { state: 'hidden' }
  return current.state === 'loading' || current.state === 'error' ? { state: 'error' } : current
}

function errorCode(error: unknown) {
  return error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
}

export function actionError(error: unknown, fallback: string) {
  return errorCode(error) === 'P0001' && error && typeof error === 'object' && 'message' in error
    ? String(error.message)
    : fallback
}

export function isTelegramUrl(url: unknown): url is string {
  return typeof url === 'string' && url.startsWith('https://t.me/')
}

export function linkCompleted(previousLinkedAt: string | null, check: TelegramCheck) {
  return check.state === 'ready' && check.settings.connected && check.settings.linked_at !== previousLinkedAt
}

export function linkDeadline(expiresAt: string) {
  return new Intl.DateTimeFormat('uk-UA', {
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Europe/Kyiv',
  }).format(new Date(expiresAt))
}

export function summaryLine(check: TelegramCheck, device: DeviceState, waiting: boolean): { text: string; warn?: boolean } | undefined {
  if (check.state === 'hidden') return
  if (check.state === 'loading') return { text: 'Перевіряємо…' }
  if (check.state === 'error') return { text: 'Не вдалося перевірити Telegram', warn: true }
  if (check.settings.connected) return { text: 'Приходять у Telegram' }
  if (waiting) return { text: 'Чекаємо на Start у Telegram' }
  if (device === 'unknown') return
  return device === 'on'
    ? { text: 'Приходять на цей пристрій' }
    : { text: 'На цей пристрій не приходять', warn: true }
}

export function whereStatus(settings: TelegramSettings, device: DeviceState, waiting: boolean):
  { ok: boolean; title: string; detail?: string; chat?: string } | undefined {
  if (settings.connected) return { ok: true, title: 'Приходять у Telegram', chat: settings.chat_label || undefined }
  if (device === 'unknown') return
  if (device === 'on') {
    return {
      ok: true, title: 'Приходять на цей пристрій',
      detail: waiting ? 'Telegram ще не підключений. Лишилося два кроки.' : 'Telegram ще не підключений.',
    }
  }
  const detail = waiting ? 'Лишилося два кроки.'
    : device === 'off' ? 'Telegram не підключений, тут вимкнено.'
    : 'Telegram не підключений, а в цьому браузері сповіщення не працюють.'
  return { ok: false, title: 'На цей пристрій не приходять', detail }
}
