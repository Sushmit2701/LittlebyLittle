// The calendar engine: places your tasks (and habits that want a time) into free time around your rota,
// Reclaim-style. Pure functions over the app state, so they can be tested in Node and reused by
// the Claude connector.
//
// Rules:
// - A task is split into blocks between its shortest and longest length (30 min – 2 h by default),
//   spread across the days before its deadline, aiming to finish a day early.
// - Blocks you've ticked, blocks you've moved yourself (pinned) and blocks whose time has come stay
//   exactly where they are. Only future, untouched blocks are re-arranged when something changes.
// - A block whose time has passed without a tick stays on the calendar until you decide:
//   did it, reschedule, or drop. Nothing silently moves.
// - Busy time comes from your calendars (rota) and anything you add by hand. After a night shift
//   that ends in the morning, nothing is placed until early afternoon.
// - Jobs are quick things for a day (work or home) with no set time. They're a checklist, not
//   blocks. A job given a time shows on the calendar there, and tasks are placed around it.
// - Work days get less task time, and days after a long shift (10 h+) less again. Deadlines more
//   than a week away are placed in the week before them, not in your next free weekend.
import { addDays, weekday, diffDays } from './dates.js';

export const toMin = (hhmm) => { const [h, m] = String(hhmm || '0:0').split(':').map(Number); return h * 60 + (m || 0); };
export const hhmm = (min) => `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
const endMin = (s) => { const m = toMin(s); return m <= 6 * 60 ? m + 24 * 60 : m; }; // "00:00" → midnight at the end of the day

export const DEFAULT_HOURS = {
  weekdayStart: '08:00', weekdayEnd: '22:00',
  weekendStart: '09:00', weekendEnd: '22:00',
  friSatEnd: '00:00', // Friday and Saturday nights run later
  nightRecovery: true, // after a night shift ending in the morning, keep the day free until 14:00
};
const GAP = 10; // breathing room between blocks
const SHIFT_GAP = 30; // travel / changing time around shifts

export const hoursOf = (settings) => ({ ...DEFAULT_HOURS, ...(settings.hours || {}) });

/** When tasks may be placed automatically on a date. */
export function dayWindow(settings, date) {
  const h = hoursOf(settings);
  const wd = weekday(date);
  const weekend = wd === 0 || wd === 6;
  const start = toMin(weekend ? h.weekendStart : h.weekdayStart);
  const end = wd === 5 || wd === 6 ? endMin(h.friSatEnd) : endMin(weekend ? h.weekendEnd : h.weekdayEnd);
  return [start, Math.max(start, end)];
}

/** Busy stretches on a date: calendar events, things added by hand, and sleep after nights. */
export function busyOn(state, date, events = []) {
  const out = [];
  for (const e of events) if (e.date === date && !e.allDay) out.push({ start: e.start, end: e.end, label: e.title || 'Busy', source: 'calendar' });
  for (const b of state.days?.[date]?.busy || []) out.push({ start: b.start, end: b.end, label: b.label || 'Busy', source: 'manual', id: b.id });
  if (hoursOf(state.settings).nightRecovery) {
    // a shift that carried on past midnight and finished in the morning
    const night = events.find((e) => e.date === date && !e.allDay && e.start === 0 && e.end >= 5 * 60 && e.end <= 13 * 60);
    if (night) out.push({ start: night.end, end: 14 * 60, label: 'Sleep after nights', source: 'rest' });
  }
  return out.sort((a, b) => a.start - b.start);
}

const blockMin = (b) => b.end - b.start;
export const jobLen = (j) => Math.max(5, j.minutes || 15);
const LONG_SHIFT = 10 * 60;

/** How urgent a job is: red first, then orange, then green; jobs with no colour sit between orange and green. */
export const PRI = { red: 0, amber: 1, green: 2 };

const PRI_WORD = {
  red: 'red', urgent: 'red', asap: 'red', 'high priority': 'red',
  orange: 'amber', amber: 'amber', yellow: 'amber', soon: 'amber', 'medium priority': 'amber',
  green: 'green', 'can wait': 'green', 'not urgent': 'green', 'low priority': 'green',
};
const PRI_ALT = 'high priority|medium priority|low priority|not urgent|can wait|urgent|asap|soon|red|orange|amber|yellow|green';
const RE_PRI_END = new RegExp(`(?:^|[\\s,;:(\\-–—]+)(?:it'?s\\s+)?(?:a\\s+)?(${PRI_ALT})(?:\\s+light)?\\)?[\\s!.]*$`, 'i');
const RE_PRI_START = new RegExp(`^\\s*(${PRI_ALT})(?:\\s+light)?\\s*[:,\\-–—!]\\s*`, 'i');
const RE_PRI_LIGHT = /\b(red|orange|amber|yellow|green)\s+light\b/i;

/**
 * Pull an urgency colour out of what was typed or said: "chase the MRI report, urgent",
 * "red light: call Miss P", "charge the car green". Only at the start or end (or "… light"
 * anywhere), so "buy green beans" stays as it is. Returns { text, pri } (pri: red | amber | green | null).
 */
export function splitPriority(text) {
  const t = String(text || '');
  for (const re of [RE_PRI_LIGHT, RE_PRI_START, RE_PRI_END]) {
    const m = t.match(re);
    if (!m) continue;
    const rest = (t.slice(0, m.index) + ' ' + t.slice(m.index + m[0].length)).replace(/\s{2,}/g, ' ').replace(/^[\s,;:\-–—]+|[\s,;:\-–—]+$/g, '').trim();
    if (!rest) continue; // the whole thing is a colour: not a job name
    return { text: rest, pri: PRI_WORD[m[1].toLowerCase()] };
  }
  return { text: t, pri: null };
}

/**
 * Jobs for a day: the day's own, plus open ones carried over from earlier days (they keep stacking
 * until ticked). Your own order (dragged by hand) comes first, then urgency, then time.
 */
export function jobsFor(state, date, today) {
  return (state.jobs || []).filter((j) => (j.done ? (j.doneOn || j.date) === date : j.date === date || (date === today && j.date < today)))
    .sort((a, b) => (!!a.done - !!b.done) || ((a.rank ?? 1e9) - (b.rank ?? 1e9)) || (PRI[a.pri] ?? 1.5) - (PRI[b.pri] ?? 1.5)
      || ((a.at ?? 9999) - (b.at ?? 9999)) || a.date.localeCompare(b.date) || (a.createdAt || '').localeCompare(b.createdAt || ''));
}

/** Longest calendar shift on a date, in minutes (0 if none). */
export function shiftOn(events, date) {
  return events.filter((e) => e.date === date && !e.allDay).reduce((m, e) => Math.max(m, e.end - e.start), 0);
}

/** Task blocks and habit slots that sit on top of a shift or busy time. */
export function clashesOn(state, date, events = []) {
  const busy = busyOn(state, date, events);
  const out = [];
  for (const it of itemsOn(state, date, events)) {
    if (!['task', 'habit'].includes(it.kind) || it.done || it.block?.done) continue; // jobs are fine during a shift: you do them at work
    const hit = busy.find((b) => it.start < b.end && it.end > b.start);
    if (hit) out.push({ item: it, with: hit });
  }
  return out;
}
export const isPast = (b, today, nowMin) => b.date < today || (b.date === today && b.end <= nowMin);
const hasStarted = (b, today, nowMin) => b.date < today || (b.date === today && b.start < nowMin);

/** Blocks that stay put when the plan is re-arranged. */
export const isKept = (b, today, nowMin) => b.done || b.pinned || hasStarted(b, today, nowMin);

export function taskLeft(t) {
  const covered = (t.blocks || []).reduce((a, b) => a + blockMin(b), 0);
  return Math.max(0, t.totalMinutes - covered);
}
export const taskDoneMinutes = (t) => (t.blocks || []).filter((b) => b.done).reduce((a, b) => a + blockMin(b), 0);

/** Untimed past work (from before the calendar) counts as done but isn't drawn. */
export const visibleBlocks = (t) => (t.blocks || []).filter((b) => !b.untimed);

function subtract(intervals, [a, b]) {
  const out = [];
  for (const [x, y] of intervals) {
    if (b <= x || a >= y) { out.push([x, y]); continue; }
    if (a > x) out.push([x, a]);
    if (b < y) out.push([b, y]);
  }
  return out;
}

/** Free intervals on a date for automatic placing. */
export function freeOn(state, date, events, today, nowMin, extraTaken = []) {
  let [start, end] = dayWindow(state.settings, date);
  if (date === today) start = Math.max(start, Math.ceil((nowMin + 5) / 15) * 15);
  if (date < today || start >= end) return [];
  let free = [[start, end]];
  for (const b of busyOn(state, date, events)) free = subtract(free, [b.start - (b.source === 'calendar' ? SHIFT_GAP : GAP), b.end + (b.source === 'calendar' ? SHIFT_GAP : GAP)]);
  const taken = [...extraTaken];
  for (const t of state.tasks) for (const b of t.blocks || []) if (b.date === date && !b.untimed) taken.push([b.start, b.end]);
  for (const h of state.habits) { const p = h.placed?.[date]; if (p && !p.skipped) taken.push([p.start, p.end]); }
  for (const j of state.jobs || []) if (j.date === date && j.at != null && !j.done) taken.push([j.at, j.at + jobLen(j)]);
  for (const [a, b] of taken) free = subtract(free, [a - GAP, b + GAP]);
  return free.filter(([a, b]) => b - a >= 15);
}

// Prefer after-work stretches, then mornings: a free hour at 17:30 feels better than one at 08:00.
const pickOrder = (free) => [...free].sort((x, y) => {
  const ax = x[0] >= 12 * 60 ? 0 : 1;
  const ay = y[0] >= 12 * 60 ? 0 : 1;
  return ax - ay || x[0] - y[0];
});

const taskMinutesOn = (state, date) => state.tasks.reduce((a, t) => a + (t.blocks || []).filter((b) => b.date === date && !b.untimed).reduce((x, b) => x + blockMin(b), 0), 0);

/**
 * Re-arrange the future. Keeps done, pinned and started blocks; places everything else again.
 * `events` are calendar events [{ date, start, end, title, allDay }] in local time.
 * Returns the ids of tasks and habits whose blocks changed, so only those need saving.
 */
export function reflow(state, today, nowMin, events = []) {
  const changed = { tasks: new Set(), habits: new Set() };
  const caps = { long: state.settings.capLong ?? 60, work: state.settings.capWork ?? 120, off: state.settings.capOff ?? 180 };
  const capFor = (d) => { const s = shiftOn(events, d); return s >= LONG_SHIFT ? caps.long : s >= 4 * 60 ? caps.work : caps.off; };

  // 1. clear future, untouched blocks and habit slots
  for (const t of state.tasks) {
    const before = JSON.stringify(t.blocks || []);
    t.blocks = (t.blocks || []).filter((b) => b.untimed || isKept(b, today, nowMin));
    for (const b of t.blocks) if (!b.done && !b.pinned && !b.kept && hasStarted(b, today, nowMin)) b.kept = true; // now part of the record (and synced)
    t._before = before;
  }
  for (const h of state.habits) {
    const before = JSON.stringify(h.placed || {});
    h.placed = Object.fromEntries(Object.entries(h.placed || {}).filter(([d, p]) => p.pinned || p.kept || p.skipped || d < today || (d === today && p.start < nowMin) || h.log?.[d]));
    h.missing = [];
    for (const [d, p] of Object.entries(h.placed)) if (!p.pinned && !p.kept && (d < today || (d === today && p.start < nowMin))) p.kept = true;
    h._before = before;
  }

  // 2. set-day habits that want a time ("Give it a time") get a slot on each of their days for the next
  //    two weeks. The rest are ticked off in Check-in whenever they get done, without taking calendar time.
  for (const h of state.habits) {
    if (!h.days?.length || !h.timed) continue;
    for (let i = 0; i < 14; i++) {
      const d = addDays(today, i);
      if (!h.days.includes(weekday(d)) || h.placed[d] || h.log?.[d] || h.skips?.[d] || d < (h.since || '0000')) continue;
      const len = Math.max(10, Math.min(h.minutes || 30, 180));
      const free = pickOrder(freeOn(state, d, events, today, nowMin)).find(([a, b]) => b - a >= len);
      if (free) h.placed[d] = { start: free[0], end: free[0] + len, auto: true };
      else if (i < 7) h.missing.push(d); // no room that day: said out loud, not silently dropped
    }
  }

  // 3. tasks, soonest deadline first (high priority first on the same day)
  const order = state.tasks.filter((t) => !t.archived).sort((a, b) => a.deadline.localeCompare(b.deadline) || (b.priority === 'high') - (a.priority === 'high'));
  for (const t of order) {
    let left = taskLeft(t);
    t.unplaced = 0;
    t.overdue = t.deadline < today && left > 0;
    if (left <= 0) continue;
    const minB = t.minBlock || 30;
    const maxB = Math.max(minB, t.maxBlock || 120);
    let target = addDays(t.deadline, -1); // finish a day early
    if (t.overdue) target = addDays(today, 6);
    else if (target < today) target = t.deadline;
    const days = [];
    for (let d = today; d <= target; d = addDays(d, 1)) days.push(d);
    if (!t.overdue && t.deadline > target) days.push(t.deadline); // the deadline day itself, as a last resort
    const place = (list) => {
      // round-robin over the days, one block per day per pass, so work spreads out instead of piling up
      for (let pass = 0; pass < 12 && left > 0; pass++) {
        let placed = false;
        let skipped = false;
        for (const d of list) {
          if (left <= 0) break;
          if (d === t.deadline && list.length > 1 && pass === 0 && !t.overdue) { skipped = true; continue; } // keep the deadline day free if possible
          const room = capFor(d) - taskMinutesOn(state, d);
          if (room < Math.min(minB, left)) continue;
          const free = pickOrder(freeOn(state, d, events, today, nowMin));
          const want = Math.min(maxB, left, room);
          // a stretch that fits the whole block if possible, otherwise one that fits at least the shortest
          const slot = free.find(([a, b]) => b - a >= want) || free.find(([a, b]) => b - a >= Math.min(minB, left));
          if (!slot) continue;
          let len = Math.min(want, slot[1] - slot[0]);
          if (len < Math.min(minB, left)) continue;
          len = Math.floor(len / 5) * 5;
          // don't leave a tiny leftover: take it now if it's under the shortest block
          if (left - len > 0 && left - len < minB && slot[1] - slot[0] >= left) len = left;
          t.blocks.push({ id: `${t.id}-${d}-${slot[0]}`, date: d, start: slot[0], end: slot[0] + len });
          left -= len;
          placed = true;
        }
        if (!placed && !(skipped && pass === 0)) break; // the deadline day still gets its turn
      }
    };
    // a far-off deadline: try the week before it first, so this weekend isn't filled with it
    const late = days.length > 8 ? days.filter((d) => d >= addDays(target, -6)) : null;
    if (late) place(late);
    place(days);
    t.unplaced = left;
    t.blocks.sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start);
  }

  for (const t of state.tasks) { if (JSON.stringify(t.blocks) !== t._before) changed.tasks.add(t.id); delete t._before; }
  for (const h of state.habits) { if (JSON.stringify(h.placed || {}) !== h._before) changed.habits.add(h.id); delete h._before; }
  return changed;
}

/** Everything on a date, in time order, for drawing: shifts, busy time, task blocks and habit slots. */
export function itemsOn(state, date, events = []) {
  const out = busyOn(state, date, events).map((b) => ({ kind: b.source === 'manual' ? 'busy' : b.source === 'rest' ? 'rest' : 'event', ...b }));
  for (const t of state.tasks) {
    const vis = visibleBlocks(t);
    vis.forEach((b) => { if (b.date === date) out.push({ kind: 'task', start: b.start, end: b.end, label: t.name, task: t, block: b, part: vis.indexOf(b) + 1, parts: vis.length + (t.unplaced ? 1 : 0) }); });
  }
  for (const j of state.jobs || []) if (j.date === date && j.at != null) out.push({ kind: 'job', start: j.at, end: j.at + jobLen(j), label: j.text, job: j, done: !!j.done });
  for (const h of state.habits) { const p = h.placed?.[date]; if (p && !p.skipped) out.push({ kind: 'habit', start: p.start, end: p.end, label: h.name, habit: h, slot: p, done: !!h.log?.[date] }); }
  for (const e of events) if (e.date === date && e.allDay) out.push({ kind: 'allday', start: 0, end: 0, label: e.title });
  return out.sort((a, b) => a.start - b.start || (a.kind === 'event' ? -1 : 1));
}

/** Past task blocks not ticked, and habit slots not done: they wait for a decision. */
export function reviewItems(state, today, nowMin) {
  const out = [];
  for (const t of state.tasks) for (const b of visibleBlocks(t)) if (!b.done && isPast(b, today, nowMin)) out.push({ kind: 'task', task: t, block: b });
  for (const h of state.habits) {
    for (const [d, p] of Object.entries(h.placed || {})) {
      if (!h.log?.[d] && !p.skipped && (d < today || (d === today && p.end <= nowMin)) && diffDays(d, today) <= 7) out.push({ kind: 'habit', habit: h, date: d, slot: p });
    }
  }
  return out.sort((a, b) => (a.block?.date || a.date).localeCompare(b.block?.date || b.date));
}

/** Old tasks (from before the calendar) keep their done work as untimed blocks. */
export function upgradeTask(t) {
  if (t.blocks) return t;
  const blocks = (t.chunks || []).filter((c) => c.done).map((c) => ({ id: c.id, date: c.doneOn || c.date || t.createdAt, start: 12 * 60, end: 12 * 60 + c.minutes, done: true, untimed: true }));
  const out = { ...t, minBlock: t.chunkSize === 10 ? 10 : 30, maxBlock: 120, blocks };
  delete out.chunks; delete out.chunkSize; delete out.unplaced; delete out.overdue;
  return out;
}
