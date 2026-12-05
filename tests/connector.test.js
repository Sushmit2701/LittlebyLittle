import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleHttp } from '../supabase/functions/chunker-mcp/server.js';
import { defaultState } from '../js/store.js';
import { starterHabits } from '../js/life.js';
import { buildChunks } from '../js/scheduler.js';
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
  for (const h of starterHabits('2026-11-01')) db.rows.set(`habit:${h.id}`, { kind: 'habit', id: h.id, data: h });
  const t = { id: 'audit', name: 'Shoulder audit', deadline: '2026-12-09', totalMinutes: 60, chunkSize: 30, priority: 'normal', createdAt: '2026-12-06', tint: 'pink', chunks: buildChunks(60, 30) };
  db.rows.set('task:audit', { kind: 'task', id: 'audit', data: cleanTask(t) });
}

let n = 0;
async function call(db, method, params, key = KEY) {
  const req = new Request(`https://x.supabase.co/functions/v1/chunker-mcp/${key}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method, params }),
  });
  const res = await handleHttp(req, { db, now: () => NOW });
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
  assert.ok(init.body.result.instructions.includes('One Thing'));
  assert.equal((await call(db, 'notifications/initialized')).status, 202);
  const list = await call(db, 'tools/list');
  assert.deepEqual(list.body.result.tools.map((t) => t.name), ['get_day', 'preview_day_plan', 'save_day_plan', 'add_task', 'update_task', 'log_checkin', 'mark_done', 'get_progress']);
  for (const t of list.body.result.tools) assert.equal(t.inputSchema.type, 'object');
});

test('a wrong or missing key is refused', async () => {
  const db = fakeDb();
  assert.equal((await call(db, 'tools/list', {}, 'chk_' + 'cd'.repeat(24))).status, 401);
  assert.equal((await call(db, 'tools/list', {}, 'nope')).status, 401);
});

test('a morning with Claude: read, preview, save, check in, tick off', async () => {
  const db = fakeDb();
  seed(db);
  const day = (await tool(db, 'get_day')).content[0].text;
  assert.match(day, /today \(Monday 7 December\), time now 06:45/);
  assert.match(day, /Shoulder audit · Part 1 of 2/);
  assert.match(day, /Make my bed/);
  assert.match(day, /This is a usual work day/);

  const args = {
    items: [
      { text: 'Finish the audit data', kind: 'one', minutes: 45 },
      { text: 'Email the rota coordinator', kind: 'important', minutes: 20, at: '12:30' },
      { text: 'Buy oats', kind: 'small' },
      { text: 'Watch a film', kind: 'fun' },
    ],
    busy: [{ label: 'Dentist', from: '17:30', to: '18:30' }],
  };
  const preview = (await tool(db, 'preview_day_plan', args)).content[0].text;
  assert.match(preview, /07:00–07:45 {2}Finish the audit data ⭐ One Thing/);
  assert.match(preview, /08:00–17:00 {2}Work \(fixed\)/, 'work assumed on a usual work day');
  assert.match(preview, /12:30–12:50 {2}Email the rota coordinator/, 'pinned to lunch');
  assert.ok(!db.rows.has('day:2026-12-07'), 'preview saves nothing');

  const saved = (await tool(db, 'save_day_plan', args)).content[0].text;
  assert.match(saved, /^Saved\./);
  const dayRow = db.rows.get('day:2026-12-07').data;
  assert.equal(dayRow.todos.length, 4);
  assert.equal(dayRow.plan.via, 'claude');
  assert.ok(dayRow.plan.blocks.some((b) => b.kind === 'fun'));

  const chk = (await tool(db, 'log_checkin', { gym: true, calories_under: true, weight_kg: 75.24, body_fat: 18.3 })).content[0].text;
  assert.match(chk, /gym ✓, stayed under 1800, weight 75.2 kg, body fat 18.3%/);

  const done = (await tool(db, 'mark_done', { things: ['the bed', 'audit', 'oats', 'learn Japanese'] })).content[0].text;
  assert.match(done, /Ticked: Make my bed; Finish the audit data; Buy oats/);
  assert.match(done, /Couldn't find: learn Japanese/);
  assert.equal(db.rows.get('habit:starter-bed').data.log['2026-12-07'], true);

  // the app picks all of this up through its normal sync
  const app = defaultState();
  for (const r of db.rows.values()) applyRecord(app, r.kind, r.id, r.data);
  assert.equal(app.days['2026-12-07'].gym, true);
  assert.equal(app.days['2026-12-07'].cal, 'in');
  assert.equal(app.body['2026-12-07'].kg, 75.2);
  assert.ok(app.days['2026-12-07'].todos.find((t) => t.text === 'Buy oats').done);
  assert.ok(app.days['2026-12-07'].plan.blocks.length > 5);
});

test('add a task and see progress', async () => {
  const db = fakeDb();
  seed(db);
  const added = (await tool(db, 'add_task', { name: 'Portfolio reflection', deadline: '2026-12-20', minutes: 180 })).content[0].text;
  assert.match(added, /Added "Portfolio reflection" \(due Sunday 20 December\): 6 chunks of up to 30 min/);
  const row = [...db.rows.values()].find((r) => r.kind === 'task' && r.data.name === 'Portfolio reflection');
  assert.equal(row.data.chunks.length, 6);
  assert.ok(row.data.chunks.every((c) => !('date' in c)), 'chunk dates are worked out on each device');
  const prog = (await tool(db, 'get_progress')).content[0].text;
  assert.match(prog, /Consistency over 4 weeks: \d+%\. Pip the mouse is at/);
  assert.match(prog, /Make my bed \(Home\)/);
});

test('bad input comes back as a friendly tool error, not a crash', async () => {
  const db = fakeDb();
  seed(db);
  const r = await tool(db, 'save_day_plan', { items: [{ text: 'x', kind: 'urgent' }] });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /kind must be one of/);
});

test('change a task: deadline, time, and removing it', async () => {
  const db = fakeDb();
  seed(db);
  const moved = (await tool(db, 'update_task', { task: 'audit', deadline: '2026-12-14', minutes: 90 })).content[0].text;
  assert.match(moved, /Updated "Shoulder audit": deadline Monday 14 December, 90 minutes in total\. 3 chunk\(s\) left/);
  assert.equal(db.rows.get('task:audit').data.chunks.length, 3);
  assert.equal(db.rows.get('task:audit').data.deadline, '2026-12-14');
  assert.match((await tool(db, 'update_task', { task: 'nonexistent thing' })).content[0].text, /Couldn't find/);
  assert.match((await tool(db, 'update_task', { task: 'shoulder', remove: true })).content[0].text, /Removed "Shoulder audit"/);
  assert.ok(!db.rows.has('task:audit'));
});

test('an anytime habit is only planned when asked, and then counts as the habit', async () => {
  const db = fakeDb();
  seed(db);
  db.rows.set('habit:meta', { kind: 'habit', id: 'meta', data: { id: 'meta', name: 'Meta-analysis course', area: 'study', days: [], minutes: 30, since: '2026-11-01', log: {} } });
  const day = (await tool(db, 'get_day')).content[0].text;
  assert.match(day, /Anytime habits[^\n]*\n- Meta-analysis course \(30 min, not done yet/);
  const plain = (await tool(db, 'preview_day_plan', { items: [{ text: 'Audit data', kind: 'one' }] })).content[0].text;
  assert.ok(!/Meta-analysis/.test(plain), 'not added by itself');
  await tool(db, 'save_day_plan', { items: [{ text: 'Audit data', kind: 'one' }, { text: 'meta-analysis course', kind: 'important', at: '19:00' }] });
  const plan = db.rows.get('day:2026-12-07').data.plan;
  const block = plan.blocks.find((b) => b.ref === 'meta');
  assert.equal(block.type, 'habit');
  assert.equal(block.start, 19 * 60);
  assert.ok(!db.rows.get('day:2026-12-07').data.todos.some((t) => /meta/i.test(t.text)), 'not a duplicate to-do');
  assert.match((await tool(db, 'mark_done', { things: ['meta analysis'] })).content[0].text, /Ticked: Meta-analysis course/);
});
