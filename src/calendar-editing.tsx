import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { editCalendarDays, messageOf } from './api.ts'
import type { Calendar } from './api.ts'
import { addDays, dateLabel, localNow, momentLabel, parentsForEdit, rangeLabel, shortDate, weekday } from './schedule.ts'
import type { EditPart, Parent } from './schedule.ts'

const parts: { value: EditPart; label: string }[] = [
  { value: 'all', label: 'Весь день' },
  { value: 'morning', label: 'Зранку' },
  { value: 'evening', label: 'Увечері' },
]

export function CalendarEditor({ day, calendar, onClose, onSaved }: {
  day: string
  calendar: Calendar
  onClose: () => void
  onSaved: (from: string, changed: number) => Promise<void>
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [from, setFrom] = useState(day)
  const [to, setTo] = useState(day)
  const [part, setPart] = useState<EditPart>('all')
  const [parent, setParent] = useState<Parent | null>(calendar.parent)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    dialog.current?.showModal()
  }, [])

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const changed = await editCalendarDays(calendar.family.id, from, to, part, parent)
      await onSaved(from, changed)
    } catch (reason) {
      setError(messageOf(reason))
      setBusy(false)
    }
  }

  const selection = parent === null ? null : parentsForEdit(part, parent)
  const label = (role: Parent) => calendar.members.find(member => member.parent === role)?.label
  const isSchoolDay = from === to && weekday(from) > 0 && weekday(from) < 6

  return <dialog className="edit-dialog" ref={dialog} aria-labelledby="edit-heading"
    onCancel={event => { event.preventDefault(); if (!busy) onClose() }}>
    <div className="section-head">
      <h2 id="edit-heading">Редагувати графік</h2>
      <button className="quiet icon" type="button" disabled={busy} aria-label="Закрити" onClick={onClose}>×</button>
    </div>
    <form onSubmit={save}>
      <div className="edit-dates">
        <label>З якого дня<input type="date" value={from} required onChange={event => {
          const nextFrom = event.target.value
          if (from === to || to < nextFrom) setTo(nextFrom)
          setFrom(nextFrom)
        }} /></label>
        <label>По який день<input type="date" value={to} min={from} max={from ? addDays(from, 365) : undefined}
          required onChange={event => setTo(event.target.value)} /></label>
      </div>
      <fieldset className="edit-choices" disabled={parent === null}>
        <legend>Частина дня</legend>
        {parts.map(option => <label key={option.value}>
          <input type="radio" name="edit-part" checked={part === option.value} onChange={() => setPart(option.value)} />
          {option.label}
        </label>)}
      </fieldset>
      <fieldset className="edit-choices edit-parents">
        <legend>З ким дитина</legend>
        {calendar.members.map(member => <label className={'parent-' + member.parent} key={member.parent}>
          <input type="radio" name="edit-parent" checked={parent === member.parent} onChange={() => setParent(member.parent)} />
          {member.label}
        </label>)}
        <label><input type="radio" name="edit-parent" checked={parent === null} onChange={() => setParent(null)} />Звичний графік</label>
      </fieldset>
      {selection
        ? <div className="edit-school" role="status">
          <p>Зранку · <strong>{label(selection.morning)}</strong>{isSchoolDay && ' відвозить до школи'}</p>
          <p>Увечері · <strong>{label(selection.evening)}</strong>{isSchoolDay && ' забирає зі школи'}</p>
        </div>
        : <p className="edit-school" role="status">Зранку й увечері діятиме звичний графік.</p>}
      {error && <p role="alert" className="error">{error}</p>}
      <button className="primary" disabled={busy}>{busy ? 'Зберігаємо…' : 'Зберегти'}</button>
    </form>
  </dialog>
}

export function CalendarHistory({ calendar }: { calendar: Calendar }) {
  const label = (parent: Parent) => calendar.members.find(member => member.parent === parent)?.label
  const hasHistory = calendar.history.length > 0 || calendar.previousAgreements.length > 0
  return <section className="card calendar-history" aria-labelledby="history-heading">
    <h2 id="history-heading">Історія змін</h2>
    {hasHistory ? <div className="history-scroll" role="region" aria-label="Записи історії" tabIndex={0}>
      {calendar.history.map(edit => <details className="history" key={edit.id}>
        <summary>
          <strong>{label(edit.author)} · {rangeLabel(edit.changes[0].day, edit.changes.at(-1)!.day)}</strong>
          <time className="history-date" dateTime={edit.created_at}>
            Збережено {shortDate(localNow(new Date(edit.created_at)).slice(0, 10))}
          </time>
        </summary>
        <ul className="history-days">
          {edit.changes.map(change => <li key={change.day}>
            <strong>{dateLabel(change.day, { weekday: 'short', day: 'numeric', month: 'short' })}</strong>
            {change.before_morning !== change.after_morning &&
              <span>Зранку · {label(change.before_morning)} → {label(change.after_morning)}</span>}
            {change.before_evening !== change.after_evening &&
              <span>Увечері · {label(change.before_evening)} → {label(change.after_evening)}</span>}
          </li>)}
        </ul>
      </details>)}
      {calendar.previousAgreements.length > 0 && <details className="history">
        <summary>Раніше погоджені зміни</summary>
        <ul className="history-days">
          {calendar.previousAgreements.map(change => <li key={change.id}>
            <strong>{label(change.author)} · {shortDate(change.slot_a)}</strong>
            {change.new_at && <span>Перенесення на {momentLabel(change.new_at)}</span>}
            {change.slot_b && <span>Обмін вихідними з {shortDate(change.slot_b)}</span>}
          </li>)}
        </ul>
      </details>}
    </div> : <p>Поки що змін немає.</p>}
  </section>
}
