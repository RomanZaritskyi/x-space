import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { MonthHead, Picker } from './calendar-views.tsx'
import {
  dayStates, maxRange, monthGrid, plural, previewChange, previewSummary, rangeLength, rangeText, shiftMonth, shortDay,
} from './calendar-model.ts'
import type { DayRange, Names } from './calendar-model.ts'
import { Icon } from './icons.tsx'
import { actionError } from './notification-state.ts'
import { addDays, dateLabel } from './schedule.ts'
import type { DayOverride, EditPart, Family, Override, Parent } from './schedule.ts'
import type { Frame } from './sheet.tsx'

const parts: { value: EditPart; label: string }[] = [
  { value: 'all', label: 'Весь день' },
  { value: 'morning', label: 'Зранку' },
  { value: 'evening', label: 'Увечері' },
]
const parents: Parent[] = [1, 2]

function rangeDays(from: string, to: string) {
  const days = [from]
  while (days[days.length - 1] < to) days.push(addDays(days[days.length - 1], 1))
  return days
}

export function MultiEditor({ Frame, start, today, family, overrides, dayOverrides, names, banner, range, onPick, onClose, onSave }: {
  range: DayRange
  onPick: (day: string) => void
  Frame: Frame
  start: string
  today: string
  family: Family
  overrides: Override[]
  dayOverrides: DayOverride[]
  names: Names
  banner?: ReactNode
  onClose: () => void
  onSave: (from: string, to: string, part: EditPart, parent: Parent | null) => Promise<void>
}) {
  const [month, setMonth] = useState(start)
  const { from, to } = range
  const latest = to ?? from
  const [parent, setParent] = useState<Parent | null>()
  const [part, setPart] = useState<EditPart>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const tooLong = Boolean(from && to && rangeLength(from, to) > maxRange)
  const chosenPart = parent === null ? 'all' : part
  const result = from && !tooLong && parent !== undefined && chosenPart
    ? previewChange(dayStates(family, overrides, dayOverrides, rangeDays(from, to ?? from)), chosenPart, parent)
    : undefined
  const changes = result?.changes ?? []

  useEffect(() => {
    setError('')
    if (latest && !monthGrid(month).includes(latest)) setMonth(latest)
  }, [from, to])

  async function save() {
    setBusy(true)
    setError('')
    try {
      await onSave(from!, to ?? from!, chosenPart!, parent!)
    } catch (reason) {
      setError(actionError(reason, 'Не вдалося зберегти. Графік не змінився. Перевір інтернет і спробуй ще раз.'))
      setBusy(false)
    }
  }

  const footer = <>
    {error && <p className="error" role="alert"><Icon name="alert" />{error}</p>}
    <p className={changes.length ? 'sum' : 'sum wait'} role="status">
      {tooLong ? 'Не більше 366 днів за раз'
        : !result ? 'Вибери дні, з ким дитина й частину дня'
        : previewSummary(changes, result.unchanged, names, chosenPart!, parent!)}
    </p>
    <button className="primary wide" type="button" disabled={!changes.length || busy} onClick={() => void save()}>
      {busy ? 'Зберігаємо…' : 'Зберегти'}
    </button>
  </>

  return <Frame title="Змінити дні" banner={banner} footer={footer} onClose={onClose} focus>
    <MonthHead month={month} today={today} onShift={step => setMonth(shiftMonth(month, step))} />
    <Picker id="range" month={month} from={from} to={to} today={today} names={names} onPick={onPick}
      states={dayStates(family, overrides, dayOverrides, monthGrid(month))} />
    <p className="caption" role="status">
      {!from ? 'Торкнись першого дня.'
        : !to ? 'Обрано ' + shortDay(from) + '. Торкнись останнього дня або лиши один.'
        : 'Обрано: ' + rangeText(from, to)}
    </p>
    <div className="group" role="group" aria-labelledby="who-title">
      <h3 id="who-title">З ким дитина</h3>
      <div className="choices">
        {parents.map(value => <button key={value} className={'choice parent-' + value} type="button"
          aria-pressed={parent === value} disabled={busy} onClick={() => setParent(value)}>
          {parent === value && <Icon name="check" />}<span className="dot" aria-hidden="true" />{names[value]}
        </button>)}
        <button className="choice plain" type="button" aria-pressed={parent === null} disabled={busy} onClick={() => setParent(null)}>
          {parent === null && <Icon name="check" />}Звичний графік
        </button>
      </div>
    </div>
    {parent !== null && <div className="group" role="group" aria-labelledby="part-title">
      <h3 id="part-title">Частина дня</h3>
      <div className="choices three">
        {parts.map(option => <button key={option.value} className="choice plain" type="button"
          aria-pressed={part === option.value} disabled={busy} onClick={() => setPart(option.value)}>{option.label}</button>)}
      </div>
    </div>}
    {result && <div className="total">
      <h3>Що вийде</h3>
      {changes.length ? <ul>
        {changes.map(change => <li key={change.day}>
          <b>{dateLabel(change.day, { weekday: 'short' })} {shortDay(change.day)}</b>
          {[
            { label: 'зранку', before: change.before_morning, after: change.after_morning },
            { label: 'увечері', before: change.before_evening, after: change.after_evening },
          ].map(line => <div key={line.label}>{line.label}: {line.before !== line.after
            ? <>{names[line.before]} → <b>{names[line.after]}</b></>
            : <>{names[line.after]}, без змін</>}</div>)}
        </li>)}
      </ul> : <p>Графік уже такий.</p>}
      {changes.length > 0 && result.unchanged > 0 &&
        <p>Без змін: {result.unchanged} {plural(result.unchanged, 'день', 'дні', 'днів')}</p>}
    </div>}
  </Frame>
}
