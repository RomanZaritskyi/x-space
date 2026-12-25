import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { assignmentsForDay, calendarDay, localNow, momentLabel, ownerAt, parentsForEdit, slotsBetween, transferPeriod, weekStart } from '../src/schedule.ts'
import type { Family } from '../src/schedule.ts'

const family: Family = {
  id: 'test', child_label: 'Дитина', first_friday: '2026-12-04', first_parent: 1,
  school_dropoff: '08:00', school_pickup: '15:00',
}

test('дводенні будні, цілі вихідні та перехід у понеділок після школи', () => {
  const slots = slotsBetween(family, [], '2026-11-30', '2026-12-18')
  assert.deepEqual(slots.map(slot => slot.parent), [1, 2, 1, 2, 1, 2, 1, 2, 1])
  assert.equal(ownerAt(slots, '2026-12-06T23:59'), 1)
  assert.equal(ownerAt(slots, '2026-12-07T08:00'), 1)
  assert.equal(ownerAt(slots, '2026-12-07T15:00'), 2)
})

test('підтверджені винятки змінюють лише вибрані передачі', () => {
  const slots = slotsBetween(family, [
    { slot_date: '2026-12-04', parent: 2, starts_at: null },
    { slot_date: '2026-12-09', parent: null, starts_at: '2026-12-10T08:30:00' },
    { slot_date: '2026-12-11', parent: 1, starts_at: null },
  ], '2026-12-04', '2026-12-18')
  assert.equal(ownerAt(slots, '2026-12-09T20:00'), 2)
  assert.equal(ownerAt(slots, '2026-12-10T08:30'), 1)
  assert.equal(slots.at(-1)?.parent, 1)
})

test('тиждень і час рахуються за Києвом, включно зі зміною зміщення', () => {
  assert.equal(localNow(new Date('2026-12-06T22:30:00Z')), '2026-12-07T00:30')
  assert.equal(localNow(new Date('2027-06-06T21:30:00Z')), '2027-06-07T00:30')
  assert.equal(weekStart('2026-12-06'), '2026-11-30')
})

test('шкільна передача та перенесення показують частину дня без години', () => {
  const [school, moved] = slotsBetween(family, [
    { slot_date: '2026-12-09', parent: null, starts_at: '2026-12-10T08:30:00' },
  ], '2026-12-07', '2026-12-09')
  assert.match(momentLabel(school.start, transferPeriod(school)), /увечері$/)
  assert.match(momentLabel(moved.start, transferPeriod(moved)), /зранку$/)
  assert.doesNotMatch(momentLabel(school.start, transferPeriod(school)) + momentLabel(moved.start, transferPeriod(moved)), /\d{2}:\d{2}/)
})

test('тиждень показує обох батьків у день передачі й одного в інші дні', () => {
  const slots = slotsBetween(family, [], '2026-12-02', '2026-12-09')
  assert.deepEqual(assignmentsForDay(slots, '2026-12-06').map(({ parent, period }) => [parent, period]), [[1, '']])
  assert.deepEqual(assignmentsForDay(slots, '2026-12-07').map(({ parent, period }) => [parent, period]), [
    [1, 'зранку'], [2, 'увечері'],
  ])
})


test('пряме редагування діє лише на вибраний день і частину дня', () => {
  const slots = slotsBetween(family, [], '2026-11-30', '2026-12-14')
  const thursday = calendarDay(slots, '2026-12-10', {
    day: '2026-12-10', morning_parent: 2, evening_parent: null,
  })
  assert.equal(thursday.morning, 2)
  assert.equal(thursday.evening, 1)
  assert.deepEqual(thursday.assignments.map(({ period, parent }) => [period, parent]), [
    ['зранку', 2], ['увечері', 1],
  ])
  assert.equal(calendarDay(slots, '2026-12-11').evening, 2)
})


test('редагування ранку або вечора автоматично призначає іншого з батьків на другу частину дня', () => {
  assert.deepEqual(parentsForEdit('morning', 1), { morning: 1, evening: 2 })
  assert.deepEqual(parentsForEdit('evening', 1), { morning: 2, evening: 1 })
  assert.deepEqual(parentsForEdit('evening', 2), { morning: 1, evening: 2 })
  assert.deepEqual(parentsForEdit('all', 2), { morning: 2, evening: 2 })
})
