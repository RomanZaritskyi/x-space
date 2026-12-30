import { useState } from 'react'
import type { KeyboardEvent } from 'react'
import type { CommentCount } from './api.ts'
import { changedText, commentText, halvesText, isWeekend, monthGrid, monthTitle, plural, rangeText, speechText, weekendText } from './calendar-model.ts'
import type { DayState, Names } from './calendar-model.ts'
import { Icon } from './icons.tsx'
import { addDays, dateLabel, weekStart } from './schedule.ts'
import type { Parent } from './schedule.ts'

export type View = 'list' | 'week' | 'month'
export type Half = 'morning' | 'evening'

type ViewProps = {
  days: string[]
  states: Map<string, DayState>
  names: Names
  today: string
  counts?: Map<string, CommentCount>
  selected: (day: string) => boolean
  picking?: boolean
  onDay: (day: string, trigger: string, half?: Half) => void
}

const views: { value: View; label: string }[] = [
  { value: 'list', label: 'Розклад' },
  { value: 'week', label: 'Тиждень' },
  { value: 'month', label: 'Місяць' },
]
const weekdays = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Нд']
const halfKeys: Half[] = ['morning', 'evening']

const weekdayIndex = (day: string) => Math.round((Date.parse(day) - Date.parse(weekStart(day))) / 86_400_000)
const dayNumber = (day: string) => Number(day.slice(8))
const initial = (name: string) => [...name][0]
const longDate = (day: string) => dateLabel(day, { day: 'numeric', month: 'long' })
const halfTarget = (state: DayState, half: Half) =>
  isWeekend(state.day) && state.morning === state.evening ? undefined : half

const Mark = () => <span className="dot" aria-hidden="true" />
const pickText = '. Вибрати день'

function CommentMark({ count }: { count?: CommentCount }) {
  if (!count?.total && !count?.unread) return null
  return <i className={count.unread ? 'cmark new' : 'cmark'} aria-hidden="true" />
}

function Chip({ parent, names, prefix, separator = ' · ' }: { parent: Parent; names: Names; prefix?: string; separator?: string }) {
  return <span className={'chip parent-' + parent}>
    <Mark />
    <span>{prefix && prefix + separator}<b>{names[parent]}</b></span>
  </span>
}

export function Legend({ names }: { names: Names }) {
  return <div className="legend" role="group" aria-label="Позначення">
    <Chip parent={1} names={names} />
    <Chip parent={2} names={names} />
  </div>
}

export function ViewSwitch({ view, onView }: { view: View; onView: (view: View) => void }) {
  function move(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
    if (!step) return
    event.preventDefault()
    const index = (views.findIndex(item => item.value === view) + step + views.length) % views.length
    onView(views[index].value)
    event.currentTarget.querySelectorAll('button')[index].focus()
  }

  return <div className="seg views" role="group" aria-label="Вигляд" onKeyDown={move}>
    {views.map(item => <button key={item.value} type="button" aria-pressed={view === item.value}
      onClick={() => onView(item.value)}>{item.label}</button>)}
  </div>
}

function TodayCard({ state, other, child, names, today, count, otherCount, onDay }: {
  state: DayState
  other: DayState
  child: string
  names: Names
  today: string
  count?: CommentCount
  otherCount?: CommentCount
  onDay: ViewProps['onDay']
}) {
  const day = state.day
  const title = day === today ? 'Сьогодні' : 'Завтра'
  const weekend = isWeekend(day)
  const single = weekend && state.morning === state.evening
  const stack = names[state.morning].length > 9 || names[state.evening].length > 9

  function half(key: Half, label: string) {
    const parent = state[key]
    return <button id={'card-' + key} className={'half parent-' + parent} type="button" aria-label={label + ': ' + names[parent] + '. Змінити'}
      onClick={() => onDay(day, 'card-' + key, halfTarget(state, key))}>
      <small>{label}</small>
      <span className="big"><Mark />{names[parent]}</span>
    </button>
  }

  return <section className="today-card" data-today data-day={day} aria-label={title + ', ' + longDate(day)}>
    <h2>{title}<span>{dateLabel(day, { weekday: 'short', day: 'numeric', month: 'long' })}</span></h2>
    <p className="child">{child}</p>
    <div className={single || stack ? 'halves stack' : 'halves'}>
      {single ? half('morning', 'Увесь день з дитиною') : <>
        {half('morning', weekend ? 'Зранку' : 'Зранку відвозить')}
        {half('evening', weekend ? 'Увечері' : 'Увечері забирає')}
      </>}
    </div>
    {state.changed && <p className="changed">{changedText(state, names)}</p>}
    <button id="card-comments" className={count && !count.total ? 'cardline add' : 'cardline'} type="button"
      onClick={() => onDay(day, 'card-comments')}>
      <CommentMark count={count} />
      <span>{!count ? 'Коментарі'
        : count.total ? count.total + ' ' + plural(count.total, 'коментар', 'коментарі', 'коментарів') +
          (count.unread ? ', є непідтверджений' : '')
        : 'Додати коментар'}</span>
    </button>
    <p className="cardfoot"><OtherDay state={other} names={names} today={today} count={otherCount} /></p>
  </section>
}

export function OtherDay({ state, names, today, count }: { state: DayState; names: Names; today: string; count?: CommentCount }) {
  return <>
    <CommentMark count={count} />
    {state.day === today ? 'Сьогодні' : 'Завтра'}, {dateLabel(state.day, { weekday: 'short' })} {dayNumber(state.day)} · <b>{halvesText(state, names)}</b>
    {commentText(count) && <span className="sr">, {commentText(count)}</span>}
  </>
}

export function ScheduleList({ days, states, names, today, counts, selected, picking, onDay, focus, other, child, card }: ViewProps & {
  focus: string
  other: string
  child: string
  card: boolean
}) {
  return <div className="list">
    {days.map((day, index) => {
      const state = states.get(day)!
      const comments = counts?.get(day)
      const label = index > 0 && index % 7 === 0
        ? <h2 className="weeklabel">{rangeText(day, addDays(day, 6))}</h2>
        : null
      if (day === focus && card) {
        return <div key={day}>
          {label}
          <TodayCard state={state} other={states.get(other)!} child={child} names={names} today={today}
            count={counts && (comments ?? { total: 0, unread: 0 })} otherCount={counts?.get(other)} onDay={onDay} />
        </div>
      }
      return <div key={day}>
        {label}
        <button id={'row-' + day} className={selected(day) ? 'dayrow sel' : 'dayrow'} type="button" data-day={day}
          aria-pressed={picking ? selected(day) : undefined}
          data-today={day === focus ? true : undefined} aria-current={day === today ? 'date' : undefined}
          aria-label={speechText(state, names, comments) + (picking ? pickText : '')} onClick={() => onDay(day, 'row-' + day)}>
          <span className={day === today ? 'date now' : 'date'}>
            <span className="wd">{weekdays[weekdayIndex(day)]}</span>
            <span className="daynum">{dayNumber(day)}</span>
            <CommentMark count={comments} />
          </span>
          <span className="chips">
            {state.morning !== state.evening ? <span className="pair">
              <Chip parent={state.morning} names={names} prefix="Зранку" />
              <Chip parent={state.evening} names={names} prefix="Увечері" />
            </span> : isWeekend(day)
              ? <Chip parent={state.morning} names={names} prefix="З дитиною" separator=": " />
              : <Chip parent={state.morning} names={names} prefix="Увесь день" />}
            {state.changed && <span className="note">{changedText(state, names)}</span>}
          </span>
        </button>
      </div>
    })}
  </div>
}

export function Week({ days, states, names, today, counts, selected, picking, onDay, phone }: ViewProps & { phone: boolean }) {
  function block(day: string, parent: Parent, half?: Half) {
    const name = names[parent]
    const when = half === 'morning' ? ', зранку: ' : half === 'evening' ? ', увечері: ' : ', увесь день: '
    const id = (half ?? 'whole') + '-' + day
    return <button key={id} id={id} className={'block parent-' + parent} type="button" title={name}
      aria-pressed={picking ? selected(day) : undefined}
      aria-label={longDate(day) + when + name + (picking ? pickText : '')}
      onClick={() => onDay(day, id, half)}>
      {half && <small>{half === 'morning' ? 'ранок' : 'вечір'}</small>}
      <Mark />
      <span className={name.length > 9 ? 'name longest' : name.length > 5 ? 'name long' : 'name'}>
        <span className="full">{name}</span>
        <span className="ini">{initial(name)}</span>
      </span>
    </button>
  }

  return <div className="weekview">
    <p className="caption">{rangeText(days[0], days[6])}</p>
    <div className="wgrid">
      {days.map((day, index) => {
        const state = states.get(day)!
        const comments = counts?.get(day)
        return <div key={day} className={selected(day) ? 'wday sel' : 'wday'}>
          <button id={'head-' + day} className="whead" type="button"
            aria-pressed={picking ? selected(day) : undefined} aria-current={day === today ? 'date' : undefined}
            aria-label={speechText(state, names, comments) + (picking ? pickText : '')}
            onClick={() => onDay(day, 'head-' + day)}>
            <span className="wd">{weekdays[index]}</span>
            <span className={day === today ? 'daynum now' : 'daynum'}>{dayNumber(day)}</span>
            <span className="marks"><CommentMark count={comments} /></span>
          </button>
          <div className="wbody">
            {state.morning === state.evening ? block(day, state.morning)
              : halfKeys.map(half => block(day, state[half], half))}
          </div>
        </div>
      })}
    </div>
    {phone && <>
      <Legend names={names} />
      <section className="weekend">
        <h3>Вихідні {rangeText(days[5], days[6])}</h3>
        <p>{weekendText(states.get(days[5])!, states.get(days[6])!, names)}</p>
      </section>
    </>}
  </div>
}

export function Month({ days, states, names, today, counts, selected, picking, onDay, cursor, phone, onChange }: ViewProps & {
  cursor: string
  phone: boolean
  onChange: () => void
}) {
  return <>
    {phone && <p className="caption monthnote">Угорі зранку, внизу увечері</p>}
    <div className="month">
    {weekdays.map(label => <span key={label} className="mh" aria-hidden="true">{label}</span>)}
    {days.map(day => {
      const state = states.get(day)!
      const comments = counts?.get(day)
      const classes = ['cell', day.slice(0, 7) !== cursor.slice(0, 7) && 'out', selected(day) && 'sel'].filter(Boolean).join(' ')
      return <button key={day} id={'cell-' + day} className={classes} type="button" aria-current={day === today ? 'date' : undefined}
        aria-pressed={picking ? selected(day) : undefined}
        aria-label={speechText(state, names, comments) + (picking ? pickText : '')} onClick={() => onDay(day, 'cell-' + day)}>
        <span className={day === today ? 'n now' : 'n'}>{dayNumber(day)}</span>
        <span className="tags">
          {(state.morning === state.evening ? halfKeys.slice(0, 1) : halfKeys).map(half =>
            <span key={half} className={'tag parent-' + state[half] + (names[state[half]].length > 5 ? ' long' : '')}>
              <Mark />
              <span className="ini">{initial(names[state[half]])}</span>
              <span className="full">{names[state[half]]}</span>
            </span>)}
        </span>
        <CommentMark count={comments} />
      </button>
    })}
    </div>
    {phone && <button className="primary under-month" type="button" onClick={onChange}><Icon name="settings" />Змінити дні</button>}
  </>
}

export function MonthHead({ month, today, onShift }: { month: string; today: string; onShift: (step: number) => void }) {
  const title = monthTitle(month, today)
  return <div className="mhead">
    <b aria-live="polite">{title.month} {title.year ?? month.slice(0, 4)}</b>
    <button className="icon" type="button" aria-label="Попередній місяць у календарику" onClick={() => onShift(-1)}><Icon name="left" /></button>
    <button className="icon" type="button" aria-label="Наступний місяць у календарику" onClick={() => onShift(1)}><Icon name="right" /></button>
  </div>
}

export function Picker({ id, month, from, to, today, action, states, names, onPick }: {
  id: string
  month: string
  from?: string
  to?: string
  today: string
  action?: string
  states?: DayState[]
  names?: Names
  onPick: (day: string) => void
}) {
  const [active, setActive] = useState<string>()
  const days = monthGrid(month)
  const end = to ?? from
  const current = active && days.includes(active) ? active
    : [to, from, today].find(day => day?.slice(0, 7) === month.slice(0, 7)) ?? month.slice(0, 7) + '-01'

  function move(event: KeyboardEvent<HTMLDivElement>) {
    const index = days.indexOf((event.target as HTMLElement).id.slice(id.length + 1))
    if (index < 0) return
    const next = event.key === 'ArrowLeft' ? index - 1
      : event.key === 'ArrowRight' ? index + 1
      : event.key === 'ArrowUp' ? index - 7
      : event.key === 'ArrowDown' ? index + 7
      : event.key === 'Home' ? index - index % 7
      : event.key === 'End' ? index - index % 7 + 6
      : undefined
    if (next === undefined) return
    event.preventDefault()
    if (!days[next]) return
    setActive(days[next])
    document.getElementById(id + '-' + days[next])?.focus()
  }

  return <div className={states ? 'picker marked' : 'picker'} role="group" aria-label="Дні місяця" onKeyDown={move}>
    {weekdays.map(label => <span key={label} className="mh" aria-hidden="true">{label}</span>)}
    {days.map((day, index) => {
      const inside = Boolean(from && day >= from && day <= end!)
      const classes = [day.slice(0, 7) !== month.slice(0, 7) && 'out', inside && 'in', day === from && 'start',
        day === end && 'end', day === today && 'istoday'].filter(Boolean).join(' ')
      const state = states?.[index]
      const tabbable = day === current
      const year = day.slice(0, 4) === today.slice(0, 4) ? '' : ' ' + day.slice(0, 4)
      const halves = state && names ? ': зранку ' + names[state.morning] + ', увечері ' + names[state.evening] : ''
      return <button key={day} id={id + '-' + day} className={classes} type="button" aria-pressed={inside}
        tabIndex={tabbable ? 0 : -1} aria-label={longDate(day) + year + halves + (action ? '. ' + action : '')}
        onFocus={() => setActive(day)} onClick={() => onPick(day)}>
        <span>{dayNumber(day)}</span>
        {state && <span className="pmarks" aria-hidden="true">
          {halfKeys.map(half => <span key={half} className={'pmark parent-' + state[half]}><Mark /></span>)}
        </span>}
      </button>
    })}
  </div>
}
