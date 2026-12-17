import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultState } from '../js/store.js';
import { reflow } from '../js/calendar.js';
import { toRows, hash, mergeRecord, applyRecord, cleanTask, firstSettings } from '../js/sync-merge.js';

const TODAY = '2026-11-23'; // a Monday
const NOON = 12 * 60;
const task = (over = {}) => ({ id: 'a', name: 'Audit', deadline: '2026-11-30', totalMinutes: 120, minBlock: 30, maxBlock: 60, priority: 'normal', blocks: [], ...over });
const planned = () => { const s = defaultState(); s.tasks = [task()]; reflow(s, TODAY, 9 * 60); return s; };

test('re-fitting the week does not look like an edit', () => {
  const s = planned();
  assert.ok(s.tasks[0].blocks.length >= 2);
  const before = hash(toRows(s).get('task:a'));
  s.settings.capOff = 60; // a different fit
  reflow(s, TODAY, 9 * 60);
  assert.equal(hash(toRows(s).get('task:a')), before);
});

test('ticked, pinned and past blocks are synced; automatic future ones are not', () => {
  const s = planned();
  const [b1, b2] = s.tasks[0].blocks;
  b1.done = true;
  b2.pinned = true;
  const row = toRows(s).get('task:a');
  assert.deepEqual(row.blocks.map((b) => b.id), [b1.id, b2.id]);
  // time passes: an unticked block becomes part of the record (it waits in the review)
  const s2 = planned();
  const first = s2.tasks[0].blocks[0];
  reflow(s2, first.date, first.end + 1);
  assert.ok(toRows(s2).get('task:a').blocks.some((b) => b.id === first.id && b.kept));
});

test('the AI key stays on the device; the theme syncs', () => {
  const s = defaultState();
  s.settings.aiKey = 'sk-ant-secret';
  const synced = toRows(s).get('settings:main');
  assert.equal(synced.aiKey, undefined);
  s.settings.theme = 'dark';
  assert.equal(toRows(s).get('settings:main').theme, 'dark');
  const other = defaultState();
  other.settings.aiKey = 'mine';
  applyRecord(other, 'settings', 'main', { ...synced, capWork: 90 });
  assert.equal(other.settings.aiKey, 'mine');
  assert.equal(other.settings.capWork, 90);
});

test('only changed on the other device: the cloud copy wins', () => {
  const remote = { ...cleanTask(task()), name: 'Audit v2' };
  assert.equal(mergeRecord('task', cleanTask(task()), remote, undefined, TODAY).name, 'Audit v2');
});

test('changed on both: later wins, but ticks from either side survive', () => {
  const blk = { id: 'a-1', date: TODAY, start: NOON, end: NOON + 60, pinned: true };
  const phone = cleanTask(task({ blocks: [{ ...blk, done: true, doneOn: TODAY }] }));
  const ipad = cleanTask(task({ name: 'Shoulder audit', blocks: [blk, { id: 'a-2', date: '2026-11-24', start: NOON, end: NOON + 30, pinned: true }] }));
  const merged = mergeRecord('task', phone, ipad, '2026-11-23T08:00:00Z', '2026-11-23T09:00:00Z');
  assert.equal(merged.name, 'Shoulder audit');
  assert.equal(merged.blocks.find((b) => b.id === 'a-1').done, true);
  assert.equal(merged.blocks.length, 2);
});

test('habit ticks and pinned slots from two devices are added together', () => {
  const h = { id: 'h', name: 'Gym', minutes: 45, days: [1, 3, 5] };
  const merged = mergeRecord('habit',
    { ...h, log: { '2026-11-23': true }, placed: { '2026-11-27': { start: 600, end: 645, pinned: true } } },
    { ...h, log: { '2026-11-25': true } }, '2026-11-25T07:00:00Z', '2026-11-25T08:00:00Z');
  assert.deepEqual(Object.keys(merged.log).sort(), ['2026-11-23', '2026-11-25']);
  assert.ok(merged.placed['2026-11-27'].pinned);
});

test('deleted on another device, untouched here: it goes', () => {
  assert.equal(mergeRecord('task', cleanTask(task()), undefined, undefined, TODAY), undefined);
});

test('arriving changes keep this device’s own placements', () => {
  const s = planned();
  const ids = s.tasks[0].blocks.map((b) => b.id);
  const incoming = { ...cleanTask(s.tasks[0]), priority: 'high' };
  assert.equal(applyRecord(s, 'task', 'a', incoming), true);
  assert.deepEqual(s.tasks[0].blocks.map((b) => b.id), ids);
  assert.equal(s.tasks[0].priority, 'high');
});

test('a new task from another device is added and can be planned', () => {
  const s = defaultState();
  const t = cleanTask(task({ id: 'b' }));
  assert.equal(applyRecord(s, 'task', 'b', t), true);
  reflow(s, TODAY, 9 * 60);
  assert.ok(s.tasks[0].blocks.length > 0);
  assert.equal(applyRecord(s, 'task', 'b', t), false, 'applying the same thing twice changes nothing');
});

test('jobs sync as their own records; a tick on either device wins', async () => {
  const { toRows, mergeRecord, applyRecord } = await import('../js/sync-merge.js');
  const st = { tasks: [], habits: [], jobs: [{ id: 'j', text: 'Post', date: '2026-12-08' }], settings: {}, days: {}, body: {} };
  assert.ok(toRows(st).has('job:j'));
  const merged = mergeRecord('job', { id: 'j', text: 'Post (renamed)', date: '2026-12-08' }, { id: 'j', text: 'Post', date: '2026-12-08', done: true, doneOn: '2026-12-08' }, '2026-12-08T10:00:00Z', '2026-12-08T09:00:00Z');
  assert.equal(merged.done, true);
  assert.equal(merged.text, 'Post (renamed)');
  const fresh = { tasks: [], habits: [], settings: {}, days: {}, body: {} };
  assert.equal(applyRecord(fresh, 'job', 'k', { id: 'k', text: 'New', date: '2026-12-09' }), true);
  assert.equal(fresh.jobs[0].text, 'New');
  assert.equal(applyRecord(fresh, 'job', 'k', undefined), true);
  assert.equal(fresh.jobs.length, 0);
});

test('signing in on a new device keeps your synced settings over its defaults', () => {
  const fresh = { calMax: 1800, gymTarget: 3, calendars: [], theme: 'auto', onlyHere: 1 };
  const cloud = { calMax: 1650, gymTarget: 4, calendars: [{ id: 'r', url: 'https://x', name: 'Rota' }], theme: 'dark' };
  const out = firstSettings(fresh, cloud);
  assert.equal(out.calMax, 1650);
  assert.equal(out.gymTarget, 4);
  assert.equal(out.calendars.length, 1);
  assert.equal(out.theme, 'dark');
  assert.equal(out.onlyHere, 1);
});
