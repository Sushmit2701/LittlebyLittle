// The Body tab: Garmin's own Sleep, Body Battery and recovery numbers, your habits (exercise,
// alcohol) and how they change the next morning, then optional tiles (steps and weight from
// Apple Health). Ranges and the habit comparison live in scoring.js.
import { addDays, fmtDay, fromStr } from './dates.js';
import { SCORING, band, didHabit, habitEffect, nightsOfData } from './scoring.js';
import { bodyCards } from './body-view.js';

const hm = (min) => { const h = Math.floor(min / 60), m = Math.round(min % 60); return h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m`; };
const COLOUR = { green: 'var(--green)', blue: 'var(--blue)', amber: 'var(--amber)', red: '#EF5B5B' };
const num = (v) => typeof v === 'number' && Number.isFinite(v);

/** A 0–100 ring. */
function ring(value, color, label) {
  const r = 42, C = 2 * Math.PI * r;
  const f = num(value) ? Math.max(0, Math.min(1, value / 100)) : 0;
  return `<svg class="ring" viewBox="0 0 100 100" aria-hidden="true">
    <circle cx="50" cy="50" r="${r}" class="ring-bg"/>
    ${f > 0 ? `<circle cx="50" cy="50" r="${r}" class="ring-fg" style="stroke:${color}" stroke-dasharray="${(f * C).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 50 50)"/>` : ''}
    <text x="50" y="${label ? 54 : 60}" class="ring-num">${num(value) ? value : '–'}</text>
    ${label ? `<text x="50" y="72" class="ring-sub">${label}</text>` : ''}
  </svg>`;
}

/** Small bars for the last `span` days. */
function bars(state, today, span, read, { max, line, fmt }) {
  const days = Array.from({ length: span }, (_, i) => addDays(today, i - span + 1));
  const vals = days.map((d) => { const v = read(state.garmin?.[d]); return num(v) ? v : null; });
  const have = vals.filter((v) => v !== null);
  if (!have.length) return '';
  const avg = have.reduce((a, b) => a + b, 0) / have.length;
  const W = 320, H = 80, top = Math.max(max, ...have);
  const bw = W / span;
  let s = `<svg class="hl-chart bt-bars" viewBox="0 0 ${W} ${H + 16}" aria-hidden="true">`;
  vals.forEach((v, i) => {
    if (v === null) return;
    const h = Math.max(2, (v / top) * H);
    s += `<rect x="${(i * bw + bw * 0.18).toFixed(1)}" y="${(H - h).toFixed(1)}" width="${(bw * 0.64).toFixed(1)}" height="${h.toFixed(1)}" rx="${span > 7 ? 2 : 5}" class="${days[i] === today ? 'is-today' : ''}"/>`;
  });
  if (line) s += `<line x1="0" x2="${W}" y1="${H - (line / top) * H}" y2="${H - (line / top) * H}" class="need"/>`;
  if (span === 7) days.forEach((d, i) => { s += `<text x="${(i * bw + bw / 2).toFixed(1)}" y="${H + 14}" text-anchor="middle">${'SMTWTFS'[fromStr(d).getDay()]}</text>`; });
  else s += `<text x="0" y="${H + 14}">${fmtDay(days[0], today)}</text><text x="${W}" y="${H + 14}" text-anchor="end">Today</text>`;
  return `${s}</svg><p class="small muted">Average ${fmt(avg)}</p>`;
}
const spanSeg = (span) => `<div class="seg seg-sm" role="group">${[[7, '7 days'], [30, '30 days']].map(([v, l]) => `<button type="button" data-act="sleep-span" data-v="${v}" aria-pressed="${span === v}">${l}</button>`).join('')}</div>`;

// ---------- Sleep ----------
function sleepCard(state, today, span) {
  // last night is filed under today; before the morning's first pull, show the night before
  const date = state.garmin?.[today]?.sleep?.total ? today : state.garmin?.[addDays(today, -1)]?.sleep?.total ? addDays(today, -1) : null;
  const s = date && state.garmin[date].sleep;
  const b = s && band(SCORING.sleepBands, s.garminScore);
  const stages = s ? [['deep', 'Deep', 'var(--violet)'], ['rem', 'REM', 'var(--blue)'], ['light', 'Light', 'color-mix(in srgb, var(--blue) 40%, var(--well))'], ['awake', 'Awake', 'var(--amber)']].filter(([k]) => s[k]) : [];
  return `<section class="card bt-card" style="--c:var(--violet)">
    <div class="hl-head"><span class="eyebrow" style="color:var(--c)">Sleep</span><span class="small muted">${date ? (date === today ? 'Last night' : 'Night before last') : ''}</span></div>
    ${s ? `<div class="bt-top">
      <div class="bt-big"><b>${hm(s.total)}</b>${s.bed && s.wake ? `<span class="small muted">${s.bed} → ${s.wake}</span>` : ''}${s.avgHr ? `<span class="small muted">Heart rate asleep ${s.avgHr} bpm</span>` : ''}</div>
      <div class="bt-ring">${ring(s.garminScore, b ? COLOUR[b.colour] : 'var(--c)', 'score')}${b ? `<span class="small" style="color:${COLOUR[b.colour]};font-weight:800">${b.label}</span>` : ''}</div>
    </div>
    ${stages.length ? `<div class="stage-bar" aria-hidden="true">${stages.map(([k, , c]) => `<i style="flex:${s[k]};background:${c}"></i>`).join('')}</div>
    <div class="stage-key">${stages.map(([k, label, c]) => `<span><i style="background:${c}"></i>${label} ${hm(s[k])}</span>`).join('')}</div>` : ''}`
    : '<p class="muted">No sleep from Garmin for last night yet.</p>'}
    <div class="bt-trend">${spanSeg(span)}
      ${bars(state, today, span, (r) => r?.sleep?.total, { max: SCORING.sleepNeedMin + 60, line: SCORING.sleepNeedMin, fmt: (v) => `${hm(v)} · need ${hm(SCORING.sleepNeedMin)} (dashed line)` })}
    </div>
  </section>`;
}

// ---------- Body Battery ----------
function batteryCard(state, today, span) {
  const r = state.garmin?.[today];
  const bb = r?.bb;
  const b = bb && band(SCORING.batteryBands, bb.now);
  const at = r?.at ? new Date(r.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '';
  return `<section class="card bt-card" style="--c:${b ? COLOUR[b.colour] : 'var(--blue)'}">
    <div class="hl-head"><span class="eyebrow" style="color:var(--c)">Body Battery</span><span class="small muted">${at ? `at ${at}` : ''}</span></div>
    ${bb ? `<div class="bt-top">
      <div class="bt-ring">${ring(bb.now, 'var(--c)', b?.label.toLowerCase())}</div>
      <div class="bt-metrics">
        ${num(bb.wake) ? `<span class="bt-vs"><b>${bb.wake}</b><small> on waking</small></span>` : ''}
        ${num(bb.charged) ? `<span class="bt-vs up"><b>+${bb.charged}</b><small> charged</small></span>` : ''}
        ${num(bb.drained) ? `<span class="bt-vs down"><b>−${bb.drained}</b><small> drained</small></span>` : ''}
      </div>
    </div>
    <div class="bt-trend"><span class="small muted">On waking</span>
      ${bars(state, today, span, (x) => x?.bb?.wake ?? x?.bb?.high, { max: 100, fmt: (v) => `${Math.round(v)} on waking` })}</div>`
    : '<p class="muted">No Body Battery from Garmin yet today.</p>'}
  </section>`;
}

// ---------- Recovery: HRV, resting HR, average HR, stress ----------
function recoveryCard(state, today) {
  const r = state.garmin?.[today];
  const st = r?.hrvStatus && SCORING.hrvStatus[r.hrvStatus];
  const stress = band(SCORING.stressBands, r?.stress);
  const ready = r?.ready;
  const rhrDiff = num(r?.rhr) && num(r?.rhr7) ? r.rhr - r.rhr7 : null;
  const metric = (v, unit, note, cls = '') => (num(v) ? `<span class="bt-vs ${cls}"><b>${v}</b><small> ${unit}</small>${note ? `<span class="small muted">${note}</span>` : ''}</span>` : '');
  return `<section class="card bt-card" style="--c:var(--green)">
    <div class="hl-head"><span class="eyebrow" style="color:var(--c)">Recovery</span><span class="small muted">this morning</span></div>
    ${r ? `${ready ? `<div class="bt-top"><div class="bt-ring">${ring(ready.score, 'var(--c)', 'readiness')}</div>${ready.level ? `<p class="hl-line">${ready.level[0] + ready.level.slice(1).toLowerCase()}</p>` : ''}</div>` : ''}
      <div class="bt-metrics bt-metrics-4">
        ${metric(r.hrv, 'ms HRV', st ? `<span style="color:${COLOUR[st[1]]};font-weight:800">${st[0]}</span>` : 'Garmin is building your baseline (about 3 weeks)')}
        ${metric(r.rhr, 'bpm resting', num(r.rhr7) ? `7-day avg ${r.rhr7}` : '', rhrDiff === null || rhrDiff === 0 ? '' : rhrDiff < 0 ? 'up' : 'down')}
        ${metric(r.hrAvg, 'bpm average', 'today so far')}
        ${metric(r.stress, 'stress', stress ? stress.label : '')}
      </div>`
    : '<p class="muted">Nothing from Garmin yet today.</p>'}
  </section>`;
}

// ---------- Habits: tick, and see how they change your next morning ----------
function habitsCard(state, today) {
  const day = (date, label) => `<div class="bt-habit-row"><span class="small muted">${label}</span><div class="row">${SCORING.habits.map(([k, name]) => `<button type="button" class="chip" data-act="body-habit" data-k="${k}" data-d="${date}" aria-pressed="${didHabit(state, date, k)}">${name}</button>`).join('')}</div></div>`;
  const effects = SCORING.habits.map(([k, name]) => {
    const e = habitEffect(state, today, k);
    const head = `<p class="bt-eff-name">${name}${e?.nights ? ` <span class="small muted">· ${e.nights} night${e.nights === 1 ? '' : 's'}</span>` : ''}</p>`;
    if (!e) return `${head}<p class="small muted">Not enough data yet · ${nightsOfData(state, today)} of ${SCORING.minDays} nights</p>`;
    if (!e.enough || !e.rows.length) return `${head}<p class="small muted">Not enough data yet · needs ${SCORING.minNights} nights with and ${SCORING.minNights} without</p>`;
    return `${head}<ul class="bt-eff">${e.rows.map((x) => `<li><span>${x.label}</span><b class="${x.good === null ? '' : x.good ? 'up' : 'down'}">${x.diff > 0 ? '+' : x.diff < 0 ? '−' : '±'}${Math.abs(x.diff)}${x.unit}</b></li>`).join('')}</ul>`;
  }).join('');
  return `<section class="card bt-card" style="--c:var(--pink)">
    <div class="hl-head"><span class="eyebrow" style="color:var(--c)">Habits</span></div>
    ${day(addDays(today, -1), 'Yesterday')}${day(today, 'Today')}
    <div class="bt-effects"><p class="small muted">The next morning, compared with days without</p>${effects}</div>
  </section>`;
}

export const BODY_TILES = [['sleep', 'Sleep'], ['battery', 'Body Battery'], ['recovery', 'Recovery'], ['habits', 'Habits'], ['steps', 'Steps'], ['weight', 'Weight']];
export const TILE_DEFAULT = { sleep: true, battery: true, recovery: true, habits: true, steps: false, weight: false };

/** The whole Body tab. */
export function renderBody({ state, today, nowMin = 0, ui = {} }) {
  const on = (k) => state.settings.bodyTiles?.[k] ?? TILE_DEFAULT[k];
  const anyGarmin = Object.keys(state.garmin || {}).length > 0;
  const span = ui.sleepSpan || 7;
  const extra = on('steps') || on('weight') ? bodyCards({ state, today, nowMin, show: { steps: on('steps'), weight: on('weight') } }) : '';
  return `
    <header class="page-head"><div><h1>Body</h1></div>
      ${anyGarmin ? '<button class="btn btn-sm" data-act="garmin-setup">Garmin</button>' : ''}</header>
    ${anyGarmin ? `<div class="bt-grid">
      ${on('sleep') ? sleepCard(state, today, span) : ''}
      ${on('battery') ? batteryCard(state, today, span) : ''}
      ${on('recovery') ? recoveryCard(state, today) : ''}
      ${on('habits') ? habitsCard(state, today) : ''}
    </div>` : `<section class="card"><p class="muted">Connect your Garmin and your sleep, Body Battery and recovery fill in by themselves every few hours.</p>
      <button class="btn btn-primary" data-act="garmin-setup">Connect Garmin</button></section>`}
    ${extra}
    <p class="small muted bt-foot">Choose tiles: Settings → Body tab</p>`;
}
