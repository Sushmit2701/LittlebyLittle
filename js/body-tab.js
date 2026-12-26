// The Body tab: Sleep, Recovery and Strain from Garmin (Whoop-style), then optional tiles
// (steps and weight from Apple Health). All the formulas are in scoring.js.
import { addDays, fmtDay, fromStr } from './dates.js';
import { SCORING, sleepScore, recovery, strain, daysOfData, enoughData } from './scoring.js';
import { bodyCards } from './body-view.js';

const hm = (min) => { const h = Math.floor(min / 60), m = Math.round(min % 60); return h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m`; };
const ZONE = { green: 'var(--green)', amber: 'var(--amber)', red: '#EF5B5B' };
const zoneOf = (s) => (s >= SCORING.zones.green ? 'green' : s >= SCORING.zones.amber ? 'amber' : 'red');

/** A score ring. `max` is 100 for scores, 21 for strain. */
function ring(value, max, color, label) {
  const r = 42, C = 2 * Math.PI * r;
  const f = value === null ? 0 : Math.max(0, Math.min(1, value / max));
  return `<svg class="ring" viewBox="0 0 100 100" aria-hidden="true">
    <circle cx="50" cy="50" r="${r}" class="ring-bg"/>
    ${f > 0 ? `<circle cx="50" cy="50" r="${r}" class="ring-fg" style="stroke:${color}" stroke-dasharray="${(f * C).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 50 50)"/>` : ''}
    <text x="50" y="${label ? 52 : 58}" class="ring-num">${value === null ? '–' : value}</text>
    ${label ? `<text x="50" y="70" class="ring-sub">${label}</text>` : ''}
  </svg>`;
}
const notYet = (state, today) => `<p class="small muted">Not enough data yet · ${Math.min(daysOfData(state, today), SCORING.minDays - 1)} of ${SCORING.minDays} days</p>`;

// ---------- Sleep ----------
function sleepTrend(state, today, span) {
  const days = Array.from({ length: span }, (_, i) => addDays(today, i - span + 1));
  const vals = days.map((d) => state.garmin?.[d]?.sleep?.total ?? null);
  const have = vals.filter((v) => v !== null);
  if (!have.length) return '';
  const avg = have.reduce((a, b) => a + b, 0) / have.length;
  const W = 320, H = 90, top = Math.max(SCORING.sleepNeedMin + 60, ...have);
  const bw = W / span;
  const y = (v) => H - (v / top) * H;
  let s = `<svg class="hl-chart sleep-bars" viewBox="0 0 ${W} ${H + 16}" aria-hidden="true">`;
  vals.forEach((v, i) => {
    if (v === null) return;
    const h = Math.max(2, (v / top) * H);
    s += `<rect x="${(i * bw + bw * 0.18).toFixed(1)}" y="${(H - h).toFixed(1)}" width="${(bw * 0.64).toFixed(1)}" height="${h.toFixed(1)}" rx="${span > 7 ? 2 : 5}" class="${days[i] === today ? 'is-today' : ''}"/>`;
  });
  s += `<line x1="0" x2="${W}" y1="${y(SCORING.sleepNeedMin)}" y2="${y(SCORING.sleepNeedMin)}" class="need"/>`;
  if (span === 7) days.forEach((d, i) => { s += `<text x="${(i * bw + bw / 2).toFixed(1)}" y="${H + 14}" text-anchor="middle">${'SMTWTFS'[fromStr(d).getDay()]}</text>`; });
  else s += `<text x="0" y="${H + 14}">${fmtDay(days[0], today)}</text><text x="${W}" y="${H + 14}" text-anchor="end">Today</text>`;
  return `${s}</svg><p class="small muted">Average ${hm(avg)} · need ${hm(SCORING.sleepNeedMin)} (dashed line)</p>`;
}

function sleepCard(state, today, span) {
  // last night is filed under today; before the first pull of the morning, show the night before
  const date = state.garmin?.[today]?.sleep?.total ? today : state.garmin?.[addDays(today, -1)]?.sleep?.total ? addDays(today, -1) : null;
  const s = date && state.garmin[date].sleep;
  const sc = date && sleepScore(state, date);
  const ok = date && enoughData(state, date);
  const stages = s ? [['deep', 'Deep', 'var(--violet)'], ['rem', 'REM', 'var(--blue)'], ['light', 'Light', 'color-mix(in srgb, var(--blue) 40%, var(--well))'], ['awake', 'Awake', 'var(--amber)']].filter(([k]) => s[k]) : [];
  const all = stages.reduce((a, [k]) => a + s[k], 0);
  return `<section class="card bt-card" style="--c:var(--violet)">
    <div class="hl-head"><span class="eyebrow" style="color:var(--c)">Sleep</span><span class="small muted">${date ? (date === today ? 'Last night' : 'Night before last') : ''}</span></div>
    ${s ? `<div class="bt-top">
      <div class="bt-big"><b>${hm(s.total)}</b>${s.bed && s.wake ? `<span class="small muted">${s.bed} → ${s.wake}</span>` : ''}</div>
      <div class="bt-ring">${ring(ok ? sc.score : null, 100, 'var(--c)', 'score')}${ok ? '' : '<span class="small muted">Not enough data yet</span>'}${s.garminScore ? `<span class="small muted">Garmin ${s.garminScore}</span>` : ''}</div>
    </div>
    ${all ? `<div class="stage-bar" aria-hidden="true">${stages.map(([k, , c]) => `<i style="flex:${s[k]};background:${c}"></i>`).join('')}</div>
    <div class="stage-key">${stages.map(([k, label, c]) => `<span><i style="background:${c}"></i>${label} ${hm(s[k])}</span>`).join('')}</div>` : ''}`
    : `<p class="muted">No sleep from Garmin for last night yet.</p>`}
    <div class="bt-trend">
      <div class="seg seg-sm" role="group">${[[7, '7 days'], [30, '30 days']].map(([v, l]) => `<button type="button" data-act="sleep-span" data-v="${v}" aria-pressed="${span === v}">${l}</button>`).join('')}</div>
      ${sleepTrend(state, today, span)}
    </div>
  </section>`;
}

// ---------- Recovery ----------
function recoveryCard(state, today) {
  const r = recovery(state, today);
  const row = state.garmin?.[today];
  const color = r ? ZONE[r.zone] : 'var(--muted)';
  const line = !r ? '' : r.zone === 'green' ? 'Well recovered. A good day to push.' : r.zone === 'amber' ? 'Partly recovered. Steady effort suits today.' : 'Low recovery. Go easy and rest well tonight.';
  const vs = (v, avg, unit, lowerBetter) => {
    if (typeof v !== 'number') return '';
    const d = typeof avg === 'number' ? v - avg : null;
    const good = d === null || d === 0 ? '' : (d < 0) === !!lowerBetter ? 'up' : 'down';
    return `<span class="bt-vs ${good}"><b>${v}</b><small> ${unit}</small>${d !== null ? `<span class="small muted">7-day avg ${avg}</span>` : ''}</span>`;
  };
  return `<section class="card bt-card" style="--c:${color}">
    <div class="hl-head"><span class="eyebrow" style="color:var(--c)">Recovery</span><span class="small muted">vs your 7-day baseline</span></div>
    <div class="bt-top">
      <div class="bt-ring">${ring(r ? r.score : null, 100, color, r ? '%' : '')}</div>
      <div class="stack" style="gap:10px">
        ${r ? `<p class="hl-line">${line}</p>` : enoughData(state, today) ? '<p class="small muted">Waiting for last night’s heart rate from Garmin.</p>' : notYet(state, today)}
        <div class="bt-metrics">
          ${row ? vs(row.hrv, r?.hrvAvg, 'ms HRV', false) : ''}
          ${row ? vs(row.rhr, r?.rhrAvg, 'bpm resting', true) : ''}
        </div>
      </div>
    </div>
  </section>`;
}

// ---------- Strain ----------
function strainCard(state, today) {
  const st = strain(state, today);
  const row = state.garmin?.[today];
  const pct = (v) => `${(v / 21) * 100}%`;
  const line = !st?.target ? '' : st.value >= st.target[1] ? 'You’ve reached today’s range. Rest is training too.'
    : st.value >= st.target[0] ? `In today’s range. Up to ${st.left} more is fine.`
      : `Room for about ${st.left} more today.`;
  return `<section class="card bt-card" style="--c:var(--blue)">
    <div class="hl-head"><span class="eyebrow" style="color:var(--c)">Strain</span><span class="small muted">${row?.hrUntil ? `to ${row.hrUntil}` : 'today'}</span></div>
    ${st ? `<div class="bt-big"><b>${st.value.toFixed(1)}</b><span class="small muted">of 21</span></div>
      <div class="strain-bar" aria-hidden="true">
        ${st.target ? `<span class="strain-target" style="left:${pct(st.target[0])};width:${pct(st.target[1] - st.target[0])}"></span>` : ''}
        <span class="strain-fill" style="width:${pct(Math.min(21, st.value))}"></span>
      </div>
      ${st.target ? `<p class="small muted">Today’s range ${st.target[0]}–${st.target[1]}, from your recovery</p><p class="hl-line">${line}</p>` : ''}
      ${st.acts.length ? `<ul class="bt-acts">${st.acts.map((a) => `<li><span>${a.type}${a.start ? ` · ${a.start}` : ''}</span><span class="muted">${a.min ? `${a.min} min` : ''}${a.avgHr ? ` · ${a.avgHr} bpm` : ''}</span></li>`).join('')}</ul>` : ''}`
    : notYet(state, today)}
  </section>`;
}

/** The whole Body tab. */
export function renderBody({ state, today, nowMin = 0, ui = {} }) {
  const tiles = state.settings.bodyTiles || {};
  const anyGarmin = Object.keys(state.garmin || {}).length > 0;
  const extra = tiles.steps || tiles.weight ? bodyCards({ state, today, nowMin, show: { steps: !!tiles.steps, weight: !!tiles.weight } }) : '';
  return `
    <header class="page-head"><div><h1>Body</h1></div>
      ${anyGarmin ? '<button class="btn btn-sm" data-act="garmin-setup">Garmin</button>' : ''}</header>
    ${anyGarmin ? '' : `<section class="card"><p class="muted">Connect your Garmin and your sleep, recovery and strain fill in by themselves every few hours.</p>
      <button class="btn btn-primary" data-act="garmin-setup">Connect Garmin</button></section>`}
    ${anyGarmin ? `<div class="bt-grid">
      ${tiles.sleep === false ? '' : sleepCard(state, today, ui.sleepSpan || 7)}
      ${tiles.recovery === false ? '' : recoveryCard(state, today)}
      ${tiles.strain === false ? '' : strainCard(state, today)}
    </div>` : ''}
    ${extra}
    <p class="small muted bt-foot">Tiles: Settings → Body tab${state.garmin?.[today]?.at ? ` · Garmin updated ${new Date(state.garmin[today].at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}` : ''}</p>`;
}
