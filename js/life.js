// Systems, not goals. Habits, check-ins (gym, calories, body) and the numbers behind Progress.
// Pure functions over the app state, so they can be tested in Node.
//
// Rules, following Atomic Habits:
// - Never miss twice: one missed day (or week, for the gym) never breaks a streak; two in a row does.
// - The two-minute version counts. On a hard day, doing the tiny version keeps the system alive.
// - Today is never counted as missed while it's still today.
import { addDays, weekday, weekStart, diffDays } from './dates.js';

export const AREAS = {
  health: { label: 'Health', tint: 'green' },
  work: { label: 'Work', tint: 'blue' },
  study: { label: 'Study', tint: 'violet' },
  fun: { label: 'Fun', tint: 'pink' },
  home: { label: 'Home', tint: 'amber' },
};
export const AREA_ORDER = ['home', 'health', 'work', 'study', 'fun'];

const EVERY_DAY = [1, 2, 3, 4, 5, 6, 0];
const WEEKDAYS = [1, 2, 3, 4, 5];

/** Starter habits. Fixed ids, so two devices setting up at the same time don't make doubles. */
export function starterHabits(today) {
  const h = (id, area, name, days, minutes, tiny, identity, after = '') => ({
    id: 'starter-' + id, area, name, days, minutes, tiny, identity, after, since: today, log: {}, tint: AREAS[area].tint,
  });
  return [
    h('bed', 'home', 'Make my bed', EVERY_DAY, 2, 'Pull the duvet straight', 'I start the day calm', 'I wake up'),
    h('laundry', 'home', 'Laundry and a 1-hour tidy', [6], 60, 'Start one wash', 'I keep a calm home'),
    h('move', 'health', '10-minute walk or stretch', EVERY_DAY, 10, 'Shoes on, step outside', 'I move every day'),
    h('admin', 'work', 'Clear one admin task', WEEKDAYS, 15, 'Open the file', 'I keep on top of things'),
    h('course', 'study', '20 minutes of my course', EVERY_DAY, 20, 'Read one page', 'I keep learning'),
    h('joy', 'fun', 'Something just for me', EVERY_DAY, 20, 'Put on one song', 'I make time for joy'),
  ];
}

/** Older habits (from before areas existed) get sensible defaults. */
export function upgradeHabit(h, today) {
  if (!h.area) {
    const n = h.name.toLowerCase();
    h.area = /gym|walk|run|swim|yoga|stretch|water|sleep|cook|meal/.test(n) ? 'health'
      : /course|study|read|exam|learn/.test(n) ? 'study'
        : /clean|laundry|tidy|bed|dish|house/.test(n) ? 'home'
          : /work|admin|audit|email/.test(n) ? 'work' : 'fun';
  }
  h.tiny ??= '';
  h.identity ??= '';
  h.after ??= '';
  h.since ??= Object.keys(h.log || {}).sort()[0] || today;
  return h;
}

export const isScheduled = (h, d) => h.days.includes(weekday(d));
/** An "anytime" habit has no fixed days: you add it to a day when you choose (e.g. a course every few days). */
export const isAnytime = (h) => !h.days?.length;
/** For anytime habits: sessions in the last n days, and days since the last one. */
export function anytimeStats(h, today, n = 30) {
  const ds = Object.keys(h.log || {}).filter((d) => h.log[d] && d <= today).sort();
  const recent = ds.filter((d) => d > addDays(today, -n)).length;
  const last = ds[ds.length - 1];
  return { recent, last, daysSince: last ? diffDays(last, today) : null };
}
/** 'full' | 'tiny' | '' */
export const habitMark = (h, d) => (h.log?.[d] === 'tiny' ? 'tiny' : h.log?.[d] ? 'full' : '');

/** Days in a row this habit has held, never-miss-twice. Counts done days; one gap is forgiven. */
export function habitStreak(h, today) {
  let streak = 0;
  let missesInRow = 0;
  const start = h.since || addDays(today, -365);
  for (let d = today, i = 0; d >= start && i < 400; d = addDays(d, -1), i++) {
    if (!isScheduled(h, d)) continue;
    if (habitMark(h, d)) { streak++; missesInRow = 0; continue; }
    if (d === today) continue; // still time today
    missesInRow++;
    if (missesInRow >= 2) break;
  }
  return streak;
}

/** Done vs scheduled over the last n days (today counts only if done). */
export function habitRate(h, today, n = 28) {
  let done = 0;
  let due = 0;
  for (let i = 0; i < n; i++) {
    const d = addDays(today, -i);
    if (d < (h.since || '0000') || !isScheduled(h, d)) continue;
    const m = habitMark(h, d);
    if (d === today && !m) continue;
    due++;
    if (m) done++;
  }
  return { done, due };
}

// ---------- gym: counted in weeks ----------

export const gymCount = (state, from, to) => {
  let n = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) if (state.days?.[d]?.gym) n++;
  return n;
};

/** Weeks in a row with at least `target` sessions. This week counts once it's reached; one short week is forgiven. */
export function gymStreak(state, today, target = 3) {
  const first = Object.keys(state.days || {}).filter((d) => state.days[d].gym).sort()[0];
  if (!first) return { weeks: 0, thisWeek: 0 };
  const thisMon = weekStart(today);
  const thisWeek = gymCount(state, thisMon, today);
  let weeks = thisWeek >= target ? 1 : 0;
  let missesInRow = 0;
  for (let mon = addDays(thisMon, -7), i = 0; addDays(mon, 6) >= first && i < 104; mon = addDays(mon, -7), i++) {
    if (gymCount(state, mon, addDays(mon, 6)) >= target) { weeks++; missesInRow = 0; continue; }
    if (++missesInRow >= 2) break;
  }
  return { weeks, thisWeek };
}

/** Sessions per week for the last n weeks, oldest first. */
export function gymWeeks(state, today, n = 8) {
  const out = [];
  const mon = weekStart(today);
  for (let i = n - 1; i >= 0; i--) {
    const m = addDays(mon, -7 * i);
    out.push({ mon: m, count: gymCount(state, m, i === 0 ? today : addDays(m, 6)), current: i === 0 });
  }
  return out;
}

// ---------- calories: one tap, "stayed under?" ----------

/** Days in a row under your limit. A day you didn't log is skipped; one day over is forgiven. */
export function calStreak(state, today) {
  let streak = 0;
  let missesInRow = 0;
  let quiet = 0;
  for (let d = today, i = 0; i < 400; d = addDays(d, -1), i++) {
    const v = state.days?.[d]?.cal;
    if (v === 'in') { streak++; missesInRow = 0; quiet = 0; continue; }
    if (v === 'over') { if (++missesInRow >= 2) break; quiet = 0; continue; }
    if (d !== today && ++quiet > 7) break; // a week with nothing logged ends the run
  }
  return streak;
}

// ---------- body: weight and body fat ----------

export function bodySeries(state, key, today, n = 90) {
  const from = addDays(today, -(n - 1));
  const pts = Object.entries(state.body || {})
    .filter(([d, v]) => d >= from && d <= today && typeof v?.[key] === 'number')
    .map(([d, v]) => ({ d, v: v[key] }))
    .sort((a, b) => a.d.localeCompare(b.d));
  // 7-day average: smooths out water and salt, which is what the trend is about
  return pts.map((p) => {
    const win = pts.filter((q) => q.d <= p.d && diffDays(q.d, p.d) < 7);
    return { ...p, avg: win.reduce((a, q) => a + q.v, 0) / win.length };
  });
}

export function range(series) {
  if (!series.length) return null;
  const vs = series.map((p) => p.v);
  return { min: Math.min(...vs), max: Math.max(...vs), latest: series[series.length - 1], first: series[0] };
}

// ---------- consistency: how high Pip has climbed ----------

/**
 * How well your systems held over the last 4 weeks, from 0 to 1.
 * Habits count most; gym weeks and calorie days join in once you've logged them.
 */
export function consistency(state, today, gymTarget = 3) {
  const parts = [];
  let done = 0;
  let due = 0;
  for (const h of state.habits) {
    const r = habitRate(h, today, 28);
    done += r.done;
    due += r.due;
  }
  if (due) parts.push([done / due, 0.6]);
  const weeks = gymWeeks(state, today, 5).slice(0, 4); // the 4 full weeks before this one
  if (Object.values(state.days || {}).some((d) => d.gym)) {
    parts.push([weeks.filter((w) => w.count >= gymTarget).length / 4, 0.25]);
  }
  let calIn = 0;
  let calLogged = 0;
  for (let i = 0; i < 28; i++) {
    const v = state.days?.[addDays(today, -i)]?.cal;
    if (v) { calLogged++; if (v === 'in') calIn++; }
  }
  if (calLogged) parts.push([calIn / calLogged, 0.15]);
  if (!parts.length) return 0;
  const w = parts.reduce((a, [, wt]) => a + wt, 0);
  return parts.reduce((a, [v, wt]) => a + v * wt, 0) / w;
}

export const CAMPS = [
  { at: 0, name: 'Base camp' },
  { at: 0.25, name: 'Camp 1' },
  { at: 0.45, name: 'Camp 2' },
  { at: 0.65, name: 'Camp 3' },
  { at: 0.8, name: 'High camp' },
  { at: 0.92, name: 'The summit' },
];
export const campFor = (score) => [...CAMPS].reverse().find((c) => score >= c.at);

/** Identity votes: each tick is a vote for the person you're becoming. */
export function votes(state, from, to) {
  const out = Object.fromEntries(Object.keys(AREAS).map((a) => [a, 0]));
  for (const h of state.habits) {
    for (const d of Object.keys(h.log || {})) if (d >= from && d <= to && h.log[d]) out[h.area || 'fun']++;
  }
  for (const [d, v] of Object.entries(state.days || {})) if (d >= from && d <= to && v.gym) out.health++;
  return out;
}

/** 12 weeks × 7 days of marks for a heatmap, oldest week first, Monday at the top. */
export function heatmap(h, today, weeks = 12) {
  const startMon = addDays(weekStart(today), -7 * (weeks - 1));
  const cols = [];
  for (let w = 0; w < weeks; w++) {
    const col = [];
    for (let i = 0; i < 7; i++) {
      const d = addDays(startMon, w * 7 + i);
      // a done day always shows, scheduled or not; anytime habits never show "missed"
      const state = d > today ? 'future'
        : habitMark(h, d) || (d < (h.since || '0000') || !isScheduled(h, d) ? 'off' : d === today ? 'today' : 'miss');
      col.push({ d, state });
    }
    cols.push(col);
  }
  return cols;
}
