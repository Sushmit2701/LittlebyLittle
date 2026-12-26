import test from 'node:test';
import assert from 'node:assert/strict';
import { addDays } from '../js/dates.js';
import { sleepScore, recovery, strain, trimp, enoughData, SCORING } from '../js/scoring.js';
import { applyRecord, toRows } from '../js/sync-merge.js';

const today = '2026-12-26';
function makeState(n, row = () => ({})) {
  const garmin = {};
  for (let i = 0; i < n; i++) {
    const d = addDays(today, -i);
    garmin[d] = { sleep: { total: 420, deep: 80, rem: 90, light: 250, awake: 20, bedMin: 1380 }, rhr: 52, hrv: 60, hrBands: { 60: 600 }, ...row(i) };
  }
  return { garmin, settings: {} };
}

test('no scores with fewer than 7 days of data', () => {
  const s = makeState(6);
  assert.equal(enoughData(s, today), false);
  assert.equal(recovery(s, today), null);
  assert.equal(strain(s, today), null);
  assert.equal(enoughData(makeState(7), today), true);
});

test('sleep score: full night, regular bedtime, good stages', () => {
  const s = makeState(8, (i) => (i === 0 ? { sleep: { total: 480, deep: 100, rem: 100, light: 280, awake: 10, bedMin: 1385 } } : {}));
  const r = sleepScore(s, today);
  assert.ok(r.score >= 95, r.score);
  // bedtime across midnight counts as close (23:50 vs 00:10)
  const t = makeState(8, (i) => ({ sleep: { total: 480, deep: 100, rem: 100, light: 280, awake: 10, bedMin: i === 0 ? 10 : 1430 } }));
  assert.ok(sleepScore(t, today).parts.regular > 0.6);
  // a short night scores lower
  const u = makeState(8, (i) => (i === 0 ? { sleep: { total: 240, deep: 40, rem: 40, light: 150, awake: 60, bedMin: 1380 } } : {}));
  assert.ok(sleepScore(u, today).score < 60);
});

test('recovery: higher HRV and lower resting HR than usual is green; the reverse is red', () => {
  const good = recovery(makeState(8, (i) => (i === 0 ? { hrv: 72, rhr: 47 } : {})), today);
  assert.equal(good.zone, 'green');
  assert.equal(good.hrvAvg, 60);
  const bad = recovery(makeState(8, (i) => (i === 0 ? { hrv: 45, rhr: 60, sleep: { total: 240, awake: 90 } } : {})), today);
  assert.equal(bad.zone, 'red');
  const usual = recovery(makeState(8), today);
  assert.equal(usual.zone, 'amber');
});

test('strain: sitting about counts nothing; an hour hard counts a lot; target follows recovery', () => {
  assert.equal(trimp({ hrBands: { 70: 900 } }, 52), 0);
  const s = makeState(8, (i) => (i === 0 ? { hrBands: { 65: 800, 140: 45, 155: 15 }, acts: [{ type: 'running', min: 60, avgHr: 145 }] } : {}));
  const st = strain(s, today);
  assert.ok(st.value > 9 && st.value < 18, st.value);
  assert.equal(st.target.length, 2);
  assert.ok(st.target[0] < st.target[1]);
  assert.equal(st.acts.length, 1);
  assert.ok(st.value <= 21);
  assert.equal(SCORING.maxHr > 150, true);
});

test('Garmin days sync into the app and back out unchanged', () => {
  const state = { tasks: [], habits: [], jobs: [], settings: {}, days: {}, body: {} };
  assert.equal(applyRecord(state, 'garmin', today, { rhr: 50 }), true);
  assert.deepEqual(state.garmin[today], { rhr: 50 });
  assert.deepEqual(toRows(state).get('garmin:' + today), { rhr: 50 });
  assert.equal(applyRecord(state, 'garmin', today, { rhr: 50 }), false);
});
