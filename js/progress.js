// Progress: Pip's mountain, the gym and calorie systems, weight and body fat, and every habit's boxes.
import { addDays, weekStart, fmtDay, fromStr } from './dates.js';
import {
  AREAS, AREA_ORDER, habitStreak, habitRate, heatmap, gymStreak, gymWeeks, calStreak, isAnytime, anytimeStats,
  bodySeries, range, consistency, campFor, CAMPS, votes,
} from './life.js';
import { pipScene } from './pip.js';

/** Steps from Apple Health: the last 7 days as small bars, with the daily average. Hidden until steps arrive. */
function stepsCard(state, today) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(today, i - 6)).map((d) => ({ d, n: state.body?.[d]?.steps }));
  const known = days.filter((x) => typeof x.n === 'number');
  if (!known.length) return '';
  const avg = Math.round(known.reduce((a, x) => a + x.n, 0) / known.length);
  const max = Math.max(1000, ...known.map((x) => x.n));
  const last = known[known.length - 1];
  const fmt = (n) => n.toLocaleString('en-GB');
  return `<section class="card system" style="--c:var(--green)">
    <p class="eyebrow">Steps · 7-day average</p>
    <p class="big-num">${fmt(avg)}<small> a day</small></p>
    <div class="steps-bars" aria-hidden="true">${days.map((x) => `<span class="${x.d === today ? 'is-today' : ''}" title="${fmtDay(x.d, today)}: ${typeof x.n === 'number' ? fmt(x.n) : 'no data'}"><i style="height:${typeof x.n === 'number' ? Math.max(4, Math.round((100 * x.n) / max)) : 0}%"></i>${'MTWTFSS'[(fromStr(x.d).getDay() + 6) % 7]}</span>`).join('')}</div>
    <p class="small muted">${last.d === today ? 'Today so far' : fmtDay(last.d, today)}: ${fmt(last.n)} steps. From Apple Health.</p>
  </section>`;
}
import { meterSection } from './meter-view.js';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;

export function pipState(state, today) {
  const score = consistency(state, today, state.settings.gymTarget || 3);
  // resting when nothing at all was ticked in the last 5 days
  let recent = 0;
  for (let i = 0; i < 5; i++) {
    const d = addDays(today, -i);
    recent += state.habits.filter((h) => h.log?.[d]).length + (state.days?.[d]?.gym ? 1 : 0);
  }
  return { score, camp: campFor(score), next: CAMPS.find((c) => c.at > score), resting: recent === 0 };
}

/** The small Pip card on Today. */
export function pipCard({ state, today }) {
  const p = pipState(state, today);
  const line = p.resting ? 'Pip is resting at camp with a hot drink. It’ll wait for you.'
    : p.next ? `${Math.round(p.score * 100)}% steady. Next stop: ${p.next.name}.` : 'Pip made the summit. Keep the systems ticking over.';
  return `<a class="card pip-card" href="#progress" aria-label="See your progress">
    ${pipScene(p.score, { resting: p.resting, mini: true })}
    <div><p class="eyebrow">${p.camp.name}</p><p class="pip-line">${line}</p></div>
  </a>`;
}

function weightChart(series, unit) {
  if (series.length < 2) return '';
  const W = 320;
  const H = 120;
  const pad = 10;
  const vs = series.flatMap((p) => [p.v, p.avg]);
  const lo = Math.min(...vs) - 0.3;
  const hi = Math.max(...vs) + 0.3;
  const t0 = fromStr(series[0].d).getTime();
  const t1 = Math.max(t0 + 864e5, fromStr(series[series.length - 1].d).getTime());
  const X = (d) => pad + ((fromStr(d).getTime() - t0) / (t1 - t0)) * (W - pad * 2);
  const Y = (v) => pad + (1 - (v - lo) / (hi - lo)) * (H - pad * 2);
  const line = series.map((p, i) => `${i ? 'L' : 'M'}${X(p.d).toFixed(1)} ${Y(p.avg).toFixed(1)}`).join('');
  const area = `${line} L${X(series[series.length - 1].d).toFixed(1)} ${H} L${X(series[0].d).toFixed(1)} ${H} Z`;
  const last = series[series.length - 1];
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Trend from ${series[0].avg.toFixed(1)} to ${last.avg.toFixed(1)} ${unit}">
    <line class="grid" x1="0" x2="${W}" y1="${Y((lo + hi) / 2)}" y2="${Y((lo + hi) / 2)}"/>
    <path class="area" d="${area}"/>
    ${series.map((p) => `<circle class="raw" cx="${X(p.d).toFixed(1)}" cy="${Y(p.v).toFixed(1)}" r="2"/>`).join('')}
    <path class="line" d="${line}" fill="none"/>
    <circle class="end" cx="${X(last.d).toFixed(1)}" cy="${Y(last.avg).toFixed(1)}" r="4.5"/>
  </svg>`;
}

function gymBars(weeks, target) {
  const W = 320;
  const H = 110;
  const max = Math.max(5, ...weeks.map((w) => w.count));
  const bw = W / weeks.length;
  const Y = (n) => H - 18 - (n / max) * (H - 30);
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Gym sessions per week for the last ${weeks.length} weeks">
    <rect class="band" x="0" y="${Y(target + 1)}" width="${W}" height="${Y(target) - Y(target + 1)}"/>
    <text class="axis" x="${W - 4}" y="${Y(target + 1) - 4}" text-anchor="end">${target}–${target + 1} a week</text>
    ${weeks.map((w, i) => {
      const h = Math.max(3, H - 18 - Y(w.count));
      return `<rect class="gbar ${w.count >= target ? 'met' : ''} ${w.current ? 'now' : ''}" x="${(i * bw + bw * 0.22).toFixed(1)}" y="${(H - 18 - h).toFixed(1)}" width="${(bw * 0.56).toFixed(1)}" height="${h.toFixed(1)}" rx="5"/>
        <text class="axis" x="${(i * bw + bw / 2).toFixed(1)}" y="${H - 4}" text-anchor="middle">${w.current ? 'now' : fromStr(w.mon).getDate()}</text>`;
    }).join('')}
  </svg>`;
}

function calStrip(state, today) {
  const cells = [];
  for (let i = 27; i >= 0; i--) {
    const d = addDays(today, -i);
    const v = state.days?.[d]?.cal || '';
    cells.push(`<span class="cell ${v}" title="${fmtDay(d)}${v === 'in' ? ': under' : v === 'over' ? ': over' : ''}"></span>`);
  }
  return `<div class="strip" aria-label="Calories over the last 4 weeks">${cells.join('')}</div>`;
}

function heat(h, today) {
  const cols = heatmap(h, today, 12);
  return `<div class="heat" aria-label="The last 12 weeks">${cols.map((col) => `<div class="heat-col">${col.map((c) => `<span class="cell ${c.state}" title="${fmtDay(c.d)}"></span>`).join('')}</div>`).join('')}</div>`;
}

export function renderProgress({ state, today, esc, tint, nowMin = 0 }) {
  const s = state.settings;
  const target = s.gymTarget || 3;
  const p = pipState(state, today);
  const pct = Math.round(p.score * 100);
  const g = gymStreak(state, today, target);
  const cs = calStreak(state, today);
  const kg = bodySeries(state, 'kg', today, 90);
  const fat = bodySeries(state, 'fat', today, 90);
  const monthFrom = today.slice(0, 8) + '01';
  const kgMonth = range(kg.filter((x) => x.d >= monthFrom));
  const fatMonth = range(fat.filter((x) => x.d >= monthFrom));
  const v = votes(state, monthFrom, today);
  const vTotal = Object.values(v).reduce((a, b) => a + b, 0);
  const month = MONTHS[fromStr(today).getMonth()];
  const todayDay = state.days?.[today] || {};

  const weekDots = Array.from({ length: Math.max(target + 1, g.thisWeek) }, (_, i) => `<span class="dot ${i < g.thisWeek ? 'on' : ''} ${i >= target ? 'extra' : ''}"></span>`).join('');

  const byArea = AREA_ORDER.map((a) => {
    const hs = state.habits.filter((h) => (h.area || 'fun') === a);
    if (!hs.length) return '';
    return `<section class="area-block" style="--c:var(--${AREAS[a].tint})">
      <div class="section-head"><h2><span class="area-dot"></span>${AREAS[a].label}</h2></div>
      <div class="habit-grid">${hs.map((h) => {
        if (isAnytime(h)) {
          const a = anytimeStats(h, today, 30);
          return `<button class="card habit-card" data-act="open-habit" data-id="${h.id}" style="${tint(h.id)}">
            <div class="task-top"><span class="task-name">${esc(h.name)}</span><span class="streak-chip">${plural(a.recent, 'session')}</span></div>
            ${h.identity ? `<p class="identity">“${esc(h.identity)}”</p>` : ''}
            ${heat(h, today)}
            <p class="task-meta"><span>Anytime · ${a.last ? `last done ${a.daysSince === 0 ? 'today' : a.daysSince === 1 ? 'yesterday' : `${a.daysSince} days ago`}` : 'not done yet'}</span><span>in the last 30 days</span></p>
          </button>`;
        }
        const r = habitRate(h, today, 28);
        const st = habitStreak(h, today);
        return `<button class="card habit-card" data-act="open-habit" data-id="${h.id}" style="${tint(h.id)}">
          <div class="task-top"><span class="task-name">${esc(h.name)}</span><span class="streak-chip">${st ? plural(st, 'day') : 'New'}</span></div>
          ${h.identity ? `<p class="identity">“${esc(h.identity)}”</p>` : ''}
          ${heat(h, today)}
          <p class="task-meta"><span>${r.due ? `${r.done} of ${r.due} days in 4 weeks` : 'Starts on its next day'}</span><span>${h.tiny ? `2-min: ${esc(h.tiny)}` : ''}</span></p>
        </button>`;
      }).join('')}</div>
    </section>`;
  }).join('');

  return `
    <section class="stack">
      <h1>Progress</h1>
      <p class="lede">Systems, not goals. Every tick is a vote for the person you’re becoming.</p>
    </section>

    ${meterSection({ state, today, nowMin })}

    <section class="card pip-hero">
      ${pipScene(p.score, { resting: p.resting })}
      <div class="pip-hero-text">
        <p class="eyebrow">${p.camp.name}</p>
        <p class="pip-big">${pct}<small>%</small></p>
        <p class="muted">steady over the last 4 weeks</p>
        <p class="pip-line">${p.resting ? 'Pip is resting at camp with a hot drink. One small tick and you’re climbing again.'
          : p.next ? `Next stop: ${p.next.name} at ${Math.round(p.next.at * 100)}%.` : 'Pip made the summit. The view is all yours.'}</p>
      </div>
    </section>

    <div class="system-grid">
      <section class="card system" style="--c:var(--green)">
        <p class="eyebrow">Gym · ${target} or more a week</p>
        <p class="big-num">${plural(g.weeks, 'week')}<small> in a row</small></p>
        <div class="row" style="gap:8px;align-items:center"><div class="week-dots">${weekDots}</div><span class="small muted">${g.thisWeek} this week</span></div>
        ${gymBars(gymWeeks(state, today, 8), target)}
        <button class="btn btn-sm ${todayDay.gym ? 'btn-primary' : ''}" data-act="gym-toggle" data-date="${today}">${todayDay.gym ? 'Went today ✓' : 'I went today'}</button>
      </section>

      <section class="card system" style="--c:var(--amber)">
        <p class="eyebrow">Calories · under ${s.calMax || 1800}</p>
        <p class="big-num">${plural(cs, 'day')}<small> in a row</small></p>
        ${calStrip(state, today)}
        <p class="small muted">Amber: stayed under. Sand: over. Blank: not logged, which never breaks the run.</p>
        <div class="row">
          <button class="btn btn-sm ${todayDay.cal === 'in' ? 'btn-primary' : ''}" data-act="cal-set" data-date="${today}" data-v="in">Under today</button>
          <button class="btn btn-sm ${todayDay.cal === 'over' ? 'btn-primary' : ''}" data-act="cal-set" data-date="${today}" data-v="over">Over today</button>
        </div>
      </section>

      <section class="card system" style="--c:var(--blue)">
        <p class="eyebrow">Weight · 7-day average</p>
        ${kg.length ? `<p class="big-num">${kg[kg.length - 1].avg.toFixed(1)}<small> kg</small></p>
          ${weightChart(kg, 'kg')}
          <p class="small muted">${kgMonth ? `${month}: ${kgMonth.min.toFixed(1)}–${kgMonth.max.toFixed(1)} kg` : ''}${fat.length ? ` · body fat ${fat[fat.length - 1].avg.toFixed(1)}%${fatMonth ? ` (${fatMonth.min.toFixed(1)}–${fatMonth.max.toFixed(1)}%)` : ''}` : ''}</p>`
          : '<p class="muted">No weigh-ins yet. Add one, or connect Apple Health and it fills in by itself.</p>'}
        <div class="row"><button class="btn btn-sm" data-act="log-body">Add weight</button><button class="btn-text" data-act="health-setup">Apple Health</button></div>
      </section>
      ${stepsCard(state, today)}
    </div>

    ${vTotal ? `<section class="card votes">
      <p class="eyebrow">${month} so far</p>
      <p class="week-line">${plural(vTotal, 'vote')} for who you’re becoming</p>
      <div class="vote-bars">${AREA_ORDER.filter((a) => v[a]).map((a) => `<div class="vote" style="--c:var(--${AREAS[a].tint})"><span>${AREAS[a].label}</span><div class="bar"><span style="width:${Math.max(6, (100 * v[a]) / Math.max(...Object.values(v)))}%"></span></div><b>${v[a]}</b></div>`).join('')}</div>
    </section>` : ''}

    <div class="section-head"><h2>Habits</h2><button class="btn btn-sm btn-quiet" data-act="new-habit">Add a habit</button></div>
    <p class="small muted">Never miss twice: one missed day never breaks a streak. The 2-minute version always counts.</p>
    ${byArea || '<p class="muted">No habits yet.</p>'}`;
}
