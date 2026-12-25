import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  changeMessage, dayStates, focusDay, monthGrid, monthTitle, previewChange, previewSummary, rangeText, savedNotice,
  shiftMonth, undoneMessage, usualText, halvesText, speechText, weekendText,
  changedText, isHolidaySeason, pickRange, rangeLength, savedAt } from '../src/calendar-model.ts'
import type { DayOverride, Family } from '../src/schedule.ts'
import { localNow, weekday } from '../src/schedule.ts'

const family: Family = {
  id: 'test', child_label: 'Дитина', first_friday: '2026-12-04', first_parent: 1,
  school_dropoff: '08:00', school_pickup: '15:00',
}
const names = { 1: 'Тато', 2: 'Мама' }
const override = (day: string, morning: 1 | 2 | null, evening: 1 | 2 | null): DayOverride =>
  ({ day, morning_parent: morning, evening_parent: evening })

test('day state keeps the usual halves next to the changed ones', () => {
  const [usual] = dayStates(family, [], [], ['2026-12-07'])
  assert.deepEqual(usual.usual, { morning: 1, evening: 2 })
  assert.equal(usual.changed, false)
  const [changed] = dayStates(family, [], [override('2026-12-07', null, 1)], ['2026-12-07'])
  assert.deepEqual([changed.morning, changed.evening, changed.changed], [1, 1, true])
  assert.deepEqual(changed.usual, { morning: 1, evening: 2 })
  assert.equal(usualText(changed, names), 'зазвичай зранку Тато, увечері Мама')
})

test('an override equal to the usual schedule is not a change', () => {
  const [state] = dayStates(family, [], [override('2026-12-07', 1, null)], ['2026-12-07'])
  assert.equal(state.changed, false)
})

test('previously agreed overrides are part of the usual schedule', () => {
  const [state] = dayStates(family, [{ slot_date: '2026-12-07', parent: 1, starts_at: null }], [], ['2026-12-08'])
  assert.deepEqual(state.usual, { morning: 1, evening: 1 })
  assert.equal(state.changed, false)
})

test('month grid covers four, five and six whole weeks', () => {
  for (const [date, length, first, last] of [
    ['2027-02-15', 28, '2027-02-01', '2027-02-28'],
    ['2026-12-25', 35, '2026-11-30', '2027-01-03'],
    ['2026-08-01', 42, '2026-07-27', '2026-09-06'],
  ] as const) {
    const days = monthGrid(date)
    assert.equal(days.length, length)
    assert.equal(days[0], first)
    assert.equal(days.at(-1), last)
    assert.equal(weekday(days[0]), 1)
  }
  assert.equal(shiftMonth('2027-01-31', 1), '2027-02-01')
  assert.equal(shiftMonth('2027-01-15', -1), '2026-12-01')
})

test('focus moves to tomorrow at 19:00 Kyiv time, across a month boundary too', () => {
  assert.equal(focusDay(localNow(new Date('2026-12-31T16:59:00Z'))), '2026-12-31')
  assert.equal(focusDay(localNow(new Date('2026-12-31T17:00:00Z'))), '2027-01-01')
})

test('changing one half leaves the other half as it is', () => {
  const states = dayStates(family, [], [override('2026-12-08', 1, null)], ['2026-12-08'])
  const { changes, unchanged } = previewChange(states, 'evening', 1)
  assert.equal(unchanged, 0)
  assert.deepEqual(changes, [{
    day: '2026-12-08', before_morning: 1, after_morning: 1, before_evening: 2, after_evening: 1,
  }])
  assert.equal(previewSummary(changes, 0, names, 'evening', 1), 'Тато, увечері: 1 день, 8 груд')
  assert.equal(changeMessage(changes, names), '8 груд, увечері: Тато')
})

test('a range preview lists only the days that change', () => {
  const states = dayStates(family, [], [], ['2026-12-07', '2026-12-08', '2026-12-09'])
  const { changes, unchanged } = previewChange(states, 'morning', 2)
  assert.deepEqual(changes.map(change => [change.day, change.after_evening === change.before_evening]), [
    ['2026-12-07', true],
  ])
  assert.equal(unchanged, 2)
  const whole = previewChange(states, 'all', 1).changes
  assert.equal(previewSummary(whole, 2, names, 'all', 1), 'Тато, весь день: 3 дні, 7 – 9 груд; без змін: 2 дні')
  assert.equal(previewSummary(whole, 0, names, 'all', null), 'Звичний графік: 3 дні, 7 – 9 груд')
  assert.equal(previewSummary([], 1, names, 'all', 1), 'Графік уже такий')
  assert.equal(changeMessage(whole, names), '7 – 9 груд: Тато')
  assert.equal(changeMessage(previewChange(states.slice(0, 2), 'evening', 1).changes, names), '7 – 8 груд, увечері: Тато')
})

test('returning to the usual schedule restores both halves', () => {
  const states = dayStates(family, [], [override('2026-12-08', 1, 1), override('2026-12-10', 2, 2)], ['2026-12-08', '2026-12-10'])
  const { changes } = previewChange(states, 'all', null)
  assert.deepEqual(changes.map(change => [change.after_morning, change.after_evening]), states.map(state =>
    [state.usual.morning, state.usual.evening]))
})

test('messages describe what was saved, undone or left alone', () => {
  const change = { day: '2026-12-29', before_morning: 2, after_morning: 1, before_evening: 2, after_evening: 1 } as const
  assert.equal(changeMessage([change], names), '29 груд, увесь день: Тато')
  assert.equal(changeMessage([{ ...change, before_morning: 2, before_evening: 1, after_evening: 2 }], names),
    '29 груд: зранку Тато, увечері Мама')
  assert.deepEqual(savedNotice([change], names, 2, 1), {
    title: '29 груд, увесь день: Тато',
    detail: 'Мама побачить зміну. Сповіщення прийде, якщо воно ввімкнене.',
  })
  assert.deepEqual(savedNotice([], names, 2, 1), { title: 'Графік уже такий.', detail: undefined })
  assert.equal(undoneMessage([change], names), 'Скасовано. 29 груд, увесь день: Тато')
  assert.equal(undoneMessage([], names), 'Уже повернуто.')
  assert.equal(rangeText('2026-12-30', '2027-01-02'), '30 груд – 2 січ')
})

test('the month title shows the year only outside the current one', () => {
  assert.deepEqual(monthTitle('2026-12-01', '2026-12-25'), { month: 'Грудень', year: undefined })
  assert.deepEqual(monthTitle('2027-01-01', '2026-12-25'), { month: 'Січень', year: '2027' })
})

test('a range message names the usual schedule only when it was chosen', () => {
  const days = ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31']
  const before = dayStates(family, [], [override('2026-12-28', 1, 1), override('2026-12-31', 1, 1)], days)
  const saved = previewChange(before, 'all', null).changes
  assert.equal(savedNotice(saved, names, 2, null).title, '28 – 31 груд: звичний графік')
  const undone = saved.map(change => ({
    day: change.day,
    before_morning: change.after_morning, after_morning: change.before_morning,
    before_evening: change.after_evening, after_evening: change.before_evening,
  }))
  assert.equal(undoneMessage([undone[0], { ...undone[undone.length - 1] }], names), 'Скасовано. 28 – 31 груд: повернуто як було.')
  assert.doesNotMatch(changeMessage(undone, names), /звичний/)
})

test('speech text names both halves and flags a changed or unread day', () => {
  const [friday, saturday, sunday] = dayStates(family, [], [override('2026-12-25', 2, 1)], ['2026-12-25', '2026-12-26', '2026-12-27'])
  assert.match(speechText(friday, names, { total: 1, unread: 1 }), /^П.ятниця, 25 грудня: зранку Мама, увечері Тато, змінено вручну, є непідтверджений коментар$/)
  assert.equal(halvesText(saturday, names), 'з дитиною: ' + names[saturday.morning])
  assert.equal(weekendText(saturday, sunday, names), 'З дитиною: ' + names[saturday.morning])
})

test('a split weekend is described day by day', () => {
  const [saturday, sunday] = dayStates(family, [], [override('2026-12-26', 1, 2), override('2026-12-27', 2, 2)], ['2026-12-26', '2026-12-27'])
  assert.equal(weekendText(saturday, sunday, names), 'Сб 26: зранку Тато, увечері Мама. Нд 27: з дитиною: Мама.')
})

test('the changed label names only the half that differs', () => {
  const [usual] = dayStates(family, [], [], ['2026-12-09'])
  const [morning, evening, both] = dayStates(family, [], [
    override('2026-12-07', 2, null), override('2026-12-08', null, 2), override('2026-12-09', usual.morning === 1 ? 2 : 1, usual.evening === 1 ? 2 : 1),
  ], ['2026-12-07', '2026-12-08', '2026-12-09'])
  assert.equal(changedText(morning, names), 'Змінено зранку · зазвичай ' + names[morning.usual.morning])
  assert.equal(changedText(evening, names), 'Змінено увечері · зазвичай ' + names[evening.usual.evening])
  assert.equal(changedText(both, names), 'Змінено · ' + usualText(both, names))
})

test('a second tap closes the range and any other tap restarts it', () => {
  assert.deepEqual(pickRange({}, '2026-12-29'), { from: '2026-12-29' })
  assert.deepEqual(pickRange({ from: '2026-12-29' }, '2026-12-30'), { from: '2026-12-29', to: '2026-12-30' })
  assert.deepEqual(pickRange({ from: '2026-12-29' }, '2026-12-28'), { from: '2026-12-28' })
  assert.deepEqual(pickRange({ from: '2026-12-29', to: '2026-12-30' }, '2026-12-31'), { from: '2026-12-31' })
  assert.equal(rangeLength('2026-01-01', '2027-01-01'), 366)
  assert.equal(rangeLength('2026-12-29', '2026-12-29'), 1)
})

test('the history timestamp is shown in Kyiv time', () => {
  assert.equal(savedAt('2026-12-25T21:29:00Z'), '25 груд, 23:29')
  assert.equal(savedAt('2026-12-31T23:05:00+00:00'), '1 січ, 01:05')
})

test('the Santa hat is shown from December 1 to January 7', () => {
  assert.deepEqual(['2026-11-30', '2026-12-01', '2026-12-31', '2027-01-07', '2027-01-08'].map(isHolidaySeason),
    [false, true, true, true, false])
})

test('speech text tells plain comments from unread ones', () => {
  const [day] = dayStates(family, [], [], ['2026-12-25'])
  assert.match(speechText(day, names, { total: 2, unread: 0 }), /, є коментарі$/)
  assert.doesNotMatch(speechText(day, names, { total: 0, unread: 0 }), /коментар/)
})
