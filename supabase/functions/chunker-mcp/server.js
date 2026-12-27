// Daily Chunker connector for Claude (an MCP server).
// Talk to Claude in the Claude app; Claude reads your week and adds tasks, moves blocks, ticks things
// off and logs check-ins straight into Daily Chunker, using the app's own calendar rules.
//
// Runtime-neutral: `handleHttp(request, { db })` works in Deno (Supabase Edge Functions) and Node (tests).
// `db` = { check(key), read(key) → rows, write(key, rows) }. In production these are key-checked database functions.
import { defaultState, uid } from './lib/store.js';
import * as D from './lib/dates.js';
import {
  AREAS, upgradeHabit, isAnytime, anytimeStats, habitMark, habitStreak, gymStreak, calStreak, bodySeries, range,
  consistency, campFor, CAMPS, votes,
} from './lib/life.js';
import { cleanTask, cleanHabit } from './lib/sync-merge.js';
import {
  reflow, itemsOn, reviewItems, taskLeft, taskDoneMinutes, visibleBlocks, upgradeTask, hhmm, toMin, isPast, jobsFor, clashesOn, splitPriority,
} from './lib/calendar.js';
import { fetchCalendars as fetchCalendarsDefault } from './lib/fetch-calendars.js';
import { weekTrend, activeStreak, level, noteLetGo } from './lib/meter.js';

const SERVER = { name: 'daily-chunker', version: '2.1.0' };
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const TINTS = ['pink', 'amber', 'green', 'blue', 'violet'];
const PRI_NAME = { red: 'red: urgent', amber: 'orange: soon', green: 'green: can wait' };
/** red / orange (amber) / green, or the words for them; anything else is no colour. */
const pickPri = (v) => splitPriority(`x ${v || ''}`).pri;

const INSTRUCTIONS = `Daily Chunker is the user's personal planner: a week calendar (like Reclaim). The user is a surgical registrar in the UK; their shifts come from their rota calendar. They want calm, small steps and no guilt.
Two kinds of things: JOBS are quick things for a day (work or home, e.g. "submit ISCP", "charge the car") with no time slot: a checklist the user ticks whenever, even at work. TASKS are bigger: they have a deadline and a total time; the app splits them into blocks (30 min to 2 h by default) and places them in free time before the deadline, around shifts. Blocks the user moves are pinned. Blocks whose time passed without a tick wait for the user: did it, reschedule, or drop.
How to help:
- When they talk about their day or week, call get_day (or get_week) first.
- Quick things for today/tomorrow (under ~30 min, or doable at work) → add_job (a time is optional). If they say red / red light / urgent, orange / soon, or green / green light / can wait, pass it as priority (red, orange, green): it colours the job's circle. Bigger things with a deadline → add_task (ask roughly how long it'll take if they didn't say). Fixed appointments → add_busy.
- If get_day says a task doesn't fit before its deadline, offer: make it a job, push the deadline, or drop it.
- "Do X tomorrow at 2" → move_block. "I did X" → mark_done. "I didn't get to X" → reschedule.
- Gym, calories (stayed under the limit or not), weight, body fat, alcohol, exercise → log_checkin. Log alcohol on the day they drank (the app compares the night after with nights without).
- Be warm and short. Never shame missed days; one miss never breaks a streak.`;

// ---------- the user's data ----------

function zonedNow(now, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: (+p.hour % 24) * 60 + +p.minute };
}

function buildState(rows) {
  const s = defaultState();
  for (const r of rows) {
    if (r.kind === 'settings') s.settings = { ...s.settings, ...r.data };
    else if (r.kind === 'task') s.tasks.push(upgradeTask(JSON.parse(JSON.stringify(r.data))));
    else if (r.kind === 'habit') s.habits.push({ placed: {}, ...r.data });
    else if (r.kind === 'day') s.days[r.id] = r.data;
    else if (r.kind === 'body') s.body[r.id] = r.data;
    else if (r.kind === 'job') (s.jobs ||= []).push(JSON.parse(JSON.stringify(r.data)));
  }
  s.jobs ||= [];
  for (const t of s.tasks) t.blocks ||= [];
  return s;
}

async function load(env) {
  const rows = await env.db.read(env.key);
  const state = buildState(rows);
  const tz = state.settings.timeZone || 'Europe/London';
  const z = zonedNow(env.now, tz);
  state.habits.forEach((h) => upgradeHabit(h, z.date));
  let events = [];
  let calNote = '';
  const links = (state.settings.calendars || []).map((c) => c.url).filter(Boolean);
  if (links.length) {
    try {
      const r = await (env.fetchCalendars || fetchCalendarsDefault)(links, { from: D.addDays(z.date, -7), to: D.addDays(z.date, 35), tz });
      events = r.events;
      const bad = r.results.filter((x) => !x.ok);
      if (bad.length) calNote = `(Couldn't read ${bad.length} calendar link(s): ${bad.map((x) => x.error).join('; ')})`;
    } catch (e) { calNote = `(Couldn't read the rota calendar: ${e.message})`; }
  }
  reflow(state, z.date, z.minutes, events); // places blocks exactly as the app does
  return { state, today: z.date, nowMin: z.minutes, tz, events, calNote };
}

const taskRow = (t) => ({ kind: 'task', id: t.id, data: cleanTask(t) });
const habitRow = (h) => ({ kind: 'habit', id: h.id, data: cleanHabit(h) });
const dayRow = (date, data) => ({ kind: 'day', id: date, data });
const jobRow = (j) => ({ kind: 'job', id: j.id, data: j });
const fmtDate = (d, today) => {
  const rel = D.fmtDay(d, today);
  return rel === 'Today' || rel === 'Tomorrow' || rel === 'Yesterday' ? `${rel.toLowerCase()} (${D.fmtLong(d)})` : D.fmtLong(d);
};
const nextBlock = (t, today, nowMin) => visibleBlocks(t).filter((b) => !b.done && !isPast(b, today, nowMin)).sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start)[0];
const openTasks = (s) => s.tasks.filter((t) => !t.archived && (taskLeft(t) > 0 || visibleBlocks(t).some((b) => !b.done))).sort((a, b) => a.deadline.localeCompare(b.deadline));

function pickDate(v, today, name = 'date') {
  if (!v) return today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error(`${name} must be YYYY-MM-DD`);
  return v;
}
function pickTime(v, name) {
  const m = String(v ?? '').match(/^(\d{1,2}):(\d{2})$/);
  if (!m || +m[1] > 24 || +m[2] > 59) throw new Error(`${name} must be HH:MM (24-hour)`);
  return Math.min(24 * 60, +m[1] * 60 + +m[2]);
}

function placements(t, today) {
  const vis = visibleBlocks(t).filter((b) => !b.done);
  if (!vis.length) return 'nothing left to place';
  return vis.map((b) => `${D.fmtDay(b.date, today)} ${hhmm(b.start)}–${hhmm(b.end)}${b.pinned ? ' (pinned)' : ''}`).join(', ');
}

// ---------- tools ----------

function dayLines(ctx, date) {
  const { state: s, today, nowMin, events } = ctx;
  const items = itemsOn(s, date, events);
  const out = [];
  for (const it of items) {
    if (it.kind === 'allday') { out.push(`- all day: ${it.label}`); continue; }
    const t = `${hhmm(it.start)}–${hhmm(it.end)}`;
    if (it.kind === 'event') out.push(`- ${t} ${it.label} (rota / calendar)`);
    else if (it.kind === 'busy') out.push(`- ${t} ${it.label} (busy)`);
    else if (it.kind === 'rest') out.push(`- ${t} kept free after a night shift`);
    else if (it.kind === 'task') {
      const st = it.block.done ? ' ✓ done' : isPast(it.block, today, nowMin) ? ' — time passed, not ticked' : '';
      out.push(`- ${t} ${it.label} (part ${it.part} of ${it.parts}, due ${D.fmtDay(it.task.deadline, today)}${it.block.pinned ? ', pinned' : ''})${st}`);
    } else if (it.kind === 'habit') out.push(`- ${t} ${it.label} (habit)${it.done ? ' ✓ done' : ''}`);
    else if (it.kind === 'job') out.push(`- ${t} ${it.label} (job at a set time)${it.done ? ' ✓ done' : ''}`);
  }
  for (const c of clashesOn(s, date, events)) if (!isPast(c.item.block || { date, end: c.item.end }, today, nowMin)) out.push(`  ⚠ ${c.item.label} overlaps ${c.with.label}: offer to move it`);
  return out;
}

function describeDay(ctx, date) {
  const { state: s, today, nowMin, tz, calNote } = ctx;
  const v = s.days[date] || {};
  const lines = [`Date: ${fmtDate(date, today)}${date === today ? `, time now ${hhmm(nowMin)} (${tz})` : ''}. ${calNote}`.trim()];
  const dl = dayLines(ctx, date);
  lines.push(dl.length ? `On the calendar:\n${dl.join('\n')}` : 'Nothing on the calendar this day.');
  if (date === today) {
    const rv = reviewItems(s, today, nowMin);
    if (rv.length) lines.push(`Waiting for the user to decide (past, not ticked; offer: did it / reschedule / drop, don't push):\n${rv.map((r) => r.kind === 'task' ? `- ${r.task.name}: ${D.fmtDay(r.block.date, today)} ${hhmm(r.block.start)}–${hhmm(r.block.end)}` : `- ${r.habit.name} (habit): ${D.fmtDay(r.date, today)}`).join('\n')}`);
  }
  const jobs = jobsFor(s, date, today);
  if (jobs.length) lines.push(`Jobs (checklist, no slot needed):\n${jobs.map((j) => `- ${j.done ? '✓ ' : ''}${j.text}${j.at != null ? ` at ${hhmm(j.at)}` : ''}${j.where ? ` (${j.where})` : ''}${j.pri && !j.done ? ` [${PRI_NAME[j.pri]}]` : ''}${!j.done && j.date < date ? ` (carried over from ${D.fmtDay(j.date, today)})` : ''}`).join('\n')}`);
  if (date === today) {
    const tight = s.tasks.filter((t) => t.unplaced > 0 && t.deadline <= D.addDays(today, 1));
    if (tight.length) lines.push(`Doesn't fit before its deadline (offer: make it a job, push the deadline, or drop):\n${tight.map((t) => `- ${t.name}: ${D.fmtMinutes(t.unplaced)} doesn't fit, due ${D.fmtDay(t.deadline, today)}`).join('\n')}`);
  }
  const wd = D.fromStr(date).getDay();
  const check = s.habits.filter((h) => !h.timed && !isAnytime(h) && h.days.includes(wd) && date >= (h.since || '0000'));
  if (check.length) lines.push(`Check-in habits (no time slot; the user ticks them whenever they're done, hold to skip):\n${check.map((h) => `- ${h.log?.[date] ? '✓ ' : h.skips?.[date] ? 'skipped: ' : ''}${h.name}`).join('\n')}`);
  const any = s.habits.filter(isAnytime);
  if (any.length) lines.push(`Anytime habits (placed only when the user asks, with move_block):\n${any.map((h) => { const a = anytimeStats(h, today); return `- ${h.name} (${h.minutes} min${a.last ? `, last done ${a.daysSince === 0 ? 'today' : `${a.daysSince} day(s) ago`}` : ', not done yet'})`; }).join('\n')}`);
  const target = s.settings.gymTarget || 3;
  const g = gymStreak(s, today, target);
  lines.push(`Gym: ${g.thisWeek} of ${target} this week${g.weeks ? `, ${g.weeks}-week streak` : ''}.${v.gym ? ' Logged for this day.' : ''}`);
  const ex = v.exercise ?? !!v.gym;
  if (ex || v.alcohol) lines.push(`Body tab habits logged for this day: ${[ex && 'exercise', v.alcohol && 'alcohol'].filter(Boolean).join(', ')}.`);
  lines.push(`Calories: limit ${s.settings.calMax || 1800}/day; ${v.cal === 'in' ? 'stayed under on this day' : v.cal === 'over' ? 'went over on this day' : 'not logged for this day'}; ${calStreak(s, today)}-day run.`);
  const kg = bodySeries(s, 'kg', today, 30);
  if (kg.length) lines.push(`Weight: latest ${kg[kg.length - 1].v} kg (${D.fmtDay(kg[kg.length - 1].d)}).`);
  const open = openTasks(s);
  if (open.length) lines.push(`Open tasks:\n${open.map(taskSummary(ctx)).join('\n')}`);
  return lines.join('\n\n');
}

const taskSummary = ({ today, nowMin }) => (t) => {
  const nb = nextBlock(t, today, nowMin);
  return `- ${t.name}: due ${D.fmtDay(t.deadline, today)}, ${D.fmtMinutes(taskDoneMinutes(t))} of ${D.fmtMinutes(t.totalMinutes)} done${nb ? `, next ${D.fmtDay(nb.date, today)} ${hhmm(nb.start)}` : ''}${t.unplaced ? `, ${D.fmtMinutes(t.unplaced)} doesn't fit before the deadline` : ''}${t.overdue ? ', deadline passed' : ''}`;
};

function describeWeek(ctx, start) {
  const { today, calNote } = ctx;
  const lines = [];
  for (let i = 0; i < 7; i++) {
    const d = D.addDays(start, i);
    const dl = dayLines(ctx, d);
    lines.push(`${fmtDate(d, today)}:\n${dl.length ? dl.join('\n') : '- free'}`);
  }
  return `${calNote ? `${calNote}\n\n` : ''}${lines.join('\n\n')}`;
}

const TOOLS = [
  {
    name: 'get_day',
    description: "Read a day from Daily Chunker: shifts from the rota, busy times, task blocks (with times, done or not), habits, things from earlier waiting for a decision, gym/calories/weight and open tasks. Call this first when the user talks about their day.",
    inputSchema: { type: 'object', properties: { date: { type: 'string', description: 'YYYY-MM-DD; defaults to today' } }, additionalProperties: false },
    annotations: { title: 'Read a day', readOnlyHint: true },
  },
  {
    name: 'get_week',
    description: 'Read seven days of the calendar (shifts, busy times, task blocks, habits), starting from a date (default today).',
    inputSchema: { type: 'object', properties: { start: { type: 'string', description: 'YYYY-MM-DD; defaults to today' } }, additionalProperties: false },
    annotations: { title: 'Read the week', readOnlyHint: true },
  },
  {
    name: 'add_task',
    description: 'Add a task with a deadline and total time. The app splits it into blocks and places them in free time before the deadline (around shifts, finishing a day early when it can). Returns where the blocks went.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        deadline: { type: 'string', description: 'YYYY-MM-DD' },
        minutes: { type: 'integer', description: 'Total time needed, in minutes' },
        priority: { type: 'string', enum: ['normal', 'high'] },
        min_block: { type: 'integer', description: 'Shortest block in minutes (default 30)' },
        max_block: { type: 'integer', description: 'Longest block in minutes (default 120)' },
      },
      required: ['name', 'deadline', 'minutes'],
      additionalProperties: false,
    },
    annotations: { title: 'Add a task', readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'add_job',
    description: 'Add a quick job for a day (work or home): no time slot needed, it goes on that day\'s checklist and carries over until ticked. Optionally at a set time (then it shows on the calendar).',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string' },
        date: { type: 'string', description: 'YYYY-MM-DD; defaults to today' },
        at: { type: 'string', description: 'Optional start time HH:MM (24-hour)' },
        minutes: { type: 'integer', description: 'Optional: how long it takes' },
        where: { type: 'string', enum: ['work', 'home'] },
        priority: { type: 'string', enum: ['red', 'orange', 'green', 'none'], description: 'How urgent, shown as the colour of the job\'s circle: red = urgent, orange = soon, green = can wait. The user may say "red light", "urgent", "orange", "soon", "green light", "can wait"' },
      },
      required: ['text'],
      additionalProperties: false,
    },
    annotations: { title: 'Add a job', readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'update_job',
    description: 'Change a job found by text (matched loosely): move it to another day, set or clear its time, set how urgent it is (red / orange / green), or remove it.',
    inputSchema: {
      type: 'object',
      properties: {
        job: { type: 'string' },
        date: { type: 'string', description: 'YYYY-MM-DD' },
        at: { type: 'string', description: 'HH:MM, or "none" to clear the time' },
        rename: { type: 'string' },
        priority: { type: 'string', enum: ['red', 'orange', 'green', 'none'], description: 'Set the colour (\"none\" clears it). How urgent, shown as the colour of the job\'s circle: red = urgent, orange = soon, green = can wait. The user may say "red light", "urgent", "orange", "soon", "green light", "can wait"' },
        remove: { type: 'boolean' },
      },
      required: ['job'],
      additionalProperties: false,
    },
    annotations: { title: 'Change a job', readOnlyHint: false, destructiveHint: true },
  },
  {
    name: 'update_task',
    description: 'Change a task, found by name (matched loosely): deadline, total time, block sizes, priority or name; or remove it. Done work is kept. Ask the user before removing a task.',
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'The task name, roughly' },
        deadline: { type: 'string', description: 'YYYY-MM-DD' },
        minutes: { type: 'integer', description: 'New total time in minutes' },
        min_block: { type: 'integer' },
        max_block: { type: 'integer' },
        priority: { type: 'string', enum: ['normal', 'high'] },
        rename: { type: 'string' },
        remove: { type: 'boolean', description: 'Delete the task (ask first)' },
      },
      required: ['task'],
      additionalProperties: false,
    },
    annotations: { title: 'Change a task', readOnlyHint: false, destructiveHint: true },
  },
  {
    name: 'move_block',
    description: 'Put a task (its next block, or the block on from_date) or a habit at a specific day and time. It is pinned there and everything else re-fits around it. Also use this to add an anytime habit to a day.',
    inputSchema: {
      type: 'object',
      properties: {
        what: { type: 'string', description: 'Task or habit name, roughly' },
        date: { type: 'string', description: 'YYYY-MM-DD' },
        at: { type: 'string', description: 'Start time HH:MM (24-hour)' },
        minutes: { type: 'integer', description: 'Length; defaults to the block’s current length' },
        from_date: { type: 'string', description: 'Optional: move the block that is on this date' },
      },
      required: ['what', 'date', 'at'],
      additionalProperties: false,
    },
    annotations: { title: 'Move a block', readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'add_busy',
    description: 'Block out a time on a day (an appointment, an extra shift, dinner plans) so tasks are placed around it. Regular shifts come from the rota calendar automatically.',
    inputSchema: {
      type: 'object',
      properties: { date: { type: 'string', description: 'YYYY-MM-DD' }, from: { type: 'string', description: 'HH:MM' }, to: { type: 'string', description: 'HH:MM' }, label: { type: 'string' } },
      required: ['date', 'from', 'to'],
      additionalProperties: false,
    },
    annotations: { title: 'Add a busy time', readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'mark_done',
    description: 'Tick things off by name: jobs, task blocks (on the date, or the most recent unticked one) and habits. Names are matched loosely.',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'YYYY-MM-DD; defaults to today' },
        things: { type: 'array', items: { type: 'string' } },
      },
      required: ['things'],
      additionalProperties: false,
    },
    annotations: { title: 'Tick things off', readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'reschedule',
    description: "For a task whose block time passed without being done: take those missed blocks off and find new time before the deadline. Use when the user says they didn't get to something.",
    inputSchema: { type: 'object', properties: { task: { type: 'string' } }, required: ['task'], additionalProperties: false },
    annotations: { title: 'Reschedule missed work', readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'log_checkin',
    description: 'Log check-ins for a day: gym (went or not), calories (stayed under their limit or went over), weight in kg, body fat %, alcohol (drank that day or not), exercise (any exercise that day; gym counts already). Alcohol and exercise feed the Body tab, which shows how they change the next morning\'s sleep score, Body Battery, HRV and resting heart rate.',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'YYYY-MM-DD; defaults to today' },
        gym: { type: 'boolean' },
        calories_under: { type: 'boolean', description: 'true = stayed under their calorie limit, false = went over' },
        weight_kg: { type: 'number' },
        body_fat: { type: 'number', description: 'Percent' },
        alcohol: { type: 'boolean', description: 'true = drank alcohol that day; false = remove it' },
        exercise: { type: 'boolean', description: 'true = exercised that day (not needed if gym is logged); false = no exercise' },
      },
      additionalProperties: false,
    },
    annotations: { title: 'Log a check-in', readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'get_progress',
    description: "How the user's systems are going: the productivity meter (this week's score, hours done, trend over recent weeks), consistency over 4 weeks (and where Pip the mouse is on the mountain), habit streaks, gym weeks, calorie run, weight range, identity votes this month.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { title: 'See progress', readOnlyHint: true },
  },
];

const words = (s) => String(s).toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !['the', 'and', 'for', 'my', 'did', 'done', 'with'].includes(w));
function bestMatch(query, options) {
  const q = words(query);
  let best = null;
  let score = 0;
  for (const o of options) {
    const w = words(o.name);
    const hit = q.filter((x) => w.some((y) => y.startsWith(x) || x.startsWith(y))).length;
    const sc = hit / Math.max(1, Math.min(q.length, w.length));
    if (hit && sc > score) { best = o; score = sc; }
  }
  return score >= 0.5 ? best : null;
}
const blockLen = (v, name) => { const m = Math.round(+v); if (!(m >= 5 && m <= 480)) throw new Error(`${name} must be between 10 and 480 minutes`); return m; };

async function callTool(name, args, env) {
  const ctx = await load(env);
  const { state: s, today, nowMin, events } = ctx;
  const { db, key } = env;
  args ||= {};
  const refit = () => reflow(s, today, nowMin, events);
  const findTask = (q) => bestMatch(q, s.tasks.map((t) => ({ name: t.name, t })))?.t;
  const noTask = (q) => `Couldn't find a task called "${q}". Open tasks: ${openTasks(s).map((t) => t.name).join('; ') || 'none'}.`;

  if (name === 'get_day') return describeDay(ctx, pickDate(args.date, today));
  if (name === 'get_week') return describeWeek(ctx, pickDate(args.start, today, 'start'));

  if (name === 'add_task') {
    const deadline = pickDate(args.deadline, today, 'deadline');
    const minutes = Math.round(+args.minutes);
    if (!(minutes > 0 && minutes <= 6000)) throw new Error('minutes must be between 1 and 6000');
    const minBlock = args.min_block ? blockLen(args.min_block, 'min_block') : 30;
    const maxBlock = Math.max(minBlock, args.max_block ? blockLen(args.max_block, 'max_block') : 120);
    const used = [...s.tasks, ...s.habits].map((x) => x.tint).filter(Boolean);
    const t = {
      id: uid(), name: String(args.name).trim().slice(0, 120), deadline, totalMinutes: minutes, minBlock, maxBlock,
      priority: args.priority === 'high' ? 'high' : 'normal', createdAt: today, tint: TINTS[used.length % TINTS.length], blocks: [],
    };
    s.tasks.push(t);
    refit();
    await db.write(key, [taskRow(t)]);
    return `Added "${t.name}" (${D.fmtMinutes(minutes)}, due ${D.fmtLong(deadline)}). Planned: ${placements(t, today)}.${t.unplaced ? ` ${D.fmtMinutes(t.unplaced)} doesn't fit before the deadline yet: suggest a later deadline or longer blocks.` : ''}`;
  }

  if (name === 'add_job') {
    const said = splitPriority(String(args.text || '').trim());
    const text = said.text.slice(0, 160);
    if (!text) throw new Error('text is required');
    const j = { id: uid(), text, date: pickDate(args.date, today), createdAt: today };
    const pri = pickPri(args.priority) ?? said.pri;
    if (pri) j.pri = pri;
    if (args.at) { j.at = pickTime(args.at, 'at'); j.minutes = args.minutes ? Math.max(2, Math.min(240, Math.round(+args.minutes))) : 15; } else if (args.minutes) j.minutes = Math.max(2, Math.min(240, Math.round(+args.minutes)));
    if (args.where === 'work' || args.where === 'home') j.where = args.where;
    s.jobs.push(j);
    await db.write(key, [jobRow(j)]);
    return `Job added for ${fmtDate(j.date, today)}${j.at != null ? ` at ${hhmm(j.at)}` : ''}: ${j.text}${j.pri ? ` (${PRI_NAME[j.pri]})` : ''}.`;
  }

  if (name === 'update_job') {
    const m = bestMatch(args.job, s.jobs.filter((j) => !j.done).map((j) => ({ name: j.text, j })))?.j;
    if (!m) return `Couldn't find an open job like "${args.job}". Open jobs: ${s.jobs.filter((j) => !j.done).map((j) => j.text).join('; ') || 'none'}.`;
    if (args.remove) { await db.write(key, [{ kind: 'job', id: m.id, deleted: true }]); return `Removed the job "${m.text}".`; }
    if (args.date) m.date = pickDate(args.date, today);
    if (args.at === 'none') { delete m.at; } else if (args.at) { m.at = pickTime(args.at, 'at'); m.minutes ||= 15; }
    if (args.rename) m.text = String(args.rename).trim().slice(0, 160);
    if (args.priority === 'none') delete m.pri; else if (pickPri(args.priority)) m.pri = pickPri(args.priority);
    await db.write(key, [jobRow(m)]);
    return `Job updated: ${m.text}, ${fmtDate(m.date, today)}${m.at != null ? ` at ${hhmm(m.at)}` : ''}${m.pri ? ` (${PRI_NAME[m.pri]})` : ''}.`;
  }

  if (name === 'update_task') {
    const t = findTask(args.task);
    if (!t) return noTask(args.task);
    if (args.remove) {
      await db.write(key, [{ kind: 'task', id: t.id, deleted: true }]);
      return `Removed "${t.name}".`;
    }
    const changes = [];
    if (args.deadline) { t.deadline = pickDate(args.deadline, today, 'deadline'); changes.push(`deadline ${D.fmtLong(t.deadline)}`); }
    if (args.rename) { t.name = String(args.rename).trim().slice(0, 120); changes.push(`renamed to "${t.name}"`); }
    if (args.priority) { t.priority = args.priority === 'high' ? 'high' : 'normal'; changes.push(`${t.priority} priority`); }
    if (args.minutes) { const m = Math.round(+args.minutes); if (!(m > 0 && m <= 6000)) throw new Error('minutes must be between 1 and 6000'); t.totalMinutes = m; changes.push(`${D.fmtMinutes(m)} in total`); }
    if (args.min_block) { t.minBlock = blockLen(args.min_block, 'min_block'); changes.push(`blocks at least ${t.minBlock} min`); }
    if (args.max_block) { t.maxBlock = blockLen(args.max_block, 'max_block'); changes.push(`blocks up to ${t.maxBlock} min`); }
    t.maxBlock = Math.max(t.minBlock || 30, t.maxBlock || 120);
    if (!changes.length) return 'Nothing to change.';
    refit();
    await db.write(key, [taskRow(t)]);
    return `Updated "${t.name}": ${changes.join(', ')}. Planned: ${placements(t, today)}.${t.unplaced ? ` ${D.fmtMinutes(t.unplaced)} doesn't fit before the deadline yet.` : ''}`;
  }

  if (name === 'move_block') {
    const date = pickDate(args.date, today);
    const start = pickTime(args.at, 'at');
    const opts = [...s.tasks.map((t) => ({ name: t.name, t })), ...s.habits.map((h) => ({ name: h.name, h }))];
    const m = bestMatch(args.what, opts);
    if (!m) return `Couldn't find "${args.what}". Tasks: ${openTasks(s).map((t) => t.name).join('; ') || 'none'}. Habits: ${s.habits.map((h) => h.name).join('; ') || 'none'}.`;
    if (m.t) {
      const t = m.t;
      const from = args.from_date ? pickDate(args.from_date, today, 'from_date') : null;
      let b = visibleBlocks(t).find((x) => !x.done && (from ? x.date === from : !isPast(x, today, nowMin)))
        || (!from && visibleBlocks(t).find((x) => !x.done));
      const len = args.minutes ? blockLen(args.minutes, 'minutes') : b ? b.end - b.start : Math.min(t.maxBlock || 120, Math.max(taskLeft(t), t.minBlock || 30));
      if (!b) { b = { id: `${t.id}-${date}-${start}` }; t.blocks.push(b); }
      // pushed off its day (today or earlier): the meter still counts it as planned there
      const letGoDay = b.date && b.date <= today && date > b.date ? b.date : null;
      if (letGoDay) noteLetGo(s, letGoDay, today, { id: b.id, min: b.end - b.start, how: 'moved', name: t.name });
      Object.assign(b, { date, start, end: Math.min(24 * 60, start + len), pinned: true });
      delete b.kept;
      refit();
      await db.write(key, [taskRow(t), ...(letGoDay ? [dayRow(letGoDay, s.days[letGoDay])] : [])]);
      return `Pinned "${t.name}" to ${fmtDate(date, today)} ${hhmm(start)}–${hhmm(b.end)}. Rest of it: ${placements(t, today)}.`;
    }
    const h = m.h;
    const len = args.minutes ? blockLen(args.minutes, 'minutes') : h.minutes || 30;
    for (const [d, p] of Object.entries(h.placed || {})) if (d === args.from_date && !h.log?.[d]) delete h.placed[d];
    h.placed = { ...(h.placed || {}), [date]: { start, end: Math.min(24 * 60, start + len), pinned: true } };
    refit();
    await db.write(key, [habitRow(h)]);
    return `${h.name}: ${fmtDate(date, today)} ${hhmm(start)}–${hhmm(Math.min(24 * 60, start + len))}.`;
  }

  if (name === 'add_busy') {
    const date = pickDate(args.date, today);
    const from = pickTime(args.from, 'from');
    const to = pickTime(args.to, 'to');
    if (to <= from) throw new Error('to must be after from');
    const v = { ...(s.days[date] || {}) };
    v.busy = [...(v.busy || []), { id: uid(), label: String(args.label || 'Busy').trim().slice(0, 60), start: from, end: to }];
    s.days[date] = v;
    const before = new Map(s.tasks.map((t) => [t.id, JSON.stringify(t.blocks)]));
    refit();
    const clash = s.tasks.filter((t) => visibleBlocks(t).some((b) => b.pinned && !b.done && b.date === date && b.start < to && b.end > from));
    await db.write(key, [dayRow(date, v)]);
    const moved = s.tasks.filter((t) => before.get(t.id) !== JSON.stringify(t.blocks)).map((t) => t.name);
    return `Blocked ${fmtDate(date, today)} ${hhmm(from)}–${hhmm(to)}${args.label ? ` (${v.busy[v.busy.length - 1].label})` : ''}.${moved.length ? ` Re-fitted: ${moved.join(', ')}.` : ''}${clash.length ? ` Note: ${clash.map((t) => t.name).join(', ')} is pinned at that time; offer to move it.` : ''}`;
  }

  if (name === 'mark_done') {
    const date = pickDate(args.date, today);
    const rows = new Map();
    const hit = [];
    const miss = [];
    for (const q of args.things || []) {
      const opts = [...s.jobs.filter((j) => !j.done).map((j) => ({ name: j.text, j })), ...s.tasks.map((t) => ({ name: t.name, t })), ...s.habits.map((h) => ({ name: h.name, h }))];
      const m = bestMatch(q, opts);
      if (!m) { miss.push(q); continue; }
      if (m.j) {
        Object.assign(m.j, { done: true, doneOn: date });
        if (m.j.date < date) m.j.date = date;
        rows.set(`job:${m.j.id}`, m.j);
        hit.push(`${m.j.text} (job)`);
      } else if (m.t) {
        const t = m.t;
        const undone = visibleBlocks(t).filter((b) => !b.done);
        const b = undone.find((x) => x.date === date)
          || undone.filter((x) => isPast(x, today, nowMin)).pop()
          || undone[0];
        if (!b) { hit.push(`${t.name} (already all done)`); continue; }
        Object.assign(b, { done: true, doneOn: date });
        if (b.date > date) {
          // done earlier than planned: it moves to the day it was done (ending now, if that's today)
          const len = b.end - b.start;
          const end = date === today ? Math.max(len, nowMin) : b.end;
          Object.assign(b, { date, start: end - len, end, pinned: true });
        }
        rows.set(`task:${t.id}`, t);
        hit.push(`${t.name} (${hhmm(b.start)}–${hhmm(b.end)} block)`);
      } else {
        const h = m.h;
        h.log = { ...(h.log || {}), [date]: true };
        if (h.skips?.[date]) { h.skips = { ...h.skips }; delete h.skips[date]; }
        rows.set(`habit:${h.id}`, h);
        if (/^gym\b/i.test(h.name.trim())) { s.days[date] = { ...(s.days[date] || {}), gym: true }; rows.set(`day:${date}`, s.days[date]); }
        hit.push(h.name);
      }
    }
    refit();
    if (rows.size) await db.write(key, [...rows.entries()].map(([k, x]) => (k.startsWith('task') ? taskRow(x) : k.startsWith('job') ? jobRow(x) : k.startsWith('day') ? dayRow(k.slice(4), x) : habitRow(x))));
    return `${hit.length ? `Ticked: ${hit.join('; ')}.` : 'Nothing ticked.'}${miss.length ? ` Couldn't find: ${miss.join('; ')} (call get_day to see the names).` : ''}`;
  }

  if (name === 'reschedule') {
    const t = findTask(args.task);
    if (!t) return noTask(args.task);
    const missed = visibleBlocks(t).filter((b) => !b.done && isPast(b, today, nowMin));
    if (!missed.length) return `Nothing missed for "${t.name}". Planned: ${placements(t, today)}.`;
    for (const b of missed) noteLetGo(s, b.date, today, { id: b.id, min: b.end - b.start, how: 'moved', name: t.name });
    t.blocks = t.blocks.filter((b) => !missed.includes(b));
    refit();
    await db.write(key, [taskRow(t), ...[...new Set(missed.map((b) => b.date))].map((d) => dayRow(d, s.days[d]))]);
    return `Rescheduled ${missed.length} missed block(s) of "${t.name}". Now planned: ${placements(t, today)}.${t.unplaced ? ` ${D.fmtMinutes(t.unplaced)} doesn't fit before the deadline: suggest a later deadline.` : ''}`;
  }

  if (name === 'log_checkin') {
    const date = pickDate(args.date, today);
    const rows = [];
    const done = [];
    if (args.gym != null || args.calories_under != null || args.alcohol != null || args.exercise != null) {
      const v = { ...(s.days[date] || {}) };
      if (args.gym != null) {
        if (args.gym) v.gym = true; else delete v.gym;
        done.push(args.gym ? 'gym ✓' : 'gym removed');
        const gh = s.habits.find((h) => /^gym\b/i.test(h.name.trim())); // the Gym habit and the gym check-in are one thing
        if (gh) { gh.log = { ...(gh.log || {}) }; if (args.gym) gh.log[date] = true; else delete gh.log[date]; rows.push(habitRow(gh)); }
      }
      if (args.alcohol != null) { if (args.alcohol) v.alcohol = true; else delete v.alcohol; done.push(args.alcohol ? 'alcohol' : 'alcohol removed'); }
      if (args.exercise != null) {
        if (args.exercise) v.exercise = true; else if (v.gym) v.exercise = false; else delete v.exercise;
        done.push(args.exercise ? 'exercise ✓' : 'no exercise');
      }
      if (args.calories_under != null) { v.cal = args.calories_under ? 'in' : 'over'; done.push(args.calories_under ? `stayed under ${s.settings.calMax || 1800}` : 'calories over (one day never breaks the run)'); }
      rows.push(dayRow(date, v));
      s.days[date] = v;
    }
    if (args.weight_kg != null || args.body_fat != null) {
      const b = { ...(s.body[date] || {}) };
      if (args.weight_kg != null) { if (!(args.weight_kg > 20 && args.weight_kg < 400)) throw new Error('weight_kg looks wrong'); b.kg = Math.round(args.weight_kg * 10) / 10; done.push(`weight ${b.kg} kg`); }
      if (args.body_fat != null) { if (!(args.body_fat > 2 && args.body_fat < 70)) throw new Error('body_fat looks wrong'); b.fat = Math.round(args.body_fat * 10) / 10; done.push(`body fat ${b.fat}%`); }
      rows.push({ kind: 'body', id: date, data: b });
    }
    if (!rows.length) return 'Nothing to log.';
    await db.write(key, rows);
    const g = gymStreak(s, today, s.settings.gymTarget || 3);
    return `Logged for ${fmtDate(date, today)}: ${done.join(', ')}.${args.gym ? ` Gym this week: ${g.thisWeek} of ${s.settings.gymTarget || 3}.` : ''}`;
  }

  if (name === 'get_progress') {
    const target = s.settings.gymTarget || 3;
    const score = consistency(s, today, target);
    const camp = campFor(score);
    const next = CAMPS.find((c) => c.at > score);
    const g = gymStreak(s, today, target);
    const kg = range(bodySeries(s, 'kg', today, 30));
    const v = votes(s, today.slice(0, 8) + '01', today);
    const tr = weekTrend(s, today, nowMin, 4);
    const w = tr[3];
    const meter = `Productivity meter this week: ${w.score ?? 'no score yet'}${w.score != null ? `/100 (${level(w.score).name})` : ''}; ${D.fmtMinutes(w.taskMin)} on tasks and ${D.fmtMinutes(w.habitMin)} on habits so far, ${w.blocksDone} block(s) done; ${activeStreak(s, today, nowMin)} day(s) in a row with something done. Previous weeks (oldest first): ${tr.slice(0, 3).map((x) => `${D.fmtMinutes(x.focusMin)}${x.score != null ? ` (meter ${x.score})` : ''}`).join(', ')}.`;
    return [
      meter,
      `Consistency over 4 weeks: ${Math.round(score * 100)}%. Pip the mouse is at ${camp.name}${next ? `; next stop ${next.name} at ${Math.round(next.at * 100)}%` : ' (the summit)'}.`,
      `Gym: ${g.thisWeek} of ${target} this week; ${g.weeks}-week streak.`,
      `Calories: ${calStreak(s, today)}-day run under ${s.settings.calMax || 1800}.`,
      kg ? `Weight (30 days): ${kg.min}–${kg.max} kg, latest ${kg.latest.v} kg.` : 'No weigh-ins in the last 30 days.',
      (() => { const st = Array.from({ length: 7 }, (_, i) => s.body?.[D.addDays(today, -i)]?.steps).filter((n) => typeof n === 'number'); return st.length ? `Steps (from Apple Health): ${Math.round(st.reduce((a, b) => a + b, 0) / st.length)} a day on average over the last 7 days.` : ''; })(),
      s.habits.length ? `Habits (streaks never break on one missed day):\n${s.habits.map((h) => `- ${h.name} (${AREAS[h.area]?.label}): ${habitStreak(h, today)} days`).join('\n')}` : 'No habits yet.',
      `Identity votes this month: ${Object.entries(v).filter(([, n]) => n).map(([a, n]) => `${AREAS[a].label} ${n}`).join(', ') || 'none yet'}.`,
      `Open tasks:\n${openTasks(s).map(taskSummary(ctx)).join('\n') || 'none'}`,
    ].filter(Boolean).join('\n');
  }

  throw new Error(`Unknown tool: ${name}`);
}

// ---------- MCP over HTTP ----------

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' } });

export async function handleRpc(msg, env) {
  const { id, method, params } = msg || {};
  const reply = (result) => ({ jsonrpc: '2.0', id, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
  if (!method) return fail(-32600, 'Invalid request');
  if (method.startsWith('notifications/')) return null;
  if (method === 'initialize') {
    const v = PROTOCOLS.includes(params?.protocolVersion) ? params.protocolVersion : PROTOCOLS[0];
    return reply({ protocolVersion: v, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER, instructions: INSTRUCTIONS });
  }
  if (method === 'ping') return reply({});
  if (method === 'tools/list') return reply({ tools: TOOLS });
  if (method === 'tools/call') {
    try {
      const text = await callTool(params?.name, params?.arguments, env);
      return reply({ content: [{ type: 'text', text }] });
    } catch (e) {
      return reply({ content: [{ type: 'text', text: `Couldn't do that: ${e.message}` }], isError: true });
    }
  }
  if (method === 'resources/list') return reply({ resources: [] });
  if (method === 'prompts/list') return reply({ prompts: [] });
  return fail(-32601, `Method not found: ${method}`);
}

/** The connector link carries the private key as its last path part: …/chunker-mcp/<key> */
export async function handleHttp(req, { db, now = () => new Date(), fetchCalendars }) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST, GET, OPTIONS' } });
  const url = new URL(req.url);
  const key = url.searchParams.get('key') || url.pathname.split('/').filter(Boolean).pop();
  if (req.method === 'GET') return new Response('Daily Chunker connector. Add this link in Claude: Settings → Connectors → Add custom connector.', { status: 405, headers: { allow: 'POST' } });
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  if (!key || !/^chk_[0-9a-f]{40,}$/.test(key)) return json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'This connector link is missing its key. Make one in Daily Chunker: Settings → Claude.' } }, 401);
  let body;
  try { body = await req.json(); } catch { return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400); }
  // a wrong key fails at the first read, with a clear message
  try { await db.check(key); } catch (e) { return json({ jsonrpc: '2.0', id: body?.id ?? null, error: { code: -32001, message: e.message } }, 401); }
  const env = { db, key, now: now(), fetchCalendars };
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map((m) => handleRpc(m, env)))).filter(Boolean);
    return out.length ? json(out) : new Response(null, { status: 202 });
  }
  const res = await handleRpc(body, env);
  return res ? json(res) : new Response(null, { status: 202 });
}
