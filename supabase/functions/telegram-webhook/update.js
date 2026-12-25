const replies = {
  linked: 'Telegram підключено до X-space. Сповіщення приходитимуть сюди.',
  already_linked: 'Telegram уже підключено до X-space.',
  chat_taken: 'Цей Telegram уже підключено до іншого акаунта X-space. Спершу відключи його там.',
  invalid: 'Щоб підключити сповіщення, відкрий X-space → «Сповіщення» → «Підключити Telegram». Посилання діє 10 хвилин.',
}

export function sameSecret(received, expected) {
  const encoder = new TextEncoder()
  const a = encoder.encode(received)
  const b = encoder.encode(expected)
  let difference = a.length ^ b.length
  for (let index = 0; index < b.length; ++index) difference |= (a[index] ?? 0) ^ b[index]
  return difference === 0
}

export function parseUpdate(update) {
  const message = update?.message
  if (message?.chat?.type === 'private' && Number.isSafeInteger(message.chat.id)) {
    const payload = typeof message.text === 'string' ? /^\/start\s+(\S+)\s*$/.exec(message.text)?.[1] : undefined
    return {
      action: 'start',
      code: payload && /^[A-Za-z0-9_-]{1,64}$/.test(payload) ? payload : null,
      chatId: message.chat.id,
      label: message.from?.username || message.from?.first_name || '',
    }
  }
  const member = update?.my_chat_member
  if (member?.chat?.type === 'private' && Number.isSafeInteger(member.chat.id) &&
      member.new_chat_member?.status === 'kicked' && Number.isSafeInteger(member.date)) {
    const at = new Date(member.date * 1000)
    if (Number.isNaN(at.getTime())) return null
    return { action: 'drop', chatId: member.chat.id, at: at.toISOString() }
  }
  return null
}

export function reply(result, chatId) {
  if (!Object.hasOwn(replies, result)) return null
  return { method: 'sendMessage', chat_id: chatId, text: replies[result] }
}
