// =====================================================================================
//  BODY TAB NUMBERS: Garmin's own scores, plus how your habits affect them
//  Sleep score, Body Battery, HRV status and stress are Garmin's own; this file only holds
//  the labels for Garmin's ranges and the habit comparison. Change the numbers freely.
//  Data: state.garmin['YYYY-MM-DD'] (see scripts/garmin_pull.py) and state.days[date].alcohol / .exercise
// =====================================================================================
import { addDays } from './dates.js';

export const SCORING = {
  sleepNeedMin: 480, // the dashed line on the sleep chart (8 h)

  // Garmin's own bands, lowest first: [from, label, colour]
  sleepBands: [[0, 'Poor', 'red'], [40, 'Fair', 'amber'], [60, 'Good', 'blue'], [80, 'Excellent', 'green']],
  batteryBands: [[0, 'Very low', 'red'], [26, 'Low', 'amber'], [51, 'Medium', 'blue'], [76, 'High', 'green']],
  stressBands: [[0, 'Resting', 'green'], [26, 'Low', 'blue'], [51, 'Medium', 'amber'], [76, 'High', 'red']],
  hrvStatus: { BALANCED: ['Balanced', 'green'], UNBALANCED: ['Unbalanced', 'amber'], LOW: ['Low', 'amber'], POOR: ['Poor', 'red'] },

  // Habit effects: compare the night after a habit with nights after days without it
  habits: [['exercise', 'Exercise'], ['alcohol', 'Alcohol']],
  lookbackDays: 90, // how far back to compare
  minNights: 3, // nights needed on EACH side (with and without) before showing an effect
  minDays: 7, // and at least this many nights of Garmin data in all
};

const num = (v) => typeof v === 'number' && Number.isFinite(v);
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;

/** Garmin's label and colour for a value, from one of the band lists above. */
export function band(bands, v) {
  if (!num(v)) return null;
  let out = bands[0];
  for (const b of bands) if (v >= b[0]) out = b;
  return { label: out[1], colour: out[2] };
}

/** Did you do the habit on `date`? Exercise also counts a ticked gym check-in. */
export function didHabit(state, date, habit) {
  const d = state.days?.[date] || {};
  if (habit === 'exercise') return d.exercise ?? !!d.gym;
  return !!d[habit];
}

// What we measure the morning after: [key, label, unit, higher is better?, how to read it]
export const MEASURES = [
  ['sleep', 'Sleep score', '', true, (r) => r?.sleep?.garminScore],
  ['battery', 'Body Battery on waking', '', true, (r) => r?.bb?.wake ?? r?.bb?.high],
  ['hrv', 'HRV', ' ms', true, (r) => r?.hrv],
  ['rhr', 'Resting HR', ' bpm', false, (r) => r?.rhr],
];

/** Nights of Garmin sleep data in the lookback window. */
export function nightsOfData(state, today) {
  let n = 0;
  for (let i = 0; i < SCORING.lookbackDays; i++) if (state.garmin?.[addDays(today, -i)]?.sleep?.total) n++;
  return n;
}

/**
 * How a habit changes the next morning's numbers. For each measure: average after the habit,
 * average after days without it, and the difference. null when there isn't enough data yet.
 */
export function habitEffect(state, today, habit) {
  if (nightsOfData(state, today) < SCORING.minDays) return null;
  const withH = [], without = [];
  for (let i = 1; i <= SCORING.lookbackDays; i++) {
    const day = addDays(today, -i); // the habit day; its night is filed under the next morning
    const morning = state.garmin?.[addDays(day, 1)];
    if (!morning?.sleep?.total) continue;
    (didHabit(state, day, habit) ? withH : without).push(morning);
  }
  if (withH.length < SCORING.minNights || without.length < SCORING.minNights) return { nights: withH.length, enough: false };
  const rows = [];
  for (const [key, label, unit, higherBetter, read] of MEASURES) {
    const a = withH.map(read).filter(num), b = without.map(read).filter(num);
    if (a.length < SCORING.minNights || b.length < SCORING.minNights) continue;
    const diff = Math.round(mean(a) - mean(b));
    rows.push({ key, label, unit, diff, good: diff === 0 ? null : (diff > 0) === higherBetter });
  }
  return { nights: withH.length, enough: true, rows };
}
