import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleHttp } from '../supabase/functions/chunker-mcp/server.js';
import { defaultState } from '../js/store.js';
import { reflow } from '../js/calendar.js';
import { cleanTask, applyRecord, syncedSettings } from '../js/sync-merge.js';

const KEY = 'chk_' + 'ab'.repeat(24);
const NOW = new Date('2026-12-07T06:45:00Z'); // Monday 06:45 in London

// a stand-in for the database functions: rows belong to whoever holds the key
function fakeDb() {
  const rows = new Map();
  return {
    rows,
    check: async (k) => { if (k !== KEY) throw new Error('Unknown connector key'); return true; },
    read: async (k) => { if (k !== KEY) throw new Error('Unknown connector key'); return [...rows.values()]; },
    write: async (k, list) => {
      if (k !== KEY) throw new Error('Unknown connector key');
      for (const r of list) { if (r.deleted) rows.delete(`${r.kind}:${r.id}`); else rows.set(`${r.kind}:${r.id}`, JSON.parse(JSON.stringify(r))); }
      return list.length;
    },
  };
}

function seed(db) {
  const s = defaultState();
  db.rows.set('settings:main', { kind: 'settings', id: 'main', data: { ...syncedSettings(s.settings), startersAdded: true } });
  const gym = { id: 'gym', name: 'Gym', minutes: 60, days: [1, 3, 5], log: {}, placed: {}, area: 'health', since: '2026-11-01' };
  const course = { id: 'course', name: 'Meta-analysis course', minutes: 45, days: [], log: {}, placed: {}, area: 'study', since: '2026-11-01' };
  for (const h of [gym, course]) db.rows.set(`habit:${h.id}`, { kind: 'habit', id: h.id, data: h });
  const t = { id: 'audit', name: 'Shoulder audit', deadline: '2026-12-09', totalMinutes: 60, minBlock: 30, maxBlock: 120, priority: 'normal', createdAt: '2026-12-06', tint: 'pink', blocks: [] };
  db.rows.set('task:audit', { kind: 'task', id: 'audit', data: cleanTask(t) });
}

let n = 0;
let calendars = null;
async function call(db, method, params, key = KEY) {
  const req = new Request(`https://x.supabase.co/functions/v1/chunker-mcp/${key}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method, params }),
  });
  const res = await handleHttp(req, { db, now: () => NOW, fetchCalendars: calendars || undefined });
  return { status: res.status, body: res.status === 202 ? null : await res.json() };
}
const tool = async (db, name, args = {}) => {
  const r = await call(db, 'tools/call', { name, arguments: args });
  assert.equal(r.status, 200);
  return r.body.result;
};

test('speaks MCP: initialize, notifications, tools/list', async () => {
  const db = fakeDb();
  const init = await call(db, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude' } });
  assert.equal(init.body.result.protocolVersion, '2025-06-18');
  assert.ok(init.body.result.instructions.includes('Reclaim'));
  assert.equal((await call(db, 'notifications/initialized')).status, 202);
  const list = await call(db, 'tools/list');
  assert.deepEqual(list.body.result.tools.map((t) => t.name), ['get_day', 'get_week', 'add_task', 'add_job', 'update_job', 'update_task', 'move_block', 'add_busy', 'mark_done', 'reschedule', 'log_checkin', 'get_progress']);
  for (const t of list.body.result.tools) assert.equal(t.inputSchema.type, 'object');
});

test('a wrong or missing key is refused', async () => {
  const db = fakeDb();
  assert.equal((await call(db, 'tools/list', {}, 'chk_' + 'cd'.repeat(24))).status, 401);
  assert.equal((await call(db, 'tools/list', {}, 'nope')).status, 401);
});

test('reads the day with the rota, and places around shifts', async () => {
  const db = fakeDb();
  seed(db);
  db.rows.get('settings:main').data.calendars = [{ id: 'c', name: 'Rota', url: 'https://example.com/rota.ics' }];
  calendars = async (urls, { from, to }) => {
    assert.deepEqual(urls, ['https://example.com/rota.ics']);
    assert.ok(from < '2026-12-07' && to > '2026-12-30');
    return { events: [{ date: '2026-12-07', start: 480, end: 1020, title: 'Theatre', allDay: false }, { date: '2026-12-08', start: 480, end: 1200, title: 'Long day', allDay: false }], results: [{ ok: true }] };
  };
  try {
    const day = (await tool(db, 'get_day')).content[0].text;
    assert.match(day, /today \(Monday 7 December\), time now 06:45/);
    assert.match(day, /08:00–17:00 Theatre \(rota/);
    assert.match(day, /Check-in habits[^]*- Gym/);
    assert.match(day, /Shoulder audit: due Wed 9 Dec/);
    const blk = day.match(/(\d\d:\d\d)–(\d\d:\d\d) Shoulder audit/);
    assert.ok(blk && blk[1] >= '17:30', 'task goes after the shift, with a gap');
    const week = (await tool(db, 'get_week')).content[0].text;
    assert.match(week, /Long day/);
    assert.ok(!db.rows.get('task:audit').data.blocks.length, 'reading writes nothing');
  } finally { calendars = null; }
});

test('add a task, move it, tick it, check in', async () => {
  const db = fakeDb();
  seed(db);
  const add = (await tool(db, 'add_task', { name: 'ST3 application', deadline: '2026-12-11', minutes: 180, priority: 'high' })).content[0].text;
  assert.match(add, /Added "ST3 application" \(3 h, due Friday 11 December\)\. Planned: /);
  const row = [...db.rows.values()].find((r) => r.kind === 'task' && r.data.name === 'ST3 application');
  assert.equal(row.data.blocks.length, 0, 'automatic placements are not stored (each device works them out)');

  const mv = (await tool(db, 'move_block', { what: 'ST3', date: '2026-12-08', at: '14:00' })).content[0].text;
  assert.match(mv, /Pinned "ST3 application" to tomorrow \(Tuesday 8 December\) 14:00/);
  const pinned = db.rows.get(`task:${row.id}`).data.blocks;
  assert.equal(pinned.length, 1);
  assert.deepEqual([pinned[0].date, pinned[0].start, pinned[0].pinned], ['2026-12-08', 840, true]);

  const busy = (await tool(db, 'add_busy', { date: '2026-12-08', from: '13:30', to: '15:00', label: 'Dentist' })).content[0].text;
  assert.match(busy, /Blocked tomorrow .*13:30–15:00 \(Dentist\)/);
  assert.match(busy, /ST3 application is pinned at that time/);

  const done = (await tool(db, 'mark_done', { date: '2026-12-08', things: ['ST3', 'gym', 'learn Japanese'] })).content[0].text;
  assert.match(done, /Ticked: ST3 application \(14:00/);
  assert.match(done, /Gym/);
  assert.match(done, /Couldn't find: learn Japanese/);
  assert.ok(db.rows.get(`task:${row.id}`).data.blocks[0].done);
  assert.ok(db.rows.get('habit:gym').data.log['2026-12-08']);

  const chk = (await tool(db, 'log_checkin', { gym: true, calories_under: true, weight_kg: 75.24, body_fat: 18.3 })).content[0].text;
  assert.match(chk, /gym ✓, stayed under 1800, weight 75.2 kg, body fat 18.3%/);
  const prog = (await tool(db, 'get_progress')).content[0].text;
  assert.match(prog, /Gym: 1 of 3 this week/);
  assert.match(prog, /Productivity meter this week: \d+\/100/);
  assert.match(prog, /ST3 application: due Fri 11 Dec, 2 h of 3 h done|ST3 application: due Fri 11 Dec, 1 h of 3 h done/);
});

test('a missed block waits, then reschedule finds new time', async () => {
  const db = fakeDb();
  seed(db);
  const t = db.rows.get('task:audit').data;
  t.blocks = [{ id: 'audit-old', date: '2026-12-06', start: 600, end: 630, kept: true }];
  const day = (await tool(db, 'get_day')).content[0].text;
  assert.match(day, /Waiting for the user to decide[^]*Shoulder audit: Yesterday 10:00–10:30/);
  const r = (await tool(db, 'reschedule', { task: 'audit' })).content[0].text;
  assert.match(r, /Rescheduled 1 missed block\(s\) of "Shoulder audit"\. Now planned: /);
  assert.equal(db.rows.get('task:audit').data.blocks.length, 0);
});

test('bad input comes back as a friendly tool error, not a crash', async () => {
  const db = fakeDb();
  seed(db);
  const r = await tool(db, 'add_task', { name: 'x', deadline: 'next week', minutes: 30 });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /deadline must be YYYY-MM-DD/);
  const m = await tool(db, 'move_block', { what: 'audit', date: '2026-12-08', at: '2pm' });
  assert.match(m.content[0].text, /at must be HH:MM/);
});

test('change a task: deadline, time, and removing it', async () => {
  const db = fakeDb();
  seed(db);
  const u = (await tool(db, 'update_task', { task: 'shoulder', deadline: '2026-12-14', minutes: 120 })).content[0].text;
  assert.match(u, /Updated "Shoulder audit": deadline Monday 14 December, 2 h in total\. Planned: /);
  assert.equal(db.rows.get('task:audit').data.totalMinutes, 120);
  assert.match((await tool(db, 'update_task', { task: 'nothing like it' })).content[0].text, /Couldn't find/);
  assert.match((await tool(db, 'update_task', { task: 'audit', remove: true })).content[0].text, /Removed "Shoulder audit"/);
  assert.ok(!db.rows.has('task:audit'));
});

test('an anytime habit is only placed when asked', async () => {
  const db = fakeDb();
  seed(db);
  const day = (await tool(db, 'get_day')).content[0].text;
  assert.match(day, /Anytime habits[^]*Meta-analysis course \(45 min, not done yet\)/);
  assert.doesNotMatch(day, /\d\d:\d\d–\d\d:\d\d Meta-analysis/);
  const mv = (await tool(db, 'move_block', { what: 'meta analysis', date: '2026-12-09', at: '19:00' })).content[0].text;
  assert.match(mv, /Meta-analysis course: .*19:00–19:45/);
  assert.deepEqual(db.rows.get('habit:course').data.placed['2026-12-09'], { start: 1140, end: 1185, pinned: true });
  const app = defaultState();
  for (const r of db.rows.values()) applyRecord(app, r.kind, r.id, r.data);
  reflow(app, '2026-12-07', 405);
  assert.ok(app.habits.find((h) => h.id === 'course').placed['2026-12-09'].pinned);
});

test('jobs: add one, it shows in the day, carries over, and ticks off', async () => {
  const db = fakeDb();
  seed(db);
  let r = await tool(db, 'add_job', { text: 'Submit ISCP for Miss P', where: 'work' });
  assert.match(r.content[0].text, /Job added for today/);
  r = await tool(db, 'add_job', { text: 'Post the forms', date: '2026-12-07', at: '19:30', minutes: 5 });
  assert.match(r.content[0].text, /19:30/);
  const day = (await tool(db, 'get_day')).content[0].text;
  assert.match(day, /Jobs \(checklist/);
  assert.match(day, /Submit ISCP for Miss P \(work\)/);
  assert.match(day, /19:30–19:35 Post the forms \(job at a set time\)/);
  // an unticked job from an earlier day carries over to today
  const old = { id: 'old', text: 'Charge the car', date: '2026-12-05', createdAt: '2026-12-05' };
  db.rows.set('job:old', { kind: 'job', id: 'old', data: old });
  assert.match((await tool(db, 'get_day')).content[0].text, /Charge the car \(carried over from Sat 5 Dec\)/);
  r = await tool(db, 'mark_done', { things: ['charge car', 'iscp'] });
  assert.match(r.content[0].text, /Charge the car \(job\)/);
  assert.equal(db.rows.get('job:old').data.done, true);
  assert.equal(db.rows.get('job:old').data.date, '2026-12-07');
  r = await tool(db, 'update_job', { job: 'post forms', date: '2026-12-08', at: 'none' });
  assert.match(r.content[0].text, /tomorrow/);
  assert.equal(db.rows.get([...db.rows.keys()].find((k) => db.rows.get(k).data?.text === 'Post the forms')).data.at, undefined);
});

test('jobs: Claude can colour a job red, orange or green, from the field or from the words', async () => {
  const db = fakeDb();
  seed(db);
  const a = (await tool(db, 'add_job', { text: 'Chase the MRI report', priority: 'red' })).content[0].text;
  assert.match(a, /\(red: urgent\)/);
  const b = (await tool(db, 'add_job', { text: 'Charge the car, green light' })).content[0].text;
  assert.match(b, /Charge the car \(green: can wait\)/);
  const c = (await tool(db, 'update_job', { job: 'MRI', priority: 'orange' })).content[0].text;
  assert.match(c, /orange: soon/);
  const day = (await tool(db, 'get_day', {})).content[0].text;
  assert.match(day, /Chase the MRI report \[orange: soon\]/);
});

test('Claude logs alcohol and exercise for the Body tab', async () => {
  const db = fakeDb();
  seed(db);
  const r = (await tool(db, 'log_checkin', { date: '2026-12-06', alcohol: true, exercise: true })).content[0].text;
  assert.match(r, /alcohol, exercise ✓/);
  assert.deepEqual(db.rows.get('day:2026-12-06').data, { alcohol: true, exercise: true });
  const day = (await tool(db, 'get_day', { date: '2026-12-06' })).content[0].text;
  assert.match(day, /Body tab habits logged for this day: exercise, alcohol/);
  await tool(db, 'log_checkin', { date: '2026-12-06', alcohol: false });
  assert.equal(db.rows.get('day:2026-12-06').data.alcohol, undefined);
});
