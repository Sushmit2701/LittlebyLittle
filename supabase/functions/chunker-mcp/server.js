// Daily Chunker connector for Claude (an MCP server).
// Talk to Claude in the Claude app; Claude reads your day and writes plans, tasks and check-ins
// straight into Daily Chunker, using the app's own planning rules.
//
// Runtime-neutral: `handleHttp(request, { db })` works in Deno (Supabase Edge Functions) and Node (tests).
// `db` = { read(key) → rows, write(key, rows) }. In production these are key-checked database functions.
import { defaultState, uid } from './lib/store.js';
import { plan as planTasks, buildChunks, chunkLabel } from './lib/scheduler.js';
import { planDay, toMin, toHHMM, bedFor } from './lib/briefing.js';
import * as D from './lib/dates.js';
import {
  AREAS, upgradeHabit, isScheduled, isAnytime, anytimeStats, habitMark, habitStreak, gymStreak, calStreak, bodySeries, range,
  consistency, campFor, CAMPS, votes,
} from './lib/life.js';
import { cleanTask } from './lib/sync-merge.js';

const SERVER = { name: 'daily-chunker', version: '1.0.0' };
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const TINTS = ['pink', 'amber', 'green', 'blue', 'violet'];

const INSTRUCTIONS = `Daily Chunker is the user's personal planner (a surgical registrar in the UK who wants calm, small steps and no guilt).
How to help:
- When they talk about their day, call get_day first to see what's already there (tasks due, habits, gym count, unfinished things).
- Sort what they say into: one "One Thing" (the most important task), up to two or three "important", "small" quick jobs, and "fun" (rest is part of the plan). Fixed commitments go in "busy" with times.
- Call preview_day_plan and show the timeline briefly. Let them adjust ("move the email to lunch" → give that item an "at" time; "lighter day" → lighter: true).
- Only call save_day_plan once they're happy (or clearly said to go ahead). Then tell them it's in the app.
- Use add_task for things with a deadline (the app splits them into 10- or 30-minute chunks), log_checkin for gym, calories (stayed under the limit or not), weight and body fat, and mark_done when they say they've done something.
- Systems, not goals: be warm, short and encouraging. Never shame missed days; one miss never breaks a streak.`;

// ---------- the user's data ----------

function zonedNow(now, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: +p.hour * 60 + +p.minute };
}

function buildState(rows) {
  const s = defaultState();
  for (const r of rows) {
    if (r.kind === 'settings') s.settings = { ...s.settings, ...r.data };
    else if (r.kind === 'task') s.tasks.push({ ...r.data, chunks: r.data.chunks.map((c) => ({ ...c, date: c.done ? c.date : null })) });
    else if (r.kind === 'habit') s.habits.push(r.data);
    else if (r.kind === 'day') s.days[r.id] = r.data;
    else if (r.kind === 'body') s.body[r.id] = r.data;
  }
  return s;
}

const usual = (s, date) => ({
  wake: s.settings.wake || '06:30', bed: date ? bedFor(s.settings, date) : (s.settings.bed || '22:30'),
  workStart: s.settings.workStart || '08:00', workEnd: s.settings.workEnd || '17:00',
  workDays: s.settings.workDays || [1, 2, 3, 4, 5],
});

async function load(db, key, now) {
  const rows = await db.read(key);
  const state = buildState(rows);
  const tz = state.settings.timeZone || 'Europe/London';
  const z = zonedNow(now, tz);
  state.habits.forEach((h) => upgradeHabit(h, z.date));
  planTasks(state, z.date); // works out which chunks fall on which day, as the app does
  return { state, today: z.date, nowMin: z.minutes, tz };
}

const dayRow = (date, data) => ({ kind: 'day', id: date, data });
const fmtDate = (d, today) => {
  const rel = D.fmtDay(d, today);
  return rel === 'Today' || rel === 'Tomorrow' || rel === 'Yesterday' ? `${rel.toLowerCase()} (${D.fmtLong(d)})` : D.fmtLong(d);
};
const chunksOn = (s, d) => s.tasks.flatMap((t) => t.chunks.filter((c) => c.date === d).map((c) => ({ t, c })));
const habitsOn = (s, d) => s.habits.filter((h) => isScheduled(h, d) && d >= (h.since || '0000'));

function pickDate(args, today) {
  const d = args?.date;
  if (!d) return today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new Error('date must be YYYY-MM-DD');
  return d;
}

// ---------- tools ----------

function describeDay({ state: s, today, nowMin, tz }, date) {
  const u = usual(s, date);
  const v = s.days[date] || {};
  const lines = [];
  const workDay = u.workDays.includes(D.weekday(date));
  lines.push(`Date: ${fmtDate(date, today)}${date === today ? `, time now ${toHHMM(nowMin)} (${tz})` : ''}.`);
  lines.push(`Usual day: up ${u.wake}, bed ${u.bed}${s.settings.bedWeekend ? ` (Fri and Sat: ${s.settings.bedWeekend})` : ''}, work ${u.workStart}–${u.workEnd} on ${u.workDays.map((d) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d]).join(', ')}. ${workDay ? 'This is a usual work day.' : 'Not a usual work day.'}`);
  const ch = chunksOn(s, date);
  lines.push(ch.length ? `Task chunks planned for this day:\n${ch.map(({ t, c }) => `- ${t.name} · ${chunkLabel(t, c)} (${c.minutes} min, task due ${D.fmtDay(t.deadline)})${c.done ? ' — done' : ''}`).join('\n')}` : 'No task chunks planned for this day.');
  const hs = habitsOn(s, date);
  lines.push(hs.length ? `Habits for this day:\n${hs.map((h) => `- ${h.name} (${AREAS[h.area]?.label || 'Habit'}, ${h.minutes} min${h.after ? `, after ${h.after}` : ''}${h.tiny ? `, 2-minute version: ${h.tiny}` : ''})${habitMark(h, date) ? ' — done' : ''}`).join('\n')}` : 'No habits scheduled.');
  const any = s.habits.filter(isAnytime);
  if (any.length) lines.push(`Anytime habits (only planned when the user asks; add one by putting its name in items):\n${any.map((h) => { const a = anytimeStats(h, today); return `- ${h.name} (${h.minutes} min${a.last ? `, last done ${a.daysSince === 0 ? 'today' : `${a.daysSince} day(s) ago`}` : ', not done yet'}, ${a.recent} in 30 days)${habitMark(h, date) ? ' — done this day' : ''}`; }).join('\n')}`);
  const todos = v.todos || [];
  if (todos.length) lines.push(`To-dos already on this day:\n${todos.map((t) => `- ${t.text}${t.kind ? ` [${t.kind}]` : ''}${t.done ? ' — done' : ''}`).join('\n')}`);
  if (v.plan) lines.push(`A plan is already saved for this day:\n${timelineText(v.plan.blocks, s, date)}`);
  const carry = [];
  for (let i = 1; i <= 3; i++) for (const t of s.days[D.addDays(date, -i)]?.todos || []) if (!t.done && ['one', 'important'].includes(t.kind) && !carry.includes(t.text)) carry.push(t.text);
  if (carry.length) lines.push(`Unfinished important things from the last few days (offer, don't push): ${carry.join('; ')}.`);
  const target = s.settings.gymTarget || 3;
  const g = gymStreak(s, today, target);
  lines.push(`Gym: ${g.thisWeek} of ${target} sessions this week${g.weeks ? `, ${g.weeks}-week streak` : ''}. ${v.gym ? 'Gym logged for this day.' : ''}`);
  lines.push(`Calories: limit ${s.settings.calMax || 1800}/day; ${v.cal === 'in' ? 'stayed under on this day' : v.cal === 'over' ? 'went over on this day' : 'not logged for this day'}; ${calStreak(s, today)}-day run.`);
  const kg = bodySeries(s, 'kg', today, 30);
  if (kg.length) lines.push(`Weight: latest ${kg[kg.length - 1].v} kg (${D.fmtDay(kg[kg.length - 1].d)}), 7-day average ${kg[kg.length - 1].avg.toFixed(1)} kg.`);
  const open = s.tasks.filter((t) => t.chunks.some((c) => !c.done)).sort((a, b) => a.deadline.localeCompare(b.deadline));
  if (open.length) lines.push(`Open tasks:\n${open.map((t) => `- ${t.name}: due ${D.fmtDay(t.deadline)}, ${t.chunks.filter((c) => !c.done).length} of ${t.chunks.length} chunks left`).join('\n')}`);
  return lines.join('\n\n');
}

function blockDone(b, s, date) {
  const todos = s.days[date]?.todos || [];
  if (b.type === 'item') return !!todos.find((t) => t.id === b.ref)?.done;
  if (b.type === 'sweep') return b.ref.split(',').every((id) => todos.find((t) => t.id === id)?.done);
  if (b.type === 'chunk') return !!s.tasks.flatMap((t) => t.chunks).find((c) => c.id === b.ref)?.done;
  if (b.type === 'habit') { const h = s.habits.find((x) => x.id === b.ref); return !!(h && habitMark(h, date)); }
  return false;
}

function timelineText(blocks, s, date) {
  const tag = { one: ' ⭐ One Thing', fun: ' (fun, protected)', busy: ' (fixed)' };
  return blocks.map((b) => `${toHHMM(b.start)}–${toHHMM(b.end)}  ${b.label}${tag[b.kind] || ''}${s && blockDone(b, s, date) ? ' ✓' : ''}`).join('\n');
}

const KINDS = ['one', 'important', 'small', 'fun'];
const DEFAULT_MIN = { one: 90, important: 45, small: 5, fun: 90 };
const hhmm = (x, name) => {
  if (!/^\d{1,2}:\d{2}$/.test(String(x || ''))) throw new Error(`${name} must be HH:MM (24-hour)`);
  const m = toMin(x);
  return name === 'bed' && m < 6 * 60 ? m + 24 * 60 : m; // a bedtime after midnight
};

/** Turn the arguments into a plan, exactly as the app's "Plan my day" would. */
function buildPlan(ctx, args) {
  const { state: s, today, nowMin } = ctx;
  const date = pickDate(args, today);
  const u = usual(s, date);
  const wake = args.wake || u.wake;
  const bed = args.bed || u.bed;
  hhmm(wake, 'wake'); hhmm(bed, 'bed');
  const busy = (args.busy || []).map((b) => ({ label: String(b.label || 'Busy').slice(0, 60), from: hhmm(b.from, 'busy.from'), to: hhmm(b.to, 'busy.to') })).filter((b) => b.to > b.from);
  if (!args.day_off && !busy.some((b) => /work|theatre|clinic|shift|on call|ward/i.test(b.label)) && u.workDays.includes(D.weekday(date))) {
    busy.unshift({ label: 'Work', from: toMin(u.workStart), to: toMin(u.workEnd) });
  }
  // an item named like an anytime habit becomes that habit's block, so ticking it counts in Progress
  const anytime = s.habits.filter(isAnytime);
  const asHabit = [];
  const items = (args.items || []).filter((it) => {
    const m = anytime.length && bestMatch(it.text, anytime.map((h) => ({ name: h.name, h })));
    if (m && !habitMark(m.h, date)) { asHabit.push({ id: m.h.id, text: m.h.name, minutes: Math.round(+it.minutes || m.h.minutes), wake: false, at: it.at }); return false; }
    return true;
  }).map((it) => {
    if (!KINDS.includes(it.kind)) throw new Error(`item kind must be one of ${KINDS.join(', ')}`);
    return { id: uid(), kind: it.kind, text: String(it.text || '').trim().slice(0, 120), minutes: Math.max(5, Math.min(480, Math.round(+it.minutes || DEFAULT_MIN[it.kind]))), at: it.at ? hhmm(it.at, 'item.at') : null };
  }).filter((it) => it.text);
  // items pinned to a time are placed first; everything else plans around them
  for (const h of asHabit) if (h.at) items.push({ id: uid(), kind: 'important', text: h.text, minutes: h.minutes, at: hhmm(h.at, 'item.at'), habitRef: h.id });
  const pinned = items.filter((i) => i.at != null);
  const free = items.filter((i) => i.at == null);
  const busyForPlan = [...busy, ...pinned.map((i) => ({ label: i.text, from: i.at, to: i.at + i.minutes }))];
  const chunks = chunksOn(s, date).filter(({ c }) => !c.done).map(({ t, c }) => ({ id: c.id, text: `${t.name} · ${chunkLabel(t, c).split(':')[0]}`, minutes: c.minutes }));
  const hasFun = items.some((i) => i.kind === 'fun');
  const habits = habitsOn(s, date).filter((h) => !habitMark(h, date)).filter((h) => !(hasFun && h.area === 'fun'))
    .map((h) => ({ id: h.id, text: h.name, minutes: h.minutes, wake: /wake/i.test(h.after || '') }))
    .concat(asHabit.filter((h) => !h.at));
  const result = planDay({ wake, bed, now: date === today && nowMin > toMin(wake) ? nowMin : null, busy: busyForPlan, items: free, chunks, habits, lighter: !!args.lighter });
  // put pinned items back as their own blocks (not as "busy")
  const blocks = result.blocks.map((b) => {
    const p = b.kind === 'busy' && pinned.find((i) => i.at === b.start && i.text === b.label);
    if (p?.habitRef) return { start: p.at, end: p.at + p.minutes, type: 'habit', ref: p.habitRef, label: p.text, kind: 'habit' };
    return p ? { start: p.at, end: p.at + p.minutes, type: 'item', ref: p.id, label: p.text, kind: p.kind } : b;
  });
  return { date, wake, bed, busy, items: items.filter((i) => !i.habitRef), blocks, later: result.later.map((x) => x.text || x.label).filter(Boolean), lighter: !!args.lighter };
}

const TOOLS = [
  {
    name: 'get_day',
    description: "Read the user's day from Daily Chunker: usual hours, task chunks due, habits (done or not), to-dos, any saved plan, unfinished things from recent days, gym count this week, calories and weight, and open tasks. Call this first when the user talks about their day.",
    inputSchema: { type: 'object', properties: { date: { type: 'string', description: 'YYYY-MM-DD; defaults to today in the user\'s time zone' } }, additionalProperties: false },
    annotations: { title: 'Read my day', readOnlyHint: true },
  },
  {
    name: 'preview_day_plan',
    description: "Suggest a timeline for a day without saving it, using the app's rules: the One Thing in the earliest long free stretch, important jobs and task chunks next, small jobs batched into one sweep, fun protected in the evening, a wind-down before bed, never packed full. Today's habits and chunks are added automatically. On usual work days, work hours are assumed unless day_off is true or busy already has work. Show the result to the user and adjust before saving.",
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'YYYY-MM-DD; defaults to today' },
        items: {
          type: 'array',
          description: 'What the user wants to do. At most one "one".',
          items: {
            type: 'object',
            properties: {
              text: { type: 'string', description: 'Short, starting with a verb, in the user\'s words' },
              kind: { type: 'string', enum: KINDS, description: 'one = the single most important task; important; small = quick errand; fun = to enjoy or rest' },
              minutes: { type: 'integer', description: 'How long, if known. Defaults: one 90, important 45, small 5, fun 90' },
              at: { type: 'string', description: 'HH:MM (24-hour) to pin it to a time, e.g. when the user asks to move it' },
            },
            required: ['text', 'kind'],
            additionalProperties: false,
          },
        },
        busy: {
          type: 'array',
          description: 'Fixed commitments: work, theatre, clinic, on call, appointments.',
          items: { type: 'object', properties: { label: { type: 'string' }, from: { type: 'string', description: 'HH:MM' }, to: { type: 'string', description: 'HH:MM' } }, required: ['label', 'from', 'to'], additionalProperties: false },
        },
        day_off: { type: 'boolean', description: 'True if not working today (stops usual work hours being assumed)' },
        wake: { type: 'string', description: 'HH:MM; defaults to their usual' },
        bed: { type: 'string', description: 'HH:MM; defaults to their usual' },
        lighter: { type: 'boolean', description: 'A lighter day: keeps the One Thing and lets more wait' },
      },
      required: ['items'],
      additionalProperties: false,
    },
    annotations: { title: 'Suggest a plan', readOnlyHint: true },
  },
  {
    name: 'save_day_plan',
    description: 'Save a day plan into Daily Chunker (same arguments as preview_day_plan). The tasks become that day\'s to-dos and the timeline appears on Today on all their devices. Replaces an earlier plan for that day; ticked items stay ticked. Only call once the user is happy with the plan or has said to go ahead.',
    inputSchema: null, // filled in below (same as preview)
    annotations: { title: 'Save the plan', readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'add_task',
    description: 'Add a task with a deadline. The app splits it into 10- or 30-minute chunks, spreads them over the days before the deadline (finishing a day early) and shows today\'s chunk on Today.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        deadline: { type: 'string', description: 'YYYY-MM-DD' },
        minutes: { type: 'integer', description: 'Total effort in minutes' },
        chunk_minutes: { type: 'integer', enum: [10, 30], description: 'Default 30' },
        priority: { type: 'string', enum: ['normal', 'high'] },
      },
      required: ['name', 'deadline', 'minutes'],
      additionalProperties: false,
    },
    annotations: { title: 'Add a task', readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'update_task',
    description: 'Change an existing task: new deadline, total time, chunk size, priority or name; or remove it. Find it by name (matched loosely). Done chunks are kept when the time changes. Ask the user before removing a task.',
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'The task name, or part of it' },
        deadline: { type: 'string', description: 'New deadline, YYYY-MM-DD' },
        minutes: { type: 'integer', description: 'New total effort in minutes' },
        chunk_minutes: { type: 'integer', enum: [10, 30] },
        priority: { type: 'string', enum: ['normal', 'high'] },
        rename: { type: 'string', description: 'A new name' },
        remove: { type: 'boolean', description: 'Remove the task completely (only after the user confirms)' },
      },
      required: ['task'],
      additionalProperties: false,
    },
    annotations: { title: 'Change a task', readOnlyHint: false, destructiveHint: true },
  },
  {
    name: 'log_checkin',
    description: 'Log check-ins for a day: gym (went or not), calories (stayed under their limit or went over), weight in kg, body fat %.',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'YYYY-MM-DD; defaults to today' },
        gym: { type: 'boolean' },
        calories_under: { type: 'boolean', description: 'true = stayed under their calorie limit, false = went over' },
        weight_kg: { type: 'number' },
        body_fat: { type: 'number', description: 'Percent' },
      },
      additionalProperties: false,
    },
    annotations: { title: 'Log a check-in', readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'mark_done',
    description: 'Tick things off for a day by name: to-dos, habits or task chunks. Names are matched loosely ("the bed" matches "Make my bed").',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'YYYY-MM-DD; defaults to today' },
        things: { type: 'array', items: { type: 'string' } },
        two_minute_version: { type: 'boolean', description: 'For habits: they did the tiny version (still counts)' },
      },
      required: ['things'],
      additionalProperties: false,
    },
    annotations: { title: 'Tick things off', readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'get_progress',
    description: "How the user's systems are going: consistency over 4 weeks (and where Pip the mouse is on the mountain), habit streaks (never-miss-twice), gym weeks, calorie run, weight range, and identity votes this month.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { title: 'See progress', readOnlyHint: true },
  },
];
TOOLS.find((t) => t.name === 'save_day_plan').inputSchema = TOOLS.find((t) => t.name === 'preview_day_plan').inputSchema;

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

async function callTool(name, args, { db, key, now }) {
  const ctx = await load(db, key, now);
  const { state: s, today } = ctx;
  args ||= {};

  if (name === 'get_day') return describeDay(ctx, pickDate(args, today));

  if (name === 'preview_day_plan' || name === 'save_day_plan') {
    const p = buildPlan(ctx, args);
    const text = `${timelineText(p.blocks)}${p.later.length ? `\n\nNot today (that's fine): ${p.later.join(', ')}.` : ''}`;
    if (name === 'preview_day_plan') return `Suggested plan for ${fmtDate(p.date, today)}:\n${text}`;
    const v = { ...(s.days[p.date] || {}) };
    const old = new Set(v.plan?.items || []);
    const keep = (v.todos || []).filter((t) => !old.has(t.id) || t.done);
    const fresh = p.items.map((i) => ({ id: i.id, text: i.text, done: !!keep.find((t) => !t.done && t.text === i.text)?.done, kind: i.kind, minutes: i.minutes }));
    v.todos = [...keep.filter((t) => !fresh.some((f) => f.text === t.text && !t.done)), ...fresh];
    v.plan = {
      at: now.toISOString(), wake: p.wake, bed: p.bed, busy: p.busy, lighter: p.lighter, via: 'claude',
      items: fresh.map((f) => f.id), blocks: p.blocks.map(({ start, end, type, ref, label, kind }) => ({ start, end, type, ref, label, kind })), later: p.later,
    };
    await db.write(key, [dayRow(p.date, v)]);
    return `Saved. The plan for ${fmtDate(p.date, today)} is in Daily Chunker now (it syncs to their devices within a few seconds):\n${text}`;
  }

  if (name === 'add_task') {
    const deadline = pickDate({ date: args.deadline }, today);
    const minutes = Math.round(+args.minutes);
    if (!(minutes > 0 && minutes <= 6000)) throw new Error('minutes must be between 1 and 6000');
    const size = args.chunk_minutes === 10 ? 10 : 30;
    const used = [...s.tasks, ...s.habits].map((x) => x.tint).filter(Boolean);
    const t = {
      id: uid(), name: String(args.name).trim().slice(0, 120), deadline, totalMinutes: minutes, chunkSize: size,
      priority: args.priority === 'high' ? 'high' : 'normal', createdAt: today, chunks: buildChunks(minutes, size), tint: TINTS[used.length % TINTS.length],
    };
    s.tasks.push(t);
    planTasks(s, today);
    await db.write(key, [{ kind: 'task', id: t.id, data: cleanTask(t) }]);
    const dates = t.chunks.map((c) => c.date).filter(Boolean).sort();
    const left = t.chunks.filter((c) => !c.date).length;
    return `Added "${t.name}" (due ${D.fmtLong(deadline)}): ${t.chunks.length} chunks of up to ${size} min${dates.length ? `, from ${D.fmtDay(dates[0], today)} to ${D.fmtDay(dates[dates.length - 1], today)}` : ''}.${left ? ` ${left} chunk(s) don't fit before the deadline yet; the app offers to move the deadline or raise the daily limit.` : ' It finishes a day before the deadline.'}`;
  }

  if (name === 'update_task') {
    const found = bestMatch(args.task, s.tasks.map((t) => ({ name: t.name, t })));
    if (!found) return `Couldn't find a task called "${args.task}". Open tasks: ${s.tasks.filter((t) => t.chunks.some((c) => !c.done)).map((t) => t.name).join('; ') || 'none'}.`;
    const t = found.t;
    if (args.remove) {
      await db.write(key, [{ kind: 'task', id: t.id, deleted: true }]);
      return `Removed "${t.name}".`;
    }
    const changes = [];
    if (args.deadline) { t.deadline = pickDate({ date: args.deadline }, today); changes.push(`deadline ${D.fmtLong(t.deadline)}`); }
    if (args.rename) { t.name = String(args.rename).trim().slice(0, 120); changes.push(`renamed to "${t.name}"`); }
    if (args.priority) { t.priority = args.priority === 'high' ? 'high' : 'normal'; changes.push(`${t.priority} priority`); }
    const resplit = (args.minutes && +args.minutes !== t.totalMinutes) || (args.chunk_minutes && args.chunk_minutes !== t.chunkSize);
    if (args.minutes) { const m = Math.round(+args.minutes); if (!(m > 0 && m <= 6000)) throw new Error('minutes must be between 1 and 6000'); t.totalMinutes = m; changes.push(`${m} minutes in total`); }
    if (args.chunk_minutes) { t.chunkSize = args.chunk_minutes === 10 ? 10 : 30; changes.push(`${t.chunkSize}-minute chunks`); }
    if (resplit) t.chunks = buildChunks(t.totalMinutes, t.chunkSize, t.chunks);
    if (!changes.length) return 'Nothing to change.';
    planTasks(s, today);
    await db.write(key, [{ kind: 'task', id: t.id, data: cleanTask(t) }]);
    const left = t.chunks.filter((c) => !c.done);
    const dates = left.map((c) => c.date).filter(Boolean).sort();
    return `Updated "${t.name}": ${changes.join(', ')}. ${left.length} chunk(s) left${dates.length ? `, planned ${D.fmtDay(dates[0], today)}${dates.length > 1 ? ` to ${D.fmtDay(dates[dates.length - 1], today)}` : ''}` : ''}${t.unplaced ? `; ${t.unplaced} don't fit before the deadline yet` : ''}.`;
  }

  if (name === 'log_checkin') {
    const date = pickDate(args, today);
    const rows = [];
    const done = [];
    if (args.gym != null || args.calories_under != null) {
      const v = { ...(s.days[date] || {}) };
      if (args.gym != null) { if (args.gym) v.gym = true; else delete v.gym; done.push(args.gym ? 'gym ✓' : 'gym removed'); }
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

  if (name === 'mark_done') {
    const date = pickDate(args, today);
    const v = { ...(s.days[date] || {}), todos: [...(s.days[date]?.todos || [])].map((t) => ({ ...t })) };
    const options = [
      ...v.todos.filter((t) => !t.done).map((t) => ({ name: t.text, kind: 'todo', ref: t })),
      ...habitsOn(s, date).filter((h) => !habitMark(h, date)).map((h) => ({ name: h.name, kind: 'habit', ref: h })),
      ...s.habits.filter((h) => isAnytime(h) && !habitMark(h, date)).map((h) => ({ name: h.name, kind: 'habit', ref: h })),
      ...chunksOn(s, date).filter(({ c }) => !c.done).map(({ t, c }) => ({ name: `${t.name} ${chunkLabel(t, c)}`, kind: 'chunk', ref: { t, c } })),
      ...s.tasks.flatMap((t) => { const c = t.chunks.find((x) => !x.done); return c ? [{ name: t.name, kind: 'chunk', ref: { t, c } }] : []; }),
    ];
    const rows = new Map();
    const hit = [];
    const miss = [];
    for (const q of args.things || []) {
      const m = bestMatch(q, options);
      if (!m) { miss.push(q); continue; }
      options.splice(options.indexOf(m), 1);
      if (m.kind === 'todo') { m.ref.done = true; rows.set(`day:${date}`, dayRow(date, v)); hit.push(m.ref.text); }
      if (m.kind === 'habit') {
        const h = { ...m.ref, log: { ...(m.ref.log || {}), [date]: args.two_minute_version ? 'tiny' : true } };
        rows.set(`habit:${h.id}`, { kind: 'habit', id: h.id, data: h });
        hit.push(`${h.name}${args.two_minute_version ? ' (2-minute version)' : ''}`);
      }
      if (m.kind === 'chunk') {
        const { t, c } = m.ref;
        c.done = true; c.doneOn = date; c.date = date;
        rows.set(`task:${t.id}`, { kind: 'task', id: t.id, data: cleanTask(t) });
        hit.push(`${t.name} · ${chunkLabel(t, c)}`);
      }
    }
    if (rows.size) await db.write(key, [...rows.values()]);
    return `${hit.length ? `Ticked: ${hit.join('; ')}.` : 'Nothing ticked.'}${miss.length ? ` Couldn't find: ${miss.join('; ')} (call get_day to see the exact names).` : ''}`;
  }

  if (name === 'get_progress') {
    const target = s.settings.gymTarget || 3;
    const score = consistency(s, today, target);
    const camp = campFor(score);
    const next = CAMPS.find((c) => c.at > score);
    const g = gymStreak(s, today, target);
    const kg = range(bodySeries(s, 'kg', today, 30));
    const v = votes(s, today.slice(0, 8) + '01', today);
    const lines = [
      `Consistency over 4 weeks: ${Math.round(score * 100)}%. Pip the mouse is at ${camp.name}${next ? `; next stop ${next.name} at ${Math.round(next.at * 100)}%` : ' (the summit)'}.`,
      `Gym: ${g.thisWeek} of ${target} this week; ${g.weeks}-week streak.`,
      `Calories: ${calStreak(s, today)}-day run under ${s.settings.calMax || 1800}.`,
      kg ? `Weight (30 days): ${kg.min}–${kg.max} kg, latest ${kg.latest.v} kg.` : 'No weigh-ins in the last 30 days.',
      `Habits (streaks never break on one missed day):\n${s.habits.map((h) => `- ${h.name} (${AREAS[h.area]?.label}): ${habitStreak(h, today)} days`).join('\n')}`,
      `Identity votes this month: ${Object.entries(v).filter(([, n]) => n).map(([a, n]) => `${AREAS[a].label} ${n}`).join(', ') || 'none yet'}.`,
    ];
    return lines.join('\n');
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
export async function handleHttp(req, { db, now = () => new Date() }) {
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
  const env = { db, key, now: now() };
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map((m) => handleRpc(m, env)))).filter(Boolean);
    return out.length ? json(out) : new Response(null, { status: 202 });
  }
  const res = await handleRpc(body, env);
  return res ? json(res) : new Response(null, { status: 202 });
}
