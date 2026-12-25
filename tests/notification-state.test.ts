import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { actionError, isTelegramUrl, linkCompleted, linkDeadline, summaryLine, telegramCheckAfterError, telegramCheckFrom, whereStatus } from '../src/notification-state.ts'
import type { TelegramSettings } from '../src/notification-state.ts'

const unlinked: TelegramSettings = { available: true, connected: false, chat_label: null, linked_at: null }
const linked: TelegramSettings = { available: true, connected: true, chat_label: 'olena', linked_at: '2026-12-25T10:00:00+00:00' }

test('відсутня функція ховає Telegram, а збій мережі показує помилку', () => {
  assert.equal(telegramCheckAfterError({ state: 'loading' }, { code: 'PGRST202' }).state, 'hidden')
  assert.equal(telegramCheckAfterError({ state: 'loading' }, { message: 'Failed to fetch' }).state, 'error')
  assert.equal(telegramCheckAfterError({ state: 'error' }, new Error()).state, 'error')
  assert.equal(telegramCheckAfterError(telegramCheckFrom(linked), new Error()).state, 'ready')
  assert.equal(telegramCheckAfterError({ state: 'hidden' }, new Error()).state, 'hidden')
  assert.equal(telegramCheckFrom({ ...unlinked, available: false }).state, 'hidden')
})

test('згорнута картка показує, куди приходять сповіщення', () => {
  const ready = telegramCheckFrom(unlinked)
  assert.equal(summaryLine(telegramCheckFrom(linked), 'off', true)?.text, 'Приходять у Telegram')
  assert.deepEqual(summaryLine(ready, 'on', false), { text: 'Приходять на цей пристрій' })
  assert.deepEqual(summaryLine(ready, 'off', false), { text: 'На цей пристрій не приходять', warn: true })
  assert.equal(summaryLine(ready, 'unsupported', false)?.warn, true)
  assert.equal(summaryLine(ready, 'off', true)?.text, 'Чекаємо на Start у Telegram')
  assert.equal(summaryLine(ready, 'unknown', false), undefined)
  assert.equal(summaryLine({ state: 'loading' }, 'on', false)?.text, 'Перевіряємо…')
  assert.equal(summaryLine({ state: 'error' }, 'on', false)?.warn, true)
  assert.equal(summaryLine({ state: 'hidden' }, 'on', false), undefined)
})

test('блок статусу враховує пристрій і очікування', () => {
  assert.deepEqual(whereStatus(linked, 'off', false), { ok: true, title: 'Приходять у Telegram', chat: 'olena' })
  assert.equal(whereStatus({ ...linked, chat_label: '' }, 'off', false)?.chat, undefined)
  assert.equal(whereStatus(unlinked, 'on', true)?.detail, 'Telegram ще не підключений. Лишилося два кроки.')
  assert.equal(whereStatus(unlinked, 'off', false)?.detail, 'Telegram не підключений, тут вимкнено.')
  assert.equal(whereStatus(unlinked, 'unsupported', false)?.ok, false)
  assert.equal(whereStatus(unlinked, 'unknown', false), undefined)
})

test('заміна чату завершується лише з новим linked_at', () => {
  assert.equal(linkCompleted(null, telegramCheckFrom(linked)), true)
  assert.equal(linkCompleted(linked.linked_at, telegramCheckFrom(linked)), false)
  assert.equal(linkCompleted('2026-12-01T00:00:00+00:00', telegramCheckFrom(linked)), true)
  assert.equal(linkCompleted(null, telegramCheckFrom(unlinked)), false)
})

test('посилання, час дії та тексти помилок', () => {
  assert.equal(isTelegramUrl('https://t.me/xspace_bot?start=abc'), true)
  assert.equal(isTelegramUrl('https://t.me.evil.test/bot'), false)
  assert.equal(isTelegramUrl('javascript:alert(1)'), false)
  assert.equal(linkDeadline('2026-12-25T12:32:00Z'), '14:32')
  assert.equal(actionError({ code: 'P0001', message: 'Спершу підключи Telegram.' }, 'запасний'), 'Спершу підключи Telegram.')
  assert.equal(actionError({ message: 'Failed to fetch' }, 'запасний'), 'запасний')
})
