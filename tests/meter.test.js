import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultState } from '../js/store.js';
import { dayStats, weekStats, weekTrend, activeStreak, level, noteLetGo } from '../js/meter.js';

const TODAY = '2026-12-09'; // Wednesday
const NOW = 15 * 60;
const MON = '2026-12-07';
function state() {
  const s = defaultState();
  s.settings.gymTarget = 3;
  s.tasks = [{ id: 'a', name: 'Audit', deadline: '2026-12-12', totalMinutes: 300, blocks: [
    { id: 'a1', date: '2026-12-07', start: 1080, end: 1140, done: true, doneOn: '2026-12-07' },
    { id: 'a2', date: '2026-12-08', start: 1080, end: 1170, done: true, doneOn: '2026-12-08' },
    { id: 'a3', date: '2026-12-08', start: 1200, end: 1230, kept: true }, // missed, waiting for review
    { id: 'a4', date: '2026-12-09', start: 1080, end: 1140 }, // later today: not due yet
  ] }];
  s.habits = [{ id: 'g', name: 'Gym', minutes: 60, days: [1, 3, 5], since: '2026-11-01', log: { '2026-12-07': true }, placed: {} }];
  s.days = { '2026-12-07': { gym: true, cal: 'in' }, '2026-12-08': { cal: 'over' } };
  return s;
}

test('a day counts work done and what was missed', () => {
  const d = dayStats(state(), '2026-12-08', TODAY, NOW);
  assert.equal(d.taskMin, 90);
  assert.equal(d.missedMin, 30);
  assert.equal(d.blocksMissed, 1);
  const today = dayStats(state(), TODAY, TODAY, NOW);
  assert.equal(today.missedMin, 0, 'a block later today is not missed');
  assert.equal(today.habitsDue, 0, 'today’s gym is not due until the day is over');
});

test('the week score: task time, habits and check-ins', () => {
  const w = weekStats(state(), MON, TODAY, NOW);
  assert.equal(w.taskMin, 150);
  assert.equal(w.focusMin, 210);
  // tasks 150/180, habits 1/1, checks: gym 1 of 3×3/7 expected by Wednesday, and calories 1 of 2 logged
  const checks = (1 / (9 / 7) + 0.5) / 2;
  const expect = Math.round(100 * (0.6 * (150 / 180) + 0.25 * 1 + 0.15 * checks));
  assert.equal(w.score, expect);
  assert.equal(level(w.score).name, 'On a roll');
});

test('moving a block off its day or dropping it counts as not done', () => {
  const s = state();
  const base = weekStats(s, MON, TODAY, NOW).score;
  noteLetGo(s, '2026-12-08', TODAY, { id: 'x1', min: 60, how: 'moved', name: 'Audit' });
  noteLetGo(s, '2026-12-08', TODAY, { id: 'x1', min: 60, how: 'moved', name: 'Audit' }); // once only
  noteLetGo(s, '2026-12-11', TODAY, { id: 'x2', min: 60, how: 'moved' }); // a future day: just planning
  const d = dayStats(s, '2026-12-08', TODAY, NOW);
  assert.equal(d.missedMin, 90);
  assert.equal(d.letGo, 1);
  assert.equal(s.days['2026-12-11'], undefined);
  assert.ok(weekStats(s, MON, TODAY, NOW).score < base);
});

test('a skipped habit counts as due and not done', () => {
  const s = state();
  s.habits[0].skips = { '2026-12-09': true }; // gym skipped today
  const d = dayStats(s, TODAY, TODAY, NOW);
  assert.equal(d.habitsDue, 1);
  assert.equal(d.habitsDone, 0);
  assert.equal(d.habitsSkipped, 1);
});

test('jobs count: done ones as done, open ones from past days as not done', () => {
  const s = state();
  s.jobs = [
    { id: 'j1', text: 'Referral', date: TODAY, done: true, doneOn: TODAY },
    { id: 'j2', text: 'Visa', date: '2026-12-08', minutes: 60 },
    { id: 'j3', text: 'Later today', date: TODAY, minutes: 30 },
  ];
  const t = dayStats(s, TODAY, TODAY, NOW);
  assert.equal(t.jobsDone, 1);
  assert.equal(t.taskMin, 15);
  assert.equal(t.missedMin, 0, 'an open job today is not missed yet');
  const y = dayStats(s, '2026-12-08', TODAY, NOW);
  assert.equal(y.jobsMissed, 1);
  assert.equal(y.missedMin, 30 + 60);
});

test('a Monday with some done and some skipped or moved is not 100', () => {
  const s = defaultState();
  const mon = '2026-12-14';
  s.tasks = [{ id: 'n', name: 'NROC', deadline: mon, totalMinutes: 30, blocks: [{ id: 'n1', date: mon, start: 720, end: 750, done: true, doneOn: mon, untimed: true }] }];
  s.habits = [
    { id: 'p', name: 'Physio', minutes: 20, days: [0, 1, 2, 3, 4, 5, 6], since: '2026-12-01', log: { [mon]: true }, placed: { [mon]: { start: 1065, end: 1085 } } },
    { id: 'g', name: 'Gym', minutes: 60, days: [1, 3, 5], since: '2026-12-01', log: {}, skips: { [mon]: true }, placed: {} },
    { id: 'm', name: 'Course', minutes: 45, days: [1, 3, 5, 6], since: '2026-12-01', log: {}, skips: { [mon]: true }, placed: {} },
  ];
  s.jobs = [{ id: 'j', text: 'Referral', date: mon, done: true, doneOn: mon }];
  s.days = { [mon]: { cal: 'in' } };
  noteLetGo(s, mon, mon, { id: 'nbm', min: 60, how: 'moved' });
  noteLetGo(s, mon, mon, { id: 'pm', min: 100, how: 'moved' });
  const w = weekStats(s, mon, mon, 23 * 60);
  assert.ok(w.score < 65, `score ${w.score}`);
  assert.notEqual(level(w.score).name, 'On a roll');
});

test('an empty week has no score rather than a bad one', () => {
  const s = defaultState();
  const w = weekStats(s, MON, '2026-12-07', 600);
  assert.equal(w.score, null);
  assert.equal(level(null).name, 'Fresh start');
});

test('trend runs oldest to newest and the streak counts days with something done', () => {
  const tr = weekTrend(state(), TODAY, NOW, 4);
  assert.equal(tr.length, 4);
  assert.equal(tr[3].start, MON);
  assert.equal(tr[0].focusMin, 0);
  assert.equal(activeStreak(state(), TODAY, NOW), 2, 'Mon and Tue; today hasn’t broken it');
});
