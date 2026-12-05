// The Planner: a paper-like week you scroll sideways, or a whole month of boxes.
// Every day has a page to write on with Apple Pencil (or a finger), typed notes (iPad Scribble works
// there too), to-dos, and the day's chunks and habits to tick off.
import { addDays, weekStart, weekday, fromStr, toStr, fmtDay } from './dates.js';
import { inkSvg } from './ink.js';
import { isScheduled, isAnytime, habitMark, AREAS } from './life.js';
import { chunkLabel } from './scheduler.js';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DAY_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export const dayData = (state, d) => state.days?.[d] || {};

const DUMBBELL = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M3 10v4M6 8v8M18 8v8M21 10v4M6 12h12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>';
const LEAF = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M5 19c0-8 5-13 14-14-1 9-6 14-14 14zM5 19l7-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function chunksOn(state, d) {
  const out = [];
  for (const t of state.tasks) for (const c of t.chunks) if (c.date === d) out.push({ t, c });
  return out;
}

/** Gym and calorie buttons for one day. */
export function checkins(state, d, calMax) {
  const v = dayData(state, d);
  return `<div class="checkins">
    <button class="pill ${v.gym ? 'on' : ''}" data-act="gym-toggle" data-date="${d}" aria-pressed="${!!v.gym}" style="--c:var(--green)">${DUMBBELL}<span>${v.gym ? 'Gym ✓' : 'Gym'}</span></button>
    <button class="pill ${v.cal === 'in' ? 'on' : v.cal === 'over' ? 'over' : ''}" data-act="cal-cycle" data-date="${d}" style="--c:var(--amber)" aria-label="Calories: ${v.cal === 'in' ? `stayed under ${calMax}` : v.cal === 'over' ? 'over' : 'not logged'}. Tap to change.">${LEAF}<span>${v.cal === 'in' ? `Under ${calMax} ✓` : v.cal === 'over' ? 'Over, that’s okay' : `Under ${calMax}?`}</span></button>
  </div>`;
}

/** The tick list for one day: chunks, habits and to-dos. */
export function dayList({ state, esc, tint, CHECK }, d) {
  const items = chunksOn(state, d).map(({ t, c }) => `<li style="${tint(t.id)}">
      <button class="tick sm" data-act="tick" data-id="${c.id}" aria-pressed="${!!c.done}" aria-label="${esc(t.name)}">${CHECK}</button>
      <span class="${c.done ? 'struck' : ''}">${esc(t.name)} <small>${esc(chunkLabel(t, c).split(':')[0])} · ${c.minutes}m</small></span></li>`);
  const habits = state.habits.filter((h) => (isScheduled(h, d) && d >= (h.since || '0000')) || (isAnytime(h) && habitMark(h, d))).map((h) => {
    const m = habitMark(h, d);
    return `<li style="${tint(h.id)}">
      <button class="tick sm" data-act="habit-tick" data-id="${h.id}" data-date="${d}" aria-pressed="${!!m}" aria-label="${esc(h.name)}">${CHECK}</button>
      <span class="${m ? 'struck' : ''}">${esc(h.name)}${m === 'tiny' ? ' <small>2-min</small>' : ''}</span></li>`;
  });
  const todos = (dayData(state, d).todos || []).map((t) => `<li>
      <button class="tick sm" data-act="todo-toggle" data-date="${d}" data-id="${t.id}" aria-pressed="${!!t.done}" aria-label="${esc(t.text)}">${CHECK}</button>
      <span class="${t.done ? 'struck' : ''}">${esc(t.text)}</span>
      <button class="x" data-act="todo-del" data-date="${d}" data-id="${t.id}" aria-label="Remove">×</button></li>`);
  const all = [...items, ...habits, ...todos];
  return `<ul class="mini-list">${all.join('') || '<li class="muted small">Nothing to tick yet.</li>'}</ul>
    <form class="todo-add" data-date="${d}"><input class="input" name="text" placeholder="Add a to-do" autocomplete="off" aria-label="Add a to-do for ${fmtDay(d)}"><button class="btn btn-sm" type="submit">Add</button></form>`;
}

export function notesBox({ state, esc }, d, rows = 3) {
  return `<textarea class="input day-notes" data-notes="${d}" rows="${rows}" placeholder="Plans, meals, anything… (Scribble works here too)" aria-label="Notes for ${fmtDay(d)}">${esc(dayData(state, d).notes || '')}</textarea>`;
}

export const paper = (d, tall = false) => `<div class="paper ${tall ? 'tall' : ''}"><canvas data-ink="${d}" aria-label="Writing page for ${fmtDay(d)}"></canvas></div>`;

export function inkTools(ui) {
  const t = ui.ink;
  const colors = ['ink', 'pink', 'green', 'blue', 'amber'];
  return `<div class="ink-tools" role="toolbar" aria-label="Writing tools">
    ${colors.map((c) => `<button class="swatch" data-act="ink-color" data-v="${c}" aria-pressed="${t.color === c && t.tool !== 'eraser'}" aria-label="${c} ink" style="--sw:var(--${c === 'ink' ? 'ink' : c})"></button>`).join('')}
    <span class="ink-sep"></span>
    <button class="tool" data-act="ink-tool" data-v="pen" aria-pressed="${t.tool === 'pen'}">Pen</button>
    <button class="tool" data-act="ink-tool" data-v="marker" aria-pressed="${t.tool === 'marker'}">Marker</button>
    <button class="tool" data-act="ink-tool" data-v="eraser" aria-pressed="${t.tool === 'eraser'}">Eraser</button>
    <button class="tool" data-act="ink-undo" aria-label="Undo the last stroke">Undo</button>
    <button class="tool" data-act="ink-finger" aria-pressed="${!!t.finger}" title="Write with your finger too (Apple Pencil always writes)">Finger</button>
  </div>`;
}

function weekView(ctx, anchor) {
  const { state, today, esc } = ctx;
  const mon = weekStart(anchor);
  const calMax = state.settings.calMax || 1800;
  const pages = [];
  for (let i = 0; i < 7; i++) {
    const d = addDays(mon, i);
    pages.push(`<article class="day-page ${d === today ? 'is-today' : ''}" data-day="${d}">
      <header class="day-head">
        <div><p class="eyebrow">${DAY_LONG[weekday(d)]}</p><p class="day-num">${fromStr(d).getDate()} <small>${MONTHS[fromStr(d).getMonth()].slice(0, 3)}</small></p></div>
        ${d === today ? '<span class="today-badge">Today</span>' : ''}
      </header>
      ${checkins(state, d, calMax)}
      ${paper(d)}
      ${dayList(ctx, d)}
      ${notesBox(ctx, d)}
    </article>`);
  }
  return `<div class="week-scroll" id="week-scroll">${pages.join('')}</div>`;
}

function monthView({ state, today, tint }, anchor) {
  const first = anchor.slice(0, 8) + '01';
  const start = weekStart(first);
  const m = fromStr(first).getMonth();
  const cells = [];
  for (let i = 0; i < 42; i++) {
    const d = addDays(start, i);
    if (i >= 35 && fromStr(d).getMonth() !== m) break;
    const v = dayData(state, d);
    const chunks = chunksOn(state, d);
    const habits = state.habits.filter((h) => isScheduled(h, d) && d >= (h.since || '0000'));
    const hDone = habits.filter((h) => habitMark(h, d)).length;
    const todos = v.todos || [];
    cells.push(`<button class="month-day ${fromStr(d).getMonth() !== m ? 'other' : ''} ${d === today ? 'is-today' : ''}" data-act="open-day" data-date="${d}" aria-label="${fmtDay(d)}">
      <span class="md-top"><span class="md-num">${fromStr(d).getDate()}</span>
        <span class="md-icons">${v.gym ? '<i class="ic gym" title="Gym"></i>' : ''}${v.cal ? `<i class="ic cal ${v.cal}" title="Calories"></i>` : ''}</span></span>
      <span class="md-mid">${v.ink?.length ? inkSvg(v.ink) : v.notes ? `<span class="md-note">${v.notes.slice(0, 60).replace(/[<>&]/g, '')}</span>` : ''}</span>
      <span class="md-dots">
        ${chunks.slice(0, 6).map(({ t, c }) => `<i class="d ${c.done ? 'done' : ''}" style="${tint(t.id)}"></i>`).join('')}
        ${todos.length ? `<em>${todos.filter((t) => t.done).length}/${todos.length}</em>` : ''}
        ${habits.length && d <= today ? `<em class="h ${hDone === habits.length ? 'all' : ''}">${hDone}/${habits.length}</em>` : ''}
      </span>
    </button>`);
  }
  return `<div class="month-grid">
    ${DAYS_SHORT.map((x) => `<span class="mg-head">${x}</span>`).join('')}
    ${cells.join('')}
  </div>`;
}

export function renderPlanner(ctx) {
  const { ui, today } = ctx;
  const p = ui.planner;
  const anchor = p.anchor || today;
  const view = p.view;
  let title;
  if (view === 'month') title = `${MONTHS[fromStr(anchor).getMonth()]} ${fromStr(anchor).getFullYear()}`;
  else {
    const mon = weekStart(anchor);
    const sun = addDays(mon, 6);
    title = `${fromStr(mon).getDate()} ${MONTHS[fromStr(mon).getMonth()].slice(0, 3)} – ${fromStr(sun).getDate()} ${MONTHS[fromStr(sun).getMonth()].slice(0, 3)}`;
  }
  return `
    <section class="planner-head">
      <div><h1>Planner</h1><p class="lede">${title}</p></div>
      <div class="planner-controls">
        <div class="seg" role="group">
          <button data-act="planner-view" data-v="week" aria-pressed="${view === 'week'}">Week</button>
          <button data-act="planner-view" data-v="month" aria-pressed="${view === 'month'}">Month</button>
        </div>
        <div class="row" style="gap:8px">
          <button class="icon-btn" data-act="planner-nav" data-v="-1" aria-label="Previous ${view}">‹</button>
          <button class="btn btn-sm" data-act="planner-nav" data-v="0">Today</button>
          <button class="icon-btn" data-act="planner-nav" data-v="1" aria-label="Next ${view}">›</button>
        </div>
      </div>
    </section>
    ${view === 'week' ? inkTools(ui) : ''}
    ${view === 'week' ? weekView(ctx, anchor) : monthView(ctx, anchor)}
    ${view === 'month' ? '<p class="small muted">Tap a day to open its page. Dots are chunks, the fraction is habits ticked, and the icons are gym and calories.</p>' : ''}`;
}

/** A full page for one day, opened from the month or from Today. */
export function daySheet(ctx, d) {
  const { state } = ctx;
  return `<p class="eyebrow">${DAY_LONG[weekday(d)]}</p>
    ${checkins(state, d, state.settings.calMax || 1800)}
    ${inkTools(ctx.ui)}
    ${paper(d, true)}
    <div class="day-sheet-cols">
      <div class="stack"><h3>To tick off</h3>${dayList(ctx, d)}</div>
      <div class="stack"><h3>Notes</h3>${notesBox(ctx, d, 6)}</div>
    </div>`;
}

export const shiftAnchor = (anchor, view, dir) => {
  if (view === 'week') return addDays(anchor, 7 * dir);
  const d = fromStr(anchor);
  return toStr(new Date(d.getFullYear(), d.getMonth() + dir, 1, 12));
};
