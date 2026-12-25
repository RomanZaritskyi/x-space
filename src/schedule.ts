export type Parent = 1 | 2
export type Family = {
  id: string
  child_label: string
  first_friday: string
  first_parent: Parent
  school_dropoff: string
  school_pickup: string
}
export type Member = { parent: Parent; label: string }
export type Override = { slot_date: string; starts_at: string | null; parent: Parent | null }
export type DayOverride = { day: string; morning_parent: Parent | null; evening_parent: Parent | null }
export type EditPart = 'all' | 'morning' | 'evening'
export type DayChange = {
  day: string
  before_morning: Parent
  after_morning: Parent
  before_evening: Parent
  after_evening: Parent
}
export type CalendarEdit = { id: number; author: Parent; created_at: string; changes: DayChange[] }
export type PreviousAgreement = { id: string; author: Parent; slot_a: string; slot_b: string | null; new_at: string | null }
export type Slot = { date: string; start: string; parent: Parent; changed: boolean; moved: boolean }

const DAY = 86_400_000
const dateValue = (date: string) => Date.parse(date + 'T00:00:00Z')
const dateAt = (value: number) => new Date(value).toISOString().slice(0, 10)
export const addDays = (date: string, days: number) => dateAt(dateValue(date) + days * DAY)
export const weekday = (date: string) => new Date(dateValue(date)).getUTCDay()
export const weekStart = (date: string) => addDays(date, -((weekday(date) + 6) % 7))
export const otherParent = (parent: Parent): Parent => parent === 1 ? 2 : 1

export function parentsForEdit(part: EditPart, parent: Parent) {
  return {
    morning: part === 'evening' ? otherParent(parent) : parent,
    evening: part === 'morning' ? otherParent(parent) : parent,
  }
}

const kyivClock = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

export function localNow(now = new Date()) {
  return kyivClock.format(now).replace(' ', 'T')
}

export function dateLabel(date: string, options: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat('uk-UA', { ...options, timeZone: 'UTC' }).format(dateValue(date))
}

export const shortDate = (date: string) => dateLabel(date, { day: 'numeric', month: 'short' })
type DayPeriod = 'зранку' | 'вдень' | 'увечері'

export function periodAt(value: string): DayPeriod {
  const hour = Number(value.slice(11, 13))
  if (hour < 12) return 'зранку'
  return hour < 17 ? 'вдень' : 'увечері'
}

export const transferPeriod = (slot: Slot): DayPeriod => slot.moved ? periodAt(slot.start) : 'увечері'
export const momentLabel = (value: string, period = periodAt(value)) =>
  shortDate(value.slice(0, 10)) + ' · ' + period


export function slotsBetween(family: Family, overrides: Override[], start: string, end: string): Slot[] {
  const byDate = new Map(overrides.map(item => [item.slot_date, item]))
  const slots: Slot[] = []
  for (let date = start; date <= end; date = addDays(date, 1)) {
    const day = weekday(date)
    if (day !== 1 && day !== 3 && day !== 5) continue
    const weeks = Math.floor((dateValue(date) - dateValue(family.first_friday)) / (7 * DAY))
    const parity = (weeks + (day === 1 ? 1 : 0)) % 2
    const change = byDate.get(date)
    slots.push({
      date,
      parent: change?.parent ?? (parity === 0 ? family.first_parent : otherParent(family.first_parent)),
      start: (change?.starts_at ?? date + 'T' + family.school_pickup).replace(' ', 'T').slice(0, 16),
      changed: Boolean(change),
      moved: Boolean(change?.starts_at),
    })
  }
  return slots
}

export function ownerAt(slots: Slot[], at: string): Parent | undefined {
  return slots.findLast(slot => slot.start <= at)?.parent
}


export function assignmentsForDay(slots: Slot[], date: string) {
  const handoffs = slots.filter(slot => slot.start.slice(0, 10) === date)
  const priorParent = ownerAt(slots, addDays(date, -1) + 'T23:59')
  const assignments = handoffs.map(slot => ({
    key: slot.date,
    parent: slot.parent,
    period: transferPeriod(slot),
  }))
  if (!priorParent) return assignments

  const period = handoffs.length === 0 ? '' : handoffs[0].moved ? 'до передачі' : 'зранку'
  return [{ key: 'before', parent: priorParent, period }, ...assignments]
}


export function calendarDay(slots: Slot[], date: string, override?: DayOverride) {
  const morning = override?.morning_parent ?? ownerAt(slots, date + 'T11:59')
  const evening = override?.evening_parent ?? ownerAt(slots, date + 'T23:59')
  if (!override || !morning || !evening) return { morning, evening, assignments: assignmentsForDay(slots, date) }

  const assignments = morning === evening
    ? [{ key: 'all', parent: morning, period: '' }]
    : [{ key: 'morning', parent: morning, period: 'зранку' }, { key: 'evening', parent: evening, period: 'увечері' }]
  return { morning, evening, assignments }
}

export function rangeLabel(from: string, to: string) {
  return from === to ? shortDate(from) : shortDate(from) + ' – ' + shortDate(to)
}
