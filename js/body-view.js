// Steps, weight and body fat on Progress: three small cards in the style of Apple Health's
// highlights. Today against your usual, one line each, and the last 7 days one tap away.
import { addDays, fmtDay, fromStr, diffDays } from './dates.js';

const fmt = (n) => Math.round(n).toLocaleString('en-GB');
const hhmm = (m) => { const h = Math.floor(m / 60) % 24; return `${h % 12 || 12} ${h < 12 ? 'am' : 'pm'}`; };

/**
 * Steps: when Garmin has a count for the day, use it (and its steps through the day). Apple Health's
 * sum from the shortcut counts the phone AND the band, so it doubles up on days you wear the band.
 */
export function withGarminSteps(state) {
  if (!state.garmin) return state;
  const body = { ...(state.body || {}) };
  for (const [d, g] of Object.entries(state.garmin)) {
    if (typeof g?.gSteps !== 'number' || body[d]?.stepsFrom === 'phone') continue; // stepsFrom 'phone': keep Apple Health's number
    body[d] = { ...(body[d] || {}), steps: g.gSteps, stepsAt: Array.isArray(g.stepsAt) ? g.stepsAt : [] };
  }
  return { ...state, body };
}

/** A day's readings as [minute, steps] points: what the shortcut sent through the day, ending at the total. */
export function dayCurve(rec, endMin = 1440) {
  if (typeof rec?.steps !== 'number') return null;
  const pts = (Array.isArray(rec.stepsAt) ? rec.stepsAt : [])
    .filter((p) => Array.isArray(p) && p[0] >= 0 && p[0] <= 1440 && typeof p[1] === 'number')
    .map((p) => [p[0], Math.min(p[1], rec.steps)])
    .sort((a, b) => a[0] - b[0]);
  const out = [[0, 0], ...pts];
  if (!pts.length || pts[pts.length - 1][1] < rec.steps) out.push([Math.max(pts.length ? pts[pts.length - 1][0] : 0, Math.min(endMin, 1440)), rec.steps]);
  return out;
}

/** Steps on a curve at a given minute (straight lines between readings; flat after the last one). */
export function stepsAt(curve, m) {
  for (let i = 1; i < curve.length; i++) {
    const [m0, v0] = curve[i - 1], [m1, v1] = curve[i];
    if (m <= m1) return m1 === m0 ? v1 : v0 + ((v1 - v0) * (m - m0)) / (m1 - m0);
  }
  return curve[curve.length - 1][1];
}

/**
 * Your usual steps through the day, from earlier days that had at least 3 readings sent through the day
 * (a day with only a total can't say how the steps were spread). Null until 3 such days exist.
 */
export function usualCurve(state, today, days = 14) {
  const curves = [];
  for (let i = 1; i <= days; i++) {
    const rec = state.body?.[addDays(today, -i)];
    if (Array.isArray(rec?.stepsAt) && rec.stepsAt.length >= 3) curves.push(dayCurve(rec));
  }
  if (curves.length < 3) return null;
  const pts = [];
  for (let m = 0; m <= 1440; m += 30) pts.push([m, curves.reduce((a, c) => a + stepsAt(c, m), 0) / curves.length]);
  return { pts, n: curves.length };
}

/** The daily total averaged over the 7 days before today (days with steps only). */
function weekAverage(state, today) {
  const v = [];
  for (let i = 1; i <= 7; i++) { const s = state.body?.[addDays(today, -i)]?.steps; if (typeof s === 'number') v.push(s); }
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}

const W = 320, H = 104, PAD = 8;

function stepsChart(today, usual, avg, nowMin) {
  const max = Math.max(1000, ...today.map((p) => p[1]), ...(usual ? usual.pts.map((p) => p[1]) : [avg || 0])) * 1.08;
  const X = (m) => PAD + (m / 1440) * (W - PAD * 2), Y = (v) => H - 20 - (v / max) * (H - 30);
  const path = (a) => a.map((p, i) => `${i ? 'L' : 'M'}${X(p[0]).toFixed(1)} ${Y(p[1]).toFixed(1)}`).join(' ');
  const now = Math.min(nowMin, 1440), last = today[today.length - 1];
  const nowX = X(now), todayLine = [...today, ...(now > last[0] ? [[now, last[1]]] : [])];
  let s = `<svg class="hl-chart" viewBox="0 0 ${W} ${H}" aria-hidden="true">`;
  s += `<line x1="${nowX}" x2="${nowX}" y1="${Y(last[1])}" y2="${H - 18}" style="stroke:var(--line)" stroke-width="2"/>`;
  if (usual) {
    s += `<path d="${path(usual.pts.filter((p) => p[0] <= now).concat([[now, stepsAt(usual.pts, now)]]))}" class="hl-usual"/>`;
    s += `<path d="${path([[now, stepsAt(usual.pts, now)], ...usual.pts.filter((p) => p[0] > now)])}" class="hl-later"/>`;
    s += `<circle cx="${nowX}" cy="${Y(stepsAt(usual.pts, now))}" r="5.5" class="hl-dot-usual"/>`;
  } else if (avg) {
    s += `<line x1="${PAD}" x2="${W - PAD}" y1="${Y(avg)}" y2="${Y(avg)}" class="hl-avg"/>`;
  }
  s += `<path d="${path(todayLine)}" class="hl-today" style="stroke:var(--c)"/>`;
  s += `<circle cx="${nowX}" cy="${Y(last[1])}" r="6" style="fill:var(--c)" class="hl-dot"/>`;
  s += `<text x="${PAD}" y="${H - 2}">12 am</text>`;
  if (now > 150 && now < 1290) s += `<text x="${nowX}" y="${H - 2}" text-anchor="middle">${hhmm(now)}</text>`;
  return s + '</svg>';
}

function weightChart(pts, avg, today, days = 30) {
  const vs = pts.map((p) => p.v), lo = Math.min(...vs, avg) - 0.6, hi = Math.max(...vs, avg) + 0.6;
  const from = addDays(today, -(days - 1));
  const X = (d) => PAD + (Math.max(0, diffDays(from, d)) / (days - 1)) * (W - PAD * 2), Y = (v) => H - 20 - ((v - lo) / (hi - lo)) * (H - 30);
  // a gap of more than 3 weeks breaks the line, so missing months don't look like a steady change
  const path = pts.map((p, i) => `${i && diffDays(pts[i - 1].d, p.d) <= 21 ? 'L' : 'M'}${X(p.d).toFixed(1)} ${Y(p.v).toFixed(1)}`).join(' ');
  let s = `<svg class="hl-chart" viewBox="0 0 ${W} ${H}" aria-hidden="true">`;
  s += `<line x1="${PAD}" x2="${W - PAD}" y1="${Y(avg)}" y2="${Y(avg)}" class="hl-avg solid"/>`;
  if (pts.length > 1) s += `<path d="${path}" class="hl-today" style="stroke:var(--c)"/>`;
  pts.forEach((p, i) => { if (days > 100 && i !== pts.length - 1) return; s += `<circle cx="${X(p.d)}" cy="${Y(p.v)}" r="${i === pts.length - 1 ? 6 : days > 40 ? 2.5 : 3.5}" style="fill:var(--c)" class="hl-dot"/>`; });
  const mid = addDays(today, -Math.round(days / 2));
  s += `<text x="${PAD}" y="${H - 2}">${fmtDay(from).replace(/^\w+ /, '')}</text><text x="${X(mid)}" y="${H - 2}" text-anchor="middle">${fmtDay(mid).replace(/^\w+ /, '')}</text><text x="${W - PAD}" y="${H - 2}" text-anchor="end">today</text>`;
  return s + '</svg>';
}

/** Weigh-ins and body fat over the last 30 days, oldest first. */
function last30(state, today, key, days = 30) {
  const from = addDays(today, -(days - 1));
  return Object.entries(state.body || {})
    .filter(([d, v]) => d >= from && d <= today && typeof v?.[key] === 'number')
    .map(([d, v]) => ({ d, v: v[key] }))
    .sort((a, b) => a.d.localeCompare(b.d));
}

export function bodyCards({ state: raw, today, nowMin = 0, show = { steps: true, weight: true } }) {
  const state = withGarminSteps(raw);
  const rec = state.body?.[today];
  const avg = weekAverage(state, today);
  const usual = usualCurve(state, today);
  const kg = last30(state, today, 'kg'), fat = last30(state, today, 'fat');
  if (typeof rec?.steps !== 'number' && !avg && !kg.length && !fat.length) {
    return `<section class="card hl-empty"><p class="eyebrow">Steps and weight</p>
      <p class="muted">Connect Apple Health and your steps, weight and body fat fill in by themselves.</p>
      <div class="row"><button class="btn btn-sm" data-act="health-setup">Connect Apple Health</button><button class="btn-text" data-act="log-body">Add weight by hand</button></div></section>`;
  }
  const cards = [];

  // ----- steps -----
  if (show.steps && (typeof rec?.steps === 'number' || avg)) {
    const steps = rec?.steps ?? 0;
    const curve = dayCurve(rec || { steps: 0 }, nowMin) || [[0, 0]];
    const ref = usual ? stepsAt(usual.pts, nowMin) : avg;
    const line = !ref ? 'Your steps from Apple Health.'
      : usual ? (steps > ref * 1.1 ? 'You’re taking more steps than you usually do by now.'
        : steps < ref * 0.9 ? 'A little behind your usual for this time. Plenty of day left.'
          : 'Right around your usual for this time of day.')
        : (steps >= ref ? 'You’ve already passed your daily average.' : `${fmt(ref - steps)} steps to reach your daily average.`);
    cards.push(`<button class="card hl" style="--c:var(--green)" data-act="body-week" data-k="steps">
      <span class="hl-head"><span class="eyebrow" style="color:var(--c)">Steps</span><span class="hl-more" aria-hidden="true">›</span></span>
      <span class="hl-line">${line}</span>
      <span class="hl-nums">
        <span><span class="hl-key" style="color:var(--c)">● Today</span><b style="color:var(--c)">${fmt(steps)}</b></span>
        ${ref ? `<span><span class="hl-key">● ${usual ? `Usual by ${hhmm(nowMin)}` : 'Daily average'}</span><b class="muted-num">${fmt(ref)}</b></span>` : ''}
      </span>
      ${stepsChart(curve, usual, avg, nowMin)}
    </button>`);
  }

  // ----- weight -----
  if (show.weight && kg.length) {
    const lastKg = kg[kg.length - 1], kAvg = kg.reduce((a, p) => a + p.v, 0) / kg.length;
    const diff = lastKg.v - kAvg;
    const line = kg.length < 2 ? 'Add a few more weigh-ins to see your trend.'
      : diff < -0.3 ? 'You’re a little under your usual weight.' : diff > 0.3 ? 'You’re a little over your usual weight.' : 'Steady, right around your usual weight.';
    cards.push(`<button class="card hl" style="--c:var(--blue)" data-act="body-week" data-k="weight">
      <span class="hl-head"><span class="eyebrow" style="color:var(--c)">Weight</span><span class="hl-more" aria-hidden="true">›</span></span>
      <span class="hl-line">${line}</span>
      <span class="hl-nums">
        <span><span class="hl-key" style="color:var(--c)">● ${lastKg.d === today ? 'Today' : fmtDay(lastKg.d, today)}</span><b style="color:var(--c)">${lastKg.v.toFixed(1)}<small> kg</small></b></span>
        <span><span class="hl-key">● 30-day average</span><b class="muted-num">${kAvg.toFixed(1)}<small> kg</small></b></span>
      </span>
      ${weightChart(kg, kAvg, today)}
    </button>`);
  }

  // ----- body fat: one small box -----
  if (show.weight && fat.length) {
    const lastF = fat[fat.length - 1], lo = Math.min(...fat.map((p) => p.v)), hi = Math.max(...fat.map((p) => p.v));
    cards.push(`<button class="card hl hl-fat" style="--c:var(--violet)" data-act="body-week" data-k="weight">
      <span><span class="eyebrow" style="color:var(--c)">Body fat</span>
      <span class="small muted">${lastF.d === today ? 'Today' : fmtDay(lastF.d, today)}${hi > lo ? ` · ${lo.toFixed(1)}–${hi.toFixed(1)}% this month` : ''}</span></span>
      <b style="color:var(--c)">${lastF.v.toFixed(1)}<small>%</small></b>
    </button>`);
  }
  return cards.length ? `<div class="hl-grid">${cards.join('')}</div>` : '';
}

/** What slides up when a card is tapped: the last 7 days, and a way to add a weigh-in. */
export function bodyWeekSheet(raw, today, kind, range = '30') {
  const state = withGarminSteps(raw);
  const days = Array.from({ length: 7 }, (_, i) => addDays(today, -i));
  if (kind === 'steps') {
    const vals = days.map((d) => state.body?.[d]?.steps).filter((n) => typeof n === 'number');
    const max = Math.max(1000, ...vals);
    const avg = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
    return `<div class="hl-bars" style="--c:var(--green)" aria-hidden="true">${days.slice().reverse().map((d) => { const n = state.body?.[d]?.steps; return `<span class="${d === today ? 'is-today' : ''}"><i style="height:${typeof n === 'number' ? Math.max(3, Math.round((100 * n) / max)) : 0}%"></i>${'SMTWTFS'[fromStr(d).getDay()]}</span>`; }).join('')}</div>
      <table class="hl-table"><tr><th>Day</th><th>Steps</th></tr>
      ${days.map((d) => { const n = state.body?.[d]?.steps; return `<tr><td>${fmtDay(d, today)}</td><td>${typeof n === 'number' ? fmt(n) : '–'}</td></tr>`; }).join('')}
      ${vals.length ? `<tr><td><b>Average</b></td><td><b>${fmt(avg)}</b></td></tr>` : ''}</table>
      <p class="small muted">From Garmin on days it has your steps, otherwise from Apple Health.</p>`;
  }
  const RANGES = { '30': 30, '90': 91, '365': 365 };
  const span = RANGES[range] || 30;
  const kg = last30(state, today, 'kg', span);
  const seg = `<div class="seg" role="group" aria-label="How far back">${[['30', '30 days'], ['90', '3 months'], ['365', '1 year']].map(([k, l]) => `<button type="button" data-act="body-range" data-r="${k}" aria-pressed="${String(RANGES[k] === span)}">${l}</button>`).join('')}</div>`;
  let chart = '<p class="muted">No weigh-ins in this time.</p>';
  if (kg.length) {
    const vs = kg.map((p) => p.v), avg = vs.reduce((a, b) => a + b, 0) / vs.length;
    const change = kg[kg.length - 1].v - kg[0].v;
    chart = `<div class="hl" style="--c:var(--blue);cursor:default">${weightChart(kg, avg, today, span)}</div>
      <div class="hl-stats"><span><b>${avg.toFixed(1)}</b> average</span><span><b>${Math.min(...vs).toFixed(1)}–${Math.max(...vs).toFixed(1)}</b> range</span>
      ${kg.length > 1 ? `<span><b>${change > 0 ? '+' : change < 0 ? '−' : ''}${Math.abs(change).toFixed(1)}</b> since ${fmtDay(kg[0].d, today).replace(/^\w+ /, '')}</span>` : ''}</div>`;
  }
  const rows = Object.entries(state.body || {})
    .filter(([d, v]) => d <= today && (typeof v?.kg === 'number' || typeof v?.fat === 'number'))
    .sort((a, b) => b[0].localeCompare(a[0])).slice(0, 10);
  return `${seg}${chart}
    <table class="hl-table"><tr><th>Day</th><th>Weight</th><th>Body fat</th></tr>
    ${rows.map(([d, v]) => `<tr><td>${fmtDay(d, today)}</td><td>${typeof v.kg === 'number' ? `${v.kg.toFixed(1)} kg` : '–'}</td><td>${typeof v.fat === 'number' ? `${v.fat.toFixed(1)}%` : '–'}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">Nothing yet.</td></tr>'}
    </table>
    <div class="row"><button class="btn btn-primary btn-sm" data-act="log-body">Add a weigh-in</button><button class="btn-text" data-act="health-setup">Apple Health</button></div>
    <p class="small muted">You can add old weigh-ins too: just change the date.</p>`;
}
