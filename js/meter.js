// The productivity meter: what you got done each day and week, and how the weeks are trending.
// It's honest about what you planned: a block you push off its day, drop or skip counts as not done
// (gently: it only lowers the score, nothing is lost), and a quiet week is just a quiet week.
import { addDays, weekStart, diffDays } from './dates.js';
import { isScheduled } from './life.js';

const isPastBlock = (b, today, nowMin) => b.date < today || (b.date === today && b.end <= nowMin);
const len = (b) => Math.max(0, b.end - b.start);
export const jobMin = (j) => j.minutes || (j.at != null && j.end != null ? j.end - j.at : 15);

/**
 * Remember something planned for day d that was moved to a later day, dropped or skipped,
 * so the meter still sees it as planned and not done. Only for days up to today.
 */
export function noteLetGo(state, d, today, entry) {
  if (!d || d > today || !(entry.min > 0)) return;
  const v = (state.days ||= {})[d] ||= {};
  const list = (v.letGo ||= []);
  if (!list.some((x) => x.id === entry.id)) list.push({ id: entry.id, min: Math.round(entry.min), how: entry.how, name: entry.name || '' });
}

/** One day: minutes of task work done, minutes of habits done, and what was due. */
export function dayStats(state, d, today, nowMin) {
  let taskMin = 0;
  let blocksDone = 0;
  let missedMin = 0;
  let blocksMissed = 0;
  let jobsDone = 0;
  let jobsMissed = 0;
  for (const t of state.tasks) {
    for (const b of t.blocks || []) {
      if (b.done && (b.doneOn || b.date) === d) { taskMin += len(b); blocksDone++; }
      else if (!b.done && b.date === d && isPastBlock(b, today, nowMin)) { missedMin += len(b); blocksMissed++; }
    }
  }
  for (const j of state.jobs || []) {
    if (j.done && (j.doneOn || j.date) === d) { taskMin += jobMin(j); jobsDone++; }
    // a job still open after its day counts as not done for that day (it carries on to today)
    else if (!j.done && j.date === d && d < today) { missedMin += jobMin(j); jobsMissed++; }
  }
  const letGo = state.days?.[d]?.letGo || [];
  for (const x of letGo) missedMin += x.min || 0;
  let habitMin = 0;
  let habitsDone = 0;
  let habitsDue = 0;
  let habitsSkipped = 0;
  const past = d < today || d === today;
  for (const h of state.habits) {
    const done = !!h.log?.[d];
    const slot = h.placed?.[d];
    const skipped = !!(h.skips?.[d] || slot?.skipped);
    // a skip still counts as due (and not done): it was on the plan
    const due = d >= (h.since || '0000') && (skipped || (h.days?.length ? isScheduled(h, d) : !!slot));
    if (done) { habitsDone++; habitMin += slot ? len(slot) : h.minutes || 0; }
    // a habit only counts as due once its day is over (or it's done, or skipped)
    if (due && past && (done || skipped || d < today || (slot && slot.end <= nowMin))) { habitsDue++; if (skipped && !done) habitsSkipped++; }
    else if (done && !due) habitsDue++; // an extra session counts as done, not as a miss
  }
  const v = state.days?.[d] || {};
  return { date: d, taskMin, habitMin, focusMin: taskMin + habitMin, blocksDone, blocksMissed, missedMin, jobsDone, jobsMissed, letGo: letGo.length, habitsDone, habitsDue, habitsSkipped, gym: !!v.gym, cal: v.cal };
}

/**
 * A week (Monday start) → totals and a 0–100 score.
 * Score: 60% task time done of task time due, 25% habits done of habits due, 15% gym and calories.
 * Parts with nothing due are left out, so a week with no tasks isn't marked down.
 */
export function weekStats(state, start, today, nowMin) {
  const days = [];
  for (let i = 0; i < 7; i++) days.push(dayStats(state, addDays(start, i), today, nowMin));
  const sum = (k) => days.reduce((a, x) => a + (typeof x[k] === 'number' ? x[k] : x[k] ? 1 : 0), 0);
  const w = {
    start, days,
    taskMin: sum('taskMin'), habitMin: sum('habitMin'), focusMin: sum('focusMin'), missedMin: sum('missedMin'),
    blocksDone: sum('blocksDone'), blocksMissed: sum('blocksMissed'), jobsDone: sum('jobsDone'), jobsMissed: sum('jobsMissed'), letGo: sum('letGo'),
    habitsDone: sum('habitsDone'), habitsDue: sum('habitsDue'), habitsSkipped: sum('habitsSkipped'),
    gym: sum('gym'), calIn: days.filter((x) => x.cal === 'in').length, calLogged: days.filter((x) => x.cal).length,
  };
  const elapsed = Math.max(1, Math.min(7, diffDays(start, today) + 1)); // days of this week so far
  const parts = [];
  if (w.taskMin + w.missedMin > 0) parts.push([0.6, w.taskMin / (w.taskMin + w.missedMin)]);
  if (w.habitsDue > 0) parts.push([0.25, Math.min(1, w.habitsDone / w.habitsDue)]);
  const target = state.settings.gymTarget || 3;
  const checks = [];
  if (w.gym || elapsed >= 3) checks.push(Math.min(1, w.gym / Math.max(1, (target * elapsed) / 7)));
  if (w.calLogged) checks.push(w.calIn / w.calLogged);
  if (checks.length) parts.push([0.15, checks.reduce((a, b) => a + b, 0) / checks.length]);
  const weight = parts.reduce((a, [k]) => a + k, 0);
  w.score = weight ? Math.round((100 * parts.reduce((a, [k, v]) => a + k * v, 0)) / weight) : null;
  return w;
}

/** The last n weeks, oldest first (the last one is this week, so far). */
export function weekTrend(state, today, nowMin, n = 8) {
  const thisWeek = weekStart(today);
  return Array.from({ length: n }, (_, i) => weekStats(state, addDays(thisWeek, -7 * (n - 1 - i)), today, nowMin));
}

/** Days in a row with something done (a block or a habit). Today only adds, never breaks it. */
export function activeStreak(state, today, nowMin) {
  let n = 0;
  let d = today;
  const has = (x) => { const s = dayStats(state, x, today, nowMin); return s.blocksDone + s.jobsDone + s.habitsDone > 0; };
  if (has(today)) n++;
  d = addDays(today, -1);
  for (let i = 0; i < 365 && has(d); i++) { n++; d = addDays(d, -1); }
  return n;
}

export function level(score) {
  if (score == null) return { name: 'Fresh start', line: 'Tick a block or a habit and the meter wakes up.' };
  if (score >= 85) return { name: 'On a roll', line: 'You’re doing what you planned. Lovely.' };
  if (score >= 65) return { name: 'Steady', line: 'Steady progress. That’s how big things get done.' };
  if (score >= 40) return { name: 'Building', line: 'Some done, some moved. That still counts.' };
  return { name: 'Gentle week', line: 'A lighter week. Rest is part of the system too.' };
}
