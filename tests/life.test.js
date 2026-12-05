import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultState } from '../js/store.js';
import { addDays } from '../js/dates.js';
import {
  starterHabits, habitStreak, gymStreak, calStreak, consistency, bodySeries, heatmap, campFor, upgradeHabit, isAnytime, anytimeStats,
} from '../js/life.js';
import { toRows, mergeRecord, applyRecord } from '../js/sync-merge.js';
import { along } from '../js/pip.js';

const TODAY = '2026-11-29'; // a Sunday
const daily = (log = {}, since = '2026-10-01') => ({ id: 'h', name: 'Bed', area: 'home', days: [0, 1, 2, 3, 4, 5, 6], log, since });
const logDays = (n, skip = []) => Object.fromEntries(Array.from({ length: n }, (_, i) => addDays(TODAY, -i)).filter((d) => !skip.includes(d)).map((d) => [d, true]));

test('starter habits cover all five areas, with laundry on Saturdays', () => {
  const s = starterHabits(TODAY);
  assert.deepEqual([...new Set(s.map((h) => h.area))].sort(), ['fun', 'health', 'home', 'study', 'work']);
  assert.deepEqual(s.find((h) => h.id === 'starter-laundry').days, [6]);
  assert.equal(s.find((h) => h.id === 'starter-bed').after, 'I wake up');
});

test('never miss twice: one gap keeps the streak, two in a row end it', () => {
  assert.equal(habitStreak(daily(logDays(10)), TODAY), 10);
  assert.equal(habitStreak(daily(logDays(10, [addDays(TODAY, -3)])), TODAY), 9);
  assert.equal(habitStreak(daily(logDays(10, [addDays(TODAY, -3), addDays(TODAY, -4)])), TODAY), 3);
});

test('today not done yet never counts as a miss', () => {
  const log = logDays(5);
  delete log[TODAY];
  assert.equal(habitStreak(daily(log), TODAY), 4);
});

test('the 2-minute version counts', () => {
  const log = logDays(3);
  log[addDays(TODAY, -1)] = 'tiny';
  assert.equal(habitStreak(daily(log), TODAY), 3);
});

test('a Saturday-only habit only looks at Saturdays', () => {
  const h = { ...daily(), days: [6], log: { '2026-11-28': true, '2026-11-21': true, '2026-11-14': true } };
  assert.equal(habitStreak(h, TODAY), 3);
});

test('gym counts weeks of 3+, forgiving one short week', () => {
  const s = defaultState();
  const mark = (...ds) => ds.forEach((d) => { s.days[d] = { gym: true }; });
  mark('2026-11-24', '2026-11-26', '2026-11-28'); // this week: 3
  mark('2026-11-17', '2026-11-19'); // last week: 2 (short)
  mark('2026-11-10', '2026-11-12', '2026-11-14'); // 3
  mark('2026-11-03', '2026-11-05', '2026-11-06', '2026-11-07'); // 4
  assert.deepEqual(gymStreak(s, TODAY, 3), { weeks: 3, thisWeek: 3 });
});

test('calories: unlogged days are skipped, one day over is forgiven', () => {
  const s = defaultState();
  s.days[TODAY] = { cal: 'in' };
  s.days[addDays(TODAY, -1)] = { cal: 'over' };
  s.days[addDays(TODAY, -2)] = { cal: 'in' };
  s.days[addDays(TODAY, -4)] = { cal: 'in' };
  assert.equal(calStreak(s, TODAY), 3);
  s.days[addDays(TODAY, -3)] = { cal: 'over' };
  s.days[addDays(TODAY, -2)] = { cal: 'over' };
  assert.equal(calStreak(s, TODAY), 1);
});

test('consistency climbs with the habits, and Pip reaches higher camps', () => {
  const s = defaultState();
  s.habits = [daily(logDays(28))];
  assert.ok(consistency(s, TODAY) > 0.95);
  assert.equal(campFor(consistency(s, TODAY)).name, 'The summit');
  s.habits = [daily(logDays(28, Array.from({ length: 14 }, (_, i) => addDays(TODAY, -2 * i))))];
  const half = consistency(s, TODAY);
  assert.ok(half > 0.4 && half < 0.6, String(half));
  assert.deepEqual(along(0), [28, 214]);
  assert.deepEqual(along(1), [304, 36]);
});

test('weight trend uses a 7-day average', () => {
  const s = defaultState();
  [72, 73, 72, 74].forEach((kg, i) => { s.body[addDays(TODAY, -3 + i)] = { kg }; });
  const series = bodySeries(s, 'kg', TODAY);
  assert.equal(series.length, 4);
  assert.equal(series[3].avg, 72.75);
});

test('heatmap is 12 weeks of 7 days, with future days marked', () => {
  const cols = heatmap(daily(logDays(3)), TODAY);
  assert.equal(cols.length, 12);
  assert.equal(cols[11][6].state, 'full'); // Sunday = today
  assert.equal(cols[0][0].state, 'off'); // before the habit began
});

test('old habits get an area from their name', () => {
  assert.equal(upgradeHabit({ name: 'Gym', days: [1], log: {} }, TODAY).area, 'health');
  assert.equal(upgradeHabit({ name: 'Laundry', days: [6], log: {} }, TODAY).area, 'home');
});

test('planner days sync: pen strokes and to-dos from both devices are kept', () => {
  const s = defaultState();
  s.days[TODAY] = { gym: true, ink: [{ id: 'a', p: [1, 2] }], todos: [{ id: 't1', text: 'Milk', done: false }] };
  assert.ok(toRows(s).has('day:' + TODAY));
  const ipad = { ink: [{ id: 'b', p: [3, 4] }], todos: [{ id: 't1', text: 'Milk', done: true }], notes: 'Pasta' };
  const merged = mergeRecord('day', s.days[TODAY], ipad, '2026-11-29T08:00:00Z', '2026-11-29T09:00:00Z');
  assert.deepEqual(merged.ink.map((x) => x.id).sort(), ['a', 'b']);
  assert.equal(merged.todos[0].done, true);
  assert.equal(merged.notes, 'Pasta');
  assert.equal(applyRecord(s, 'body', TODAY, { kg: 72.1, fat: 18.3 }), true);
  assert.equal(s.body[TODAY].fat, 18.3);
});

test('anytime habits: never "missed", done days still show, and stats count sessions', () => {
  const h = { id: 'm', name: 'Meta-analysis course', area: 'study', days: [], minutes: 30, since: '2026-11-01', log: { '2026-11-26': true, '2026-11-28': true } };
  assert.equal(isAnytime(h), true);
  const cells = heatmap(h, TODAY).flat();
  assert.ok(!cells.some((c) => c.state === 'miss'));
  assert.equal(cells.filter((c) => c.state === 'full').length, 2);
  assert.deepEqual(anytimeStats(h, TODAY), { recent: 2, last: '2026-11-28', daysSince: 1 });
});
