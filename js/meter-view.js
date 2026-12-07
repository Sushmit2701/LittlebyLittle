// Drawing the productivity meter: a gauge for this week, this week's days, and the 8-week trend.
import { weekStart, fromStr, fmtMinutes } from './dates.js';
import { weekStats, weekTrend, activeStreak, level } from './meter.js';

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const hrs = (m) => (m ? fmtMinutes(m) : '0');
const short = (d) => { const x = fromStr(d); return `${x.getDate()} ${MONTHS[x.getMonth()]}`; };

/** Half-circle gauge, 0–100. */
function gauge(score, size = 220) {
  const r = size / 2 - 14;
  const cx = size / 2;
  const cy = size / 2 + 4;
  const pt = (f) => [cx - r * Math.cos(Math.PI * f), cy - r * Math.sin(Math.PI * f)];
  const [x0, y0] = pt(0);
  const [x1, y1] = pt(1);
  const f = Math.max(0.001, Math.min(1, (score ?? 0) / 100));
  const [xf, yf] = pt(f);
  return `<svg class="gauge" viewBox="0 0 ${size} ${size / 2 + 18}" role="img" aria-label="This week's meter: ${score == null ? 'no score yet' : `${score} out of 100`}">
    <path d="M${x0} ${y0} A${r} ${r} 0 0 1 ${x1} ${y1}" class="g-track"/>
    ${score ? `<path d="M${x0} ${y0} A${r} ${r} 0 0 1 ${xf.toFixed(1)} ${yf.toFixed(1)}" class="g-fill"/>` : ''}
    ${score ? `<circle cx="${xf.toFixed(1)}" cy="${yf.toFixed(1)}" r="7" class="g-knob"/>` : ''}
  </svg>`;
}

/** One stacked bar: task time at the bottom, habit time on top, 2px gap, rounded top. */
function stack(x, bw, base, th, hh) {
  const gap = th && hh ? 2 : 0;
  const seg = (y, h, cls, round) => (h > 0 ? `<path class="${cls}" d="${round
    ? `M${x} ${y + h} V${y + Math.min(4, h)} Q${x} ${y} ${x + 4} ${y} H${x + bw - 4} Q${x + bw} ${y} ${x + bw} ${y + Math.min(4, h)} V${y + h} Z`
    : `M${x} ${y} H${x + bw} V${y + h} H${x} Z`}"/>` : '');
  return { svg: seg(base - th, th, 'm-task', !hh) + seg(base - th - hh - gap, hh, 'm-habit', true), top: base - th - hh - gap };
}

/** This week by day: task time and habit time stacked, hours on top. */
function weekBars(w, today) {
  const W = 340;
  const H = 150;
  const top = 18;
  const base = H - 22;
  const max = Math.max(60, ...w.days.map((d) => d.focusMin));
  const k = (base - top) / max;
  const slot = W / 7;
  const bw = Math.min(30, slot - 14);
  const bars = w.days.map((d, i) => {
    const x = i * slot + (slot - bw) / 2;
    const st = stack(x, bw, base, d.taskMin * k, d.habitMin * k);
    const future = d.date > today;
    const tip = `${DAYS[i]} ${short(d.date)}: ${hrs(d.taskMin)} on tasks, ${hrs(d.habitMin)} on habits${d.blocksMissed ? `, ${d.blocksMissed} block(s) waiting` : ''}`;
    return `<g class="mb-day${d.date === today ? ' is-today' : ''}${future ? ' is-future' : ''}" data-tip="${tip}" tabindex="0" role="img" aria-label="${tip}">
      <rect class="hit" x="${i * slot}" y="0" width="${slot}" height="${H}"/>
      ${st.svg}
      ${d.focusMin ? `<text class="m-val" x="${x + bw / 2}" y="${st.top - 5}">${fmtMinutes(d.focusMin)}</text>` : ''}
      <text class="m-axis" x="${x + bw / 2}" y="${H - 5}">${DAYS[i]}</text>
    </g>`;
  }).join('');
  return `<svg class="mchart" viewBox="0 0 ${W} ${H}" role="group" aria-label="This week by day">
    <line class="m-base" x1="0" x2="${W}" y1="${base + 0.5}" y2="${base + 0.5}"/>${bars}</svg>`;
}

/** 8 weeks: hours done per week, with the average marked. */
function trendBars(tr) {
  const W = 340;
  const H = 150;
  const top = 18;
  const base = H - 22;
  const max = Math.max(60, ...tr.map((w) => w.focusMin));
  const k = (base - top) / max;
  const slot = W / tr.length;
  const bw = Math.min(26, slot - 12);
  const past = tr.slice(0, -1).filter((w) => w.focusMin);
  const avg = past.length ? past.reduce((a, w) => a + w.focusMin, 0) / past.length : 0;
  const bars = tr.map((w, i) => {
    const x = i * slot + (slot - bw) / 2;
    const st = stack(x, bw, base, w.taskMin * k, w.habitMin * k);
    const now = i === tr.length - 1;
    const tip = `Week of ${short(w.start)}${now ? ' (so far)' : ''}: ${hrs(w.taskMin)} on tasks, ${hrs(w.habitMin)} on habits${w.score != null ? `, meter ${w.score}` : ''}`;
    return `<g class="mb-day${now ? ' is-today' : ''}" data-tip="${tip}" tabindex="0" role="img" aria-label="${tip}">
      <rect class="hit" x="${i * slot}" y="0" width="${slot}" height="${H}"/>
      ${st.svg}
      ${(now || i === tr.length - 2) && w.focusMin ? `<text class="m-val" x="${x + bw / 2}" y="${st.top - 5}">${fmtMinutes(w.focusMin)}</text>` : ''}
      <text class="m-axis" x="${x + bw / 2}" y="${H - 5}">${now ? 'Now' : i === 0 || w.start.slice(5, 7) !== tr[i - 1].start.slice(5, 7) ? short(w.start) : short(w.start).split(' ')[0]}</text>
    </g>`;
  }).join('');
  const ay = base - avg * k;
  return `<svg class="mchart" viewBox="0 0 ${W} ${H}" role="group" aria-label="Hours done per week, last ${tr.length} weeks">
    <line class="m-base" x1="0" x2="${W}" y1="${base + 0.5}" y2="${base + 0.5}"/>
    ${avg ? `<line class="m-avg" x1="0" x2="${W}" y1="${ay}" y2="${ay}"/><text class="m-avg-label" x="2" y="${ay - 4}">avg ${fmtMinutes(Math.round(avg))}</text>` : ''}
    ${bars}</svg>`;
}

/** This week so far against last week up to the same day: a fair comparison on a Tuesday. */
function compare(now, prev, today) {
  const upTo = now.days.findIndex((d) => d.date === today);
  const n = upTo < 0 ? 7 : upTo + 1;
  const mine = now.days.slice(0, n).reduce((a, d) => a + d.focusMin, 0);
  const then = prev.days.slice(0, n).reduce((a, d) => a + d.focusMin, 0);
  const when = n === 7 ? 'last week' : `this time last week (${DAYS[0]}–${DAYS[n - 1]})`;
  if (!then && !mine) return '';
  if (!then) return `Ahead of ${when}. Nice start.`;
  const diff = mine - then;
  if (Math.abs(diff) < 10) return `Level with ${when}.`;
  if (diff > 0) return `${fmtMinutes(diff)} more than ${when}.`;
  return `${fmtMinutes(mine)} so far, against ${fmtMinutes(then)} by ${when.replace('this time ', '')}. Plenty of week left.`;
}

/** The full meter, at the top of Progress. */
export function meterSection({ state, today, nowMin }) {
  const tr = weekTrend(state, today, nowMin, 8);
  const w = tr[tr.length - 1];
  const prev = tr[tr.length - 2];
  const lv = level(w.score);
  const streak = activeStreak(state, today, nowMin);
  const best = Math.max(...tr.map((x) => x.focusMin));
  const scored = tr.filter((x) => x.score != null);
  const trendWord = scored.length >= 3
    ? (() => { const a = scored.slice(-3).map((x) => x.score); return a[2] > a[0] + 5 ? 'climbing' : a[2] < a[0] - 5 ? 'a little lower (normal on heavy rota weeks)' : 'holding steady'; })() : null;
  return `<section class="card meter" aria-labelledby="meter-title">
    <div class="meter-top">
      <div class="meter-gauge">
        ${gauge(w.score)}
        <div class="meter-num"><b>${w.score ?? '–'}</b><span>${lv.name}</span></div>
      </div>
      <div class="meter-text">
        <p class="eyebrow" id="meter-title">Productivity meter · this week</p>
        <p class="meter-line">${lv.line}</p>
        <p class="muted small">${compare(w, prev, today)}${trendWord ? ` Over the last 3 weeks your meter is ${trendWord}.` : ''}</p>
        <div class="tiles">
          <div class="tile"><b>${hrs(w.focusMin)}</b><span>focused this week</span></div>
          <div class="tile"><b>${w.blocksDone}</b><span>${w.blocksDone === 1 ? 'block done' : 'blocks done'}</span></div>
          <div class="tile"><b>${w.habitsDone}</b><span>${w.habitsDone === 1 ? 'habit ticked' : 'habits ticked'}</span></div>
          <div class="tile"><b>${streak}</b><span>${streak === 1 ? 'day' : 'days'} in a row</span></div>
        </div>
      </div>
    </div>
    <div class="meter-charts">
      <figure>
        <figcaption><span>This week</span><span class="legend"><i class="k-task"></i>Tasks <i class="k-habit"></i>Habits</span></figcaption>
        ${weekBars(w, today)}
      </figure>
      <figure>
        <figcaption><span>Last 8 weeks</span><span class="legend"><i class="k-task"></i>Tasks <i class="k-habit"></i>Habits${best === w.focusMin && w.focusMin && tr.filter((x) => x.focusMin).length > 1 ? ' · best week yet!' : ''}</span></figcaption>
        ${trendBars(tr)}
      </figure>
    </div>
    <details class="meter-table"><summary>See as a table</summary>
      <table><thead><tr><th>Week of</th><th>Tasks</th><th>Habits</th><th>Blocks done</th><th>Meter</th></tr></thead>
      <tbody>${[...tr].reverse().map((x) => `<tr><td>${short(x.start)}${x.start === weekStart(today) ? ' (so far)' : ''}</td><td>${hrs(x.taskMin)}</td><td>${hrs(x.habitMin)}</td><td>${x.blocksDone}</td><td>${x.score ?? '–'}</td></tr>`).join('')}</tbody></table>
    </details>
    <p class="small muted">The meter is mostly task time done out of task time planned, plus habits, gym and calories. Rescheduling or dropping something never counts against you.</p>
  </section>`;
}

/** A small version for Today. */
export function meterCard({ state, today, nowMin }) {
  const w = weekStats(state, weekStart(today), today, nowMin);
  const lv = level(w.score);
  return `<a class="card meter-mini" href="#progress" aria-label="Productivity meter: ${w.score ?? 'no score yet'}, ${lv.name}. See trends.">
    <div class="meter-gauge sm">${gauge(w.score, 120)}<div class="meter-num"><b>${w.score ?? '–'}</b></div></div>
    <div><p class="eyebrow">This week</p><p class="meter-line">${lv.name}</p><p class="small muted">${hrs(w.focusMin)} focused · ${w.blocksDone} ${w.blocksDone === 1 ? 'block' : 'blocks'} done</p></div>
  </a>`;
}
