import test from 'node:test';
import assert from 'node:assert/strict';
import { addDays } from '../js/dates.js';
import { band, didHabit, habitEffect, SCORING } from '../js/scoring.js';
import { applyRecord, toRows } from '../js/sync-merge.js';

const today = '2026-12-27';
// n mornings of data; drinking on days in `drinks` makes the next morning worse
function makeState(n, drinks = []) {
  const garmin = {}, days = {};
  for (let i = 0; i < n; i++) {
    const morning = addDays(today, -i);
    const bad = drinks.includes(addDays(morning, -1));
    garmin[morning] = { sleep: { total: 420, garminScore: bad ? 60 : 78 }, bb: { wake: bad ? 50 : 80 }, rhr: bad ? 64 : 58, hrv: bad ? 30 : 40 };
  }
  for (const d of drinks) days[d] = { alcohol: true };
  return { garmin, days, settings: {} };
}

test('Garmin bands: sleep 35 is Poor, 76 Good; Body Battery 30 Low', () => {
  assert.equal(band(SCORING.sleepBands, 35).label, 'Poor');
  assert.equal(band(SCORING.sleepBands, 76).label, 'Good');
  assert.equal(band(SCORING.batteryBands, 30).label, 'Low');
  assert.equal(band(SCORING.batteryBands, null), null);
});

test('exercise counts a ticked gym check-in unless untoggled', () => {
  assert.equal(didHabit({ days: { [today]: { gym: true } } }, today, 'exercise'), true);
  assert.equal(didHabit({ days: { [today]: { gym: true, exercise: false } } }, today, 'exercise'), false);
  assert.equal(didHabit({ days: {} }, today, 'alcohol'), false);
});

test('habit effects wait for enough nights', () => {
  assert.equal(habitEffect(makeState(5), today, 'alcohol'), null); // under 7 nights in all
  const few = habitEffect(makeState(10, [addDays(today, -2)]), today, 'alcohol');
  assert.equal(few.enough, false);
  assert.equal(few.nights, 1);
});

test('alcohol nights show lower sleep score and Body Battery, higher resting HR', () => {
  const drinks = [3, 6, 9, 12].map((n) => addDays(today, -n));
  const e = habitEffect(makeState(20, drinks), today, 'alcohol');
  assert.equal(e.enough, true);
  assert.equal(e.nights, 4);
  const by = Object.fromEntries(e.rows.map((r) => [r.key, r]));
  assert.equal(by.sleep.diff, -18);
  assert.equal(by.sleep.good, false);
  assert.equal(by.battery.diff, -30);
  assert.equal(by.rhr.diff, 6);
  assert.equal(by.rhr.good, false);
});

test('Garmin days sync into the app and back out unchanged', () => {
  const state = { tasks: [], habits: [], jobs: [], settings: {}, days: {}, body: {} };
  assert.equal(applyRecord(state, 'garmin', today, { rhr: 50 }), true);
  assert.deepEqual(toRows(state).get('garmin:' + today), { rhr: 50 });
  assert.equal(applyRecord(state, 'garmin', today, { rhr: 50 }), false);
});
