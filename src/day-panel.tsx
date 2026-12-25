import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { Photos } from './api.ts'
import { DayComments } from './calendar-comments.tsx'
import type { CommentDraft } from './calendar-comments.tsx'
import type { Half } from './calendar-views.tsx'
import { changedHalves, changedText } from './calendar-model.ts'
import type { DayState, Names } from './calendar-model.ts'
import { Icon } from './icons.tsx'
import { actionError } from './notification-state.ts'
import { addDays, dateLabel, weekday } from './schedule.ts'
import type { EditPart, Member, Parent } from './schedule.ts'
import type { Frame } from './sheet.tsx'

const halves: { key: Half; label: string; school: string }[] = [
  { key: 'morning', label: 'Зранку', school: 'відвозить' },
  { key: 'evening', label: 'Увечері', school: 'забирає' },
]
const parents: Parent[] = [1, 2]

function title(day: string, today: string) {
  const relative = day === today ? 'Сьогодні' : day === addDays(today, 1) ? 'Завтра' : undefined
  const weekdayName = dateLabel(day, { weekday: 'long' })
  const date = dateLabel(day, day.slice(0, 4) === today.slice(0, 4)
    ? { day: 'numeric', month: 'long' }
    : { day: 'numeric', month: 'long', year: 'numeric' })
  return <>
    {relative ?? weekdayName.charAt(0).toUpperCase() + weekdayName.slice(1)}
    <small>{relative ? weekdayName + ', ' : ''}{date}</small>
  </>
}

function Schedule({ state, names, openHalf, onStart, onSave, onEditing }: {
  onEditing: (active: boolean) => void
  openHalf?: Half
  state: DayState
  names: Names
  onStart: () => void
  onSave: (part: EditPart, parent: Parent | null) => Promise<void>
}) {
  const [editing, setEditing] = useState<Half | 'restore' | undefined>(openHalf)
  const [pick, setPick] = useState<Parent>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const focusNext = useRef<string>(undefined)
  const school = weekday(state.day) !== 0 && weekday(state.day) !== 6

  const active = Boolean(editing)

  useEffect(() => {
    if (!active) return
    onEditing(true)
    return () => onEditing(false)
  }, [active])

  useEffect(() => {
    const node = focusNext.current && document.getElementById(focusNext.current)
    if (!node) return
    focusNext.current = undefined
    node.focus()
  })

  function open(target: Half | 'restore' | undefined, focus: string) {
    if (target) onStart()
    setEditing(target)
    setPick(undefined)
    setError('')
    focusNext.current = focus
  }

  async function save(part: EditPart, parent: Parent | null) {
    setBusy(true)
    setError('')
    try {
      await onSave(part, parent)
      setEditing(undefined)
      setPick(undefined)
    } catch (reason) {
      setError(actionError(reason, 'Не вдалося зберегти. Перевір інтернет і спробуй ще раз.'))
    } finally {
      setBusy(false)
    }
  }

  function lines(next: { morning: Parent; evening: Parent }, order = halves) {
    return order.map(half => next[half.key] !== state[half.key]
      ? <p key={half.key}>{half.label}: {names[state[half.key]]} → <b>{names[next[half.key]]}</b></p>
      : <p key={half.key} className="same">{half.label} без змін: {names[next[half.key]]}</p>)
  }

  const failure = error && <p className="error" role="alert"><Icon name="alert" />{error}</p>

  return <>
    {halves.map((half, index) => {
      const current = state[half.key]
      if (editing !== half.key) {
        return <button key={half.key} id={'half-' + half.key} className="line" type="button" disabled={busy}
          aria-label={half.label + (school ? ', ' + half.school : '') + ': ' + names[current] + '. Змінити'}
          onClick={() => open(half.key, 'pick-' + current)}>
          <span className="line-label">{half.label}{school && <><br />{half.school}</>}</span>
          <span className={'pill parent-' + current}><span className="dot" aria-hidden="true" />{names[current]}</span>
          <Icon name="right" />
        </button>
      }
      const selected = pick ?? current
      const changed = selected !== current
      return <div key={half.key} className="editor" role="group" aria-labelledby="editor-title">
        <h3 id="editor-title">{half.label}: з ким дитина?</h3>
        <div className="choices">
          {parents.map(parent => <button key={parent} id={'pick-' + parent} className={'choice parent-' + parent} type="button"
            aria-pressed={selected === parent} disabled={busy} onClick={() => setPick(parent)}>
            {selected === parent && <Icon name="check" />}<span className="dot" aria-hidden="true" />{names[parent]}
          </button>)}
        </div>
        <div className="preview" role="status">
          {changed ? lines(changedHalves(state, half.key, selected), [halves[index], halves[1 - index]])
            : <p>Зараз {names[current]}. Вибери, щоб побачити, що зміниться.</p>}
        </div>
        {failure}
        <div className="actions">
          <button className="ghost" type="button" disabled={busy} onClick={() => open(undefined, 'half-' + half.key)}>Не змінювати</button>
          <button className="primary" type="button" disabled={!changed || busy} onClick={() => void save(half.key, selected)}>
            {busy ? 'Зберігаємо…' : 'Зберегти'}
          </button>
        </div>
      </div>
    })}
    {editing === 'restore' && state.changed ? <div className="editor" role="group" aria-labelledby="editor-title">
      <h3 id="editor-title">Повернути звичний графік?</h3>
      <div className="preview" role="status">{lines(changedHalves(state, 'all', null))}</div>
      {failure}
      <div className="actions">
        <button id="keep-changes" className="ghost" type="button" disabled={busy} onClick={() => open(undefined, 'restore')}>Не змінювати</button>
        <button className="primary" type="button" disabled={busy} onClick={() => void save('all', null)}>
          {busy ? 'Зберігаємо…' : 'Повернути'}
        </button>
      </div>
    </div> : state.changed && <>
      <p className="changed">{changedText(state, names)}</p>
      <button id="restore" className="ghost" type="button" disabled={busy} onClick={() => open('restore', 'keep-changes')}>Повернути звичний графік</button>
    </>}
  </>
}

export function DaySheet({ Frame, day, today, family, members, photos, parent, state, names, draft, onDraft, reveal, banner, openHalf, note, focus, onClose, onStart, onSave, onEditing, onCommentsChanged }: {
  onEditing: (active: boolean) => void
  Frame: Frame
  openHalf?: Half
  note?: ReactNode
  focus?: boolean
  day: string
  today: string
  family: string
  members: Member[]
  photos: Photos
  parent: Parent
  state: DayState
  names: Names
  draft: CommentDraft
  onDraft: (day: string, update: (draft: CommentDraft) => CommentDraft) => void
  reveal: boolean
  banner?: ReactNode
  onClose?: () => void
  onStart: () => void
  onSave: (part: EditPart, parent: Parent | null) => Promise<void>
  onCommentsChanged: () => void
}) {
  return <Frame title={title(day, today)} banner={banner} onClose={onClose} focus={focus}>
    <Schedule state={state} names={names} openHalf={openHalf} onStart={onStart} onSave={onSave} onEditing={onEditing} />
    {note && <p className="cardfoot">{note}</p>}
    <DayComments family={family} day={day} members={members} photos={photos} parent={parent} draft={draft} onDraft={onDraft}
      reveal={reveal} onChanged={onCommentsChanged} />
  </Frame>
}
