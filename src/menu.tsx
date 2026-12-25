import { useLayoutEffect, useRef, useState } from 'react'
import type { ChangeEvent } from 'react'
import { Face, preparePhoto, SantaHat } from './avatar.tsx'
import { Icon } from './icons.tsx'
import { actionError } from './notification-state.ts'

export function Menu({ name, photo, festive, warning, onPhoto, onNotifications, onHistory, onSignOut, onClose }: {
  name: string
  photo?: string
  festive: boolean
  warning?: { text: string; warn?: boolean }
  onPhoto?: (photo: string | null) => Promise<void>
  onNotifications?: () => void
  onHistory?: () => void
  onSignOut: () => void
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useLayoutEffect(() => {
    const node = dialog.current
    node?.showModal()
    return () => node?.close()
  }, [])

  async function save(next: string | null) {
    setBusy(true)
    setError('')
    try {
      await onPhoto!(next)
    } catch (reason) {
      setError(actionError(reason, 'Не вдалося зберегти фото. Перевір інтернет і спробуй ще раз.'))
    } finally {
      setBusy(false)
    }
  }

  async function choose(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    let next: string
    try {
      next = await preparePhoto(file)
    } catch {
      setError('Не вдалося відкрити це фото. Вибери інше, у форматі JPG або PNG.')
      return
    }
    await save(next)
  }

  return <dialog className="menu" ref={dialog} aria-label="Меню"
    onCancel={event => {
      if (event.target !== event.currentTarget) return
      event.preventDefault()
      onClose()
    }}
    onClick={event => { if (event.target === event.currentTarget) onClose() }}>
    <div className="menu-frame">
      <div className="me">
        <span className="face" aria-hidden="true"><Face name={name} photo={photo} />{festive && <SantaHat />}</span>
        <p>{name}</p>
      </div>
      {onPhoto && <>
        <input ref={picker} type="file" accept="image/*" hidden onChange={event => void choose(event)} />
        <button className="item" type="button" disabled={busy} onClick={() => picker.current?.click()}>
          <Icon name="camera" />
          <span>{busy ? 'Зберігаємо…' : photo ? 'Змінити фото' : 'Додати фото'}<small>Його бачите лише ви двоє</small></span>
        </button>
        {photo && <button className="item" type="button" disabled={busy} onClick={() => void save(null)}>
          <Icon name="trash" /><span>Прибрати фото</span>
        </button>}
        {error && <p className="error" role="alert"><Icon name="alert" />{error}</p>}
      </>}
      {onNotifications && <button className="item" type="button" onClick={onNotifications}>
        <Icon name="bell" />
        <span>Сповіщення{warning && <small className={warning.warn ? 'warn' : undefined}>{warning.text}</small>}</span>
      </button>}
      {onHistory && <button className="item" type="button" onClick={onHistory}><Icon name="history" /><span>Історія змін</span></button>}
      <button className="item" type="button" onClick={onSignOut}><Icon name="out" /><span>Вийти</span></button>
    </div>
  </dialog>
}
