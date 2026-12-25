import { useEffect, useRef, useState } from 'react'
import { Icon } from './icons.tsx'

export type Notice = {
  seq: number
  title: string
  detail?: string
  editId?: number
  error?: string
}

export function Toast({ notice, busy, onUndo, onClose }: {
  notice: Notice
  busy: boolean
  onUndo: (edit: number) => void
  onClose: () => void
}) {
  const [collapsed, setCollapsed] = useState<number>()
  const action = useRef<HTMLButtonElement>(null)
  const close = useRef<HTMLButtonElement>(null)
  const mini = collapsed === notice.seq && !notice.error

  useEffect(() => {
    if (!document.querySelector('dialog[open]')) (action.current ?? close.current)?.focus({ preventScroll: true })
    const timer = window.setTimeout(() => setCollapsed(notice.seq), 6_000)
    return () => window.clearTimeout(timer)
  }, [notice.seq])

  return <div className={mini ? 'toast mini' : 'toast'}>
    <div className="toast-text">
      <p><b>{notice.title}</b></p>
      {!mini && notice.detail && <p>{notice.detail}</p>}
      {notice.error && <p role="alert">{notice.error}</p>}
    </div>
    <div className="toast-actions">
      {notice.editId !== undefined && <button ref={action} className="ghost" type="button" disabled={busy}
        onClick={() => onUndo(notice.editId!)}>{busy ? 'Скасовуємо…' : 'Скасувати'}</button>}
      <button ref={close} className="icon" type="button" aria-label="Закрити повідомлення" onClick={onClose}><Icon name="close" /></button>
    </div>
  </div>
}
