// =====================================================================================
//  SCORING FORMULAS: Sleep, Recovery and Strain
//  Every number that decides a score is in this file. Change them freely: past days are
//  re-scored from the raw Garmin numbers each time the Body tab opens.
//  Data: state.garmin['YYYY-MM-DD'] = { sleep: { total, deep, light, rem, awake, bedMin, ... },
//        rhr, hrv, hrMax, hrBands: { '120': minutes, ... }, acts: [...] } (see scripts/garmin_pull.py)
// =====================================================================================
import { addDays } from './dates.js';

export const SCORING = {
  minDays: 7, // fewer days of data than this → "Not enough data yet" instead of a score

  // ----- Sleep score (0–100) -----
  sleepNeedMin: 480, // how much sleep you need, in minutes (8 h)
  sleepWeights: { hours: 50, efficiency: 20, stages: 20, regular: 10 }, // add up to 100
  efficiencyRange: [0.8, 0.95], // asleep ÷ in bed: 80 % or less scores 0, 95 % or more full marks
  stagesTarget: 0.4, // deep + REM as a share of sleep; 40 % or more gets full marks
  regularMaxMin: 90, // bedtime this many minutes off your usual (7-night median) scores 0

  // ----- Recovery (0–100), against your own last 7 days -----
  recoveryWeights: { hrv: 50, rhr: 25, sleep: 25 }, // without HRV: resting HR 50, sleep 50
  hrvSwing: 0.25, // HRV 25 % above your 7-day average → 100; 25 % below → 0
  rhrSwing: 0.125, // resting HR 12.5 % below your average → 100; 12.5 % above → 0
  zones: { green: 67, amber: 34 }, // 67+ green, 34–66 amber, under 34 red

  // ----- Strain (0–21), from the day's heart rate -----
  maxHr: 190, // your maximum heart rate; change it to your own
  strainFromHrr: 0.3, // only time above 30 % of your heart-rate reserve counts (ignores sitting about)
  strainK: 120, // how fast strain climbs: TRIMP 120 ≈ strain 13
  // How much strain suits today's recovery: target = base + recovery × perPoint, ± width
  target: { base: 6, perPoint: 0.12, width: 2 }, // recovery 100 → 16–20, 50 → 10–14, 0 → 4–8
};

const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const num = (v) => typeof v === 'number' && Number.isFinite(v);

/** The rows of the `n` days before `date` (not counting it), newest first. */
function before(state, date, n) {
  const out = [];
  for (let i = 1; i <= n; i++) { const r = state.garmin?.[addDays(date, -i)]; if (r) out.push(r); }
  return out;
}

/** How many days (up to and including `date`, within 30) have any Garmin data. */
export function daysOfData(state, date) {
  let n = 0;
  for (let i = 0; i < 30; i++) { const r = state.garmin?.[addDays(date, -i)]; if (r && (r.sleep?.total || num(r.rhr) || r.hrBands)) n++; }
  return n;
}
export const enoughData = (state, date) => daysOfData(state, date) >= SCORING.minDays;

// Minutes between two bedtimes, going round midnight (23:50 and 00:10 are 20 minutes apart).
const bedGap = (a, b) => { const d = Math.abs(a - b) % 1440; return Math.min(d, 1440 - d); };
function medianBed(list) {
  // shift times so the evening is continuous: 18:00 → 0 … 17:59 → 1439
  const v = list.map((m) => (m - 1080 + 1440) % 1440).sort((x, y) => x - y);
  if (!v.length) return null;
  const mid = v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
  return (mid + 1080) % 1440;
}

/** Sleep score 0–100 for the night filed under `date` (the morning you woke up), with its parts. */
export function sleepScore(state, date) {
  const s = state.garmin?.[date]?.sleep;
  if (!s?.total) return null;
  const W = SCORING.sleepWeights;
  const hours = clamp(s.total / SCORING.sleepNeedMin);
  const inBed = s.total + (s.awake || 0);
  const [e0, e1] = SCORING.efficiencyRange;
  const efficiency = clamp((s.total / inBed - e0) / (e1 - e0));
  const stages = num(s.deep) && num(s.rem) ? clamp((s.deep + s.rem) / s.total / SCORING.stagesTarget) : 0.5;
  const usual = medianBed(before(state, date, 7).map((r) => r.sleep?.bedMin).filter(num));
  const regular = num(s.bedMin) && usual !== null ? clamp(1 - bedGap(s.bedMin, usual) / SCORING.regularMaxMin) : 0.5;
  const score = Math.round(hours * W.hours + efficiency * W.efficiency + stages * W.stages + regular * W.regular);
  return { score, parts: { hours, efficiency, stages, regular } };
}

/** Recovery 0–100 for `date`, from last night's HRV and resting HR against the 7 days before, and sleep. */
export function recovery(state, date) {
  const r = state.garmin?.[date];
  if (!r || !enoughData(state, date)) return null;
  const prev = before(state, date, 7);
  const hrvBase = prev.map((p) => p.hrv).filter(num);
  const rhrBase = prev.map((p) => p.rhr).filter(num);
  const sleep = sleepScore(state, date)?.score ?? 50;
  const hrv = num(r.hrv) && hrvBase.length >= 3 ? clamp(0.5 + (r.hrv / mean(hrvBase) - 1) / (2 * SCORING.hrvSwing)) * 100 : null;
  const rhr = num(r.rhr) && rhrBase.length >= 3 ? clamp(0.5 + (1 - r.rhr / mean(rhrBase)) / (2 * SCORING.rhrSwing)) * 100 : null;
  if (rhr === null && hrv === null) return null;
  const W = SCORING.recoveryWeights;
  const score = hrv === null
    ? Math.round(rhr * 0.5 + sleep * 0.5)
    : Math.round((hrv * W.hrv + (rhr ?? 50) * W.rhr + sleep * W.sleep) / (W.hrv + W.rhr + W.sleep));
  return {
    score,
    zone: score >= SCORING.zones.green ? 'green' : score >= SCORING.zones.amber ? 'amber' : 'red',
    hrv: r.hrv, hrvAvg: hrvBase.length ? Math.round(mean(hrvBase)) : null,
    rhr: r.rhr, rhrAvg: rhrBase.length ? Math.round(mean(rhrBase)) : null,
  };
}

/** Training load (TRIMP) for one day: minutes × effort, where hard minutes count far more. */
export function trimp(row, restHr) {
  const max = SCORING.maxHr;
  const rest = num(restHr) ? restHr : 60;
  const effort = (bpm) => { const hrr = (bpm - rest) / (max - rest); return hrr < SCORING.strainFromHrr ? 0 : hrr * 0.64 * Math.exp(1.92 * hrr); };
  if (row?.hrBands) return Object.entries(row.hrBands).reduce((t, [band, min]) => t + min * effort(Number(band) + 2.5), 0);
  // no all-day heart rate: use the workouts' average heart rate
  return (row?.acts || []).reduce((t, a) => t + (num(a.avgHr) && num(a.min) ? a.min * effort(a.avgHr) : 0), 0);
}

/** Strain 0–21 for `date`, and the range that suits today's recovery. */
export function strain(state, date) {
  const r = state.garmin?.[date];
  if (!r || !enoughData(state, date)) return null;
  const rest = r.rhr ?? before(state, date, 7).map((p) => p.rhr).find(num);
  const value = Math.round(21 * (1 - Math.exp(-trimp(r, rest) / SCORING.strainK)) * 10) / 10;
  const rec = recovery(state, date);
  const T = SCORING.target;
  const mid = rec ? T.base + rec.score * T.perPoint : null;
  const target = rec ? [Math.max(0, Math.round(mid - T.width)), Math.min(21, Math.round(mid + T.width))] : null;
  return { value, target, left: target ? Math.max(0, Math.round((target[1] - value) * 10) / 10) : null, acts: r.acts || [] };
}
