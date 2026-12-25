import { addDays, dateLabel, localNow, ownerAt, shortDate, slotsBetween, weekday, weekStart } from './schedule.ts'
import type { DayChange, DayOverride, EditPart, Family, Override, Parent } from './schedule.ts'

export type Halves = { morning: Parent; evening: Parent }
export type DayState = Halves & { day: string; usual: Halves; changed: boolean }
export type Names = Record<Parent, string>

const eveningStart = 19
const halfNames = ['зранку', 'увечері'] as const

export function dayStates(family: Family, overrides: Override[], dayOverrides: DayOverride[], days: string[]): DayState[] {
  if (days.length === 0) return []
  const sorted = [...days].sort()
  const slots = slotsBetween(family, overrides, addDays(sorted[0], -14), addDays(sorted[sorted.length - 1], 7))
  const byDay = new Map(dayOverrides.map(override => [override.day, override]))
  return days.map(day => {
    const usual = { morning: ownerAt(slots, day + 'T11:59')!, evening: ownerAt(slots, day + 'T23:59')! }
    const override = byDay.get(day)
    const morning = override?.morning_parent ?? usual.morning
    const evening = override?.evening_parent ?? usual.evening
    return { day, morning, evening, usual, changed: morning !== usual.morning || evening !== usual.evening }
  })
}

export function monthGrid(date: string) {
  const month = date.slice(0, 7)
  const days: string[] = []
  let monday = weekStart(month + '-01')
  do {
    for (let index = 0; index < 7; index++) days.push(addDays(monday, index))
    monday = addDays(monday, 7)
  } while (monday.slice(0, 7) === month)
  return days
}

export function shiftMonth(date: string, months: number) {
  const value = new Date(date.slice(0, 7) + '-01T00:00:00Z')
  value.setUTCMonth(value.getUTCMonth() + months)
  return value.toISOString().slice(0, 10)
}

export function focusDay(now: string) {
  const today = now.slice(0, 10)
  return Number(now.slice(11, 13)) >= eveningStart ? addDays(today, 1) : today
}

export function isHolidaySeason(today: string) {
  const date = today.slice(5)
  return date >= '12-01' || date <= '01-07'
}

export function changedHalves(state: DayState, part: EditPart, parent: Parent | null): Halves {
  return {
    morning: part === 'evening' ? state.morning : parent ?? state.usual.morning,
    evening: part === 'morning' ? state.evening : parent ?? state.usual.evening,
  }
}

export function previewChange(states: DayState[], part: EditPart, parent: Parent | null) {
  const changes: DayChange[] = []
  for (const state of states) {
    const next = changedHalves(state, part, parent)
    if (next.morning === state.morning && next.evening === state.evening) continue
    changes.push({
      day: state.day,
      before_morning: state.morning, after_morning: next.morning,
      before_evening: state.evening, after_evening: next.evening,
    })
  }
  return { changes, unchanged: states.length - changes.length }
}

export function plural(count: number, one: string, few: string, many: string) {
  if (count % 10 === 1 && count % 100 !== 11) return one
  return count % 10 >= 2 && count % 10 <= 4 && (count % 100 < 10 || count % 100 > 20) ? few : many
}

export const shortDay = (date: string) => shortDate(date).replace('.', '')

export function rangeText(from: string, to: string) {
  if (from === to) return shortDay(from)
  const start = from.slice(0, 7) === to.slice(0, 7) ? String(Number(from.slice(8))) : shortDay(from)
  return start + ' – ' + shortDay(to)
}

function changedParts(change: DayChange) {
  return [
    { index: 0, before: change.before_morning, after: change.after_morning },
    { index: 1, before: change.before_evening, after: change.after_evening },
  ].filter(part => part.before !== part.after)
}

export function changeLines(change: DayChange, names: Names) {
  return changedParts(change).map(part => halfNames[part.index] + ': ' + names[part.before] + ' → ' + names[part.after])
}

export function changeMessage(changes: DayChange[], names: Names, chosen?: Parent | null) {
  if (changes.length === 0) return 'Графік уже такий.'
  if (changes.length === 1) {
    const [change] = changes
    const parts = changedParts(change)
    const date = shortDay(change.day)
    if (parts.length === 1) return date + ', ' + halfNames[parts[0].index] + ': ' + names[parts[0].after]
    return change.after_morning === change.after_evening
      ? date + ', увесь день: ' + names[change.after_morning]
      : date + ': зранку ' + names[change.after_morning] + ', увечері ' + names[change.after_evening]
  }
  const parts = changes.flatMap(changedParts)
  const indexes = new Set(parts.map(part => part.index))
  const parents = new Set(parts.map(part => part.after))
  return rangeText(changes[0].day, changes[changes.length - 1].day) +
    (indexes.size === 1 ? ', ' + halfNames[parts[0].index] : '') + ': ' +
    (chosen === null ? 'звичний графік' : parents.size === 1 ? names[parts[0].after] : 'графік змінено')
}

export type DayRange = { from?: string; to?: string }

export const pickRange = ({ from, to }: DayRange, day: string): DayRange =>
  from && !to && day >= from ? { from, to: day } : { from: day }

export const maxRange = 366

export const rangeLength = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1

const partNames: Record<EditPart, string> = { all: 'весь день', morning: 'зранку', evening: 'увечері' }
const dayCount = (count: number) => count + ' ' + plural(count, 'день', 'дні', 'днів')

export function previewSummary(changes: DayChange[], unchanged: number, names: Names, part: EditPart, parent: Parent | null) {
  if (changes.length === 0) return 'Графік уже такий'
  return (parent === null ? 'Звичний графік' : names[parent] + ', ' + partNames[part]) + ': ' +
    dayCount(changes.length) + ', ' + rangeText(changes[0].day, changes[changes.length - 1].day) +
    (unchanged ? '; без змін: ' + dayCount(unchanged) : '')
}

export function savedNotice(changes: DayChange[], names: Names, other: Parent, chosen: Parent | null) {
  return {
    title: changeMessage(changes, names, chosen),
    detail: changes.length > 0 ? names[other] + ' побачить зміну. Сповіщення прийде, якщо воно ввімкнене.' : undefined,
  }
}

export function undoneMessage(changes: DayChange[], names: Names) {
  if (changes.length === 0) return 'Уже повернуто.'
  if (changes.length === 1) return 'Скасовано. ' + changeMessage(changes, names)
  return 'Скасовано. ' + rangeText(changes[0].day, changes[changes.length - 1].day) + ': повернуто як було.'
}

export function usualText(state: DayState, names: Names) {
  const { morning, evening } = state.usual
  return morning === evening
    ? 'зазвичай ' + names[morning]
    : 'зазвичай зранку ' + names[morning] + ', увечері ' + names[evening]
}

export function monthTitle(date: string, today: string) {
  const name = dateLabel(date, { month: 'long' })
  return {
    month: name.charAt(0).toUpperCase() + name.slice(1),
    year: date.slice(0, 4) === today.slice(0, 4) ? undefined : date.slice(0, 4),
  }
}

export const isWeekend = (day: string) => weekday(day) === 0 || weekday(day) === 6

export function halvesText(state: DayState, names: Names) {
  return isWeekend(state.day) && state.morning === state.evening
    ? 'з дитиною: ' + names[state.morning]
    : 'зранку ' + names[state.morning] + ', увечері ' + names[state.evening]
}

export const commentText = (comments?: { total: number; unread: number }) =>
  comments?.unread ? 'є непідтверджений коментар' : comments?.total ? 'є коментарі' : ''

export function speechText(state: DayState, names: Names, comments?: { total: number; unread: number }) {
  const date = dateLabel(state.day, { weekday: 'long', day: 'numeric', month: 'long' })
  const note = commentText(comments)
  return date.charAt(0).toUpperCase() + date.slice(1) + ': ' + halvesText(state, names) +
    (state.changed ? ', змінено вручну' : '') + (note && ', ' + note)
}

export function changedText(state: DayState, names: Names) {
  const morning = state.morning !== state.usual.morning
  if (morning && state.evening !== state.usual.evening) return 'Змінено · ' + usualText(state, names)
  const half = morning ? 'morning' : 'evening'
  return 'Змінено ' + (morning ? 'зранку' : 'увечері') + ' · зазвичай ' + names[state.usual[half]]
}

export function savedAt(moment: string) {
  const local = localNow(new Date(moment))
  return shortDay(local.slice(0, 10)) + ', ' + local.slice(11, 16)
}

export function weekendText(saturday: DayState, sunday: DayState, names: Names) {
  const parents = new Set([saturday.morning, saturday.evening, sunday.morning, sunday.evening])
  if (parents.size === 1) return 'З дитиною: ' + names[saturday.morning]
  return [['Сб', saturday], ['Нд', sunday]].map(([label, state]) => {
    const day = state as DayState
    return label + ' ' + Number(day.day.slice(8)) + ': ' + halvesText(day, names)
  }).join('. ') + '.'
}
