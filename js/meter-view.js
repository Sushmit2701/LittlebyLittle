// Drawing the productivity meter: a gauge for this week, this week's days, and the 8-week trend.
import { weekStart, fromStr, fmtMinutes } from './dates.js';
import { weekStats, weekTrend, activeStreak, level } from './meter.js';

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const hrs = (m) => (m ? fmtMinutes(m) : '0');
const short = (d) => { const x = fromStr(d); return `${x.getDate()} ${MONTHS[x.getMonth()]}`; };

// the dial runs pink → amber → green, the app's three signature colours
const STOPS = [[0, [236, 106, 140]], [0.5, [243, 169, 60]], [1, [61, 190, 139]]];
function mix(f) {
  const i = f <= 0.5 ? 0 : 1;
  const [a, ca] = STOPS[i];
  const [b, cb] = STOPS[i + 1];
  const t = (f - a) / (b - a);
  return `rgb(${ca.map((v, k) => Math.round(v + (cb[k] - v) * t)).join(' ')})`;
}
const TONES = { 'Fresh start': 'muted', 'Gentle week': 'violet', Building: 'amber', Steady: 'blue', 'On a roll': 'green' };
export const toneOf = (name) => TONES[name] || 'blue';

/** A 270° dial, 0–100, with a gradient arc, ticks and a raised knob. */
function gauge(score, { size = 240, mini = false } = {}) {
  const sw = mini ? 12 : 18;
  const r = size / 2 - (mini ? 12 : 26);
  const c = size / 2;
  const ang = (f) => ((135 + 270 * f) * Math.PI) / 180;
  const pt = (f, rr = r) => [c + rr * Math.cos(ang(f)), c + rr * Math.sin(ang(f))];
  const arc = (f0, f1, rr = r) => {
    const [x0, y0] = pt(f0, rr);
    const [x1, y1] = pt(f1, rr);
    return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${rr} ${rr} 0 ${(f1 - f0) * 270 > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
  };
  const f = Math.max(0, Math.min(1, (score ?? 0) / 100));
  // the coloured arc is drawn as short overlapping pieces so the colour can sweep round the dial
  const N = Math.max(1, Math.round(f * 72));
  let fill = '';
  for (let i = 0; i < N && f > 0; i++) {
    const f0 = (f * i) / N;
    const f1 = Math.min(f, (f * (i + 1)) / N + 0.004);
    fill += `<path d="${arc(f0, f1)}" stroke="${mix((f0 + f1) / 2)}" class="g-seg" stroke-width="${sw}"/>`;
  }
  const [sx, sy] = pt(0);
  const [kx, ky] = pt(f);
  const ticks = mini ? '' : Array.from({ length: 11 }, (_, i) => {
    const [x0, y0] = pt(i / 10, r + sw / 2 + 6);
    const [x1, y1] = pt(i / 10, r + sw / 2 + (i % 5 ? 10 : 13));
    return `<line x1="${x0.toFixed(1)}" y1="${y0.toFixed(1)}" x2="${x1.toFixed(1)}" y2="${y1.toFixed(1)}" class="g-tick${i / 10 <= f && score ? ' on' : ''}"/>`;
  }).join('');
  const h = mini ? size * 0.86 : size * 0.88;
  return `<svg class="gauge" viewBox="0 0 ${size} ${h.toFixed(0)}" role="img" aria-label="This week's meter: ${score == null ? 'no score yet' : `${score} out of 100`}">
    <path d="${arc(0, 1)}" class="g-groove" stroke-width="${sw + 6}"/>
    <path d="${arc(0, 1)}" class="g-track" stroke-width="${sw}"/>
    ${f > 0 ? `<circle cx="${sx.toFixed(2)}" cy="${sy.toFixed(2)}" r="${sw / 2}" fill="${mix(0)}"/>` : ''}
    ${fill}
    ${ticks}
    ${score ? `<circle cx="${kx.toFixed(2)}" cy="${ky.toFixed(2)}" r="${mini ? 7 : 11}" class="g-knob"/><circle cx="${kx.toFixed(2)}" cy="${ky.toFixed(2)}" r="${mini ? 3 : 4.5}" fill="${mix(f)}"/>` : ''}
  </svg>`;
}

/** Seven little day dots: darker = more done that day. */
function dayDots(w, today) {
  const max = Math.max(30, ...w.days.map((d) => d.focusMin));
  return `<div class="day-dots" aria-hidden="true">${w.days.map((d, i) => {
    const a = d.focusMin ? 0.25 + 0.75 * (d.focusMin / max) : 0;
    return `<span class="${d.date === today ? 'is-today' : ''}${d.date > today ? ' is-future' : ''}"><i style="--a:${a.toFixed(2)}"></i>${DAYS[i][0]}</span>`;
  }).join('')}</div>`;
}

const ICONS = {
  clock: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 7.5V12l3 2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  check: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8.5 12.3l2.4 2.4 4.6-5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  leaf: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 19c0-8 5-13 14-14-1 9-6 14-14 14zM5 19l7-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  flame: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3c1 3.5 5 5.5 5 10a5 5 0 0 1-10 0c0-2 1-3.5 2-4.5 0 1.5.8 2.5 2 3-.5-3 .5-6 1-8.5z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
};
const tile = (icon, tone, value, label) => `<div class="tile" style="--c:var(--${tone})"><span class="tile-ic">${ICONS[icon]}</span><span class="tile-tx"><b>${value}</b><span>${label}</span></span></div>`;

/** One stacked bar: task time at the bottom, habit time on top, 2px gap, rounded top. */
const BAR_DEFS = '<defs><linearGradient id="mg-task" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="s-task" stop-opacity=".78"/><stop offset="1" class="s-task"/></linearGradient><linearGradient id="mg-habit" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="s-habit" stop-opacity=".78"/><stop offset="1" class="s-habit"/></linearGradient></defs>';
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
    const tip = `${DAYS[i]} ${short(d.date)}: ${hrs(d.taskMin)} on tasks, ${hrs(d.habitMin)} on habits${d.blocksMissed ? `, ${d.blocksMissed} block(s) waiting` : ''}${d.letGo ? `, ${d.letGo} moved or dropped` : ''}${d.habitsSkipped ? `, ${d.habitsSkipped} habit(s) skipped` : ''}`;
    return `<g class="mb-day${d.date === today ? ' is-today' : ''}${future ? ' is-future' : ''}" data-tip="${tip}" tabindex="0" role="img" aria-label="${tip}">
      <rect class="hit" x="${i * slot + 3}" y="4" width="${slot - 6}" height="${H - 4}" rx="12"/>
      ${st.svg}
      ${d.focusMin ? `<text class="m-val" x="${x + bw / 2}" y="${st.top - 5}">${fmtMinutes(d.focusMin)}</text>` : ''}
      <text class="m-axis" x="${x + bw / 2}" y="${H - 5}">${DAYS[i]}</text>
    </g>`;
  }).join('');
  return `<svg class="mchart" viewBox="0 0 ${W} ${H}" role="group" aria-label="This week by day">${BAR_DEFS}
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
      <rect class="hit" x="${i * slot + 3}" y="4" width="${slot - 6}" height="${H - 4}" rx="12"/>
      ${st.svg}
      ${(now || i === tr.length - 2) && w.focusMin ? `<text class="m-val" x="${x + bw / 2}" y="${st.top - 5}">${fmtMinutes(w.focusMin)}</text>` : ''}
      <text class="m-axis" x="${x + bw / 2}" y="${H - 5}">${now ? 'Now' : i === 0 || w.start.slice(5, 7) !== tr[i - 1].start.slice(5, 7) ? short(w.start) : short(w.start).split(' ')[0]}</text>
    </g>`;
  }).join('');
  const ay = base - avg * k;
  return `<svg class="mchart" viewBox="0 0 ${W} ${H}" role="group" aria-label="Hours done per week, last ${tr.length} weeks">${BAR_DEFS}
    <line class="m-base" x1="0" x2="${W}" y1="${base + 0.5}" y2="${base + 0.5}"/>
    ${avg ? `<line class="m-avg" x1="0" x2="${W}" y1="${ay}" y2="${ay}"/>` : ''}
    ${bars}
    ${avg ? `<g class="m-avg-pill"><rect x="0" y="${(ay - 9).toFixed(1)}" width="${(String(fmtMinutes(Math.round(avg))).length * 5.6 + 30).toFixed(0)}" height="18" rx="9"/><text x="8" y="${(ay + 3.5).toFixed(1)}">avg ${fmtMinutes(Math.round(avg))}</text></g>` : ''}</svg>`;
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

/** What was planned and didn't happen, said plainly (it lowers the score, nothing more). */
function notDone(w) {
  const parts = [];
  const moved = w.letGo + w.blocksMissed + w.jobsMissed;
  if (moved) parts.push(`${moved} ${moved === 1 ? 'thing' : 'things'} moved, dropped or not ticked`);
  if (w.habitsSkipped) parts.push(`${w.habitsSkipped} ${w.habitsSkipped === 1 ? 'habit' : 'habits'} skipped`);
  return parts.length ? `${parts.join(' and ')} so far: the meter counts ${moved + w.habitsSkipped === 1 ? 'it' : 'them'} as not done. ` : '';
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
  const tone = toneOf(lv.name);
  return `<section class="card meter" aria-labelledby="meter-title" style="--tone:var(--${tone})">
    <div class="meter-top">
      <div class="meter-dial">
        <div class="meter-gauge">
          ${gauge(w.score)}
          <div class="meter-num"><b>${w.score ?? '–'}</b><small>${w.score == null ? '' : 'of 100'}</small><span class="lv-pill">${lv.name}</span></div>
        </div>
        ${dayDots(w, today)}
      </div>
      <div class="meter-text">
        <p class="eyebrow" id="meter-title">Productivity meter · this week</p>
        <p class="meter-line">${lv.line}</p>
        <p class="meter-sub">${notDone(w)}${compare(w, prev, today)}${trendWord ? ` Over the last 3 weeks your meter is ${trendWord}.` : ''}</p>
        <div class="tiles">
          ${tile('clock', 'blue', hrs(w.focusMin), 'focused this week')}
          ${tile('check', 'pink', w.blocksDone + w.jobsDone, w.blocksDone + w.jobsDone === 1 ? 'block or job done' : 'blocks and jobs done')}
          ${tile('leaf', 'green', w.habitsDone, w.habitsDone === 1 ? 'habit ticked' : 'habits ticked')}
          ${tile('flame', 'amber', streak, `${streak === 1 ? 'day' : 'days'} in a row`)}
        </div>
      </div>
    </div>
    <div class="meter-charts">
      <figure class="chart-well">
        <figcaption><span>This week</span><span class="legend"><i class="k-task"></i>Tasks <i class="k-habit"></i>Habits</span></figcaption>
        ${weekBars(w, today)}
      </figure>
      <figure class="chart-well">
        <figcaption><span>Last 8 weeks${best === w.focusMin && w.focusMin && tr.filter((x) => x.focusMin).length > 1 ? ' <span class="best">Best week yet ✦</span>' : ''}</span><span class="legend"><i class="k-task"></i>Tasks <i class="k-habit"></i>Habits</span></figcaption>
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
  return `<a class="card meter-mini" href="#progress" style="--tone:var(--${toneOf(lv.name)})" aria-label="Productivity meter: ${w.score ?? 'no score yet'}, ${lv.name}. See trends.">
    <div class="meter-gauge sm">${gauge(w.score, { size: 130, mini: true })}<div class="meter-num"><b>${w.score ?? '–'}</b></div></div>
    <div class="mini-tx"><p class="eyebrow">This week</p><p class="meter-line"><span class="lv-dot"></span>${lv.name}</p><p class="small muted">${hrs(w.focusMin)} focused · ${w.blocksDone + w.jobsDone} done${w.letGo + w.blocksMissed + w.jobsMissed + w.habitsSkipped ? ` · ${w.letGo + w.blocksMissed + w.jobsMissed + w.habitsSkipped} not` : ''}</p>${dayDots(w, today)}</div>
  </a>`;
}
