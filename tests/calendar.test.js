import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultState } from '../js/store.js';
import { reflow, itemsOn, reviewItems, taskLeft, freeOn, busyOn, dayWindow, upgradeTask, toMin, jobsFor, clashesOn } from '../js/calendar.js';
import { parseICS } from '../js/icsparse.js';

const MON = '2026-12-07';
const ICS = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VTIMEZONE
TZID:Europe/London
END:VTIMEZONE
BEGIN:VEVENT
UID:a1
SUMMARY:Theatre
DTSTART;TZID=Europe/London:20261207T080000
DTEND;TZID=Europe/London:20261207T180000
END:VEVENT
BEGIN:VEVENT
UID:a2
SUMMARY:Night shift
DTSTART:20261209T200000Z
DTEND:20261210T083000Z
END:VEVENT
BEGIN:VEVENT
UID:a3
SUMMARY:Annual leave
DTSTART;VALUE=DATE:20261214
DTEND;VALUE=DATE:20261216
END:VEVENT
BEGIN:VEVENT
UID:a4
SUMMARY:Weekly clinic
DTSTART;TZID=Europe/London:20261208T090000
DTEND;TZID=Europe/London:20261208T130000
RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=3
EXDATE;TZID=Europe/London:20261215T090000
END:VEVENT
BEGIN:VEVENT
UID:a5
SUMMARY:Cancelled
STATUS:CANCELLED
DTSTART:20261211T090000Z
DTEND:20261211T100000Z
END:VEVENT
BEGIN:VEVENT
UID:a6
SUMMARY:Long day\\, ward 4
DTSTART;TZID=Europe/London:20261212T080000
DURATION:PT12H30M
END:VEVENT
END:VCALENDAR`;

test('reads a rota file: zones, nights split at midnight, all-day labels, repeats, exceptions, cancellations', () => {
  const ev = parseICS(ICS, { from: MON, to: '2026-12-31', tz: 'Europe/London' });
  const at = (d) => ev.filter((e) => e.date === d).map((e) => `${e.title} ${e.allDay ? 'all day' : `${e.start}-${e.end}`}`);
  assert.deepEqual(at('2026-12-07'), ['Theatre 480-1080']);
  assert.deepEqual(at('2026-12-08'), ['Weekly clinic 540-780']);
  assert.deepEqual(at('2026-12-09'), ['Night shift 1200-1440']);
  assert.deepEqual(at('2026-12-10'), ['Night shift 0-510']);
  assert.deepEqual(at('2026-12-11'), []); // cancelled
  assert.deepEqual(at('2026-12-12'), ['Long day, ward 4 480-1230']);
  assert.deepEqual(at('2026-12-14'), ['Annual leave all day']);
  assert.deepEqual(at('2026-12-15'), ['Annual leave all day']); // and the clinic that day was an exception
  assert.deepEqual(at('2026-12-22'), ['Weekly clinic 540-780']);
  assert.deepEqual(at('2026-12-29'), []); // COUNT=3 ended
});

test('summer time: a 09:00 London event in July stays at 09:00', () => {
  const ev = parseICS('BEGIN:VEVENT\nDTSTART;TZID=Europe/London:20270705T090000\nDTEND;TZID=Europe/London:20270705T100000\nSUMMARY:x\nEND:VEVENT', { from: '2027-07-01', to: '2027-07-31' });
  assert.equal(ev[0].start, 540);
  const z = parseICS('BEGIN:VEVENT\nDTSTART:20270705T080000Z\nDTEND:20270705T090000Z\nSUMMARY:z\nEND:VEVENT', { from: '2027-07-01', to: '2027-07-31' });
  assert.equal(z[0].start, 540, 'UTC 08:00 is 09:00 in London in July');
});

const events = parseICS(ICS, { from: MON, to: '2026-12-31', tz: 'Europe/London' });
const task = (over = {}) => ({ id: 'st3', name: 'ST3 application', deadline: '2026-12-09', totalMinutes: 180, minBlock: 30, maxBlock: 120, priority: 'normal', blocks: [], ...over });

test('time windows: weekdays from 08:00, Fri and Sat until midnight', () => {
  const s = defaultState();
  assert.deepEqual(dayWindow(s.settings, MON), [480, 1320]);
  assert.deepEqual(dayWindow(s.settings, '2026-12-11'), [480, 1440]);
  assert.deepEqual(dayWindow(s.settings, '2026-12-13'), [540, 1320]);
});

test('after a night shift nothing is placed before 14:00', () => {
  const s = defaultState();
  assert.ok(busyOn(s, '2026-12-10', events).some((b) => b.label === 'Sleep after nights' && b.end === 840));
  const free = freeOn(s, '2026-12-10', events, MON, 0);
  assert.ok(free.every(([a]) => a >= 840));
});

test('tasks fit around shifts, before the deadline, in blocks of 30 min to 2 h', () => {
  const s = defaultState();
  s.tasks = [task()];
  reflow(s, MON, 7 * 60, events);
  const t = s.tasks[0];
  assert.equal(taskLeft(t), 0);
  for (const b of t.blocks) {
    assert.ok(b.date < '2026-12-09', 'finishes a day early');
    assert.ok(b.end - b.start >= 30 && b.end - b.start <= 120);
    for (const e of events.filter((x) => x.date === b.date && !x.allDay)) assert.ok(b.end <= e.start - 30 || b.start >= e.end + 30, `${b.date} ${b.start} clashes with ${e.title}`);
  }
  assert.ok(t.blocks.some((b) => b.date === MON && b.start >= 18 * 60 + 30), 'evening after theatre');
});

test('ticked, pinned and past blocks stay; only the rest moves', () => {
  const s = defaultState();
  s.tasks = [task({ totalMinutes: 240, deadline: '2026-12-13', blocks: [
    { id: 'p', date: '2026-12-11', start: 600, end: 660, pinned: true },
    { id: 'd', date: MON, start: 420, end: 450, done: true },
    { id: 'm', date: '2026-12-06', start: 600, end: 660 }, // yesterday, not ticked
  ] })];
  reflow(s, MON, 13 * 60, events);
  const ids = s.tasks[0].blocks.map((b) => b.id);
  assert.ok(ids.includes('p') && ids.includes('d') && ids.includes('m'));
  assert.equal(taskLeft(s.tasks[0]), 0);
  // the untouched future blocks are placed again, not on top of the pinned one
  const fri = s.tasks[0].blocks.filter((b) => b.date === '2026-12-11');
  for (const b of fri) if (b.id !== 'p') assert.ok(b.start >= 670 || b.end <= 590);
});

test('a block whose time passed without a tick waits in the review', () => {
  const s = defaultState();
  s.tasks = [task({ blocks: [{ id: 'm', date: '2026-12-06', start: 600, end: 660 }] })];
  const r = reviewItems(s, MON, 9 * 60);
  assert.equal(r.length, 1);
  assert.equal(r[0].block.id, 'm');
});

test('days are not overloaded: a work day holds at most 2 h of tasks', () => {
  const s = defaultState();
  s.tasks = [task({ id: 'a', totalMinutes: 300, deadline: '2026-12-20' }), task({ id: 'b', totalMinutes: 300, deadline: '2026-12-20' })];
  reflow(s, MON, 7 * 60, events);
  const mins = s.tasks.flatMap((t) => t.blocks).filter((b) => b.date === MON).reduce((a, b) => a + b.end - b.start, 0);
  assert.ok(mins <= 120, String(mins));
});

test('a task too big for the time left is reported, not crammed', () => {
  const s = defaultState();
  s.tasks = [task({ totalMinutes: 900, deadline: '2026-12-08' })];
  reflow(s, MON, 7 * 60, events);
  assert.ok(s.tasks[0].unplaced > 0);
});

test('set-day habits that want a time get a slot on their days; anytime habits only when added', () => {
  const s = defaultState();
  s.habits = [
    { id: 'gym', name: 'Gym', days: [1, 3, 5], minutes: 60, log: {}, since: '2026-12-01', timed: true },
    { id: 'meta', name: 'Meta-analysis course', days: [], minutes: 30, log: {}, since: '2026-12-01' },
  ];
  reflow(s, MON, 7 * 60, events);
  assert.ok(s.habits[0].placed[MON]);
  assert.ok(!s.habits[0].placed['2026-12-08'], 'not on a Tuesday');
  assert.deepEqual(s.habits[1].placed, {});
  const items = itemsOn(s, MON, events).map((i) => i.kind);
  assert.ok(items.includes('event') && items.includes('habit'));
});

test('habits ticked in Check-in take no calendar time', () => {
  const s = defaultState();
  s.habits = [{ id: 'p', name: 'Physio', days: [0, 1, 2, 3, 4, 5, 6], minutes: 20, log: {}, since: '2026-12-01' }];
  reflow(s, MON, 7 * 60, events);
  assert.deepEqual(s.habits[0].placed, {});
  assert.deepEqual(s.habits[0].missing, []);
  assert.ok(!itemsOn(s, MON, events).some((i) => i.kind === 'habit'));
});

test('old tasks keep their done work', () => {
  const t = upgradeTask({ id: 'x', name: 'Audit', deadline: MON, totalMinutes: 120, chunkSize: 30, chunks: [{ id: 'c1', minutes: 30, done: true, doneOn: '2026-12-05' }, { id: 'c2', minutes: 30 }] });
  assert.equal(t.blocks.length, 1);
  assert.ok(t.blocks[0].untimed && t.blocks[0].done);
  assert.equal(taskLeft(t), 90);
  assert.equal(t.chunks, undefined);
});

// ---------- v14: long shifts, far deadlines, jobs, clashes, habits with no room ----------
const longDays = (dates) => dates.map((date) => ({ date, start: 480, end: 1230, title: 'Long day', allDay: false }));

test('after a long shift only a little task time is placed (60 min by default)', () => {
  const s = defaultState();
  s.tasks.push({ id: 'a', name: 'A', deadline: '2026-12-09', totalMinutes: 120, minBlock: 30, maxBlock: 120, priority: 'normal', blocks: [] });
  reflow(s, MON, 17 * 60, longDays([MON, '2026-12-08', '2026-12-09']));
  const mon = s.tasks[0].blocks.filter((b) => b.date === MON).reduce((a, b) => a + b.end - b.start, 0);
  assert.ok(mon <= 60, `placed ${mon} min after a long day`);
});

test('a task due tomorrow still gets tomorrow when today is full', () => {
  const s = defaultState();
  s.tasks.push({ id: 'a', name: 'A', deadline: '2026-12-08', totalMinutes: 30, minBlock: 30, maxBlock: 120, priority: 'normal', blocks: [] });
  reflow(s, MON, 23 * 60, []);
  assert.equal(s.tasks[0].unplaced, 0);
  assert.equal(s.tasks[0].blocks[0].date, '2026-12-08');
});

test('a deadline weeks away goes in the week before it, not this weekend', () => {
  const s = defaultState();
  s.tasks.push({ id: 'los', name: 'LOS audit', deadline: '2026-12-31', totalMinutes: 240, minBlock: 30, maxBlock: 120, priority: 'normal', blocks: [] });
  reflow(s, MON, 9 * 60, []);
  assert.ok(s.tasks[0].blocks.every((b) => b.date >= '2026-12-24'), JSON.stringify(s.tasks[0].blocks.map((b) => b.date)));
  assert.equal(s.tasks[0].unplaced, 0);
});

test('jobs: carried over until ticked; a timed job takes its time on the calendar', () => {
  const s = defaultState();
  s.jobs = [
    { id: 'j1', text: 'Charge the car', date: '2026-12-05' },
    { id: 'j2', text: 'Done one', date: '2026-12-05', done: true, doneOn: '2026-12-05' },
    { id: 'j3', text: 'Call ward', date: MON, at: 18 * 60, minutes: 15 },
  ];
  assert.deepEqual(jobsFor(s, MON, MON).map((j) => j.id), ['j3', 'j1']);
  assert.deepEqual(jobsFor(s, '2026-12-05', MON).map((j) => j.id), ['j1', 'j2']);
  const it = itemsOn(s, MON, []).find((i) => i.kind === 'job');
  assert.equal(it.start, 18 * 60);
  assert.ok(freeOn(s, MON, [], MON, 8 * 60).every(([a, b]) => b <= 18 * 60 - 10 || a >= 18 * 60 + 25));
});

test('a pinned block on a shift is flagged; a habit with no room is listed, not dropped silently', () => {
  const s = defaultState();
  s.habits.push({ id: 'c', name: 'Course', minutes: 60, days: [], log: {}, placed: { [MON]: { start: 630, end: 690, pinned: true } } });
  s.habits.push({ id: 'g', name: 'Gym', minutes: 60, days: [1], log: {}, placed: {}, since: '2026-11-01', timed: true });
  const ev = [{ date: MON, start: 480, end: 1380, title: 'Long day', allDay: false }];
  reflow(s, MON, 7 * 60, ev);
  assert.deepEqual(clashesOn(s, MON, ev).map((c) => c.item.label), ['Course']);
  assert.ok(s.habits[1].missing.includes(MON));
});

test('a skipped habit slot is not drawn and not asked about', () => {
  const s = defaultState();
  s.habits.push({ id: 'g', name: 'Gym', minutes: 60, days: [1], log: {}, since: '2026-11-01', placed: { [MON]: { start: 480, end: 540, kept: true, skipped: true } } });
  reflow(s, '2026-12-08', 9 * 60, []);
  assert.equal(itemsOn(s, MON, []).filter((i) => i.kind === 'habit').length, 0);
  assert.equal(reviewItems(s, '2026-12-08', 9 * 60).length, 0);
});

test('jobs: your dragged order first, then red, orange, green; open ones keep stacking from earlier days', async () => {
  const { jobsFor } = await import('../js/calendar.js');
  const T = '2026-12-19';
  const s = { jobs: [
    { id: 'a', text: 'no colour', date: T },
    { id: 'b', text: 'green', date: T, pri: 'green' },
    { id: 'c', text: 'red', date: T, pri: 'red' },
    { id: 'd', text: 'old amber', date: '2026-12-17', pri: 'amber' },
    { id: 'e', text: 'done', date: T, done: true, doneOn: T, pri: 'red' },
  ] };
  assert.deepEqual(jobsFor(s, T, T).map((j) => j.id), ['c', 'd', 'a', 'b', 'e']);
  s.jobs.find((j) => j.id === 'b').rank = 0;
  s.jobs.find((j) => j.id === 'a').rank = 1;
  s.jobs.find((j) => j.id === 'c').rank = 2;
  s.jobs.find((j) => j.id === 'd').rank = 3;
  assert.deepEqual(jobsFor(s, T, T).map((j) => j.id), ['b', 'a', 'c', 'd', 'e']);
});
