import type { Calendar } from './api.ts'
import { changeLines, rangeText, savedAt, shortDay } from './calendar-model.ts'
import type { Names } from './calendar-model.ts'
import { dateLabel, momentLabel } from './schedule.ts'

export function CalendarHistory({ calendar, names }: { calendar: Calendar; names: Names }) {
  if (calendar.history.length === 0 && calendar.previousAgreements.length === 0) {
    return <p className="empty">Поки що змін немає.</p>
  }
  return <>
    <ul className="history">
      {calendar.history.map(edit => <li key={edit.id}>
        <b>{names[edit.author]} · {rangeText(edit.changes[0].day, edit.changes[edit.changes.length - 1].day)}</b>
        <time dateTime={edit.created_at}>Збережено {savedAt(edit.created_at)}</time>
        {edit.changes.map(change => changeLines(change, names).map(line =>
          <div key={change.day + line}>{dateLabel(change.day, { weekday: 'short' })} {shortDay(change.day)}, {line}</div>
        ))}
      </li>)}
    </ul>
    {calendar.previousAgreements.length > 0 && <section className="agreements">
      <h3>Раніше погоджені зміни</h3>
      <ul className="history">
        {calendar.previousAgreements.map(change => <li key={change.id}>
          <b>{names[change.author]} · {shortDay(change.slot_a)}</b>
          {change.new_at && <div>Перенесення на {momentLabel(change.new_at)}</div>}
          {change.slot_b && <div>Обмін вихідними з {shortDay(change.slot_b)}</div>}
        </li>)}
      </ul>
    </section>}
  </>
}
