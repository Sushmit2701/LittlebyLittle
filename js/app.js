import * as D from './dates.js';
import { load, save, uid } from './store.js';
import {
  plan, buildChunks, chunkLabel, suggestFixes, slotTimes, habitsForDay, suggestHabitDays,
  weekSummary, unplacedMinutes,
} from './scheduler.js';
import { parseDictation } from './parser.js';
import { buildICS, deliverICS } from './ics.js';
import { aiParse, aiSteps, aiBriefing } from './ai.js';
import * as Cloud from './cloud.js';
import { AREAS, AREA_ORDER, upgradeHabit, isScheduled, isAnytime, anytimeStats, habitMark, gymStreak } from './life.js';
import { renderProgress, pipCard } from './progress.js';
import { renderPlanner, daySheet, shiftAnchor, checkins, dayList, inkTools } from './planner.js';
import { mountInk } from './ink.js';
import { parseBriefing, planDay, toMin, toHHMM, bedMin, bedFor } from './briefing.js';

let state = load();
let today = D.todayStr();
const phone = () => window.matchMedia('(max-width: 700px)').matches;
const ui = {
  drafts: [], results: null, dictation: '', busy: false, listening: false, editing: null, confirmDelete: false,
  planner: { view: 'week', anchor: null },
  ink: { color: 'ink', tool: 'pen', finger: phone() },
  inkDate: null,
};

// Habits from before areas existed get defaults; first run gets the starter habits (once, on any device).
function upgrade() {
  state.days ||= {};
  state.body ||= {};
  state.habits.forEach((h) => upgradeHabit(h, today));
  // the Claude connector plans in your time zone, so "today" is your today
  try { const tz = Intl.DateTimeFormat().resolvedOptions().timeZone; if (tz && state.settings.timeZone !== tz) state.settings.timeZone = tz; } catch { /* optional */ }
  // no ready-made habits: only what you add yourself shows up
  state.settings.startersAdded = true;
}
upgrade();

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const CLOSE = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>';
const MIC = '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';

const WARM = [
  'Nice. That bit is done.',
  'Good work. That counts.',
  'Done. One less thing on your mind.',
  'Little by little. Well done.',
  'That’s progress. Take a breath.',
  'Lovely. You showed up for it.',
];
const MINUTE_OPTIONS = [10, 20, 30, 45, 60, 90, 120, 150, 180, 240, 300, 360, 480, 600, 900, 1200];
const PREF_TIMES = { morning: 'Morning', lunch: 'Lunchtime', evening: 'Evening' };
const WEEK = [1, 2, 3, 4, 5, 6, 0];
const SHORT_DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// ---------- state helpers ----------

const persist = () => save(state);

// Each task and habit keeps its own colour, like the coloured tiles in a clay deck.
const TINTS = ['pink', 'amber', 'green', 'blue', 'violet'];
// new tasks and habits take the next colour in turn, so neighbours rarely match
function nextTint() {
  const used = [...state.tasks, ...state.habits].map((x) => x.tint).filter(Boolean);
  return TINTS[used.length % TINTS.length];
}
function tint(id) {
  const owner = state.tasks.find((t) => t.id === id) || state.habits.find((h) => h.id === id);
  if (owner?.tint) return `--c:var(--${owner.tint})`;
  let h = 0;
  for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `--c:var(--${TINTS[h % TINTS.length]})`;
}
function replan() {
  plan(state, today);
  persist();
}
function findChunk(id) {
  for (const t of state.tasks) for (const c of t.chunks) if (c.id === id) return { t, c };
  return {};
}
const taskById = (id) => state.tasks.find((t) => t.id === id);
const doneMinutes = (t) => t.chunks.filter((c) => c.done).reduce((a, c) => a + c.minutes, 0);
const percent = (t) => (t.totalMinutes ? Math.round((100 * doneMinutes(t)) / t.totalMinutes) : 0);

function dayCheck() {
  const now = D.todayStr();
  if (now === today && state.lastPlanned === today) return false;
  today = now;
  const missed = state.tasks.some((t) => t.chunks.some((c) => !c.done && c.date && c.date < today));
  plan(state, today);
  if (missed) {
    state.notice = { date: today, text: 'A few bits from earlier have been spread gently across the coming days. Nothing to catch up on today.' };
  }
  persist();
  return true;
}

function applyTheme() {
  const t = state.settings.theme;
  if (t === 'auto') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.dataset.theme = t;
}

let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 3000);
}

// ---------- shared fragments ----------

function minuteOptions(selected) {
  const list = [...MINUTE_OPTIONS];
  if (selected && !list.includes(+selected)) list.push(+selected);
  list.sort((a, b) => a - b);
  return `<option value="" ${selected ? '' : 'selected'} disabled>Choose…</option>` +
    list.map((m) => `<option value="${m}" ${+selected === m ? 'selected' : ''}>${D.fmtMinutes(m)}</option>`).join('');
}

function seg(act, current, options, extra = '') {
  return `<div class="seg" role="group">${options
    .map(([v, label]) => `<button type="button" data-act="${act}" data-v="${v}" ${extra} aria-pressed="${String(current) === String(v)}">${label}</button>`)
    .join('')}</div>`;
}

function fitNote(t) {
  if (t.overdue && t.chunks.some((c) => !c.done)) {
    return `<div class="note note-warm"><p>The deadline for this one has passed. That’s okay. What’s left is spread over the next few days. Pick a new date whenever you’re ready.</p></div>`;
  }
  if (!t.unplaced) return '';
  const mins = unplacedMinutes(t);
  const fx = suggestFixes(state, t.id, today);
  const buttons = [
    fx.deadline ? `<button class="btn btn-sm" data-act="fix-deadline" data-id="${t.id}" data-v="${fx.deadline}">Move deadline to ${D.fmtDay(fx.deadline)}</button>` : '',
    fx.limit ? `<button class="btn btn-sm" data-act="fix-limit" data-v="${fx.limit}">Let days hold up to ${D.fmtMinutes(fx.limit)}</button>` : '',
  ].join('');
  return `<div class="note note-warm">
    <p>This one is a bit big for the days before ${D.fmtDay(t.deadline)}. About ${D.fmtMinutes(mins)} doesn’t fit yet. Easy to sort:</p>
    ${buttons ? `<div class="row">${buttons}</div>` : '<p>Try a later deadline or fewer days off in Settings.</p>'}
  </div>`;
}

const GRADIENT = (id) => `<defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="var(--pink)"/><stop offset="1" stop-color="var(--amber)"/></linearGradient></defs>`;

function ring(done, total, size = 96) {
  const r = size / 2 - 12;
  const circ = 2 * Math.PI * r;
  const frac = total ? done / total : 0;
  const label = total ? `${Math.round(frac * 100)}%<small>of today</small>` : `Free<small>today</small>`;
  return `<div class="ring" role="img" aria-label="${total ? `${Math.round(frac * 100)} percent of today done` : 'Nothing planned today'}">
    <svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" aria-hidden="true">${GRADIENT('g-day')}
      <circle class="track" cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke-width="7"/>
      <circle class="fill" stroke="url(#g-day)" cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke-width="7" stroke-linecap="round"
        stroke-dasharray="${circ}" stroke-dashoffset="${circ * (1 - frac)}" ${frac === 0 ? 'opacity="0"' : ''}/>
    </svg>
    <span class="ring-label">${label}</span>
  </div>`;
}

// ---------- Today ----------

function todayChunks() {
  const times = slotTimes(state, today);
  const items = [];
  for (const t of state.tasks) for (const c of t.chunks) if (c.date === today) items.push({ t, c, time: times[c.id] });
  items.sort((a, b) => (a.time || '').localeCompare(b.time || ''));
  return items;
}

function renderToday() {
  const items = todayChunks();
  const habits = habitsForDay(state, today);
  let total = 0;
  let done = 0;
  for (const { c } of items) { total += c.minutes; if (c.done) done += c.minutes; }
  for (const h of habits) { total += h.minutes; if (h.log?.[today]) done += h.minutes; }
  habits.sort((a, b) => AREA_ORDER.indexOf(a.area) - AREA_ORDER.indexOf(b.area));

  const notice = state.notice?.date === today
    ? `<div class="note"><p>${esc(state.notice.text)}</p><div><button class="btn-text" data-act="dismiss-notice">Okay</button></div></div>` : '';
  const needsRoom = state.tasks.some((t) => t.unplaced && t.chunks.some((c) => !c.done));
  const roomNote = needsRoom
    ? `<div class="note note-warm"><p>One task needs a little more room. Have a look in All tasks when you’re ready.</p></div>` : '';

  let list;
  if (!state.tasks.length && !habits.length) {
    list = `<div class="card empty">
      <h2>Nothing planned yet</h2>
      <p class="muted">Tell the app what’s pending and when it’s due. It does the splitting.</p>
      <button class="btn btn-primary" data-act="seed-audit">Plan my first task: Audits at work</button>
      <a class="btn-text" href="#add">Add something else</a>
    </div>`;
  } else if (!items.length && !habits.length) {
    const next = state.tasks.flatMap((t) => t.chunks).filter((c) => !c.done && c.date && c.date > today).map((c) => c.date).sort()[0];
    list = `<div class="card empty"><h2>Nothing planned for today</h2>
      <p class="muted">Rest counts too.${next ? ` Your next bit is ${D.fmtDay(next, today).toLowerCase() === 'tomorrow' ? 'tomorrow' : `on ${D.fmtDay(next)}`}.` : ''}</p></div>`;
  } else {
    list = `<ul class="items">
      ${items.map(({ t, c, time }) => `
        <li class="card item ${c.done ? 'is-done' : ''}" style="${tint(t.id)}">
          <button class="tick" data-act="tick" data-id="${c.id}" aria-pressed="${!!c.done}" aria-label="${c.done ? 'Mark not done' : 'Mark done'}: ${esc(t.name)}">${CHECK}</button>
          <div class="item-body">
            <p class="item-title">${esc(t.name)} ${t.priority === 'high' ? '<span class="badge">High</span>' : ''}</p>
            <p class="item-meta">${esc(chunkLabel(t, c))} · ${c.minutes} min${time && !c.done ? ` · around ${time}` : ''}</p>
            <div class="item-actions">
              <button class="btn btn-sm btn-quiet" data-act="timer" data-id="${c.id}">Start ${c.minutes}-minute timer</button>
              <button class="btn btn-sm" data-act="too-much" data-id="${c.id}">Too much today</button>
            </div>
          </div>
        </li>`).join('')}
      ${habits.map((h) => {
        const m = habitMark(h, today);
        return `
        <li class="card item ${m ? 'is-done' : ''}" style="${tint(h.id)}">
          <button class="tick" data-act="habit-tick" data-id="${h.id}" aria-pressed="${!!m}" aria-label="${m ? 'Mark not done' : 'Mark done'}: ${esc(h.name)}">${CHECK}</button>
          <div class="item-body">
            <p class="item-title">${esc(h.name)}</p>
            <p class="item-meta">${AREAS[h.area]?.label || 'Habit'}${h.after ? ` · after ${esc(h.after.replace(/^after\s+/i, ''))}` : ''}${m === 'tiny' ? ' · 2-minute version ✓' : ` · ${h.minutes} min`}</p>
            ${h.identity && !m ? `<p class="identity">“${esc(h.identity)}”</p>` : ''}
            <div class="item-actions">
              ${h.tiny ? `<button class="btn btn-sm" data-act="habit-tick" data-id="${h.id}" data-mode="tiny">2-min: ${esc(h.tiny)}</button>` : ''}
              <button class="btn btn-sm btn-quiet" data-act="habit-timer" data-id="${h.id}">Start ${h.minutes}-minute timer</button>
            </div>
          </div>
        </li>`;
      }).join('')}
    </ul>`;
  }

  const open = items.some(({ c }) => !c.done);
  const w = weekSummary(state, today);
  return `
    <section class="today-head">
      <div>
        <p class="eyebrow">${D.fmtLong(today)}</p>
        <h1>Today you only need to do this.</h1>
        <p class="lede">Everything else is handled.</p>
      </div>
      ${ring(done, total)}
    </section>
    ${notice}
    ${planCard()}
    <section class="card checkin" aria-label="Today's check-in">
      <div><p class="eyebrow">Check-in</p><p class="small muted">${gymLine()}</p></div>
      ${checkins(state, today, state.settings.calMax || 1800)}
    </section>
    ${state.days[today]?.plan && items.length + habits.length ? `<details class="all-ticks"><summary>Everything for today</summary>${list}</details>` : list}
    ${roomNote}
    ${pipCard(ctx())}
    ${open ? `<button class="btn btn-block" data-act="export-today">Add today’s chunks to calendar</button>` : ''}
    <section class="card week" aria-label="This week">
      <p class="eyebrow">This week</p>
      <p class="week-line">${esc(w.line)}</p>
      <div class="week-stats">
        <div class="stat"><b>${w.chunks}</b><span>chunks done</span></div>
        <div class="stat"><b>${D.fmtMinutes(w.minutes).replace(' min', 'm').replace(' h', 'h')}</b><span>of focus</span></div>
        <div class="stat"><b>${w.habitSessions}</b><span>habit sessions</span></div>
      </div>
      ${w.moved.length || w.habits.length ? `<p class="muted small">Moved forward: ${esc([...w.moved, ...w.habits].join(', '))}</p>` : ''}
    </section>`;
}

// ---------- Add ----------

const SR = typeof window !== 'undefined' && (window.SpeechRecognition || window.webkitSpeechRecognition);

function deadlineChips(i) {
  const fri = D.addDays(today, (5 - D.weekday(today) + 7) % 7 || 7);
  const opts = [
    ['Tomorrow', D.addDays(today, 1)],
    [`Fri ${D.fromStr(fri).getDate()}`, fri],
    ['In a week', D.addDays(today, 7)],
    ['In 2 weeks', D.addDays(today, 14)],
  ];
  return `<div class="row">${opts.map(([l, v]) => `<button type="button" class="chip" data-act="d-set" data-i="${i}" data-k="deadline" data-v="${v}" aria-pressed="${ui.drafts[i].deadline === v}">${l}</button>`).join('')}</div>`;
}
function minuteChips(i) {
  return `<div class="row">${[30, 60, 120, 180, 300].map((m) => `<button type="button" class="chip" data-act="d-set" data-i="${i}" data-k="minutes" data-v="${m}" aria-pressed="${+ui.drafts[i].minutes === m}">${D.fmtMinutes(m)}</button>`).join('')}</div>`;
}

function draftCard(d, i) {
  let question = '';
  if (!d.deadline) question = `<p class="question">When does this need to be done by?</p>${deadlineChips(i)}`;
  else if (!d.minutes) question = `<p class="question">Roughly how long will it take altogether?</p>${minuteChips(i)}`;
  return `<form class="card draft" data-draft="${i}">
    ${question}
    <label class="field">Task<input class="input" id="d-name-${i}" name="name" value="${esc(d.name)}" placeholder="e.g. Shoulder dislocation audit" autocomplete="off"></label>
    <div class="two">
      <label class="field">Deadline<input class="input" id="d-deadline-${i}" name="deadline" type="date" min="${today}" value="${d.deadline || ''}"></label>
      <label class="field">Total time<select class="input" id="d-minutes-${i}" name="minutes">${minuteOptions(d.minutes)}</select></label>
    </div>
    <div class="row" style="justify-content:space-between">
      <div class="stack" style="gap:6px"><span class="small muted">Chunk size</span>${seg('d-set', d.chunkSize, [[10, '10 min'], [30, '30 min']], `data-i="${i}" data-k="chunkSize"`)}</div>
      <div class="stack" style="gap:6px"><span class="small muted">Priority</span>${seg('d-set', d.priority, [['normal', 'Normal'], ['high', 'High']], `data-i="${i}" data-k="priority"`)}</div>
    </div>
    <div class="row" style="justify-content:space-between">
      <button class="btn btn-primary" type="submit">Plan it</button>
      <button class="btn-text" type="button" data-act="d-remove" data-i="${i}">Remove</button>
    </div>
  </form>`;
}

function resultCard(t) {
  const planned = t.chunks.filter((c) => !c.done && c.date).map((c) => c.date).sort();
  const first = planned[0];
  const last = planned[planned.length - 1];
  const days = new Set(planned).size;
  let when = '';
  if (first) {
    when = first === last
      ? `${planned.length} ${planned.length === 1 ? 'chunk' : 'chunks'} of ${t.chunkSize} min, ${D.fmtDay(first, today).toLowerCase() === 'today' ? 'today' : `on ${D.fmtDay(first)}`}.`
      : `${planned.length} chunks of up to ${t.chunkSize} min, spread over ${days} days from ${D.fmtDay(first)} to ${D.fmtDay(last)}.`;
  }
  const buffer = last && last < t.deadline
    ? `Finished by ${D.fmtDay(last)}, with room to spare before the deadline.`
    : last ? 'This one runs right up to the deadline, as there wasn’t room a day earlier.' : '';
  return `<div class="card stack">
    <p class="eyebrow">Planned</p>
    <h2>${esc(t.name)}</h2>
    ${when ? `<p>${when}</p>` : ''}
    ${buffer ? `<p class="muted">${buffer}</p>` : ''}
    ${fitNote(t)}
  </div>`;
}

function renderAdd() {
  if (ui.results) {
    const tasks = ui.results.map(taskById).filter(Boolean);
    return `<h1>All set</h1>
      ${tasks.map(resultCard).join('')}
      <a class="btn btn-primary btn-block" href="#today" data-act="clear-results">See today</a>
      <button class="btn btn-block" data-act="add-another">Add another</button>`;
  }
  if (ui.drafts.length) {
    return `<section class="stack">
        <h1>${ui.drafts.length > 1 ? `Check these ${ui.drafts.length}` : 'Check the details'}</h1>
        <p class="lede">Fix anything that looks off, then plan it.</p>
      </section>
      ${ui.drafts.map(draftCard).join('')}
      <button class="btn-text" data-act="start-over">Start over</button>`;
  }
  return `
    <section class="stack">
      <h1>What’s on your plate?</h1>
      <p class="lede">Say it like you’d tell a friend, for example: “Finish the shoulder dislocation audit by Friday, about three hours.”</p>
    </section>
    <div class="dictate">
      <label for="dictation" class="eyebrow" style="display:block;margin-bottom:8px">Tap the box and use the dictation key, or the mic</label>
      <textarea id="dictation" class="input" placeholder="What’s pending, when it’s due, and roughly how long it’ll take…">${esc(ui.dictation)}</textarea>
      ${SR ? `<button class="mic" type="button" data-act="mic" aria-pressed="${ui.listening}" aria-label="${ui.listening ? 'Stop listening' : 'Start listening'}">${MIC}</button>` : ''}
    </div>
    <div class="row">
      <button class="btn btn-primary" data-act="parse" ${ui.busy ? 'disabled' : ''}>${ui.busy ? 'Reading…' : 'Read it'}</button>
      <button class="btn-text" data-act="manual">Use a form instead</button>
    </div>`;
}

function newDraft(over = {}) {
  return { name: '', deadline: null, minutes: null, chunkSize: state.settings.defaultChunk, priority: 'normal', ...over };
}

async function parseInput() {
  const text = ($('#dictation')?.value || ui.dictation).trim();
  ui.dictation = text;
  if (!text) { toast('Say or type a task first.'); return; }
  let drafts = null;
  if (state.settings.aiKey) {
    ui.busy = true; render();
    try { drafts = await aiParse(state.settings.aiKey, text, today); }
    catch { toast('Couldn’t reach the AI, so the simple reader was used.'); }
    ui.busy = false;
  }
  if (!drafts || !drafts.length) drafts = parseDictation(text, today);
  if (!drafts.length) drafts = [{ name: text }];
  ui.drafts = drafts.map((d) => newDraft({
    ...d,
    deadline: d.deadline || null,
    chunkSize: d.minutes && d.minutes <= 30 ? 10 : state.settings.defaultChunk,
  }));
  render();
}

function createTask(d) {
  const t = {
    id: uid(), name: d.name.trim(), deadline: d.deadline, totalMinutes: +d.minutes,
    chunkSize: +d.chunkSize, priority: d.priority, createdAt: today, chunks: [], tint: nextTint(),
  };
  t.chunks = buildChunks(t.totalMinutes, t.chunkSize);
  state.tasks.push(t);
  return t;
}

function addStepNames(t) {
  const key = state.settings.aiKey;
  const open = t.chunks.filter((c) => !c.step);
  if (!key || !open.length) return;
  aiSteps(key, t.name, t.chunks.length, t.chunkSize)
    .then((steps) => {
      if (!steps) return;
      const live = taskById(t.id);
      if (!live) return;
      live.chunks.forEach((c, i) => { if (!c.step) c.step = steps[i]; });
      persist();
      render();
    })
    .catch(() => {});
}

function submitDraft(i) {
  const d = ui.drafts[i];
  if (!d.name?.trim()) return toast('Give the task a short name first.');
  if (!d.deadline) return toast('Just need the deadline first.');
  if (!d.minutes) return toast('Just need a rough total time first.');
  const t = createTask(d);
  replan();
  addStepNames(t);
  ui.drafts.splice(i, 1);
  ui.planned = [...(ui.planned || []), t.id];
  if (ui.drafts.length) {
    // more dictated tasks still to confirm; show the results once they're all planned
    toast(`Planned “${t.name}”.`);
  } else {
    ui.results = ui.planned;
    ui.planned = [];
    ui.dictation = '';
  }
  render();
}

let rec = null;
function toggleMic(boxId = 'dictation') {
  if (ui.listening && rec) { rec.stop(); return; }
  try {
    rec = new SR();
    rec.lang = 'en-GB';
    rec.interimResults = true;
    rec.continuous = true;
    const base = ($(`#${boxId}`)?.value || '').trimEnd();
    rec.onresult = (e) => {
      let txt = '';
      for (const r of e.results) txt += r[0].transcript;
      const value = (base ? `${base} ` : '') + txt;
      if (boxId === 'dictation') ui.dictation = value; else if (ui.brief) ui.brief.text = value;
      const ta = $(`#${boxId}`);
      if (ta) ta.value = value;
    };
    rec.onerror = () => toast('The mic isn’t available here. The dictation key on your keyboard works too.');
    rec.onend = () => { ui.listening = false; const b = $('.mic'); if (b) b.setAttribute('aria-pressed', 'false'); };
    rec.start();
    ui.listening = true;
    $('.mic')?.setAttribute('aria-pressed', 'true');
  } catch {
    toast('The mic isn’t available here. The dictation key on your keyboard works too.');
  }
}

// ---------- All tasks ----------

function renderTasks() {
  const open = state.tasks.filter((t) => t.chunks.some((c) => !c.done)).sort((a, b) => a.deadline.localeCompare(b.deadline));
  const finished = state.tasks.filter((t) => t.chunks.length && t.chunks.every((c) => c.done));
  const card = (t) => {
    const left = t.chunks.filter((c) => !c.done);
    const next = left.map((c) => c.date).filter(Boolean).sort()[0];
    return `<button class="card task" data-act="open-task" data-id="${t.id}" style="${tint(t.id)}">
      <div class="task-top">
        <span class="task-name">${esc(t.name)} ${t.priority === 'high' ? '<span class="badge">High</span>' : ''}${t.unplaced ? ' <span class="badge badge-warm">Needs room</span>' : ''}</span>
        <span class="task-due">${left.length ? `Due ${D.fmtDay(t.deadline)}` : 'Finished'}</span>
      </div>
      <div class="bar" aria-hidden="true"><span style="width:${percent(t)}%"></span></div>
      <div class="task-meta"><span>${percent(t)}% done</span><span>${left.length ? `${left.length} ${left.length === 1 ? 'chunk' : 'chunks'} left${next ? ` · next ${/^(Today|Tomorrow)$/.test(D.fmtDay(next, today)) ? D.fmtDay(next, today).toLowerCase() : D.fmtDay(next)}` : ''}` : 'All done'}</span></div>
    </button>`;
  };
  return `
    <div class="section-head"><h1>All tasks</h1></div>
    ${open.length ? open.map(card).join('') : `<div class="card empty"><h2>No tasks waiting</h2><p class="muted">Nice and clear.</p><a class="btn btn-primary" href="#add">Add a task</a></div>`}
    ${open.length ? `<button class="btn btn-block" data-act="export-all">Add all upcoming to calendar</button>` : ''}
    <a class="card task" href="#progress"><div class="task-top"><span class="task-name">Habits and trends</span><span class="task-due">${state.habits.length} habits →</span></div>
      <div class="task-meta"><span>Streaks, boxes and Pip’s mountain live in Progress.</span></div></a>
    ${finished.length ? `<div class="section-head"><h2>Finished</h2></div>${finished.map(card).join('')}` : ''}`;
}

// ---------- Sheets ----------

function openSheet(html) {
  $('#sheet-body').innerHTML = html;
  $('#sheet').hidden = false;
  document.body.style.overflow = 'hidden';
}
function closeSheet() {
  $('#sheet').hidden = true;
  ui.brief = null;
  if (ui.listening && rec) rec.stop();
  $('#sheet').classList.remove('wide');
  ui.dayOpen = null;
  document.body.style.overflow = '';
  ui.editing = null;
  ui.confirmDelete = false;
  render();
}
const sheetHead = (title) => `<div class="sheet-head"><h2 id="sheet-title">${title}</h2><button class="icon-btn" data-close aria-label="Close">${CLOSE}</button></div>`;

function taskSheet() {
  const e = ui.editing;
  const t = taskById(e.id);
  if (!t) return closeSheet();
  const times = {};
  const chunks = t.chunks.map((c) => {
    if (c.date && !times[c.date]) Object.assign(times, slotTimes(state, c.date));
    const when = c.done ? `Done ${D.fmtDay(c.doneOn, today)}` : c.date ? `${D.fmtDay(c.date, today)}${times[c.id] ? `, ${times[c.id]}` : ''}` : 'Waiting for room';
    return `<li>
      <button class="tick" data-act="tick" data-id="${c.id}" aria-pressed="${!!c.done}" aria-label="${c.done ? 'Mark not done' : 'Mark done'}">${CHECK}</button>
      <span>${esc(chunkLabel(t, c))} · ${c.minutes} min</span>
      <span class="chunk-when">${when}</span>
    </li>`;
  }).join('');
  openSheet(`${sheetHead('Edit task')}
    <form id="task-form" class="stack">
      <label class="field">Task<input class="input" id="e-name" name="name" value="${esc(e.name)}"></label>
      <div class="two">
        <label class="field">Deadline<input class="input" id="e-deadline" name="deadline" type="date" value="${e.deadline}"></label>
        <label class="field">Total time<select class="input" id="e-minutes" name="totalMinutes">${minuteOptions(e.totalMinutes)}</select></label>
      </div>
      <div class="row" style="justify-content:space-between">
        <div class="stack" style="gap:6px"><span class="small muted">Chunk size</span>${seg('e-set', e.chunkSize, [[10, '10 min'], [30, '30 min']], 'data-k="chunkSize"')}</div>
        <div class="stack" style="gap:6px"><span class="small muted">Priority</span>${seg('e-set', e.priority, [['normal', 'Normal'], ['high', 'High']], 'data-k="priority"')}</div>
      </div>
      ${fitNote(t)}
      <button class="btn btn-primary btn-block" type="submit">Save and re-plan</button>
    </form>
    <div class="stack" style="margin-top:24px">
      <h3>Chunks</h3>
      <ul class="chunk-list" style="${tint(t.id)}">${chunks}</ul>
    </div>
    <div style="margin-top:20px">
      ${ui.confirmDelete
        ? `<div class="note"><p>Delete “${esc(t.name)}” and its chunks? This can’t be undone.</p><div class="row"><button class="btn btn-sm" data-act="delete-task" data-id="${t.id}">Delete it</button><button class="btn btn-sm btn-quiet" data-act="cancel-delete">Keep it</button></div></div>`
        : `<button class="btn-text" data-act="ask-delete">Delete this task</button>`}
    </div>`);
}

function saveTask() {
  const e = ui.editing;
  const t = taskById(e.id);
  if (!e.name.trim() || !e.deadline || !e.totalMinutes) return toast('A name, a deadline and a total time are all it needs.');
  const resplit = +e.totalMinutes !== t.totalMinutes || +e.chunkSize !== t.chunkSize;
  Object.assign(t, { name: e.name.trim(), deadline: e.deadline, totalMinutes: +e.totalMinutes, chunkSize: +e.chunkSize, priority: e.priority });
  if (resplit) t.chunks = buildChunks(t.totalMinutes, t.chunkSize, t.chunks);
  replan();
  if (resplit) addStepNames(t);
  toast('Saved. The plan has been rebalanced.');
  taskSheet();
}

function habitSheet() {
  const h = ui.editing;
  openSheet(`${sheetHead(h.isNew ? 'New habit' : 'Edit habit')}
    <form id="habit-form" class="stack">
      <label class="field">Habit<input class="input" id="h-name" name="name" value="${esc(h.name)}" placeholder="e.g. Make my bed, 20 minutes of my course"></label>
      <div class="stack" style="gap:6px"><span class="small muted">Area of life</span>
        <div class="days">${AREA_ORDER.map((a) => `<button type="button" class="chip" data-act="h-area" data-v="${a}" aria-pressed="${h.area === a}">${AREAS[a].label}</button>`).join('')}</div></div>
      <label class="field">Who this makes me <span class="small muted" style="font-weight:400">(the identity each tick votes for)</span>
        <input class="input" id="h-identity" name="identity" value="${esc(h.identity || '')}" placeholder="e.g. I keep a calm home"></label>
      <div class="two">
        <label class="field">After I… <span class="small muted" style="font-weight:400">(habit stacking)</span><input class="input" id="h-after" name="after" value="${esc(h.after || '')}" placeholder="e.g. wake up"></label>
        <label class="field">2-minute version<input class="input" id="h-tiny" name="tiny" value="${esc(h.tiny || '')}" placeholder="e.g. Read one page"></label>
      </div>
      <div class="two">
        <label class="field">How long<select class="input" id="h-minutes" name="minutes">${[10, 15, 20, 30, 45, 60, 90].map((m) => `<option value="${m}" ${+h.minutes === m ? 'selected' : ''}>${m} min</option>`).join('')}</select></label>
        ${h.days.length ? `<label class="field">Times a week<select class="input" id="h-times" name="times">${[1, 2, 3, 4, 5, 6, 7].map((n) => `<option value="${n}" ${h.days.length === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>` : '<span></span>'}
      </div>
      <div class="stack" style="gap:6px"><span class="small muted">When</span>
        ${seg('h-when', h.days.length ? 'days' : 'anytime', [['days', 'On set days'], ['anytime', 'Anytime, when I choose']])}
        ${h.days.length ? `<div class="days">${WEEK.map((d) => `<button type="button" class="chip" data-act="h-day" data-v="${d}" aria-pressed="${h.days.includes(d)}">${SHORT_DAY[d]}</button>`).join('')}</div>`
          : '<p class="small muted">It won’t appear by itself. It waits in the tray on Today, so you can add it to any day you like, and it still counts in Progress.</p>'}
      </div>
      <button class="btn btn-primary btn-block" type="submit">${h.isNew ? 'Add habit' : 'Save'}</button>
      ${h.isNew ? '' : `<button class="btn-text" type="button" data-act="delete-habit">Remove this habit</button>`}
    </form>`);
}

function saveHabit() {
  const h = ui.editing;
  if (!h.name.trim()) return toast('Give the habit a name first.');
  const existing = state.habits.find((x) => x.id === h.id);
  const data = {
    id: h.id, name: h.name.trim(), minutes: +h.minutes, days: [...h.days], log: existing?.log || {},
    area: h.area || 'fun', identity: (h.identity || '').trim(), after: (h.after || '').trim().replace(/^after\s+/i, ''), tiny: (h.tiny || '').trim(),
    since: existing?.since || today, tint: AREAS[h.area || 'fun'].tint,
  };
  if (existing) Object.assign(existing, data); else state.habits.push(data);
  persist();
  closeSheet();
  toast(existing ? 'Saved.' : 'Habit added. It’ll show up in Today on its days.');
}

function prefsSheet() {
  const s = state.settings;
  const limits = [30, 45, 60, 75, 90, 105, 120, 150, 180, 240];
  if (!limits.includes(s.dailyLimit)) limits.push(s.dailyLimit);
  const off = [...s.unavailableDates].filter((d) => d >= today).sort();
  openSheet(`${sheetHead('Settings')}
    <div class="stack" style="gap:22px">
      <label class="field">Most task time on any one day
        <select class="input" id="p-limit" data-pref="dailyLimit">${limits.sort((a, b) => a - b).map((m) => `<option value="${m}" ${s.dailyLimit === m ? 'selected' : ''}>${D.fmtMinutes(m)}</option>`).join('')}</select>
      </label>
      <div class="stack" style="gap:8px">
        <span class="field">Best time of day for chunks</span>
        ${seg('pref-time', s.preferredTime, Object.entries(PREF_TIMES))}
        <div class="two">
          ${Object.entries(PREF_TIMES).map(([k, l]) => `<label class="field small">${l} starts at<input class="input" type="time" id="p-slot-${k}" data-slot="${k}" value="${s.slotTimes[k]}"></label>`).join('')}
        </div>
      </div>
      <div class="stack" style="gap:8px">
        <span class="field">Usual days off</span>
        <div class="days">${WEEK.map((d) => `<button type="button" class="chip" data-act="pref-weekday" data-v="${d}" aria-pressed="${s.offWeekdays.includes(d)}">${SHORT_DAY[d]}</button>`).join('')}</div>
        <p class="small muted">No chunks are planned on these days.</p>
      </div>
      <div class="stack" style="gap:8px">
        <span class="field">Unavailable dates (on call, leave)</span>
        <div class="two">
          <label class="field small">From<input class="input" type="date" id="p-off-from" min="${today}"></label>
          <label class="field small">To (optional)<input class="input" type="date" id="p-off-to" min="${today}"></label>
        </div>
        <button class="btn btn-sm" data-act="pref-add-off" style="justify-self:start">Add dates</button>
        ${off.length ? `<div class="days">${off.map((d) => `<button class="chip" data-act="pref-remove-off" data-v="${d}" aria-label="Remove ${D.fmtDay(d)}">${D.fmtDay(d)} ✕</button>`).join('')}</div>` : ''}
      </div>
      <div class="stack" style="gap:8px"><span class="field">Default chunk size</span>${seg('pref-chunk', s.defaultChunk, [[10, '10 min'], [30, '30 min']])}</div>
      <div class="stack" style="gap:8px"><span class="field">Appearance</span>${seg('pref-theme', s.theme, [['auto', 'Automatic'], ['light', 'Light'], ['dark', 'Dark']])}</div>
      <div class="two">
        <label class="field">Calories: stay under<input class="input" type="number" inputmode="numeric" min="800" max="6000" step="50" id="p-cal" data-pref="calMax" value="${s.calMax || 1800}"></label>
        <label class="field">Gym sessions a week<select class="input" id="p-gym" data-pref="gymTarget">${[2, 3, 4, 5].map((n) => `<option value="${n}" ${(s.gymTarget || 3) === n ? 'selected' : ''}>${n} or more</option>`).join('')}</select></label>
      </div>
      <div class="stack" style="gap:8px"><span class="field">Your usual day <span class="small muted" style="font-weight:400">(the starting point for “Plan my day”)</span></span>
        <div class="two">
          <label class="field small">Up at<input class="input" type="time" id="p-wake" data-day-pref="wake" value="${s.wake || '06:30'}"></label>
          <label class="field small">Bed at<input class="input" type="time" id="p-bed" data-day-pref="bed" value="${s.bed || '22:30'}"></label>
          <label class="field small">Bed on Fri and Sat<input class="input" type="time" id="p-bedw" data-day-pref="bedWeekend" value="${s.bedWeekend || s.bed || '22:30'}"></label>
          <label class="field small">Work starts<input class="input" type="time" id="p-ws" data-day-pref="workStart" value="${s.workStart || '08:00'}"></label>
          <label class="field small">Work ends<input class="input" type="time" id="p-we" data-day-pref="workEnd" value="${s.workEnd || '17:00'}"></label>
        </div>
        <div class="days">${WEEK.map((d) => `<button type="button" class="chip" data-act="pref-workday" data-v="${d}" aria-pressed="${(s.workDays || [1, 2, 3, 4, 5]).includes(d)}">${SHORT_DAY[d]}</button>`).join('')}</div>
        <p class="small muted">Work days. On these, work is pencilled in unless you say “day off”.</p>
      </div>
      <div class="stack" style="gap:8px"><span class="field">Plan with Claude</span><button class="btn btn-sm" data-act="claude-setup" style="justify-self:start">Talk to Claude, and it plans your day here</button></div>
      <div class="stack" style="gap:8px"><span class="field">Apple Health</span><button class="btn btn-sm" data-act="health-setup" style="justify-self:start">Weight and body fat from Apple Health</button></div>
      <div class="stack" style="gap:8px"><span class="field">Focus timer</span>${focusPanel()}</div>
      ${syncSection()}
      <label class="field">Anthropic API key (optional)
        <input class="input" type="password" id="p-ai" data-pref="aiKey" value="${esc(s.aiKey)}" placeholder="sk-ant-…" autocomplete="off">
        <span class="small muted" style="font-weight:400">With a key, dictation is read by Claude and chunks get step names like “Collect data”. The key stays on this phone and is only sent to Anthropic.</span>
      </label>
    </div>`);
}

function syncSection() {
  const st = Cloud.getStatus();
  if (!st.available) return '';
  const when = st.lastSync ? new Date(st.lastSync).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
  let body;
  if (st.signedIn) {
    body = `<p>Signed in as <b>${esc(st.email)}</b>.</p>
      <p class="small muted">${st.syncing ? 'Syncing…' : st.error ? esc(st.error) : when ? `Last synced at ${when}.` : 'Getting ready…'}</p>
      <div class="row"><button class="btn btn-sm" data-act="sync-now">Sync now</button><button class="btn-text" data-act="sync-signout">Sign out</button></div>`;
  } else if (st.pendingEmail) {
    body = `<p class="small">We emailed a code to <b>${esc(st.pendingEmail)}</b>. Type it here, or tap the link in the email.</p>
      <form id="code-form" class="row"><input class="input" id="sync-code" name="code" inputmode="numeric" autocomplete="one-time-code" placeholder="Code" style="flex:1;min-width:8rem"><button class="btn btn-primary btn-sm" type="submit">Sign in</button></form>
      <button class="btn-text" data-act="sync-cancel">Use a different email</button>`;
  } else {
    body = `<p class="small muted" style="font-weight:400">Sign in with the same account as Bibliophile and your tasks, ticks and habits follow you between iPhone, iPad and Mac.</p>
      <form id="email-form" class="row"><input class="input" id="sync-email" name="email" type="email" autocomplete="email" placeholder="you@example.com" style="flex:1;min-width:12rem"><button class="btn btn-sm" type="submit">Email me a code</button></form>
      ${st.google ? '<button class="btn btn-block" data-act="sync-google">Continue with Google</button>' : ''}
      ${st.error ? `<p class="small muted">${esc(st.error)}</p>` : ''}`;
  }
  return `<div class="stack" id="sync-box" style="gap:10px"><span class="field">Sync across devices</span>${body}</div>`;
}

// Redraw wherever the focus settings are showing (timer screen or Settings).
function redrawFocus() {
  if (timer) drawTimer();
  if (!$('#sheet').hidden && $('#sheet-title')?.textContent === 'Settings') prefsSheet();
}

function refreshSyncBox() {
  const box = document.getElementById('sync-box');
  if (!box || $('#sheet').hidden) return;
  const tmp = document.createElement('div');
  tmp.innerHTML = syncSection();
  if (tmp.firstElementChild) box.replaceWith(tmp.firstElementChild);
}

function setPref(key, value, replanNeeded = true) {
  state.settings[key] = value;
  if (replanNeeded) replan(); else persist();
}

// ---------- Focus timer ----------
// Counts down a chunk. With Focus blocks on (Pomodoro, as in Bibliophile) you work in blocks: a soft
// "ting ting ting" starts a short break, one "ting" ends it, and every few blocks the break is longer.
// Break time never counts towards the chunk. Everything is based on timestamps and saved, so the timer
// keeps the right time if you lock the phone or close the app.

const FOCUS_PRESETS = { '25/5': { work: 25, brk: 5 }, '50/10': { work: 50, brk: 10 }, '90/15': { work: 90, brk: 15 } };
const focusCfg = () => ({ on: false, work: 25, brk: 5, longBrk: 15, every: 4, auto: true, ...(state.settings.focus || {}) });

let timer = null;
let timerInterval = null;
let wakeLock = null;
let audioCtx = null;

function audio() {
  try {
    audioCtx ||= new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
  } catch { /* sound is optional */ }
  return audioCtx;
}

// A soft bell: "ting ting ting" to start a break, one "ting" to get going again.
function bell(strikes = 3, gap = 0.8) {
  const ctx = audio();
  if (!ctx) return;
  const out = ctx.createGain();
  out.gain.value = 0.22;
  out.connect(ctx.destination);
  const partials = [[1, 1], [2.01, 0.45], [2.76, 0.28], [5.4, 0.12], [8.93, 0.05]]; // bell-like overtones
  for (let i = 0; i < strikes; i++) {
    const t0 = ctx.currentTime + 0.05 + i * gap;
    const f0 = 988 * (i === strikes - 1 && strikes > 1 ? 0.89 : 1); // last strike a touch lower
    for (const [ratio, amp] of partials) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = f0 * ratio;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(amp, t0 + 0.006);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 2.8 / Math.sqrt(ratio));
      o.connect(g).connect(out);
      o.start(t0);
      o.stop(t0 + 3);
    }
  }
}

function notify(title, body) {
  try { navigator.vibrate?.([180, 90, 180]); } catch { /* optional */ }
  if (!document.hidden || !('Notification' in window) || Notification.permission !== 'granted') return;
  const opts = { body, icon: 'icons/icon-192.png', tag: 'chunker-focus', silent: true };
  if (navigator.serviceWorker?.controller) navigator.serviceWorker.ready.then((r) => r.showNotification(title, opts)).catch(() => {});
  else { try { new Notification(title, opts); } catch { /* not supported here */ } }
}

const focusedMs = () => (timer ? timer.elapsed + (timer.startedAt ? Date.now() - timer.startedAt : 0) : 0);
const chunkLeft = () => timer.minutes * 60000 - focusedMs();
function newFocus() {
  const c = focusCfg();
  return { work: c.work, brk: c.brk, longBrk: c.longBrk, every: c.every, auto: c.auto, round: 1, phase: 'work', blockStart: focusedMs() };
}
// Time left in the current focus block, or in the break.
function focusLeft() {
  const f = timer?.focus;
  if (!f) return 0;
  if (f.phase === 'break') return f.breakEndsAt - Date.now();
  if (f.phase === 'breakover') return 0;
  return f.work * 60000 - (focusedMs() - f.blockStart);
}
const isLongNext = (f) => f.round % f.every === 0;

function saveTimer() {
  state.timer = timer;
  persist();
}

function keepAwake() {
  clearInterval(timerInterval);
  timerInterval = setInterval(tickTimer, 500);
  try { if (!wakeLock) navigator.wakeLock?.request('screen').then((l) => (wakeLock = l)).catch(() => {}); } catch { /* optional */ }
}

function startTimer({ id, kind, title, sub, minutes }, carryFocus = null) {
  audio(); // unlock sound while we have your tap
  timer = { id, kind, title, sub, minutes, elapsed: 0, startedAt: Date.now(), focus: null, reached: false, finished: false, min: false };
  if (carryFocus) timer.focus = carryFocus;
  else if (focusCfg().on) timer.focus = newFocus();
  keepAwake();
  saveTimer();
  drawTimer();
  $('#timer').scrollTop = 0;
}

function startNextBlock() {
  const f = timer?.focus;
  if (!f) return;
  if (f.phase === 'break') f.round += 1; // leaving a break (on time or skipped) starts the next block
  f.phase = 'work';
  delete f.breakEndsAt;
  if (!timer.startedAt) timer.startedAt = Date.now();
  f.blockStart = focusedMs();
  saveTimer();
  drawTimer();
}

function tickTimer() {
  if (!timer) return;
  const f = timer.focus;
  if (f && f.phase === 'work' && timer.startedAt && focusLeft() <= 0) {
    // Block finished. If the phone was locked past the bell, only the block itself counts.
    const over = -focusLeft();
    timer.elapsed += Date.now() - timer.startedAt - over;
    timer.startedAt = null;
    f.long = isLongNext(f);
    f.breakLen = f.long ? f.longBrk : f.brk;
    f.phase = 'break';
    f.breakEndsAt = Date.now() - over + f.breakLen * 60000;
    if (!timer.reached && chunkLeft() <= 0) timer.reached = true;
    saveTimer();
    bell(3);
    notify('Time for a break', `${f.breakLen}-minute ${f.long ? 'long ' : ''}break. Stretch, look away, have some water.`);
    drawTimer();
    return;
  }
  if (f && f.phase === 'break' && focusLeft() <= 0) {
    bell(1, 0);
    notify('Break’s over', f.auto ? `Back to ${timer.title}.` : 'Start your next block when you’re ready.');
    if (f.auto) startNextBlock();
    else { f.round += 1; f.phase = 'breakover'; saveTimer(); drawTimer(); }
    return;
  }
  if (f && !timer.reached && chunkLeft() <= 0) {
    timer.reached = true;
    saveTimer();
    bell(1, 0);
    notify(`${timer.minutes} minutes done`, 'That’s this chunk’s time. Mark it done when you’re ready.');
    drawTimer();
    return;
  }
  if (!f && !timer.finished && timer.startedAt && chunkLeft() <= 0) {
    timer.elapsed = timer.minutes * 60000;
    timer.startedAt = null;
    timer.finished = true;
    saveTimer();
    bell(2);
    notify('Time’s up', `${timer.title}: how did it go?`);
    drawTimer();
    return;
  }
  updateTimerFace();
}

const mmss = (ms) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

// What the big clock shows, and how full the ring is.
function face() {
  const f = timer.focus;
  if (f?.phase === 'break') return { ms: focusLeft(), frac: Math.max(0, focusLeft()) / (f.breakLen * 60000) };
  if (f?.phase === 'breakover') return { ms: 0, frac: 0 };
  if (f) return { ms: focusLeft(), frac: Math.max(0, focusLeft()) / (f.work * 60000) };
  return { ms: chunkLeft(), frac: Math.max(0, chunkLeft()) / (timer.minutes * 60000) };
}
const chunkLine = () => `${Math.min(timer.minutes, Math.floor(focusedMs() / 60000))} of ${timer.minutes} min of this ${timer.kind === 'habit' ? 'habit' : 'chunk'}`;

function updateTimerFace() {
  if (!timer) return;
  const { ms, frac } = face();
  const t = $('#timer-time');
  if (t) t.textContent = mmss(ms);
  const fill = $('#timer-fill');
  if (fill) fill.setAttribute('stroke-dashoffset', 2 * Math.PI * 130 * (1 - frac));
  const line = $('#chunk-line');
  if (line) line.textContent = chunkLine();
  const bar = $('#chunk-bar');
  if (bar) bar.style.width = `${Math.min(100, (100 * focusedMs()) / (timer.minutes * 60000))}%`;
  const mini = $('#tb-time');
  if (mini) mini.textContent = mmss(ms);
}

function focusPanel() {
  const c = focusCfg();
  const f = timer?.focus;
  const on = f ? true : c.on;
  const preset = Object.entries(FOCUS_PRESETS).find(([, v]) => v.work === c.work && v.brk === c.brk)?.[0];
  return `<section class="focus-card">
    <label class="switch-row">
      <span><b>Focus blocks</b><small>${on ? `${c.work} min focus · ${c.brk} min breaks · ${c.longBrk} min every ${c.every}` : 'Work in blocks with a bell for short breaks'}</small></span>
      <input type="checkbox" class="switch" id="focus-toggle" data-focus="toggle" ${on ? 'checked' : ''}>
    </label>
    ${on ? `
    <div class="row">${Object.keys(FOCUS_PRESETS).map((k) => `<button type="button" class="chip" data-act="focus-preset" data-v="${k}" aria-pressed="${preset === k && !ui.focusCustom}">${k.replace('/', ' / ')}</button>`).join('')}
      <button type="button" class="chip" data-act="focus-custom" aria-pressed="${!preset || !!ui.focusCustom}">Custom</button></div>
    ${!preset || ui.focusCustom ? `<div class="focus-custom">
      <label>Focus <input class="input" type="number" min="5" max="180" id="focus-work" data-focus="work" value="${c.work}"> min</label>
      <label>Break <input class="input" type="number" min="1" max="60" id="focus-brk" data-focus="brk" value="${c.brk}"> min</label>
      <label>Long break <input class="input" type="number" min="1" max="90" id="focus-long" data-focus="longBrk" value="${c.longBrk}"> min every <input class="input" type="number" min="2" max="10" id="focus-every" data-focus="every" value="${c.every}"> blocks</label>
    </div>` : ''}
    <label class="check-row"><input type="checkbox" id="focus-auto" data-focus="auto" ${c.auto ? 'checked' : ''}> Start the next block by itself after a break</label>` : ''}
  </section>`;
}

// Focus settings are remembered for next time and applied to the timer that's running.
function focusSetting(el) {
  const c = focusCfg();
  const k = el.dataset.focus;
  if (k === 'toggle') {
    c.on = el.checked;
    if (c.on && 'Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
    if (timer && !timer.finished) {
      if (c.on && !timer.focus) {
        timer.focus = newFocus();
        if (!timer.startedAt) { timer.startedAt = Date.now(); timer.focus.blockStart = focusedMs(); }
      }
      if (!c.on && timer.focus) {
        const wasBreak = timer.focus.phase !== 'work';
        timer.focus = null;
        if (wasBreak) timer.startedAt = Date.now();
      }
    }
  } else if (k === 'auto') c.auto = el.checked;
  else {
    const n = Math.round(Number(el.value));
    const lim = { work: [5, 180], brk: [1, 60], longBrk: [1, 90], every: [2, 10] }[k];
    if (!n || !lim) return;
    c[k] = Math.min(lim[1], Math.max(lim[0], n));
  }
  state.settings.focus = c;
  const f = timer?.focus;
  if (f && k !== 'toggle') Object.assign(f, { work: c.work, brk: c.brk, longBrk: c.longBrk, every: c.every, auto: c.auto });
  if (timer) saveTimer(); else persist();
}

function timerButtons() {
  const f = timer.focus;
  if (timer.finished) {
    return `<p class="lede">How did it go?</p>
      <div class="row center"><button class="btn btn-primary" data-act="timer-done">Mark it done</button><button class="btn" data-act="timer-close">Not quite, that’s fine</button></div>`;
  }
  if (f?.phase === 'break') {
    return `<div class="row center"><button class="btn btn-primary" data-act="focus-skip">Skip break, keep going</button><button class="btn" data-act="timer-done">Mark done</button><button class="btn" data-act="timer-close">Stop</button></div>`;
  }
  if (f?.phase === 'breakover') {
    return `<div class="row center"><button class="btn btn-primary" data-act="focus-skip">Start the next block</button><button class="btn" data-act="timer-done">Mark done</button><button class="btn" data-act="timer-close">Stop</button></div>`;
  }
  return `<div class="row center">
      <button class="btn btn-quiet" data-act="timer-pause">${timer.startedAt ? 'Pause' : 'Resume'}</button>
      <button class="btn btn-primary" data-act="timer-done">${timer.reached ? 'Mark done' : 'Finished early'}</button>
      <button class="btn" data-act="timer-close">Stop</button>
    </div>`;
}

function nextChunkToday() {
  return todayChunks().find(({ c }) => !c.done && c.id !== timer?.id) || null;
}

function drawTimer() {
  const el = $('#timer');
  const bar = $('#timer-bar');
  if (!timer) { el.hidden = true; bar.hidden = true; return; }
  const f = timer.focus;
  const style = timer.kind === 'todo' ? '--c:var(--pink)' : tint(timer.kind === 'habit' ? timer.id : findChunk(timer.id).t?.id);
  const { ms, frac } = face();
  const onBreak = f?.phase === 'break';
  const over = f?.phase === 'breakover';

  // the little bar that follows you around the app
  bar.setAttribute('style', style);
  bar.innerHTML = `<button class="tb-main" data-act="timer-open"><span class="tb-dot ${timer.startedAt ? 'live' : ''}"></span>
      <span class="tb-title">${onBreak ? 'Break' : over ? 'Break’s over' : esc(timer.title)}</span><span class="tb-time" id="tb-time">${mmss(ms)}</span></button>
    ${onBreak || over ? '<button class="btn-text" data-act="focus-skip">Keep going</button>' : `<button class="btn-text" data-act="timer-pause">${timer.startedAt ? 'Pause' : 'Resume'}</button>`}`;
  bar.hidden = !timer.min;

  const r = 130;
  const circ = 2 * Math.PI * r;
  const next = timer.kind === 'chunk' ? nextChunkToday() : null;
  const eyebrow = timer.finished ? 'Time’s up'
    : onBreak ? `${f.long ? 'Long break' : 'Break'} · after block ${f.round}`
      : over ? 'Break’s over'
        : f ? `${timer.startedAt ? 'Focus' : 'Paused'} · block ${f.round}` : timer.startedAt ? 'Just this bit' : 'Paused';
  el.setAttribute('style', style);
  el.innerHTML = `<div class="timer-inner">
    <div class="timer-top"><button class="icon-btn" data-act="timer-min" aria-label="Minimise the timer">
      <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button></div>
    <p class="eyebrow">${eyebrow}</p>
    <h2>${onBreak ? 'Rest your eyes' : over ? 'Ready when you are' : esc(timer.title)}</h2>
    <p class="muted">${onBreak ? 'Stand up, stretch, look at something far away, have some water.' : over ? `${esc(timer.title)} is waiting.` : esc(timer.sub)}</p>
    ${over ? '' : `<div class="timer-ring ${onBreak ? 'on-break' : ''}">
      <svg viewBox="0 0 280 280" aria-hidden="true">${GRADIENT('g-timer')}
        <circle class="ticks" cx="140" cy="140" r="${r - 20}" fill="none" stroke-width="10" stroke-dasharray="1.2 5.6"/>
        <circle class="track" cx="140" cy="140" r="${r}" fill="none" stroke-width="10"/>
        <circle class="fill" stroke="${onBreak ? 'var(--green)' : 'url(#g-timer)'}" id="timer-fill" cx="140" cy="140" r="${r}" fill="none" stroke-width="10" stroke-linecap="round" stroke-dasharray="${circ}" stroke-dashoffset="${circ * (1 - frac)}"/>
      </svg>
      <span class="timer-time ${timer.startedAt || onBreak ? '' : 'paused'}" id="timer-time" role="timer">${mmss(ms)}</span>
    </div>`}
    ${f ? `<div class="chunk-progress"><div class="bar"><span id="chunk-bar" style="width:${Math.min(100, (100 * focusedMs()) / (timer.minutes * 60000))}%"></span></div>
      <p class="small muted"><span id="chunk-line">${chunkLine()}</span>${onBreak ? ' · breaks aren’t counted' : ''}</p></div>` : ''}
    ${f && timer.reached && !timer.finished ? `<div class="note"><p>That’s this ${timer.kind === 'habit' ? 'habit’s' : 'chunk’s'} ${timer.minutes} minutes. Nicely done.</p>
      <div class="row"><button class="btn btn-sm btn-primary" data-act="timer-done">Mark done</button>
      ${next ? `<button class="btn btn-sm" data-act="timer-done-next">Mark done, start the next chunk</button>` : ''}</div></div>` : ''}
    ${timerButtons()}
    ${timer.finished ? '' : focusPanel()}
  </div>`;
  el.hidden = !!timer.min;
}

function closeTimer() {
  clearInterval(timerInterval);
  timerInterval = null;
  timer = null;
  state.timer = null;
  persist();
  drawTimer();
  try { wakeLock?.release(); } catch { /* optional */ }
  wakeLock = null;
}

function markTimerDone() {
  if (timer.kind === 'todo') {
    for (const id of String(timer.id).split(',')) {
      const t = (state.days[timer.date || today]?.todos || []).find((x) => x.id === id);
      if (t) t.done = true;
    }
    return;
  }
  if (timer.kind === 'habit') {
    const h = state.habits.find((x) => x.id === timer.id);
    if (h) { h.log = h.log || {}; h.log[today] = true; }
  } else {
    const { c } = findChunk(timer.id);
    if (c) { c.done = true; c.doneOn = today; c.date = today; }
  }
}

// After a restart: pick the timer up where it was, unless its chunk or habit has gone.
function restoreTimer() {
  const t = state.timer;
  if (!t) return;
  const exists = t.kind === 'todo' ? true : t.kind === 'habit' ? state.habits.some((h) => h.id === t.id) : findChunk(t.id).c && !findChunk(t.id).c.done;
  if (!exists) { state.timer = null; persist(); return; }
  timer = t;
  keepAwake();
  tickTimer();
  drawTimer();
}

// ---------- Calendar ----------

function eventsFor(dates) {
  const events = [];
  for (const date of dates) {
    const times = slotTimes(state, date);
    for (const t of state.tasks) {
      for (const c of t.chunks) {
        if (c.date !== date || c.done) continue;
        events.push({
          uid: c.id, date, time: times[c.id], minutes: c.minutes,
          title: `${t.name} · ${chunkLabel(t, c)}`,
          description: `${c.minutes} minutes. Just this bit. Due ${D.fmtDay(t.deadline)}.`,
        });
      }
    }
  }
  return events;
}

async function exportCalendar(scope) {
  const dates = scope === 'today'
    ? [today]
    : [...new Set(state.tasks.flatMap((t) => t.chunks).filter((c) => !c.done && c.date && c.date >= today).map((c) => c.date))].sort();
  const events = eventsFor(dates);
  if (!events.length) return toast('Nothing left to add.');
  const text = buildICS(events);
  const name = scope === 'today' ? `chunks-${today}.ics` : 'daily-chunker-upcoming.ics';
  const how = await deliverICS(text, name);
  if (how === 'downloaded') toast(`Calendar file ready with ${events.length} ${events.length === 1 ? 'event' : 'events'}. Open it to add them.`);
  else if (how === 'failed') toast('Couldn’t make the calendar file in this browser.');
}

// ---------- Planner, check-ins, Progress ----------

const ctx = () => ({ state, today, esc, tint, ui, CHECK });

function gymLine() {
  const target = state.settings.gymTarget || 3;
  const g = gymStreak(state, today, target);
  const left = Math.max(0, target - g.thisWeek);
  return `Gym ${g.thisWeek} of ${target} this week${left ? '' : ' ✓'}${g.weeks ? ` · ${g.weeks}-week streak` : ''}`;
}

function day(d, create = true) {
  if (!state.days[d] && create) state.days[d] = {};
  return state.days[d] || {};
}
function tidyDay(d) {
  const v = state.days[d];
  if (!v) return;
  for (const k of Object.keys(v)) if (v[k] === undefined || v[k] === '' || (Array.isArray(v[k]) && !v[k].length) || v[k] === false) delete v[k];
  if (!Object.keys(v).length) delete state.days[d];
}

// ----- little celebrations -----
function pop(el, emoji = '👍') {
  if (!el?.getBoundingClientRect || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const r = el.getBoundingClientRect();
  const p = document.createElement('span');
  p.className = 'pop';
  p.textContent = emoji;
  p.style.left = `${r.left + r.width / 2}px`;
  p.style.top = `${r.top}px`;
  document.body.appendChild(p);
  setTimeout(() => p.remove(), 1100);
}
function confetti() {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const box = document.createElement('div');
  box.className = 'confetti';
  const colors = ['var(--pink)', 'var(--amber)', 'var(--green)', 'var(--blue)', 'var(--violet)'];
  for (let i = 0; i < 26; i++) {
    const c = document.createElement('i');
    c.style.left = `${10 + Math.random() * 80}%`;
    c.style.background = colors[i % colors.length];
    c.style.animationDelay = `${Math.random() * 0.25}s`;
    c.style.setProperty('--drift', `${(Math.random() - 0.5) * 120}px`);
    box.appendChild(c);
  }
  document.body.appendChild(box);
  setTimeout(() => box.remove(), 1800);
}
function pipHop() {
  document.querySelectorAll('.pip').forEach((p) => { p.classList.remove('yay'); void p.getBoundingClientRect(); p.classList.add('yay'); });
}

// After a habit tick: a whole area done for the day is worth a little "yay".
function areaCheer(h, d) {
  if (d !== today) return;
  const mine = state.habits.filter((x) => x.area === h.area && isScheduled(x, d));
  if (mine.length && mine.every((x) => habitMark(x, d))) {
    setTimeout(() => { toast(`${AREAS[h.area].label} is done for today. Yay!`); pipHop(); }, 350);
  }
}

// ----- writing pages -----
function mountInks(root = document) {
  root.querySelectorAll('canvas[data-ink]').forEach((cv) => {
    const d = cv.dataset.ink;
    mountInk(cv, {
      get: () => state.days[d]?.ink || [],
      set: (strokes) => {
        day(d).ink = strokes;
        tidyDay(d);
        ui.inkDate = d;
        persistSoon();
      },
      tools: () => ui.ink,
    });
  });
}
let saveTimer2 = null;
function persistSoon() {
  clearTimeout(saveTimer2);
  saveTimer2 = setTimeout(persist, 400);
}

function openDay(d) {
  ui.dayOpen = d;
  openSheet(`${sheetHead(D.fmtLong(d))}${daySheet(ctx(), d)}`);
  $('#sheet').classList.add('wide');
  mountInks($('#sheet'));
}
function refreshDayViews(d) {
  if (ui.dayOpen && !$('#sheet').hidden) {
    const sc = $('.sheet-panel').scrollTop;
    openDay(ui.dayOpen);
    $('.sheet-panel').scrollTop = sc;
  }
  // redraw only the parts of a week page that changed, so writing pages aren't re-mounted
  const page = document.querySelector(`.day-page[data-day="${d}"]`);
  if (page) {
    page.querySelector('.checkins').outerHTML = checkins(state, d, state.settings.calMax || 1800);
    const list = page.querySelector('.mini-list');
    const form = page.querySelector('.todo-add');
    const html = dayList(ctx(), d);
    const tmp = document.createElement('div');
    tmp.innerHTML = html;
    list.replaceWith(tmp.querySelector('.mini-list'));
    form.replaceWith(tmp.querySelector('.todo-add'));
    return true;
  }
  return false;
}

// ----- weight and body fat -----
function bodySheet() {
  const v = state.body[today] || {};
  openSheet(`${sheetHead('Add weight')}
    <form id="body-form" class="stack">
      <div class="two">
        <label class="field">Weight (kg)<input class="input" id="b-kg" name="kg" type="number" inputmode="decimal" step="0.1" min="20" max="400" value="${v.kg ?? ''}"></label>
        <label class="field">Body fat (%)<input class="input" id="b-fat" name="fat" type="number" inputmode="decimal" step="0.1" min="2" max="70" value="${v.fat ?? ''}"></label>
      </div>
      <label class="field">Date<input class="input" id="b-date" name="date" type="date" max="${today}" value="${today}"></label>
      <button class="btn btn-primary btn-block" type="submit">Save</button>
      <p class="small muted">The trend uses a 7-day average, so one heavy day after a salty meal barely moves it.</p>
    </form>`);
}
function saveBody(form) {
  const kg = parseFloat(form.kg.value);
  const fat = parseFloat(form.fat.value);
  const d = form.date.value || today;
  if (!kg && !fat) return toast('Add a weight or a body fat number.');
  state.body[d] = { ...(state.body[d] || {}), ...(kg ? { kg: Math.round(kg * 10) / 10 } : {}), ...(fat ? { fat: Math.round(fat * 10) / 10 } : {}) };
  persist();
  closeSheet();
  toast('Saved.');
}

// ----- Apple Health, through an Apple Shortcut -----
function healthSheet(key) {
  const st = Cloud.getStatus();
  const c = Cloud.config();
  if (!st.signedIn) {
    openSheet(`${sheetHead('Apple Health')}
      <p>Apple only lets App Store apps read Health directly, so this works through a small Apple Shortcut on your iPhone. Each morning it reads your latest weight and body fat and sends them to your sync, and they appear on all your devices.</p>
      <div class="note note-warm"><p>Sign in to sync first (Settings → Sync across devices). The Shortcut sends your numbers to your own sync account.</p></div>`);
    return;
  }
  const url = `${c.url}/rest/v1/rpc/chunker_log_body`;
  const copy = (label, value) => `<div class="copy-row"><span class="small muted">${label}</span><code>${esc(value)}</code><button class="btn btn-sm" data-act="copy" data-v="${esc(value)}">Copy</button></div>`;
  openSheet(`${sheetHead('Apple Health')}
    <div class="stack health-steps">
      <p>A small Apple Shortcut reads your latest weight and body fat from Health each morning and sends them here. It takes about 5 minutes to set up once, on your iPhone.</p>
      ${key ? `<div class="note"><p><b>Your Health key</b> is below. It’s shown once, so copy it into the Shortcut now. Making a new key stops the old one working.</p></div>
        ${copy('Health key', key)}` : `<button class="btn btn-primary" data-act="health-key">Make my Health key</button>`}
      <ol class="steps">
        <li>Open <b>Shortcuts</b> → <b>+</b>, and name it <i>Chunker Health</i>.</li>
        <li>Add <b>Find Health Samples</b>: Type <i>Weight</i>, Sort by <i>Start Date</i>, <i>Latest First</i>, Limit <i>1</i>.</li>
        <li>Add <b>Get Details of Health Sample</b> → <i>Value</i>.</li>
        <li>Add another <b>Find Health Samples</b> for <i>Body Fat Percentage</i> (same settings), then <b>Get Details of Health Sample</b> → <i>Value</i>.</li>
        <li>Add <b>Get Contents of URL</b>, set the URL below, Method <i>POST</i>, then:
          <ul><li>Headers: <i>apikey</i> = the key below, and <i>Content-Type</i> = <i>application/json</i>.</li>
          <li>Request Body: <i>JSON</i>, with <i>p_key</i> (Text) = your Health key, <i>p_kg</i> (Text) = the weight Value, <i>p_fat</i> (Text) = the body fat Value.</li></ul></li>
        <li>Run it once and allow Health access. Your weight shows up in Progress within a minute.</li>
        <li>Make it automatic: <b>Automation</b> → <b>+</b> → <i>Time of Day</i>, 8:00, Daily → <i>Run Immediately</i> → choose <i>Chunker Health</i>.</li>
      </ol>
      ${copy('URL', url)}
      ${copy('apikey', c.anonKey)}
      <p class="small muted">The apikey is the app’s public key, the same one built into the app. Your Health key is the private part: it only lets something add weight and body fat to your account, nothing else.</p>
    </div>`);
}
// ----- Claude connector: talk to Claude, and it plans your day here -----
const CONNECTOR_BASE = 'https://tghjhzjelcdtrxckpodl.supabase.co/functions/v1/chunker-mcp/';
function claudeSheet(key) {
  const st = Cloud.getStatus();
  const copy = (label, value) => `<div class="copy-row"><span class="small muted">${label}</span><code>${esc(value)}</code><button class="btn btn-sm" data-act="copy" data-v="${esc(value)}">Copy</button></div>`;
  if (!st.signedIn) {
    openSheet(`${sheetHead('Plan with Claude')}
      <p>Talk to Claude in the Claude app, the way you’d talk to a friend, and it plans your day right here: the timeline, to-dos, tasks, gym, calories and weight.</p>
      <div class="note note-warm"><p>Sign in to sync first (Settings → Sync across devices). Claude reaches your planner through your sync account.</p></div>`);
    return;
  }
  openSheet(`${sheetHead('Plan with Claude')}
    <div class="stack health-steps">
      <p>Talk to Claude in the Claude app (typing, dictation or voice mode). Claude reads your day here, suggests a plan, and saves it once you’re happy. It shows up on all your devices within seconds.</p>
      ${key ? `<div class="note"><p><b>Your connector link</b> is below. It contains a private key and is shown once, so copy it into Claude now. Making a new link stops the old one working.</p></div>
        ${copy('Link', CONNECTOR_BASE + key)}` : `<button class="btn btn-primary" data-act="claude-key">Make my connector link</button>`}
      <ol class="steps">
        <li>Open Claude (easiest on <b>claude.ai</b> in Safari or the Mac app) → <b>Settings → Connectors → Add custom connector</b>.</li>
        <li>Name: <i>Daily Chunker</i>. URL: paste the link. Then <b>Add</b>. It then works in the Claude app on your iPhone and iPad too.</li>
        <li>In a chat, make sure Daily Chunker is switched on (the tools or connectors menu under the message box).</li>
        <li>Try: <i>“Morning! At work 8 till 5. Most important is the audit data, also email the rota coordinator, buy oats, and I want to watch a film tonight.”</i></li>
      </ol>
      <p class="small muted">Claude can read and change only your Daily Chunker planner: your day, tasks, habits, check-ins and weight. It can’t see Bibliophile or change your settings. Claude asks before saving a plan, and you can switch the connector off in Claude at any time.</p>
    </div>`);
}
async function makeClaudeKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const key = 'chk_' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  try {
    await Cloud.rpc('chunker_set_mcp_key', { p_key: key });
    await Cloud.syncNow(); // make sure Claude sees everything that's on this device
    claudeSheet(key);
  } catch (e) {
    toast(/function|not find|PGRST202/i.test(e.message) ? 'The connector isn’t set up in Supabase yet.' : e.message);
  }
}

async function makeHealthKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const key = 'chk_' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  try {
    await Cloud.rpc('chunker_set_health_key', { p_key: key });
    healthSheet(key);
  } catch (e) {
    toast(/function|not find|PGRST202/i.test(e.message) ? 'Run the latest supabase/chunker.sql in Supabase first.' : e.message);
  }
}

// ---------- Morning briefing: say your day, get a plan ----------

const KIND_LABEL = { one: 'The One Thing', important: 'Also important', small: 'Small stuff', fun: 'Fun and chill' };
const KIND_TINT = { one: 'pink', important: 'blue', small: 'amber', fun: 'violet' };
const usualDay = () => ({
  wake: state.settings.wake || '06:30', bed: bedFor(state.settings, today),
  workStart: state.settings.workStart || '08:00', workEnd: state.settings.workEnd || '17:00',
  workDays: state.settings.workDays || [1, 2, 3, 4, 5],
});
const nowMin = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };

// Unfinished important things from the last few days, offered again (never pushed).
function carriedOver() {
  const out = [];
  for (let i = 1; i <= 3; i++) {
    const d = D.addDays(today, -i);
    for (const t of state.days[d]?.todos || []) {
      if (!t.done && (t.kind === 'one' || t.kind === 'important') && !out.some((o) => o.text === t.text)) out.push({ text: t.text, minutes: t.minutes || 45, from: d });
    }
  }
  return out;
}

function startBriefing() {
  ui.brief = { step: 'say', text: '' };
  briefSheet();
}

function briefSheet() {
  const b = ui.brief;
  if (!b) return;
  const hour = new Date().getHours();
  const title = hour < 12 ? 'Good morning' : hour < 17 ? 'Plan the rest of today' : 'Plan this evening';
  if (b.step === 'say') {
    const carry = carriedOver();
    openSheet(`${sheetHead(title)}
      <div class="stack">
        <p class="lede">Tell me about today: your most important task, anything else important, small jobs, and something fun. I’ll suggest a plan, and you can change anything.</p>
        <div class="dictate">
          <textarea id="brief-text" class="input" placeholder="e.g. At work 8 till 5. Most important: finish the audit data. Also important: email the rota coordinator. Small stuff: buy oats, call the bank. For fun: watch a film.">${esc(b.text)}</textarea>
          ${SR ? `<button class="mic" type="button" data-act="brief-mic" aria-pressed="${ui.listening}" aria-label="${ui.listening ? 'Stop listening' : 'Start listening'}">${MIC}</button>` : ''}
        </div>
        <p class="small muted">Handy phrases: <i>“most important…”, “also important…”, “small stuff…”, “for fun…”, “at work 8 till 5”, “day off”, “dentist at 5”</i>.${state.settings.aiKey ? ' With your Claude key, any wording works.' : ''}</p>
        ${carry.length ? `<div class="note"><p>Still waiting from the last few days. Tap to add:</p><div class="row">${carry.map((c, i) => `<button class="chip" data-act="brief-carry" data-i="${i}">${esc(c.text)}</button>`).join('')}</div></div>` : ''}
        <button class="btn btn-primary btn-block" data-act="brief-read" ${ui.busy ? 'disabled' : ''}>${ui.busy ? 'Reading…' : 'Make my plan'}</button>
      </div>`);
    $('#sheet').classList.add('wide');
    return;
  }
  // review: what I heard, and the suggested day
  const row = (it) => `<div class="brief-item" style="--c:var(--${KIND_TINT[it.kind]})">
      <input class="input" data-brief-text="${it.id}" value="${esc(it.text)}" aria-label="Task">
      <select class="input" data-brief-min="${it.id}" aria-label="How long">${[5, 10, 15, 20, 30, 45, 60, 90, 120, 180].map((m) => `<option value="${m}" ${+it.minutes === m ? 'selected' : ''}>${m < 60 ? `${m} min` : D.fmtMinutes(m)}</option>`).join('')}</select>
      <select class="input" data-brief-kind="${it.id}" aria-label="Group">${Object.entries(KIND_LABEL).map(([k, l]) => `<option value="${k}" ${it.kind === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <button class="x" data-act="brief-del" data-id="${it.id}" aria-label="Remove">×</button>
    </div>`;
  const groups = Object.keys(KIND_LABEL).map((k) => {
    const list = b.items.filter((i) => i.kind === k);
    return `<section class="brief-group" style="--c:var(--${KIND_TINT[k]})">
      <div class="section-head"><h3><span class="area-dot"></span>${KIND_LABEL[k]}</h3><button class="btn-text" data-act="brief-add" data-v="${k}">+ Add</button></div>
      ${list.map(row).join('') || `<p class="small muted">${k === 'one' ? 'Nothing yet. What would make today a good day if it were the only thing you did?' : 'Nothing here.'}</p>`}
    </section>`;
  }).join('');
  const busyRows = b.busy.map((x, i) => `<div class="brief-item busy">
      <input class="input" data-busy-label="${i}" value="${esc(x.label)}" aria-label="What">
      <input class="input" type="time" data-busy-from="${i}" value="${toHHMM(x.from)}" aria-label="From">
      <input class="input" type="time" data-busy-to="${i}" value="${toHHMM(x.to)}" aria-label="To">
      <button class="x" data-act="busy-del" data-i="${i}" aria-label="Remove">×</button>
    </div>`).join('');
  const plan = suggestPlan();
  openSheet(`${sheetHead('Your day')}
    <div class="brief-cols">
      <div class="stack">
        <section class="brief-group">
          <div class="section-head"><h3>Fixed times</h3><button class="btn-text" data-act="busy-add">+ Add</button></div>
          <div class="two">
            <label class="field small">Up at<input class="input" type="time" id="brief-wake" data-brief-wake value="${b.wake}"></label>
            <label class="field small">Bed at<input class="input" type="time" id="brief-bed" data-brief-bed value="${b.bed}"></label>
          </div>
          ${busyRows || '<p class="small muted">Nothing fixed today.</p>'}
        </section>
        ${groups}
      </div>
      <div class="stack">
        <div class="section-head"><h3>Suggested plan</h3>
          <button class="chip" data-act="brief-lighter" aria-pressed="${!!b.lighter}">Lighter day</button></div>
        <div id="brief-preview">${timelineHtml(plan.blocks, { preview: true })}
          ${plan.later.length ? `<div class="note note-warm"><p>No room today, and that’s fine: ${esc(plan.later.map((x) => x.text || x.label).join(', '))}. ${b.lighter ? '' : 'Try “Lighter day” or move something.'}</p></div>` : ''}</div>
        <button class="btn btn-primary btn-block" data-act="brief-go">Let’s go</button>
        <button class="btn-text" data-act="brief-again">Say it again</button>
      </div>
    </div>`);
  $('#sheet').classList.add('wide');
}

// what the planner needs for today: your briefing, plus today's chunks and habits
function suggestPlan(b = ui.brief) {
  const chunks = todayChunks().filter(({ c }) => !c.done).map(({ t, c }) => ({ id: c.id, text: `${t.name} · ${chunkLabel(t, c).split(':')[0]}`, minutes: c.minutes }));
  const funText = b.items.filter((i) => i.kind === 'fun').length;
  const habits = habitsForDay(state, today).filter((h) => !habitMark(h, today))
    .filter((h) => !(funText && h.area === 'fun')) // your fun plan already is your "something just for me"
    .map((h) => ({ id: h.id, text: h.name, minutes: h.minutes, wake: /wake/i.test(h.after || '') }));
  const now = nowMin();
  return planDay({ wake: b.wake, bed: b.bed, now: now > toMin(b.wake) ? now : null, busy: b.busy, items: b.items, chunks, habits, lighter: b.lighter });
}

function blockDone(bl, d = today) {
  if (bl.type === 'item') return !!(state.days[d]?.todos || []).find((t) => t.id === bl.ref)?.done;
  if (bl.type === 'sweep') { const ids = bl.ref.split(','); const ts = (state.days[d]?.todos || []).filter((t) => ids.includes(t.id)); return ts.length > 0 && ts.every((t) => t.done); }
  if (bl.type === 'chunk') return !!findChunk(bl.ref).c?.done;
  if (bl.type === 'habit') { const h = state.habits.find((x) => x.id === bl.ref); return !!(h && habitMark(h, d)); }
  return false;
}

function timelineHtml(blocks, { preview = false } = {}) {
  const now = nowMin();
  const nowIdx = preview ? -1 : blocks.findIndex((b) => b.start <= now && now < b.end && b.type !== 'wind');
  const nextIdx = preview ? -1 : blocks.findIndex((b) => b.start > now);
  const todos = state.days[today]?.todos || [];
  return `<ol class="timeline">${blocks.map((bl, i) => {
    const done = !preview && blockDone(bl);
    const tintVar = bl.kind === 'one' ? 'pink' : bl.kind === 'important' ? 'blue' : bl.kind === 'small' ? 'amber' : bl.kind === 'fun' ? 'violet' : bl.kind === 'habit' ? 'green' : bl.kind === 'chunk' ? 'pink' : 'muted';
    let tick = '';
    if (!preview) {
      if (bl.type === 'item') tick = `<button class="tick sm" data-act="todo-toggle" data-date="${today}" data-id="${bl.ref}" aria-pressed="${done}" aria-label="Done: ${esc(bl.label)}">${CHECK}</button>`;
      if (bl.type === 'chunk') tick = `<button class="tick sm" data-act="tick" data-id="${bl.ref}" aria-pressed="${done}" aria-label="Done: ${esc(bl.label)}">${CHECK}</button>`;
      if (bl.type === 'habit') tick = `<button class="tick sm" data-act="habit-tick" data-id="${bl.ref}" aria-pressed="${done}" aria-label="Done: ${esc(bl.label)}">${CHECK}</button>`;
    }
    const sweep = bl.type === 'sweep' && !preview
      ? `<ul class="sweep">${bl.ref.split(',').map((id) => todos.find((t) => t.id === id)).filter(Boolean).map((t) => `<li><button class="tick sm" data-act="todo-toggle" data-date="${today}" data-id="${t.id}" aria-pressed="${!!t.done}" aria-label="${esc(t.text)}">${CHECK}</button><span class="${t.done ? 'struck' : ''}">${esc(t.text)}</span></li>`).join('')}</ul>` : '';
    const label = bl.type === 'sweep' && !preview ? 'Quick sweep' : bl.label;
    const canTime = !preview && !done && ['item', 'chunk', 'habit', 'sweep'].includes(bl.type);
    return `<li class="tl ${bl.type} ${done ? 'is-done' : ''} ${i === nowIdx ? 'is-now' : ''}" style="--c:var(--${tintVar})">
      <span class="tl-time">${toHHMM(bl.start)}<small>${toHHMM(bl.end)}</small></span>
      <div class="tl-body">
        <p class="tl-title ${tick ? 'has-tick' : ''}">${tick}<span class="tl-text"><span class="${done ? 'struck' : ''}">${esc(label)}</span>
          ${i === nowIdx ? '<span class="now-pill">Now</span>' : i === nextIdx && nowIdx < 0 ? '<span class="now-pill next">Next</span>' : ''}
          ${bl.kind === 'one' ? '<span class="badge">One Thing</span>' : ''}</span></p>
        ${bl.kind === 'fun' ? '<p class="small muted">Guilt-free. You earned it.</p>' : ''}
        ${bl.type === 'wind' ? '<p class="small muted">Screens down, lights low, tomorrow can wait.</p>' : ''}
        ${sweep}
        ${canTime ? `<button class="btn-text" data-act="block-timer" data-i="${i}">Start ${bl.end - bl.start}-minute timer</button>` : ''}
      </div>
    </li>`;
  }).join('')}</ol>`;
}

// ----- The day board: suggested times you can move around -----
// From now until bedtime, on a time scale. Drag a block by its handle to move it, or its bottom edge
// to change how long it takes; blocks after it slide along. Any block can be started at any time.

const MOVABLE = ['item', 'chunk', 'habit', 'sweep'];
const ppm = () => (window.matchMedia('(min-width: 900px)').matches ? 1.8 : 1.4); // pixels per minute
const floor30 = (m) => Math.floor(m / 30) * 30;

function boardWindow(plan) {
  // always from now (to the half hour), so anything can move earlier, up to the present
  const start = floor30(nowMin());
  const end = Math.max(bedMin(plan.bed || '22:30'), start + 60);
  return { start, end };
}

// things for today that aren't on the board: offered in a tray, one tap to add
function boardTray(plan) {
  const onBoard = new Set(plan.blocks.flatMap((b) => String(b.ref || '').split(',')));
  const out = [];
  for (const t of state.days[today]?.todos || []) if (!t.done && !onBoard.has(t.id)) out.push({ type: 'item', ref: t.id, label: t.text, kind: t.kind || 'important', minutes: t.minutes || 30 });
  for (const { t, c } of todayChunks()) if (!c.done && !onBoard.has(c.id)) out.push({ type: 'chunk', ref: c.id, label: `${t.name} · ${chunkLabel(t, c).split(':')[0]}`, kind: 'chunk', minutes: c.minutes });
  for (const h of habitsForDay(state, today)) if (!habitMark(h, today) && !onBoard.has(h.id)) out.push({ type: 'habit', ref: h.id, label: h.name, kind: 'habit', minutes: h.minutes });
  for (const h of state.habits.filter(isAnytime)) if (!habitMark(h, today) && !onBoard.has(h.id)) out.push({ type: 'habit', ref: h.id, label: h.name, kind: 'habit', minutes: h.minutes, anytime: true });
  // planned earlier today but not done yet
  const { start } = boardWindow(plan);
  plan.blocks.forEach((b, i) => { if (MOVABLE.includes(b.type) && b.end <= start && !blockDone(b)) out.push({ ...b, minutes: b.end - b.start, earlier: i }); });
  return out;
}

const KIND_TINT_ALL = { one: 'pink', important: 'blue', small: 'amber', fun: 'violet', habit: 'green', chunk: 'pink', busy: 'muted', wind: 'muted' };

function boardHtml(plan) {
  const { start, end } = boardWindow(plan);
  const k = ppm();
  const y = (m) => Math.round((m - start) * k);
  const now = nowMin();
  const hours = [];
  for (let h = Math.ceil(start / 60) * 60; h <= end; h += 60) hours.push(`<div class="b-hour" style="top:${y(h)}px"><span>${toHHMM(h)}</span></div>`);
  const todos = state.days[today]?.todos || [];
  const blocks = plan.blocks.map((b, i) => {
    if (b.end <= start) return '';
    const top = Math.max(0, y(b.start));
    const h = Math.max(30, y(b.end) - top);
    const done = blockDone(b);
    const movable = MOVABLE.includes(b.type);
    let tick = '';
    if (b.type === 'item') tick = `<button class="tick sm" data-act="todo-toggle" data-date="${today}" data-id="${b.ref}" aria-pressed="${done}" aria-label="Done: ${esc(b.label)}">${CHECK}</button>`;
    if (b.type === 'chunk') tick = `<button class="tick sm" data-act="tick" data-id="${b.ref}" aria-pressed="${done}" aria-label="Done: ${esc(b.label)}">${CHECK}</button>`;
    if (b.type === 'habit') tick = `<button class="tick sm" data-act="habit-tick" data-id="${b.ref}" aria-pressed="${done}" aria-label="Done: ${esc(b.label)}">${CHECK}</button>`;
    const sweep = b.type === 'sweep'
      ? `<span class="b-sweep">${b.ref.split(',').map((id) => todos.find((t) => t.id === id)).filter(Boolean).map((t) => `<button class="mini-tick ${t.done ? 'on' : ''}" data-act="todo-toggle" data-date="${today}" data-id="${t.id}" aria-pressed="${!!t.done}">${t.done ? '✓ ' : ''}${esc(t.text)}</button>`).join('')}</span>` : '';
    return `<div class="bk ${b.type} ${done ? 'is-done' : ''} ${b.start <= now && now < b.end ? 'is-now' : ''}" data-i="${i}" style="top:${top}px;height:${h}px;--c:var(--${KIND_TINT_ALL[b.kind] || 'blue'})">
      ${movable ? `<span class="b-grip" data-grip="${i}" role="button" tabindex="0" aria-label="Move ${esc(b.label)}. Use the up and down arrow keys to move by 15 minutes."><svg viewBox="0 0 12 20" width="12" height="20" aria-hidden="true"><g fill="currentColor"><circle cx="3" cy="4" r="1.6"/><circle cx="9" cy="4" r="1.6"/><circle cx="3" cy="10" r="1.6"/><circle cx="9" cy="10" r="1.6"/><circle cx="3" cy="16" r="1.6"/><circle cx="9" cy="16" r="1.6"/></g></svg></span>` : ''}
      <div class="b-main">
        ${tick}
        <div class="b-text"><span class="b-label ${done ? 'struck' : ''}">${b.type === 'sweep' ? 'Quick sweep' : esc(b.label)}</span>${b.kind === 'one' ? ' <span class="badge">One Thing</span>' : ''}
          <span class="b-time">${toHHMM(b.start)}–${toHHMM(b.end)}</span>${sweep}</div>
        ${movable && !done ? `<span class="b-actions"><button class="b-btn" data-act="block-timer" data-i="${i}" aria-label="Start a timer for ${esc(b.label)}">▶</button><button class="b-btn" data-act="block-remove" data-i="${i}" aria-label="Take ${esc(b.label)} off the board">×</button></span>` : ''}
      </div>
      ${movable ? `<span class="b-resize" data-resize="${i}" aria-hidden="true"></span>` : ''}
    </div>`;
  }).join('');
  const nowLine = now >= start && now <= end ? `<div class="b-now" style="top:${y(now)}px"><span>now</span></div>` : '';
  return `<div class="board" id="board" style="height:${y(end) + 8}px" data-start="${start}" data-end="${end}">${hours.join('')}${nowLine}${blocks}</div>`;
}

function trayHtml(plan) {
  const tray = boardTray(plan);
  if (!tray.length) return '';
  return `<div class="tray"><p class="small muted">Not on the board${tray.some((x) => x.earlier != null) ? ' (including things from earlier today)' : ''}. Tap to add:</p>
    <div class="row">${tray.map((x, i) => `<button class="chip" data-act="board-add" data-i="${i}" style="--c:var(--${KIND_TINT_ALL[x.kind] || 'blue'})">+ ${esc(x.label)}${x.anytime ? ' <small class="muted">anytime</small>' : ''}</button>`).join('')}</div></div>`;
}

// somewhere to put a block of `len` minutes, from now: the first gap that fits, otherwise the
// biggest gap (shortened to fit), otherwise now. Returns { start, len, fit: 'full' | 'short' | 'none' }.
function freeAt(plan, len) {
  const { end } = boardWindow(plan);
  const from = Math.ceil(nowMin() / 5) * 5;
  const taken = plan.blocks.filter((b) => b.type !== 'wind' && b.end > from).map((b) => [b.start, b.end]).sort((x, y) => x[0] - y[0]);
  const gaps = [];
  let t = from;
  for (const [a, b] of taken) { if (a - 5 > t) gaps.push([t, a - 5]); t = Math.max(t, b + 5); }
  if (end - 30 > t) gaps.push([t, end - 30]); // keep the wind-down clear when we can
  const fits = gaps.find(([a, b]) => b - a >= len);
  if (fits) return { start: fits[0], len, fit: 'full' };
  const big = gaps.sort((x, y) => (y[1] - y[0]) - (x[1] - x[0]))[0];
  if (big && big[1] - big[0] >= 15) return { start: big[0], len: big[1] - big[0], fit: 'short' };
  return { start: from, len, fit: 'none' };
}

// after a block moves or grows, later blocks that now overlap slide down after it
function settle(plan, moved) {
  const m = plan.blocks[moved];
  const end = bedMin(plan.bed || '22:30');
  const later = plan.blocks.map((b, i) => [b, i]).filter(([b, i]) => i !== moved && MOVABLE.includes(b.type) && !blockDone(b) && b.start >= m.start).sort((x, y) => x[0].start - y[0].start);
  let cur = m.end;
  const offBoard = [];
  for (const [b] of later) {
    if (b.start < cur + 5 && b.end > m.start) {
      const len = b.end - b.start;
      b.start = cur + 5;
      b.end = Math.min(b.start + len, end);
      // no room left before bed: it goes back to the tray rather than piling on top
      if (b.end - b.start < 15) { offBoard.push(b); continue; }
    }
    cur = Math.max(cur, b.end);
  }
  plan.blocks = plan.blocks.filter((b) => !offBoard.includes(b));
  if (offBoard.length) setTimeout(() => toast(`No room before bed for ${offBoard.map((b) => (b.type === 'sweep' ? 'the quick sweep' : b.label)).join(', ')}. It’s in the tray.`), 1600);
  plan.blocks.sort((a, b) => a.start - b.start || (a.type === 'busy' ? -1 : 1));
}

function saveBoard() {
  const plan = state.days[today].plan;
  plan.edited = new Date().toISOString();
  persist();
  render();
}

let drag = null;
function startDrag(e, mode, i) {
  const plan = state.days[today]?.plan;
  const el = e.target.closest('.bk');
  if (!plan || !el) return;
  e.preventDefault();
  const { start, end } = boardWindow(plan);
  const b = plan.blocks[i];
  drag = { mode, i, el, y0: e.clientY, s0: b.start, e0: b.end, start, end, k: ppm(), pointerId: e.pointerId };
  el.classList.add('dragging');
  document.body.classList.add('board-dragging');
  window.getSelection?.()?.removeAllRanges();
  document.body.dataset.inking = '1'; // don't redraw mid-drag if something syncs in
  e.target.setPointerCapture?.(e.pointerId);
}
function moveDrag(e) {
  if (!drag) return;
  e.preventDefault();
  const plan = state.days[today].plan;
  const b = plan.blocks[drag.i];
  const dm = Math.round((e.clientY - drag.y0) / drag.k / 5) * 5;
  const len = drag.e0 - drag.s0;
  if (drag.mode === 'move') {
    b.start = Math.min(Math.max(drag.s0 + dm, drag.start), drag.end - len);
    b.end = b.start + len;
  } else {
    b.end = Math.min(Math.max(drag.e0 + dm, b.start + 5), drag.end);
  }
  const y = (m) => Math.round((m - drag.start) * drag.k);
  drag.el.style.top = `${Math.max(0, y(b.start))}px`;
  drag.el.style.height = `${Math.max(30, y(b.end) - y(b.start))}px`;
  const tl = drag.el.querySelector('.b-time');
  if (tl) tl.textContent = `${toHHMM(b.start)}–${toHHMM(b.end)}`;
  // keep the dragged block in view
  if (e.clientY < 90) window.scrollBy(0, -12);
  else if (e.clientY > window.innerHeight - 120) window.scrollBy(0, 12);
}
function endDrag() {
  if (!drag) return;
  const plan = state.days[today].plan;
  const { i } = drag;
  const b = plan.blocks[i];
  const changed = b.start !== drag.s0 || b.end !== drag.e0;
  drag.el.classList.remove('dragging');
  document.body.classList.remove('board-dragging');
  delete document.body.dataset.inking;
  drag = null;
  if (!changed) return;
  settle(plan, i);
  saveBoard();
  toast(`${b.type === 'sweep' ? 'Quick sweep' : b.label}: ${toHHMM(b.start)}–${toHHMM(b.end)}.`);
}
document.addEventListener('pointerdown', (e) => {
  const g = e.target.closest('[data-grip]');
  const r = e.target.closest('[data-resize]');
  if (g) startDrag(e, 'move', +g.dataset.grip);
  else if (r) startDrag(e, 'resize', +r.dataset.resize);
});
document.addEventListener('pointermove', moveDrag, { passive: false });
document.addEventListener('pointerup', endDrag);
document.addEventListener('pointercancel', endDrag);
// keyboard: arrow keys move a block by 15 minutes
document.addEventListener('keydown', (e) => {
  const g = e.target.closest?.('[data-grip]');
  if (!g || !['ArrowUp', 'ArrowDown'].includes(e.key)) return;
  e.preventDefault();
  const plan = state.days[today].plan;
  const i = +g.dataset.grip;
  const b = plan.blocks[i];
  const { start, end } = boardWindow(plan);
  const len = b.end - b.start;
  b.start = Math.min(Math.max(b.start + (e.key === 'ArrowUp' ? -15 : 15), start), end - len);
  b.end = b.start + len;
  settle(plan, i);
  saveBoard();
  document.querySelector(`[data-grip="${plan.blocks.indexOf(b)}"]`)?.focus();
});

/** Today's plan card, or the invitation to make one. */
function planCard() {
  const plan = state.days[today]?.plan;
  if (!plan) {
    const hour = new Date().getHours();
    return `<section class="card brief-card">
      <div><p class="eyebrow">${hour < 12 ? 'Good morning' : 'Your day'}</p>
        <h2>${hour < 12 ? 'What does today hold?' : 'Want a plan for the rest of today?'}</h2>
        <p class="muted small">Say it in 30 seconds. I’ll suggest a calm plan around it.${Cloud.getStatus().signedIn ? ' Or just tell Claude, and it appears here.' : ''}</p></div>
      <button class="btn btn-primary" data-act="brief-start">${MIC}<span>Plan my day</span></button>
    </section>`;
  }
  const left = plan.blocks.filter((b) => ['item', 'chunk', 'habit', 'sweep'].includes(b.type));
  const done = left.filter((b) => blockDone(b)).length;
  return `<section class="card plan-card">
    <div class="section-head"><div><p class="eyebrow">Your plan${plan.via === 'claude' ? ' from Claude' : ''} · ${done} of ${left.length} done</p>
      <p class="small muted">Suggested times only. Start anything whenever you like, and drag ⠿ to move things around.</p></div>
      <button class="btn-text" data-act="brief-replan">Re-plan</button></div>
    ${boardHtml(plan)}
    ${trayHtml(plan)}
  </section>`;
}

async function readBriefing() {
  const b = ui.brief;
  const text = ($('#brief-text')?.value || b.text || '').trim();
  b.text = text;
  if (!text) return toast('Say or type a little about your day first.');
  const u = usualDay();
  let parsed = null;
  if (state.settings.aiKey) {
    ui.busy = true; briefSheet();
    try {
      const r = await aiBriefing(state.settings.aiKey, text, u);
      parsed = { ...r, busy: r.busy.map((x) => ({ label: x.label, from: toMin(x.from), to: toMin(x.to) })).filter((x) => x.to > x.from) };
      for (const k of ['one', 'important', 'small', 'fun']) parsed[k] = parsed[k].map((x) => ({ text: x.text, minutes: x.minutes || { one: 90, important: 45, small: 5, fun: 90 }[k] }));
    } catch { toast('Couldn’t reach Claude, so the built-in reader was used.'); }
    ui.busy = false;
  }
  parsed ||= parseBriefing(text, u);
  // on a usual work day, work is assumed unless you said otherwise
  if (!parsed.dayOff && !parsed.busy.some((x) => /work|theatre|clinic|shift/i.test(x.label)) && u.workDays.includes(D.weekday(today))) {
    parsed.busy.unshift({ label: 'Work', from: toMin(u.workStart), to: toMin(u.workEnd), assumed: true });
  }
  b.busy = parsed.busy;
  b.items = [];
  for (const k of ['one', 'important', 'small', 'fun']) for (const it of parsed[k]) b.items.push({ id: uid(), kind: k, text: it.text, minutes: it.minutes });
  for (const c of b.carry || []) if (!b.items.some((i) => i.text === c.text)) b.items.push({ id: uid(), kind: b.items.some((i) => i.kind === 'one') ? 'important' : 'one', text: c.text, minutes: c.minutes });
  b.wake = u.wake;
  b.bed = u.bed;
  b.step = 'review';
  briefSheet();
}

function refreshPreview() {
  const box = $('#brief-preview');
  if (!box) return;
  const plan = suggestPlan();
  box.innerHTML = `${timelineHtml(plan.blocks, { preview: true })}${plan.later.length ? `<div class="note note-warm"><p>No room today, and that’s fine: ${esc(plan.later.map((x) => x.text || x.label).join(', '))}.</p></div>` : ''}`;
}

function commitBriefing() {
  const b = ui.brief;
  const plan = suggestPlan();
  const dd = day(today);
  // the briefing's tasks become today's to-dos (so they show in the Planner too); earlier ones stay
  const planned = new Set((dd.plan?.items || []));
  const keep = (dd.todos || []).filter((t) => !planned.has(t.id) || t.done);
  const fresh = b.items.filter((i) => i.text.trim()).map((i) => ({ id: i.id, text: i.text.trim(), done: !!keep.find((t) => t.id === i.id)?.done, kind: i.kind, minutes: +i.minutes }));
  dd.todos = [...keep.filter((t) => !fresh.some((f) => f.id === t.id)), ...fresh];
  dd.plan = {
    at: new Date().toISOString(), wake: b.wake, bed: b.bed, busy: b.busy, lighter: !!b.lighter,
    items: fresh.map((f) => f.id), text: b.text,
    blocks: plan.blocks.map(({ start, end, type, ref, label, kind }) => ({ start, end, type, ref, label, kind })),
    later: plan.later.map((x) => x.text || x.label).filter(Boolean),
  };
  persist();
  ui.brief = null;
  closeSheet();
  pipHop();
  toast(fresh.some((f) => f.kind === 'one') ? 'Planned. Start with your One Thing. Everything else is handled.' : 'Planned. Everything else is handled.');
}

function afterDayChange(d) {
  if (!refreshDayViews(d) || ui.dayOpen) render();
}
function redrawInkTools() {
  document.querySelectorAll('.ink-tools').forEach((t) => { t.outerHTML = inkTools(ui); });
}

// ---------- render & events ----------

const VIEWS = {
  today: renderToday, planner: () => renderPlanner(ctx()), add: renderAdd, tasks: renderTasks, progress: () => renderProgress(ctx()),
};
const WIDE = ['planner', 'progress'];
function currentView() {
  const h = location.hash.slice(1);
  return VIEWS[h] ? h : 'today';
}
function render() {
  const name = currentView();
  document.querySelectorAll('[data-tab]').forEach((a) => {
    if (a.dataset.tab === name) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  const view = $('#view');
  view.classList.toggle('wide', WIDE.includes(name));
  const scroller = $('#week-scroll');
  const keepX = scroller ? scroller.scrollLeft : null;
  view.innerHTML = VIEWS[name]();
  mountInks(view);
  const ws = $('#week-scroll');
  if (ws) {
    if (keepX != null && !ui.scrollToDay) ws.scrollLeft = keepX;
    else {
      const target = ws.querySelector(`[data-day="${ui.scrollToDay || today}"]`);
      if (target) ws.scrollLeft = target.offsetLeft - ws.offsetLeft - 8;
    }
    ui.scrollToDay = null;
  }
}

const actions = {
  tick(el) {
    const { c } = findChunk(el.dataset.id);
    if (!c) return;
    c.done = !c.done;
    if (c.done) {
      c.doneOn = today;
      c.date = today;
      toast(WARM[Math.floor(Math.random() * WARM.length)]);
    } else {
      delete c.doneOn;
    }
    persist();
    if (c.done) pop(el);
    if (ui.editing && !$('#sheet').hidden) taskSheet();
    if (ui.dayOpen && !$('#sheet').hidden) refreshDayViews(ui.dayOpen);
    render();
  },
  'habit-tick'(el) {
    const h = state.habits.find((x) => x.id === el.dataset.id);
    const d = el.dataset.date || today;
    const tiny = el.dataset.mode === 'tiny';
    h.log = h.log || {};
    if (h.log[d] && (!tiny || h.log[d] === 'tiny')) delete h.log[d];
    else {
      h.log[d] = tiny ? 'tiny' : true;
      pop(el, tiny ? '✌️' : '👍');
      toast(tiny ? 'The 2-minute version counts. The system holds.' : WARM[Math.floor(Math.random() * WARM.length)]);
      areaCheer(h, d);
    }
    persist();
    afterDayChange(d);
  },
  'gym-toggle'(el) {
    const d = el.dataset.date || today;
    const v = day(d);
    v.gym = !v.gym;
    tidyDay(d);
    persist();
    if (v.gym) {
      pop(el, '💪');
      const target = state.settings.gymTarget || 3;
      const g = gymStreak(state, today, target);
      if (d >= D.weekStart(today) && d <= today && g.thisWeek === target) {
        confetti();
        pipHop();
        toast(`${target} sessions this week. That’s the system working.`);
      } else toast('Gym logged. Nice work.');
    }
    afterDayChange(d);
  },
  'cal-cycle'(el) {
    const d = el.dataset.date || today;
    const v = day(d);
    v.cal = !v.cal ? 'in' : v.cal === 'in' ? 'over' : undefined;
    tidyDay(d);
    persist();
    if (v.cal === 'in') { pop(el, '🥗'); toast(`Under ${state.settings.calMax || 1800}. Nicely done.`); }
    else if (v.cal === 'over') toast('Logged. One day over never breaks the run.');
    afterDayChange(d);
  },
  'cal-set'(el) {
    const d = el.dataset.date || today;
    const v = day(d);
    v.cal = v.cal === el.dataset.v ? undefined : el.dataset.v;
    tidyDay(d);
    persist();
    if (v.cal === 'in') pop(el, '🥗');
    afterDayChange(d);
  },
  'todo-toggle'(el) {
    const d = el.dataset.date;
    const t = (day(d).todos || []).find((x) => x.id === el.dataset.id);
    if (!t) return;
    t.done = !t.done;
    if (t.done) pop(el);
    persist();
    afterDayChange(d);
  },
  'todo-del'(el) {
    const d = el.dataset.date;
    day(d).todos = (day(d).todos || []).filter((x) => x.id !== el.dataset.id);
    tidyDay(d);
    persist();
    afterDayChange(d);
  },
  'open-day'(el) { openDay(el.dataset.date); },
  'brief-start'() { startBriefing(); },
  'brief-mic'() { toggleMic('brief-text'); },
  'brief-carry'(el) {
    const c = carriedOver()[+el.dataset.i];
    ui.brief.text = $('#brief-text')?.value || ui.brief.text;
    ui.brief.carry = [...(ui.brief.carry || []), c];
    el.setAttribute('aria-pressed', 'true');
    toast(`Added “${c.text}”.`);
  },
  'brief-read'() { readBriefing(); },
  'brief-again'() { ui.brief.step = 'say'; briefSheet(); },
  'brief-add'(el) { ui.brief.items.push({ id: uid(), kind: el.dataset.v, text: '', minutes: { one: 90, important: 45, small: 5, fun: 90 }[el.dataset.v] }); briefSheet(); setTimeout(() => $(`[data-brief-text="${ui.brief.items[ui.brief.items.length - 1].id}"]`)?.focus(), 0); },
  'brief-del'(el) { ui.brief.items = ui.brief.items.filter((i) => i.id !== el.dataset.id); briefSheet(); },
  'busy-add'() { ui.brief.busy.push({ label: 'Busy', from: 12 * 60, to: 13 * 60 }); briefSheet(); },
  'busy-del'(el) { ui.brief.busy.splice(+el.dataset.i, 1); briefSheet(); },
  'brief-lighter'() { ui.brief.lighter = !ui.brief.lighter; briefSheet(); },
  'brief-go'() { commitBriefing(); },
  'brief-replan'() {
    const p = state.days[today]?.plan;
    if (!p) return startBriefing();
    const todos = state.days[today]?.todos || [];
    ui.brief = {
      step: 'review', text: p.text || '', wake: p.wake, bed: p.bed, busy: p.busy.map((x) => ({ ...x })), lighter: p.lighter,
      items: p.items.map((id) => todos.find((t) => t.id === id)).filter((t) => t && !t.done).map((t) => ({ id: t.id, kind: t.kind, text: t.text, minutes: t.minutes })),
    };
    briefSheet();
  },
  'block-remove'(el) {
    const plan = state.days[today]?.plan;
    const b = plan?.blocks[+el.dataset.i];
    if (!b) return;
    plan.blocks.splice(+el.dataset.i, 1);
    saveBoard();
    toast(`${b.type === 'sweep' ? 'Quick sweep' : b.label} is off the board. It’s in the tray below if you want it back.`);
  },
  'board-add'(el) {
    const plan = state.days[today]?.plan;
    const x = boardTray(plan)[+el.dataset.i];
    if (!x) return;
    if (x.earlier != null) plan.blocks.splice(x.earlier, 1); // moving something from earlier today
    const want = Math.max(5, Math.min(x.minutes || 30, 180));
    const { start, len, fit } = freeAt(plan, want);
    plan.blocks.push({ start, end: start + len, type: x.type, ref: x.ref, label: x.label, kind: x.kind });
    plan.blocks.sort((a, b) => a.start - b.start || (a.type === 'busy' ? -1 : 1));
    saveBoard();
    toast(fit === 'full' ? `${x.label}: ${toHHMM(start)}. Drag it wherever suits you.`
      : fit === 'short' ? `${x.label}: ${toHHMM(start)}, shortened to ${len} min to fit. Stretch it or move things around.`
        : `No free gap tonight, so ${x.label} sits on top at ${toHHMM(start)}. Drag it where you like.`);
  },
  'block-timer'(el) {
    const bl = state.days[today]?.plan?.blocks[+el.dataset.i];
    if (!bl) return;
    const minutes = Math.max(5, bl.end - bl.start);
    if (bl.type === 'chunk') { const { t, c } = findChunk(bl.ref); if (c) startTimer({ id: c.id, kind: 'chunk', title: t.name, sub: chunkLabel(t, c), minutes }); return; }
    if (bl.type === 'habit') { const h = state.habits.find((x) => x.id === bl.ref); if (h) startTimer({ id: h.id, kind: 'habit', title: h.name, sub: 'Habit', minutes }); return; }
    startTimer({ id: bl.ref, kind: 'todo', title: bl.type === 'sweep' ? 'Quick sweep' : bl.label, sub: bl.kind === 'one' ? 'Your One Thing' : bl.type === 'sweep' ? bl.label.replace(/^Quick sweep:\s*/, '') : 'From your plan', minutes });
    timer.date = today;
  },
  'planner-view'(el) {
    ui.planner.view = el.dataset.v;
    try { localStorage.setItem('chunker:planner-view', ui.planner.view); } catch { /* optional */ }
    ui.scrollToDay = ui.planner.anchor || today;
    render();
  },
  'planner-nav'(el) {
    const dir = +el.dataset.v;
    const p = ui.planner;
    if (!dir) { p.anchor = null; ui.scrollToDay = today; }
    else { p.anchor = shiftAnchor(p.anchor || today, p.view, dir); ui.scrollToDay = D.weekStart(p.anchor); }
    render();
  },
  'ink-color'(el) { ui.ink.color = el.dataset.v; if (ui.ink.tool === 'eraser') ui.ink.tool = 'pen'; redrawInkTools(); },
  'ink-tool'(el) { ui.ink.tool = el.dataset.v; redrawInkTools(); },
  'ink-finger'() { ui.ink.finger = !ui.ink.finger; redrawInkTools(); toast(ui.ink.finger ? 'Finger writing on. Scroll from the edges of the page.' : 'Finger writing off. Apple Pencil still writes.'); },
  'ink-undo'() {
    const d = ui.inkDate;
    const strokes = d && state.days[d]?.ink;
    if (!strokes?.length) return toast('Nothing to undo.');
    strokes.pop();
    tidyDay(d);
    persist();
    document.querySelectorAll(`canvas[data-ink="${d}"]`).forEach((c) => c._ink?.redraw());
  },
  'log-body'() { bodySheet(); },
  'health-setup'() { healthSheet(); },
  'health-key'() { makeHealthKey(); },
  'claude-setup'() { claudeSheet(); },
  'claude-key'() { makeClaudeKey(); },
  copy(el) {
    const v = el.dataset.v;
    navigator.clipboard?.writeText(v).then(() => toast('Copied.')).catch(() => toast('Press and hold the text to copy it.'));
  },
  'h-area'(el) { ui.editing.area = el.dataset.v; habitSheet(); },
  'h-when'(el) {
    ui.editing.days = el.dataset.v === 'anytime' ? [] : suggestHabitDays(3, state.settings.offWeekdays);
    habitSheet();
  },
  'too-much'(el) {
    const { c } = findChunk(el.dataset.id);
    c.notBefore = D.addDays(today, 1);
    state.lockedDay = today;
    replan();
    toast(c.date ? `Moved to ${D.fmtDay(c.date, today).toLowerCase() === 'tomorrow' ? 'tomorrow' : D.fmtDay(c.date)}. The rest has been rebalanced.` : 'Moved off today. It’s waiting for some room.');
    render();
  },
  timer(el) {
    const { t, c } = findChunk(el.dataset.id);
    startTimer({ id: c.id, kind: 'chunk', title: t.name, sub: chunkLabel(t, c), minutes: c.minutes });
  },
  'habit-timer'(el) {
    const h = state.habits.find((x) => x.id === el.dataset.id);
    startTimer({ id: h.id, kind: 'habit', title: h.name, sub: 'Habit', minutes: h.minutes });
  },
  'timer-pause'() {
    if (timer.startedAt) { timer.elapsed += Date.now() - timer.startedAt; timer.startedAt = null; }
    else timer.startedAt = Date.now();
    saveTimer();
    drawTimer();
  },
  'timer-done'() {
    markTimerDone();
    closeTimer();
    toast(WARM[Math.floor(Math.random() * WARM.length)]);
    render();
  },
  // keep the focus session going on the next of today's chunks
  'timer-done-next'() {
    const next = nextChunkToday();
    const f = timer.focus;
    markTimerDone();
    if (!next) { closeTimer(); toast('That was the last one for today. Lovely work.'); render(); return; }
    let carry = null;
    if (f) {
      carry = { ...f };
      if (f.phase === 'work') carry.blockStart = -(focusedMs() - f.blockStart); // the block carries on where it was
    }
    const wasRunning = !!timer.startedAt;
    startTimer({ id: next.c.id, kind: 'chunk', title: next.t.name, sub: chunkLabel(next.t, next.c), minutes: next.c.minutes }, carry);
    if (carry && carry.phase !== 'work' || !wasRunning) { timer.startedAt = null; saveTimer(); drawTimer(); }
    toast('Done. On to the next one.');
    render();
  },
  'timer-close'() { closeTimer(); },
  'timer-min'() { timer.min = true; saveTimer(); drawTimer(); },
  'timer-open'() { timer.min = false; saveTimer(); drawTimer(); $('#timer').scrollTop = 0; },
  'focus-skip'() { startNextBlock(); },
  'focus-preset'(el) {
    const p = FOCUS_PRESETS[el.dataset.v];
    ui.focusCustom = false;
    for (const [k, v] of [['work', p.work], ['brk', p.brk]]) focusSetting({ dataset: { focus: k }, value: v });
    redrawFocus();
  },
  'focus-custom'() { ui.focusCustom = true; redrawFocus(); },
  'dismiss-notice'() { state.notice = null; persist(); render(); },
  'seed-audit'() {
    ui.drafts = [newDraft({ name: 'Audits at work, nearest deadline first', minutes: 120, chunkSize: 30 })];
    ui.results = null;
    location.hash = '#add';
    render();
  },
  'export-today'() { exportCalendar('today'); },
  'export-all'() { exportCalendar('all'); },
  parse() { parseInput(); },
  manual() { ui.drafts.push(newDraft()); render(); setTimeout(() => $(`#d-name-${ui.drafts.length - 1}`)?.focus(), 0); },
  mic() { toggleMic(); },
  'd-set'(el) {
    const d = ui.drafts[+el.dataset.i];
    const k = el.dataset.k;
    d[k] = k === 'minutes' || k === 'chunkSize' ? +el.dataset.v : el.dataset.v;
    render();
  },
  'd-remove'(el) {
    ui.drafts.splice(+el.dataset.i, 1);
    if (!ui.drafts.length && ui.planned?.length) { ui.results = ui.planned; ui.planned = []; }
    render();
  },
  'start-over'() { ui.drafts = []; render(); },
  'clear-results'() { ui.results = null; },
  'add-another'() { ui.results = null; render(); },
  'fix-deadline'(el) {
    const t = taskById(el.dataset.id);
    t.deadline = el.dataset.v;
    if (ui.editing?.id === t.id) ui.editing.deadline = t.deadline;
    replan();
    toast(`Deadline moved to ${D.fmtDay(t.deadline)}. Everything fits now.`);
    if (ui.editing && !$('#sheet').hidden) taskSheet();
    render();
  },
  'fix-limit'(el) {
    setPref('dailyLimit', +el.dataset.v);
    toast(`Days can now hold up to ${D.fmtMinutes(+el.dataset.v)}.`);
    if (ui.editing && !$('#sheet').hidden) taskSheet();
    render();
  },
  'open-task'(el) {
    const t = taskById(el.dataset.id);
    ui.editing = { id: t.id, name: t.name, deadline: t.deadline, totalMinutes: t.totalMinutes, chunkSize: t.chunkSize, priority: t.priority };
    ui.confirmDelete = false;
    taskSheet();
  },
  'e-set'(el) {
    const k = el.dataset.k;
    ui.editing[k] = k === 'chunkSize' ? +el.dataset.v : el.dataset.v;
    taskSheet();
  },
  'ask-delete'() { ui.confirmDelete = true; taskSheet(); },
  'cancel-delete'() { ui.confirmDelete = false; taskSheet(); },
  'delete-task'(el) {
    state.tasks = state.tasks.filter((t) => t.id !== el.dataset.id);
    replan();
    closeSheet();
    toast('Task deleted.');
  },
  'new-habit'() {
    ui.editing = { id: uid(), isNew: true, name: '', minutes: 20, area: 'health', identity: '', after: '', tiny: '', days: [1, 2, 3, 4, 5, 6, 0] };
    habitSheet();
  },
  'open-habit'(el) {
    const h = state.habits.find((x) => x.id === el.dataset.id);
    ui.editing = { ...h, days: [...h.days] };
    habitSheet();
  },
  'h-day'(el) {
    const d = +el.dataset.v;
    const days = ui.editing.days;
    ui.editing.days = days.includes(d) ? days.filter((x) => x !== d) : [...days, d];
    habitSheet();
  },
  'delete-habit'() {
    state.habits = state.habits.filter((h) => h.id !== ui.editing.id);
    persist();
    closeSheet();
    toast('Habit removed.');
  },
  'pref-workday'(el) {
    const d = +el.dataset.v;
    const list = state.settings.workDays || [1, 2, 3, 4, 5];
    setPref('workDays', list.includes(d) ? list.filter((x) => x !== d) : [...list, d], false);
    prefsSheet();
  },
  'pref-time'(el) { setPref('preferredTime', el.dataset.v, false); prefsSheet(); },
  'pref-chunk'(el) { setPref('defaultChunk', +el.dataset.v, false); prefsSheet(); },
  'pref-theme'(el) { setPref('theme', el.dataset.v, false); applyTheme(); prefsSheet(); },
  'pref-weekday'(el) {
    const d = +el.dataset.v;
    const list = state.settings.offWeekdays;
    setPref('offWeekdays', list.includes(d) ? list.filter((x) => x !== d) : [...list, d]);
    prefsSheet();
  },
  'pref-add-off'() {
    const from = $('#p-off-from').value;
    const to = $('#p-off-to').value || from;
    if (!from) return toast('Pick a date first.');
    const set = new Set(state.settings.unavailableDates);
    for (let d = from; d <= to && set.size < 1000; d = D.addDays(d, 1)) set.add(d);
    setPref('unavailableDates', [...set].sort());
    toast('Dates added. The plan has been rebalanced.');
    prefsSheet();
  },
  'sync-now'() { Cloud.syncNow(); },
  async 'sync-signout'() { await Cloud.signOut(); toast('Signed out. Everything stays on this device.'); },
  'sync-cancel'() { Cloud.cancelEmail(); },
  'sync-google'() { Cloud.signInWithGoogle(); },
  'pref-remove-off'(el) {
    setPref('unavailableDates', state.settings.unavailableDates.filter((d) => d !== el.dataset.v));
    prefsSheet();
  },
};

document.addEventListener('click', (e) => {
  if (e.target.closest('[data-close]')) { closeSheet(); return; }
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const fn = actions[el.dataset.act];
  if (!fn) return;
  if (el.tagName === 'BUTTON') e.preventDefault();
  fn(el);
});

document.addEventListener('submit', (e) => {
  e.preventDefault();
  const form = e.target;
  if (form.dataset.draft != null) submitDraft(+form.dataset.draft);
  else if (form.id === 'task-form') saveTask();
  else if (form.id === 'habit-form') saveHabit();
  else if (form.id === 'body-form') saveBody(form);
  else if (form.classList.contains('todo-add')) {
    const text = form.text.value.trim();
    if (!text) return;
    const d = form.dataset.date;
    day(d).todos = [...(day(d).todos || []), { id: uid(), text, done: false }];
    persist();
    afterDayChange(d);
    document.querySelector(`.todo-add[data-date="${d}"] input`)?.focus();
  }
  else if (form.id === 'email-form') {
    const btn = form.querySelector('button');
    btn.disabled = true;
    Cloud.sendEmailCode(form.email.value).then(() => toast('Code sent. Check your email.')).catch((err) => { toast(err.message); btn.disabled = false; });
  } else if (form.id === 'code-form') {
    Cloud.verifyEmailCode(form.code.value).then((r) => toast(`Signed in as ${r.email}. Syncing now.`)).catch((err) => toast(err.message));
  }
});

document.addEventListener('input', (e) => {
  const el = e.target;
  if (el.id === 'dictation') { ui.dictation = el.value; return; }
  if (ui.brief) {
    if (el.id === 'brief-text') { ui.brief.text = el.value; return; }
    const it = (id) => ui.brief.items.find((i) => i.id === id);
    if (el.dataset.briefText) { it(el.dataset.briefText).text = el.value; return; }
    if (el.dataset.busyLabel != null) { ui.brief.busy[+el.dataset.busyLabel].label = el.value; return; }
  }
  if (el.dataset.notes) {
    const d = el.dataset.notes;
    day(d).notes = el.value;
    tidyDay(d);
    persistSoon();
    return;
  }
  const draft = el.closest('[data-draft]');
  if (draft && el.name) {
    const d = ui.drafts[+draft.dataset.draft];
    d[el.name] = el.name === 'minutes' ? (+el.value || null) : el.value || (el.name === 'deadline' ? null : '');
    return;
  }
  if (ui.editing && el.closest('#task-form') && el.name) {
    ui.editing[el.name] = el.name === 'totalMinutes' ? +el.value : el.value;
    return;
  }
  if (ui.editing && el.closest('#habit-form')) {
    if (['name', 'identity', 'after', 'tiny'].includes(el.name)) ui.editing[el.name] = el.value;
    if (el.name === 'minutes') ui.editing.minutes = +el.value;
    if (el.name === 'times') {
      ui.editing.days = suggestHabitDays(+el.value, state.settings.offWeekdays);
      habitSheet();
    }
  }
});

document.addEventListener('change', (e) => {
  const el = e.target;
  // a picked deadline or total time may answer the draft's question, so redraw it
  const draft = el.closest('[data-draft]');
  if (draft && (el.name === 'deadline' || el.name === 'minutes')) { render(); return; }
  if (ui.brief && ui.brief.step === 'review') {
    const it = (id) => ui.brief.items.find((i) => i.id === id);
    let touched = true;
    if (el.dataset.briefMin) it(el.dataset.briefMin).minutes = +el.value;
    else if (el.dataset.briefKind) { it(el.dataset.briefKind).kind = el.value; briefSheet(); return; }
    else if (el.dataset.busyFrom != null && el.value) ui.brief.busy[+el.dataset.busyFrom].from = toMin(el.value);
    else if (el.dataset.busyTo != null && el.value) ui.brief.busy[+el.dataset.busyTo].to = toMin(el.value);
    else if (el.hasAttribute('data-brief-wake') && el.value) ui.brief.wake = el.value;
    else if (el.hasAttribute('data-brief-bed') && el.value) ui.brief.bed = el.value;
    else if (el.dataset.briefText || el.dataset.busyLabel != null) { /* typed text: preview below */ }
    else touched = false;
    if (touched) { refreshPreview(); return; }
  }
  if (el.dataset.pref === 'calMax' && +el.value >= 800) { setPref('calMax', Math.round(+el.value), false); toast('Calorie limit saved.'); }
  if (el.dataset.pref === 'gymTarget') { setPref('gymTarget', +el.value, false); toast('Gym target saved.'); }
  if (el.dataset.pref === 'dailyLimit') { setPref('dailyLimit', +el.value); toast('Daily limit saved. The plan has been rebalanced.'); }
  if (el.dataset.pref === 'aiKey') { setPref('aiKey', el.value.trim(), false); toast(el.value.trim() ? 'Key saved on this phone.' : 'Key removed.'); }
  if (el.dataset.focus) { focusSetting(el); redrawFocus(); return; }
  if (el.dataset.dayPref && el.value) { setPref(el.dataset.dayPref, el.value, false); return; }
  if (el.dataset.slot && el.value) { state.settings.slotTimes[el.dataset.slot] = el.value; persist(); }
});

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (timer && !timer.min) { timer.min = true; saveTimer(); drawTimer(); }
  else if (!$('#sheet').hidden) closeSheet();
});

$('#open-prefs').addEventListener('click', () => { prefsSheet(); Cloud.loadProviders(); });
window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    if (dayCheck()) render();
    if (timer) tickTimer();
  }
});
setInterval(() => { if (dayCheck()) render(); }, 60000);

try { const v = localStorage.getItem('chunker:planner-view'); if (v === 'week' || v === 'month') ui.planner.view = v; } catch { /* optional */ }
applyTheme();
dayCheck();
persist();
render();
restoreTimer();

Cloud.init({
  getState: () => state,
  // something arrived from another device: re-plan around it and redraw
  onPulled: function pulled() {
    upgrade();
    replan();
    if (document.body.dataset.inking) { setTimeout(pulled, 1500); return; } // don't interrupt a pen stroke
    render();
    if (ui.editing?.id && !$('#sheet').hidden && taskById(ui.editing.id)) taskSheet();
  },
  onStatus: refreshSyncBox,
});
if (Cloud.isRedirect()) {
  Cloud.handleRedirect().then((r) => { if (r) toast(r.ok ? `Signed in as ${r.email}. Syncing now.` : r.message); render(); });
}

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
