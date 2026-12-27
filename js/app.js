// Daily Chunker: your tasks, placed into your week around your rota, Reclaim-style.
// Screens: Today (what's on, plus anything to review), Week (the calendar, drag to move), Tasks, Progress.
import * as D from './dates.js';
import { load, save, uid } from './store.js';
import { parseOne, parseJob } from './parser.js';
import { buildICS, deliverICS } from './ics.js';
import * as Cloud from './cloud.js';
import { AREAS, AREA_ORDER, upgradeHabit, isScheduled, isAnytime, habitMark, gymStreak } from './life.js';
import { renderProgress } from './progress.js';
import { meterCard } from './meter-view.js';
import { bodyWeekSheet } from './body-view.js';
import { renderBody, BODY_TILES, TILE_DEFAULT } from './body-tab.js';
import { noteLetGo, jobMin } from './meter.js';
import {
  reflow, itemsOn, reviewItems, taskLeft, taskDoneMinutes, visibleBlocks, upgradeTask, hoursOf, hhmm, toMin, isPast,
  jobsFor, clashesOn,
} from './calendar.js';

let state = load();
let today = D.todayStr();
const ui = { editing: null, confirmDelete: false, weekStart: null, listening: false };

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const CLOSE = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>';
const MIC = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
const PIN = '📌';
const WARM = ['Nice. That bit is done.', 'Good work. That counts.', 'Done. One less thing on your mind.', 'Little by little. Well done.', 'That’s progress. Take a breath.', 'Lovely. You showed up for it.'];
const WEEK = [1, 2, 3, 4, 5, 6, 0];
const SHORT_DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const TOTALS = [30, 45, 60, 90, 120, 150, 180, 240, 300, 360, 480, 600, 900, 1200];

const nowMin = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
const persist = () => save(state);
let soon = null;
const persistSoon = () => { clearTimeout(soon); soon = setTimeout(persist, 400); };

// ---------- one-time move to the calendar ----------
// Old tasks keep their done work. Things planned on recent days but not ticked become tasks whose
// block sits where it was planned, so they show up in the review: did it, reschedule, or drop.
function upgrade() {
  state.days ||= {};
  state.body ||= {};
  state.jobs ||= [];
  state.habits.forEach((h) => { upgradeHabit(h, today); h.placed ||= {}; });
  state.tasks = state.tasks.map(upgradeTask);
  try { const tz = Intl.DateTimeFormat().resolvedOptions().timeZone; if (tz && state.settings.timeZone !== tz) state.settings.timeZone = tz; } catch { /* optional */ }
  state.settings.startersAdded = true;
  // the old built-in habits you asked to remove (laundry stays: that one was yours)
  if (!state.settings.startersRemoved) {
    const gone = ['starter-bed', 'starter-move', 'starter-joy', 'starter-admin', 'starter-course'];
    state.habits = state.habits.filter((h) => !gone.includes(h.id));
    state.settings.startersRemoved = true;
  }
  state.settings.calendars ||= [];
  tidyOld();
  if (!state.settings.calendarV2) {
    for (let i = 1; i <= 7; i++) {
      const d = D.addDays(today, -i);
      const v = state.days[d];
      for (const t of v?.todos || []) {
        if (t.done || !t.kind || state.tasks.some((x) => x.id === `todo-${t.id}`)) continue;
        const bl = v.plan?.blocks?.find((b) => b.ref === t.id || String(b.ref || '').split(',').includes(t.id));
        const mins = t.minutes || 30;
        const start = bl ? bl.start : 12 * 60;
        state.tasks.push({
          id: `todo-${t.id}`, name: t.text, deadline: d, totalMinutes: mins, minBlock: Math.min(30, mins), maxBlock: 120,
          priority: t.kind === 'one' ? 'high' : 'normal', createdAt: d, tint: nextTint(),
          blocks: [{ id: `todo-${t.id}-b`, date: d, start, end: Math.min(start + mins, 24 * 60) }],
        });
      }
    }
    state.settings.calendarV2 = true;
  }
}

// Leftovers from the old planner: settings nothing reads, old day plans, and a task saved twice.
function tidyOld() {
  for (const k of ['dailyLimit', 'defaultChunk', 'preferredTime', 'slotTimes', 'offWeekdays', 'unavailableDates']) delete state.settings[k];
  delete state.lockedDay;
  for (const [d, v] of Object.entries(state.days)) {
    if (!v || typeof v !== 'object') continue;
    delete v.plan; delete v.todos; delete v.ink; delete v.notes;
    if (!Object.keys(v).length) delete state.days[d];
  }
  // the same finished task twice (same name, due date and length, all of it done): keep one
  const seen = new Set();
  state.tasks = state.tasks.filter((t) => {
    const finished = (t.blocks || []).length && t.blocks.every((b) => b.done) && taskLeft(t) === 0;
    const key = `${t.name.trim().toLowerCase()}|${t.deadline}|${t.totalMinutes}`;
    if (!finished) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  // your course: whenever you choose, not set days (once; change it back in Progress if you like)
  if (!state.settings.tidyV3) {
    const c = state.habits.find((h) => h.id === 'meta-analysis-course');
    if (c && c.days?.length) {
      c.days = [];
      c.placed = Object.fromEntries(Object.entries(c.placed || {}).filter(([d, p]) => p.pinned || p.kept || p.skipped || d < today));
    }
    state.settings.tidyV3 = true;
  }
  // habits move to Check-in: no calendar slots, except the course (a work thing, it keeps its time)
  if (!state.settings.habitsV4) {
    for (const h of state.habits) {
      if (h.id === 'meta-analysis-course') { h.timed = true; continue; }
      delete h.timed;
      h.placed = Object.fromEntries(Object.entries(h.placed || {}).filter(([d]) => h.log?.[d]));
    }
    // the Gym habit and the Gym check-in are one thing now
    const g = gymHabitOf(state);
    if (g) {
      g.log ||= {};
      for (const [d, v] of Object.entries(state.days)) if (v?.gym) g.log[d] = true;
      for (const d of Object.keys(g.log)) if (g.log[d]) (state.days[d] ||= {}).gym = true;
    }
    state.settings.habitsV4 = true;
  }
}
/** The habit that is your gym (named Gym), if there is one: ticking it is the gym check-in. */
function gymHabitOf(st) { return st.habits.find((h) => /^gym\b/i.test(h.name.trim())); }

// ---------- calendar events (rota, Google, iCloud links) ----------
const calEvents = () => state.cal?.events || [];
async function refreshCalendars(force = false) {
  const links = state.settings.calendars || [];
  if (!links.length) { if (state.cal) { state.cal = null; reflowNow(); render(); } return; }
  if (!Cloud.getStatus().signedIn) return;
  if (!force && state.cal?.fetchedAt && Date.now() - Date.parse(state.cal.fetchedAt) < 60 * 60e3 && state.cal.from <= today) return;
  ui.calLoading = true;
  try {
    const from = D.addDays(today, -14);
    const to = D.addDays(today, 56);
    const r = await Cloud.callFunction('chunker-ics', { urls: links.map((l) => l.url), from, to, tz: state.settings.timeZone || 'Europe/London' });
    state.cal = { events: r.events || [], results: r.results || [], fetchedAt: new Date().toISOString(), from };
    reflowNow();
    render();
    if (!$('#sheet').hidden && $('#sheet-title')?.textContent === 'Calendars') calendarsSheet();
  } catch (e) {
    state.cal = { ...(state.cal || { events: [] }), error: e.message };
    persist();
  } finally {
    ui.calLoading = false;
  }
}

// ---------- state helpers ----------
const TINTS = ['pink', 'amber', 'green', 'blue', 'violet'];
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
const taskById = (id) => state.tasks.find((t) => t.id === id);
function findBlock(id) {
  for (const t of state.tasks) for (const b of t.blocks || []) if (b.id === id) return { t, b };
  return {};
}
const partOf = (t, b) => { const vis = visibleBlocks(t); return `${vis.indexOf(b) + 1} of ${vis.length + (t.unplaced ? 1 : 0)}`; };
const percent = (t) => (t.totalMinutes ? Math.round((100 * taskDoneMinutes(t)) / t.totalMinutes) : 0);

/** Re-fit the future around what's fixed, and save. */
function reflowNow() {
  reflow(state, today, nowMin(), calEvents());
  persist();
}

function dayCheck() {
  const now = D.todayStr();
  if (now === today && state.lastPlanned === today) return false;
  today = now;
  state.lastPlanned = today;
  reflowNow();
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
  toastTimer = setTimeout(() => (el.hidden = true), 3200);
}

function seg(act, current, options, extra = '') {
  return `<div class="seg" role="group">${options
    .map(([v, label]) => `<button type="button" data-act="${act}" data-v="${v}" ${extra} aria-pressed="${String(current) === String(v)}">${label}</button>`)
    .join('')}</div>`;
}
const minuteOptions = (list, selected) => {
  const all = [...new Set([...list, +selected].filter(Boolean))].sort((a, b) => a - b);
  return all.map((m) => `<option value="${m}" ${+selected === m ? 'selected' : ''}>${D.fmtMinutes(m)}</option>`).join('');
};
const GRADIENT = (id) => `<defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="var(--pink)"/><stop offset="1" stop-color="var(--amber)"/></linearGradient></defs>`;

// ---------- sheets ----------
function openSheet(html, wide = false) {
  $('#sheet-body').innerHTML = html;
  $('#sheet').hidden = false;
  $('#sheet').classList.toggle('wide', wide);
  document.body.style.overflow = 'hidden';
}
function closeSheet() {
  $('#sheet').hidden = true;
  $('#sheet').classList.remove('wide');
  if (ui.listening && rec) rec.stop();
  document.body.style.overflow = '';
  ui.editing = null;
  ui.confirmDelete = false;
  render();
}
const sheetHead = (title) => `<div class="sheet-head"><h2 id="sheet-title">${title}</h2><button class="icon-btn" data-close aria-label="Close">${CLOSE}</button></div>`;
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
    body = `<p class="small muted" style="font-weight:400">Sign in with the same account as Bibliophile: your week follows you between iPhone, iPad and Mac, and your calendar links can be read.</p>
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

function setPref(key, value, reflowNeeded = true) {
  state.settings[key] = value;
  if (reflowNeeded) reflowNow(); else persist();
}// ---------- Focus timer ----------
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
const chunkLine = () => `${Math.min(timer.minutes, Math.floor(focusedMs() / 60000))} of ${timer.minutes} min of this ${timer.kind === 'habit' ? 'habit' : 'block'}`;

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


function drawTimer() {
  const el = $('#timer');
  const bar = $('#timer-bar');
  if (!timer) { el.hidden = true; bar.hidden = true; return; }
  const f = timer.focus;
  const style = tint(timer.kind === 'habit' ? timer.id : findBlock(timer.id).t?.id);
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
  const next = null;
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
    ${f && timer.reached && !timer.finished ? `<div class="note"><p>That’s this ${timer.kind === 'habit' ? 'habit’s' : 'block’s'} ${timer.minutes} minutes. Nicely done.</p>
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
  if (timer.kind === 'habit') {
    const h = state.habits.find((x) => x.id === timer.id);
    if (h) { h.log = h.log || {}; h.log[timer.date || today] = true; }
  } else {
    const { b } = findBlock(timer.id);
    if (b) { b.done = true; b.doneOn = today; }
  }
}

// After a restart: pick the timer up where it was, unless its chunk or habit has gone.
function restoreTimer() {
  const t = state.timer;
  if (!t) return;
  const exists = t.kind === 'habit' ? state.habits.some((h) => h.id === t.id) : findBlock(t.id).b && !findBlock(t.id).b.done;
  if (!exists) { state.timer = null; persist(); return; }
  timer = t;
  keepAwake();
  tickTimer();
  drawTimer();
}function gymLine() {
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

// What was planned and then pushed off its day, dropped or skipped still counts as planned on the meter.
function letGoBlocks(t, blocks, how, onlyPast = false) {
  for (const b of blocks) {
    if (b.done || b.untimed) continue;
    if (onlyPast && !(b.kept || isPast(b, today, nowMin()))) continue;
    noteLetGo(state, b.date, today, { id: b.id, min: b.end - b.start, how, name: t.name });
  }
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
}// ----- weight and body fat -----
function bodyWeek(kind) {
  openSheet(`${sheetHead(kind === 'steps' ? 'Steps · last 7 days' : 'Weight and body fat')}<div class="stack">${bodyWeekSheet(state, today, kind, ui.bodyRange)}</div>`);
}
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

// ----- which links this account already has (Claude, Apple Health): the same on every device -----
let links = null; // { claude: date | null, health: date | null }, from the server
async function loadLinks(redraw) {
  if (!Cloud.getStatus().signedIn) return;
  try { links = await Cloud.rpc('chunker_link_status', {}); } catch { return; }
  redraw?.();
}
const since = (at) => { const d = new Date(at); return `${d.getDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()]}`; };
/** "Connected" with a careful way to replace the link (a new one stops the old one working). */
function linkState(kind, act, what) {
  const at = links?.[kind];
  if (links === null) return `<p class="small muted">Checking your account…</p>`;
  if (!at) return `<button class="btn btn-primary" data-act="${act}">Make my ${what}</button>`;
  return `<div class="note note-ok"><p><b>✓ Connected</b> since ${since(at)}. It’s on your account, so it works whichever device you use. Nothing to do here.</p></div>
    ${ui.confirmLink === kind
      ? `<div class="note note-warm"><p>A new ${what} stops the current one working until you paste the new one in. Only do this if you lost it or think someone else has it.</p></div>
        <div class="link-row"><button class="btn btn-sm" data-act="${act}">Yes, make a new one</button><button class="btn-text small" data-act="link-keep">Keep the current one</button></div>`
      : `<button class="btn-text small" data-act="link-new" data-k="${kind}">Lost the link? Make a new one</button>`}`;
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
  const copy = (label, value) => `<div class="copy-row"><span class="small muted">${label}</span><code>${esc(value)}</code><button class="btn btn-sm" data-act="copy" data-v="${esc(value)}">Copy</button></div>`;
  const link = key ? `${c.url}/functions/v1/chunker-health?key=${key}` : '';
  const describe = key ? `Find my most recent Weight sample in Health (in kilograms) and my most recent Body Fat Percentage sample, and add up all my Steps samples from today. Then get the contents of this URL with the three numbers added on the end, like this: ${link}&kg=WEIGHT&fat=BODYFAT&steps=STEPS . Show me the result.` : '';
  openSheet(`${sheetHead('Apple Health')}
    <div class="stack health-steps">
      <p>A small Apple Shortcut on your iPhone reads your latest weight, body fat and today’s steps from Health and sends them here. They show up in Progress on all your devices. About 5 minutes, once.</p>
      ${key ? `<div class="note"><p><b>Your Health link</b> has a private key in it and is shown only now, so do the steps below before closing this. Making a new one stops the old one working.</p></div>
        ${copy('Health link', link)}` : `${linkState('health', 'health-key', 'Health link')}
        ${links?.health ? '<p class="small muted">The link is shown only once, when it’s made. If your Shortcut isn’t set up yet, just make a new one: nothing else uses it.</p>' : ''}`}
      ${key ? `<p class="eyebrow">The easy way (iOS 27)</p>
      <ol class="steps">
        <li>Open <b>Shortcuts</b> → <b>＋</b> → <b>Describe a Shortcut</b>.</li>
        <li>Copy this description and paste it in (your link is already inside it):</li>
      </ol>
      ${copy('Description', describe)}
      <ol class="steps" start="3">
        <li>Check what it built. It should be: <i>Find Health Samples</i> (Weight, latest first, limit 1) → <i>Find Health Samples</i> (Body Fat Percentage, the same) → <i>Find Health Samples</i> (Steps, Start Date is Today, no limit) → <i>Calculate Statistics</i> (Sum) → <i>Text</i> (your link, then <i>&amp;kg=</i>, <i>&amp;fat=</i> and <i>&amp;steps=</i> with the numbers) → <i>Get Contents of URL</i> → <i>Show Content</i>.</li>
        <li>Tap ▶ to run it once and allow Health access. It should say <i>“Saved to Daily Chunker: 73.2 kg…”</i>.</li>
      </ol>
      <p class="eyebrow">If it builds something odd, do it by hand</p>
      <ol class="steps">
        <li>In the new shortcut, tap <b>Edit</b> (or skip the description box) and remove what it made.</li>
        <li>Add <b>Find Health Samples</b>: Type <i>Weight</i>, Sort by <i>Start Date</i>, <i>Latest First</i>, Limit <i>1</i>.</li>
        <li>Add <b>Find Health Samples</b> again for <i>Body Fat Percentage</i>, with the same settings.</li>
        <li>Steps: add <b>Find Health Samples</b> with Type <i>Steps</i>, a filter <i>Start Date is Today</i>, and <b>no</b> limit. Then add <b>Calculate Statistics</b> → <i>Sum</i> of those Health Samples. (Health stores steps in many small pieces; the sum is the day’s total.)</li>
        <li>Add <b>Text</b>: paste your Health link, then type <i>&amp;kg=</i> and insert the Weight samples, <i>&amp;fat=</i> and the Body Fat samples, <i>&amp;steps=</i> and the <i>Statistics</i> result. No spaces. Tip: tap a bubble → <i>Value</i> so just the number goes in, and use <i>Select Variable</i> → tap the action to pick the right one.</li>
        <li>Add <b>Get Contents of URL</b> (it uses the Text; leave the method as GET), then <b>Show Content</b>. Run it once.</li>
      </ol>
      <p class="eyebrow">Make it run every morning</p>
      <ol class="steps">
        <li>Shortcuts → <b>Automation</b> → <b>＋</b> → <i>Time of Day</i>, 21:30, <i>Daily</i> → <i>Run Immediately</i> → choose your shortcut. Late evening catches the whole day’s steps; your weight is still the latest one.</li>
        <li>Want it earlier too? Add a second automation (say 8:00). Each run updates today’s steps with the newer total.</li>
      </ol>
      <p class="small muted">Any of the three can be missing; it saves whatever comes through. The link can only add weight, body fat and steps to your planner, nothing else.</p>` : ''}
    </div>`);
}
// ----- Claude connector: talk to Claude, and it plans your day here -----
const CONNECTOR_BASE = 'https://tghjhzjelcdtrxckpodl.supabase.co/functions/v1/chunker-mcp/';
function claudeSheet(key) {
  const st = Cloud.getStatus();
  const copy = (label, value) => `<div class="copy-row"><span class="small muted">${label}</span><code>${esc(value)}</code><button class="btn btn-sm" data-act="copy" data-v="${esc(value)}">Copy</button></div>`;
  if (!st.signedIn) {
    openSheet(`${sheetHead('Plan with Claude')}
      <p>Talk to Claude in the Claude app, the way you’d talk to a friend: it adds your tasks with their deadlines, moves things, ticks them off and logs gym, calories and weight here.</p>
      <div class="note note-warm"><p>Sign in to sync first (Settings → Sync across devices). Claude reaches your planner through your sync account.</p></div>`);
    return;
  }
  openSheet(`${sheetHead('Plan with Claude')}
    <div class="stack health-steps">
      <p>Talk to Claude in the Claude app (typing or dictation). Claude reads your week here, adds tasks with deadlines (the calendar fits them in), moves blocks, ticks things off and logs check-ins. It shows up on all your devices within seconds.</p>
      ${key ? `<div class="note"><p><b>Your connector link</b> is below. It contains a private key and is shown once, so copy it into Claude now. Making a new link stops the old one working.</p></div>
        ${copy('Link', CONNECTOR_BASE + key)}` : linkState('claude', 'claude-key', 'connector link')}
      <ol class="steps">
        <li>Open Claude (easiest on <b>claude.ai</b> in Safari or the Mac app) → <b>Settings → Connectors → Add custom connector</b>.</li>
        <li>Name: <i>Daily Chunker</i>. URL: paste the link. Then <b>Add</b>. It then works in the Claude app on your iPhone and iPad too.</li>
        <li>In a chat, make sure Daily Chunker is switched on (the tools or connectors menu under the message box).</li>
        <li>Try: <i>“I need to finish the ST3 application by Wednesday, about 3 hours, and prepare the MDT presentation for Friday, 2 hours.”</i></li>
      </ol>
      <p class="small muted">Claude can read and change only your Daily Chunker planner: your day, tasks, habits, check-ins and weight. It can’t see Bibliophile or change your settings. Claude asks before removing anything, and you can switch the connector off in Claude at any time.</p>
    </div>`);
}
async function makeClaudeKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const key = 'chk_' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  try {
    await Cloud.rpc('chunker_set_mcp_key', { p_key: key });
    await Cloud.syncNow(); // make sure Claude sees everything that's on this device
    ui.confirmLink = null;
    links = { ...(links || {}), claude: new Date().toISOString() };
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
    ui.confirmLink = null;
    links = { ...(links || {}), health: new Date().toISOString() };
    healthSheet(key);
  } catch (e) {
    toast(/function|not find|PGRST202/i.test(e.message) ? 'Run the latest supabase/chunker.sql in Supabase first.' : e.message);
  }
}
// ----- Garmin: a scheduled job on GitHub pulls your Garmin data every 3 hours -----
const REPO = 'https://github.com/Sushmit2701/LittlebyLittle';
function garminSheet(key) {
  const st = Cloud.getStatus();
  const copy = (label, value) => `<div class="copy-row"><span class="small muted">${label}</span><code>${esc(value)}</code><button class="btn btn-sm" data-act="copy" data-v="${esc(value)}">Copy</button></div>`;
  if (!st.signedIn) {
    openSheet(`${sheetHead('Garmin')}
      <div class="note note-warm"><p>Sign in to sync first (Settings → Sync across devices). Garmin data arrives through your sync account.</p></div>`);
    return;
  }
  const err = links?.garminError;
  const pulled = links?.garminPull ? new Date(links.garminPull) : null;
  openSheet(`${sheetHead('Garmin')}
    <div class="stack health-steps">
      <p>Every 3 hours (or when you pull down on the Body tab) a small job on GitHub signs in to Garmin Connect and copies your sleep, Body Battery, heart rate and HRV here. Your Garmin password stays in GitHub’s locked secrets, never in this app.</p>
      ${err === 'needs_code' ? `<form id="garmin-code" class="note note-warm stack"><p><b>Garmin sent you a sign-in code</b> (email or text). Type it here within 10 minutes.</p>
        <div class="link-row"><input class="input" name="code" inputmode="numeric" autocomplete="one-time-code" placeholder="123456" style="max-width:10em"><button class="btn btn-primary">Send</button></div></form>`
        : err ? `<div class="note note-warm"><p><b>Last try didn’t work:</b> ${esc(err)}</p></div>`
          : pulled ? `<p class="small muted">Last pulled ${pulled.toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit' })}.</p>` : ''}
      ${key ? `<div class="note"><p><b>Your Garmin key</b> is shown only now. Do the steps below before closing this.</p></div>
        ${copy('Garmin key', key)}` : linkState('garmin', 'garmin-key', 'Garmin key')}
      <ol class="steps">
        <li>Make your Garmin key above and copy it.</li>
        <li>In Safari open <b>github.com/Sushmit2701/LittlebyLittle</b> → <b>Settings → Secrets and variables → Actions → New repository secret</b>.</li>
        <li>Add three secrets, one at a time (name, then value):<br><i>CHUNKER_GARMIN_KEY</i>: the key<br><i>GARMIN_EMAIL</i>: your Garmin Connect email<br><i>GARMIN_PASSWORD</i>: your Garmin Connect password</li>
        <li>Go to <b>Actions → Garmin pull → Run workflow</b>. The first run fetches your last 30 days.</li>
        <li>If Garmin emails you a code, come back here: a box appears for it.</li>
      </ol>
      <p class="small muted">The key can only add Garmin days to your planner. After the first sign-in the job keeps Garmin’s login tokens (locked with your key) and doesn’t use your password again for about a year.</p>
      <details class="note"><summary><b>Pull down to refresh</b> (one-time setup, about 3 minutes)</summary>
        <p class="small">Pulling down on the Body tab asks GitHub to fetch from Garmin straight away. GitHub needs a key that lets the app start that one job (it can’t change any code).</p>
        <ol class="steps">
          <li>On github.com, tap your photo → <b>Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token</b>.</li>
          <li>Name: <i>Daily Chunker refresh</i>. Expiration: the longest it offers. Repository access: <b>Only select repositories</b> → <i>LittlebyLittle</i>.</li>
          <li>Permissions → Repository permissions → <b>Actions: Read and write</b>. Then <b>Generate token</b> and copy it.</li>
          <li>On supabase.com, open your project → <b>Edge Functions → Secrets</b> → add name <i>GITHUB_ACTIONS_TOKEN</i>, value: the token. Save.</li>
        </ol>
      </details>
      <a class="btn-text small" href="${REPO}/actions/workflows/garmin.yml" target="_blank" rel="noopener">Open the job on GitHub</a>
    </div>`);
}
async function makeGarminKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const key = 'chg_' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  try {
    await Cloud.rpc('chunker_set_garmin_key', { p_key: key });
    ui.confirmLink = null;
    links = { ...(links || {}), garmin: new Date().toISOString(), garminError: null };
    garminSheet(key);
  } catch (e) {
    toast(e.message);
  }
}

// ---------- shared pieces ----------
const DUMBBELL = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M3 10v4M6 8v8M18 8v8M21 10v4M6 12h12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>';
const LEAF = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M5 19c0-8 5-13 14-14-1 9-6 14-14 14zM5 19l7-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

/** Habits ticked off in Check-in: the ones without a calendar time, due on d (or anytime ones). */
const checkinHabits = (d) => state.habits.filter((h) => !h.timed && d >= (h.since || '0000') && (isAnytime(h) ? !h.placed?.[d] || h.log?.[d] : isScheduled(h, d) || h.log?.[d] || h.skips?.[d]));
function checkins(d) {
  const v = state.days[d] || {};
  const max = state.settings.calMax || 1800;
  const gymH = gymHabitOf(state);
  const habits = checkinHabits(d);
  const pill = (h) => {
    const done = !!h.log?.[d];
    const skipped = !done && !!h.skips?.[d];
    const icon = h === gymH ? DUMBBELL : done ? CHECK : '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="7.5" fill="none" stroke="currentColor" stroke-width="2.4"/></svg>';
    return `<button class="pill hp ${done ? 'on' : ''} ${skipped ? 'skipped' : ''} ${isAnytime(h) ? 'anytime' : ''}" data-act="habit-tick" data-hold="habit-skip-toggle" data-id="${h.id}" data-date="${d}" aria-pressed="${done}" style="${tint(h.id)}" title="Tap when done · hold to skip today">${icon}<span>${esc(h.name)}${h === gymH && done ? ' ✓' : skipped ? ' · skipped' : ''}</span></button>`;
  };
  return `<div class="checkins">
    ${habits.map(pill).join('')}
    ${!gymH ? `<button class="pill ${v.gym ? 'on' : ''}" data-act="gym-toggle" data-date="${d}" aria-pressed="${!!v.gym}" style="--c:var(--green)">${DUMBBELL}<span>${v.gym ? 'Gym ✓' : 'Gym'}</span></button>` : ''}
    <button class="pill ${v.cal === 'in' ? 'on' : v.cal === 'over' ? 'over' : ''}" data-act="cal-cycle" data-date="${d}" style="--c:var(--amber)">${LEAF}<span>${v.cal === 'in' ? `Under ${max} ✓` : v.cal === 'over' ? 'Over, that’s okay' : `Under ${max}?`}</span></button>
  </div>`;
}

const tickBtn = (item, d) => {
  if (item.kind === 'task') return `<button class="tick" data-act="block-tick" data-id="${item.block.id}" aria-pressed="${!!item.block.done}" aria-label="Done: ${esc(item.label)}">${CHECK}</button>`;
  if (item.kind === 'habit') return `<button class="tick" data-act="habit-tick" data-id="${item.habit.id}" data-date="${d}" aria-pressed="${!!item.done}" aria-label="Done: ${esc(item.label)}">${CHECK}</button>`;
  if (item.kind === 'job') return `<button class="tick" data-act="job-tick" data-id="${item.job.id}" aria-pressed="${!!item.done}" aria-label="Done: ${esc(item.label)}">${CHECK}</button>`;
  return '<span></span>';
};
const isDone = (it) => (it.kind === 'task' ? !!it.block.done : it.kind === 'habit' || it.kind === 'job' ? !!it.done : false);

// ---------- Jobs: quick things for a day, no set time needed ----------
const WHERE = { work: 'Work', home: 'Home' };
const JOB_LENS = [2, 5, 10, 15, 20, 30, 45, 60, 90, 120];
const jobById = (id) => (state.jobs || []).find((j) => j.id === id);
function jobMeta(j, d = today) {
  return [
    j.at != null ? `${hhmm(j.at)}${j.minutes ? ` · ${j.minutes} min` : ''}` : j.minutes ? `${j.minutes} min` : '',
    j.where ? WHERE[j.where] : '',
    !j.done && j.date < d ? `from ${D.fmtDay(j.date, today).toLowerCase()}` : '',
  ].filter(Boolean).join(' · ');
}
function jobRow(j, d = today) {
  return `<li class="jl ${j.done ? 'is-done' : ''} ${j.where ? `w-${j.where}` : ''} ${j.pri ? `pri-${j.pri}` : ''}" data-job="${j.id}">
    <button class="tick sm" data-act="job-tick" data-id="${j.id}" aria-pressed="${!!j.done}" aria-label="Done: ${esc(j.text)}">${CHECK}</button>
    <button class="job-body" data-act="job-open" data-id="${j.id}"><b>${esc(j.text)}</b>${jobMeta(j, d) ? `<small>${esc(jobMeta(j, d))}</small>` : ''}</button>
  </li>`;
}
function jobsCard(d = today) {
  const list = jobsFor(state, d, today);
  const open = list.filter((j) => !j.done).length;
  return `<section class="card jobs-card">
    <div class="card-head"><p class="eyebrow">Jobs${d === today ? ' today' : ''}</p><span class="small muted">${list.length ? (open ? `${open} to do` : 'all done ✓') : ''}</span></div>
    <form class="job-add" id="job-quick" data-date="${d}" autocomplete="off">
      <input class="input" name="text" placeholder="Add a job… “Call ward 4 at 2pm, urgent”" aria-label="Add a job">
      <button class="btn btn-primary" type="submit" aria-label="Add job">＋</button>
    </form>
    ${list.length ? `<ul class="jobs">${list.map((j) => jobRow(j, d)).join('')}</ul>${open > 1 ? '<p class="small muted jobs-hint">Hold a job to drag it up or down.</p>' : ''}`
      : '<p class="small muted">Quick things for today, at work or at home. No time slot needed: tick them off whenever.</p>'}
  </section>`;
}

// ---------- Today ----------
function needsYou(now) {
  const review = reviewItems(state, today, now);
  const tomorrow = D.addDays(today, 1);
  const tight = state.tasks.filter((t) => !t.archived && t.unplaced > 0 && t.deadline <= tomorrow);
  const clashes = clashesOn(state, today, calEvents()).filter((c) => c.item.end > now);
  const missing = state.habits.filter((h) => h.missing?.includes(today) && !h.log?.[today]);
  const n = review.length + tight.length + clashes.length + missing.length;
  if (!n) return '';
  const rv = review.map((r) => {
    const d = r.kind === 'task' ? r.block.date : r.date;
    const label = r.kind === 'task' ? r.task.name : r.habit.name;
    const id = r.kind === 'task' ? r.block.id : `${r.habit.id}|${r.date}`;
    const s = r.kind === 'task' ? r.block : r.slot;
    return `<div class="rv" style="${tint(r.kind === 'task' ? r.task.id : r.habit.id)}">
      <button class="rv-open" data-act="ag-open" data-k="${r.kind}" data-id="${esc(r.kind === 'task' ? r.block.id : r.habit.id)}" data-date="${d}"><b>${esc(label)}</b><small>Wasn’t ticked · ${D.fmtDay(d, today)} ${hhmm(s.start)} · ${s.end - s.start} min${r.kind === 'task' ? ` · due ${D.fmtDay(r.task.deadline, today).toLowerCase()}` : ''}</small></button>
      <div class="acts">
        <button class="btn btn-sm" data-act="rv-done" data-k="${r.kind}" data-id="${esc(id)}">✓ Did it</button>
        ${r.kind === 'task' ? `<button class="btn btn-sm" data-act="rv-later" data-id="${esc(id)}">Reschedule</button>` : ''}
        <button class="btn btn-sm btn-quiet" data-act="rv-drop" data-k="${r.kind}" data-id="${esc(id)}">${r.kind === 'task' ? 'Drop' : 'Skip'}</button>
      </div></div>`;
  });
  const tt = tight.map((t) => `<div class="rv tight" style="${tint(t.id)}">
      <button class="rv-open" data-act="open-task" data-id="${t.id}"><b>${esc(t.name)}</b><small><span class="warn">${D.fmtMinutes(t.unplaced)} doesn’t fit</span> · due ${D.fmtDay(t.deadline, today).toLowerCase()} · tap to change</small></button>
      <div class="acts">
        <button class="btn btn-sm" data-act="ob-done" data-id="${t.id}">✓ Did it</button>
        <button class="btn btn-sm" data-act="ob-job" data-id="${t.id}" title="No slot needed: do it whenever, at work or at home">Make it a job</button>
        <button class="btn btn-sm" data-act="ob-later" data-id="${t.id}">Due ${D.fmtDay(D.addDays(t.deadline < today ? today : t.deadline, 1), today).toLowerCase()}</button>
        <button class="btn btn-sm btn-quiet" data-act="ob-drop" data-id="${t.id}">Drop</button>
      </div></div>`);
  const cl = clashes.map(({ item, with: w }) => `<div class="rv" style="${item.kind === 'task' ? tint(item.task.id) : item.kind === 'habit' ? tint(item.habit.id) : '--c:var(--muted)'}">
      <button class="rv-open" data-act="ag-open" data-k="${item.kind}" data-id="${esc(item.kind === 'task' ? item.block.id : item.habit.id)}" data-date="${today}"><b>${esc(item.label)}</b><small><span class="warn">⚠ overlaps ${esc(w.label)}</span> · ${hhmm(item.start)}–${hhmm(item.end)}</small></button>
      <div class="acts"><button class="btn btn-sm" data-act="clash-move" data-k="${item.kind}" data-id="${esc(item.kind === 'task' ? item.block.id : item.kind === 'habit' ? `${item.habit.id}|${today}` : item.job.id)}">Find another time</button></div></div>`);
  const ms = missing.map((h) => `<div class="rv" style="${tint(h.id)}">
      <div><b>${esc(h.name)}</b><small>No free ${h.minutes} min today</small></div>
      <div class="acts"><button class="btn btn-sm" data-act="habit-place" data-id="${h.id}" data-date="${today}">Pick a time</button><button class="btn btn-sm btn-quiet" data-act="habit-skip" data-id="${h.id}" data-date="${today}">Skip today</button></div></div>`);
  return `<section class="card review-card">
      <div><p class="eyebrow">Needs a decision</p><h2>${n === 1 ? '1 thing' : `${n} things`}</h2></div>
      ${[...tt, ...rv, ...cl, ...ms].join('')}
      ${tight.length ? '<p class="small muted">“Make it a job” moves it to your Jobs list: no slot, just tick it off when it’s done, even at work.</p>' : ''}
    </section>`;
}

function renderToday() {
  const now = nowMin();
  const all = itemsOn(state, today, calEvents());
  const items = all.filter((i) => i.kind !== 'allday');
  const allday = all.filter((i) => i.kind === 'allday');
  const nextIdx = items.findIndex((i) => ['task', 'habit', 'job'].includes(i.kind) && !isDone(i) && i.end > now);
  const shifts = items.filter((i) => i.kind === 'event');
  const plan = items.filter((i) => i.kind === 'task' || i.kind === 'habit');
  const openPlan = plan.filter((i) => !isDone(i)).length;
  const openJobs = jobsFor(state, today, today).filter((j) => !j.done).length;
  const sub = [
    shifts.length ? `${shifts.map((s) => s.label).join(', ')} till ${hhmm(Math.max(...shifts.map((s) => s.end)))}` : '',
    allday.map((a) => a.label).join(', '),
    openJobs ? `${openJobs} ${openJobs === 1 ? 'job' : 'jobs'}` : '',
    openPlan ? `${openPlan} planned` : plan.length ? 'plan done ✓' : '',
  ].filter(Boolean).join(' · ');

  const agenda = items.length ? `<ul class="agenda">${items.map((it, i) => {
    const done = isDone(it);
    const fixed = it.kind === 'event' || it.kind === 'busy' || it.kind === 'rest';
    if (fixed) return `<li class="ag-shift"><span>${hhmm(it.start)}–${hhmm(it.end)}</span><b>${esc(it.label)}</b><small>${it.kind === 'rest' ? 'kept free after nights' : it.kind === 'busy' ? 'busy' : 'rota'}</small></li>`;
    const meta = it.kind === 'task' ? `${partOf(it.task, it.block)} · due ${D.fmtDay(it.task.deadline, today).toLowerCase()}${it.block.pinned ? ` · ${PIN}` : ''}${!done && it.end <= now ? ' · time passed' : ''}`
      : it.kind === 'job' ? `job${it.job.where ? ` · ${WHERE[it.job.where].toLowerCase()}` : ''}` : isAnytime(it.habit) ? 'anytime habit' : 'habit';
    const st = it.kind === 'task' ? tint(it.task.id) : it.kind === 'habit' ? tint(it.habit.id) : '--c:var(--muted)';
    return `<li class="ag ${it.kind} ${done ? 'is-done' : ''} ${i === nextIdx ? 'is-next' : ''}" style="${st}">
      <span class="t">${hhmm(it.start)}<small>${hhmm(it.end)}</small></span>
      ${tickBtn(it, today)}
      <button class="ag-body" data-act="ag-open" data-k="${it.kind}" data-id="${esc(it.kind === 'task' ? it.block.id : it.kind === 'habit' ? it.habit.id : it.job.id)}" data-date="${today}"><b>${esc(it.label)}</b><span class="meta">${meta}${i === nextIdx ? ' · next up' : ''}</span></button>
      ${it.kind !== 'job' && !done ? `<button class="play" data-act="start-timer" data-k="${it.kind}" data-id="${it.kind === 'task' ? it.block.id : it.habit.id}" aria-label="Start a timer for ${esc(it.label)}">▶</button>` : '<span></span>'}
    </li>`;
  }).join('')}</ul>` : '';
  const planCard = `<section class="card plan-card"><div class="card-head"><p class="eyebrow">Plan</p><button class="btn-text small" data-act="add-task" data-mode="task">＋ Task</button></div>
    ${agenda || '<p class="small muted">Nothing planned. Your jobs are on the list.</p>'}
    ${plan.length ? '<p class="small muted">Times are suggestions. Start anything with ▶ whenever you like.</p>' : ''}</section>`;

  const soon = state.tasks.filter((t) => !t.archived && t.deadline > today && (taskLeft(t) > 0 || visibleBlocks(t).some((b) => !b.done)))
    .sort((a, b) => a.deadline.localeCompare(b.deadline)).slice(0, 4);
  const soonCard = soon.length ? `<section class="card"><div class="card-head"><p class="eyebrow">Coming up</p><a class="btn-text small" href="#tasks">All →</a></div>${soon.map(taskRow).join('')}</section>` : '';
  const target = state.settings.gymTarget || 3;
  const g = gymStreak(state, today, target);

  return `<header class="page-head"><div><p class="eyebrow">${D.fmtLong(today)}</p><h1>Today</h1>${sub ? `<p class="lede">${esc(sub)}</p>` : ''}</div>
      <button class="btn btn-primary" data-act="add-task">＋ Add</button></header>
    <div class="today-grid">
      <div class="col-main">
        <div class="o-need">${needsYou(now)}</div>
        <div class="o-plan">${planCard}</div>
      </div>
      <div class="col-side">
        <div class="o-jobs">${jobsCard(today)}</div>
        <div class="o-check"><section class="card"><div class="card-head"><p class="eyebrow">Check-in</p><a class="btn-text small" href="#progress">Habits →</a></div>${checkins(today)}<p class="small muted">Tap when done, hold to skip today · Gym ${g.thisWeek} of ${target} this week${g.weeks ? ` · ${g.weeks}-week streak` : ''}</p></section></div>
        <div class="o-meter">${meterCard({ state, today, nowMin: now })}</div>
        <div class="o-soon">${soonCard}</div>
      </div>
    </div>`;
}

function taskRow(t) {
  const next = visibleBlocks(t).filter((b) => !b.done && !isPast(b, today, nowMin())).sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start)[0];
  const doneMin = taskDoneMinutes(t);
  const warn = t.unplaced ? `<span class="warn">${D.fmtMinutes(t.unplaced)} doesn’t fit yet</span>` : t.overdue ? '<span class="warn">deadline passed</span>' : '';
  return `<button class="trow" data-act="open-task" data-id="${t.id}" style="${tint(t.id)}">
    <span class="top"><span>${esc(t.name)}${t.priority === 'high' ? ' <span class="badge">High</span>' : ''}</span><span>${D.fmtDay(t.deadline, today)}</span></span>
    <span class="bar"><span style="width:${percent(t)}%"></span></span>
    <span class="m"><span>${D.fmtMinutes(doneMin)} of ${D.fmtMinutes(t.totalMinutes)}</span><span>${warn || (next ? `next: ${D.fmtDay(next.date, today)} ${hhmm(next.start)}${next.pinned ? ` ${PIN}` : ''}` : doneMin >= t.totalMinutes ? 'done ✓' : '')}</span></span>
  </button>`;
}

// ---------- Week ----------
const H0 = 6 * 60; // the calendar shows 06:00 to midnight
const H1 = 24 * 60;
const ppm = () => (window.matchMedia('(min-width: 900px)').matches ? 0.95 : 0.8); // pixels per minute
const phone = () => window.matchMedia('(max-width: 600px)').matches;

function weekDays() {
  const start = ui.weekStart || D.weekStart(today);
  return Array.from({ length: 7 }, (_, i) => D.addDays(start, i));
}

/** Side-by-side lanes for blocks that overlap each other; fixed time (shifts) sits behind. */
function lanes(items) {
  const moving = items.filter((i) => !['event', 'busy', 'rest'].includes(i.kind));
  const fixed = items.filter((i) => ['event', 'busy', 'rest'].includes(i.kind));
  const groups = [];
  for (const it of moving.sort((a, b) => a.start - b.start || b.end - a.end)) {
    const g = groups.find((x) => it.start < x.end);
    if (g) { g.items.push(it); g.end = Math.max(g.end, it.end); } else groups.push({ items: [it], end: it.end });
  }
  for (const g of groups) {
    const ends = [];
    for (const it of g.items) {
      let lane = ends.findIndex((e) => e <= it.start);
      if (lane < 0) { lane = ends.length; ends.push(0); }
      ends[lane] = it.end;
      it.lane = lane;
    }
    for (const it of g.items) it.lanes = ends.length;
  }
  // a block on top of a shift is drawn inset, so the shift still shows beside it
  for (const it of moving) it.onFixed = fixed.some((f) => it.start < f.end && it.end > f.start);
  return items;
}

function renderWeek() {
  const days = weekDays();
  const k = ppm();
  const y = (m) => Math.round((m - H0) * k);
  const now = nowMin();
  const first = D.fromStr(days[0]);
  const last = D.fromStr(days[6]);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const range = `${first.getDate()}${first.getMonth() !== last.getMonth() ? ` ${months[first.getMonth()]}` : ''} – ${last.getDate()} ${months[last.getMonth()]}`;
  const dues = {};
  for (const t of state.tasks) if (taskLeft(t) || visibleBlocks(t).some((b) => !b.done)) (dues[t.deadline] ||= []).push(t);
  const small = phone();
  const heads = days.map((d) => {
    const allday = calEvents().filter((e) => e.date === d && e.allDay);
    const due = dues[d] || [];
    const missing = state.habits.filter((h) => h.missing?.includes(d) && !h.log?.[d]);
    const jobsN = (state.jobs || []).filter((j) => j.date === d && j.at == null && !j.done).length;
    const show = small ? [] : due.slice(0, due.length > 3 ? 2 : 3);
    return `<div class="wh ${d === today ? 'is-today' : ''}">
      <span class="wd">${SHORT_DAY[D.weekday(d)]}</span><span class="wn">${D.fromStr(d).getDate()}</span>
      ${show.map((t) => `<span class="due" style="${tint(t.id)}" title="Due: ${esc(t.name)}">⚑ ${esc(t.name)}</span>`).join('')}
      ${due.length > show.length ? `<span class="due more" title="${esc(due.map((t) => t.name).join(', '))}">⚑ ${show.length ? '+' : ''}${due.length - show.length}${show.length ? '' : ' due'}</span>` : ''}
      ${jobsN ? `<span class="allday">${jobsN} ${jobsN === 1 ? 'job' : 'jobs'}</span>` : ''}
      ${allday.map((a) => `<span class="allday">${esc(a.title)}</span>`).join('')}
      ${missing.map((h) => `<button class="ghost" style="${tint(h.id)}" data-act="habit-place" data-id="${h.id}" data-date="${d}" title="No free ${h.minutes} min: tap to pick a time">${esc(h.name)}: no room</button>`).join('')}
    </div>`;
  }).join('');
  const hours = [];
  for (let h = H0 + 60; h < H1; h += 60) hours.push(`<span class="wh-hour" style="top:${y(h)}px">${hhmm(h)}</span>`);
  const lines = hours.map((_, i) => `<div class="wline" style="top:${y(H0 + 60 * (i + 1))}px"></div>`).join('');
  let firstUp = Infinity;
  let firstDay = null;
  const cols = days.map((d) => {
    const items = lanes(itemsOn(state, d, calEvents()).filter((i) => i.kind !== 'allday'));
    const clashes = new Set(clashesOn(state, d, calEvents()).map((c) => c.item.block || c.item.slot || c.item.job));
    const blocks = items.map((it) => {
      const top = y(Math.max(H0, it.start));
      const h = Math.max(16, y(Math.min(H1, it.end)) - top);
      const fixed = it.kind === 'event' || it.kind === 'busy' || it.kind === 'rest';
      const done = isDone(it);
      const missed = !fixed && !done && (d < today || (d === today && it.end <= now));
      // the first thing still to come (chronologically) is where the week opens
      if (!fixed && !done && !missed && d >= today && (firstDay === null || firstDay === d)) { firstDay = d; firstUp = Math.min(firstUp, it.start); }
      const clash = !missed && clashes.has(it.block || it.slot || it.job);
      const st = it.kind === 'task' ? tint(it.task.id) : it.kind === 'habit' ? tint(it.habit.id) : it.kind === 'job' ? '--c:var(--muted)' : '';
      const id = it.kind === 'task' ? it.block.id : it.kind === 'habit' ? `${it.habit.id}|${d}` : it.kind === 'job' ? it.job.id : it.kind === 'busy' ? `busy|${d}|${it.id}` : '';
      const time = `${hhmm(it.start)}–${hhmm(it.end)}`;
      const sub = it.kind === 'task' ? `${time} · ${partOf(it.task, it.block)}` : time;
      // position: lanes split the width; a block over a shift is inset from the left
      const inset = !fixed && it.onFixed ? (small ? 12 : 24) : 0;
      const w = (100 - inset) / (it.lanes || 1);
      const pos = fixed ? '' : `left:calc(${inset + w * (it.lane || 0)}% + 2px);right:auto;width:calc(${w}% - 4px);`;
      const tiny = h < 30;
      return `<div class="wb ${fixed ? `fixed ${it.kind}` : it.kind} ${done ? 'is-done' : ''} ${missed ? 'is-missed' : ''} ${clash ? 'clash' : ''} ${tiny ? 'tiny' : ''}" style="top:${top}px;height:${h}px;${pos}${st}"
        ${fixed && it.kind !== 'busy' ? '' : `data-block="${esc(id)}" data-kind="${it.kind}" data-date="${d}" tabindex="0" role="button"`}
        title="${esc(it.label)} · ${time}${clash ? ' · overlaps a shift' : ''}" aria-label="${esc(it.label)}, ${sub}">
        <b>${clash ? '⚠ ' : done ? '✓ ' : ''}${esc(it.label)}${tiny ? ` <small>${missed ? 'did you?' : hhmm(it.start)}</small>` : ''}</b>${tiny ? '' : `<small>${missed ? 'Did you do it?' : sub}</small>`}${!tiny && (it.block?.pinned || it.slot?.pinned) ? `<span class="pin">${PIN}</span>` : ''}
        ${it.kind === 'task' && !done && !tiny ? '<span class="wb-resize" data-resize="1"></span>' : ''}
      </div>`;
    }).join('');
    return `<div class="wcol ${d === today ? 'is-today' : ''}" data-date="${d}">${blocks}${d === today && now > H0 ? `<div class="wnow" style="top:${y(now)}px"></div>` : ''}</div>`;
  }).join('');
  // open the week at what's next today, or else the first thing still to come
  ui.weekFirst = firstUp === Infinity ? 8 * 60 : firstUp;
  return `<header class="page-head week-head"><div><h1>${days.includes(today) ? 'This week' : 'Week'}</h1><p class="lede">${range}</p></div>
      <div class="row">
        <button class="icon-btn" data-act="week-nav" data-v="-1" aria-label="Previous week">‹</button>
        <button class="btn btn-sm" data-act="week-nav" data-v="0">Today</button>
        <button class="icon-btn" data-act="week-nav" data-v="1" aria-label="Next week">›</button>
        <button class="icon-btn" data-act="calendars" aria-label="Calendars and hours" title="Calendars and hours">🗓</button>
        <button class="btn btn-primary btn-sm" data-act="add-task">＋ Add</button>
      </div></header>
    ${!(state.settings.calendars || []).length ? '<div class="note"><p>Add your Patchwork rota link (🗓) and your shifts block out your week automatically.</p></div>' : ''}
    <section class="wk card">
      <div class="wk-scroll" id="week-scroll">
        <div class="week-inner">
          <div class="wheads"><span></span>${heads}</div>
          <div class="wgrid" style="height:${y(H1)}px"><div class="whours">${hours.join('')}</div>${lines}${cols}</div>
        </div>
      </div>
    </section>
    <p class="small muted hint">Drag a block to move it (it’s pinned there) · tap empty space to add a busy time · ⚠ means it sits on a shift</p>`;
}

// ---------- Tasks ----------
function renderTasks() {
  const open = state.tasks.filter((t) => !t.archived && (taskLeft(t) > 0 || visibleBlocks(t).some((b) => !b.done))).sort((a, b) => a.deadline.localeCompare(b.deadline));
  const finished = state.tasks.filter((t) => !open.includes(t));
  const jobs = (state.jobs || []).filter((j) => !j.done && j.date > today).sort((a, b) => a.date.localeCompare(b.date) || (a.at ?? 9999) - (b.at ?? 9999));
  const byDay = {};
  for (const j of jobs) (byDay[j.date] ||= []).push(j);
  const doneJobs = (state.jobs || []).filter((j) => j.done).sort((a, b) => (b.doneOn || b.date).localeCompare(a.doneOn || a.date)).slice(0, 30);
  return `<header class="page-head"><div><h1>Tasks and jobs</h1><p class="lede">Jobs are quick things for a day. Tasks are bigger: split into blocks and placed before the deadline.</p></div>
      <button class="btn btn-primary" data-act="add-task">＋ Add</button></header>
    <div class="today-grid">
      <div class="col-main">
        <section class="card"><div class="card-head"><p class="eyebrow">Tasks</p><button class="btn-text small" data-act="add-task" data-mode="task">＋ Task</button></div>${open.length ? open.map(taskRow).join('') : '<p class="small muted">No tasks waiting. Nice and clear.</p>'}</section>
        ${finished.length ? `<details class="card finished"><summary>Finished tasks (${finished.length})</summary>${finished.map(taskRow).join('')}</details>` : ''}
      </div>
      <div class="col-side">
        ${jobsCard(today)}
        ${Object.keys(byDay).length ? `<section class="card"><p class="eyebrow">Jobs coming up</p>${Object.entries(byDay).map(([d, list]) => `<p class="job-day">${D.fmtDay(d, today)}</p><ul class="jobs">${list.map((j) => jobRow(j, d)).join('')}</ul>`).join('')}</section>` : ''}
        ${doneJobs.length ? `<details class="card finished"><summary>Done jobs (${doneJobs.length})</summary><ul class="jobs">${doneJobs.map((j) => jobRow(j)).join('')}</ul></details>` : ''}
      </div>
    </div>
    <p class="small muted">Habits (gym, your course) are in Progress.</p>`;
}

// ---------- Add: a job or a task ----------
function taskDraft(over = {}) {
  return { mode: 'job', id: uid(), name: '', deadline: D.addDays(today, 7), totalMinutes: 120, minBlock: 30, maxBlock: 120, priority: 'normal',
    when: 'auto', day: today, at: '', length: 30, jobDate: today, jobAt: '', jobMinutes: 15, where: '', ...over };
}

/** Where a task would go, worked out on a copy (nothing is saved). */
function previewBlocks(draft) {
  const copy = JSON.parse(JSON.stringify(state));
  const existing = copy.tasks.find((t) => t.id === draft.id);
  const t = { ...(existing || { blocks: [] }), ...draft, blocks: existing ? existing.blocks.filter((b) => b.done || b.pinned) : [] };
  copy.tasks = [...copy.tasks.filter((x) => x.id !== draft.id), t];
  reflow(copy, today, nowMin(), calEvents());
  return copy.tasks.find((x) => x.id === draft.id);
}

const dayChips = (act, value) => {
  const t1 = D.addDays(today, 1);
  return `<div class="row day-pick">${seg(act, value === today ? 'today' : value === t1 ? 'tomorrow' : 'other', [['today', 'Today'], ['tomorrow', 'Tomorrow'], ['other', 'Another day']])}
    ${value !== today && value !== t1 ? `<input class="input" type="date" name="${act === 'j-day' ? 'jobDate' : 'day'}" value="${value}" aria-label="Day">` : ''}</div>`;
};

function addSheet() {
  const e = ui.editing;
  const isJob = e.mode === 'job';
  const existingJob = isJob && jobById(e.id);
  const existingTask = !isJob && taskById(e.id);
  const isNew = !existingJob && !existingTask;
  const title = isNew ? 'Add' : isJob ? 'Edit job' : 'Edit task';
  const mic = SR ? `<button type="button" class="mic-sm" data-act="t-mic" aria-pressed="${ui.listening}" aria-label="Dictate">${MIC}</button>` : '';
  const kind = isNew ? `<div class="kind-pick">${seg('t-mode', e.mode, [['job', 'Job'], ['task', 'Task']])}
      <p class="small muted">${isJob ? 'A quick thing for a day, at work or at home. No time slot needed.' : 'Something bigger with a deadline. It’s split into blocks and placed around your shifts.'}</p></div>` : '';
  let body;
  if (isJob) {
    body = `<label class="field">What
        <span class="with-mic"><input class="input" id="t-name" name="name" value="${esc(e.name)}" placeholder="e.g. Submit ISCP for Miss P" autocomplete="off">${mic}</span></label>
      <div class="field">Day${dayChips('j-day', e.jobDate)}</div>
      <div class="two">
        <div class="field">Where${seg('t-set', e.where || '', [['', 'Anywhere'], ['work', 'Work'], ['home', 'Home']], 'data-k="where"')}</div>
        <div class="field">Time${seg('t-set', e.jobAt ? 'set' : 'any', [['any', 'Whenever'], ['set', 'At a time']], 'data-k="jobTime"')}</div>
      </div>
      <div class="field">How urgent${seg('t-set', e.pri || '', [['red', '<i class="pri-dot red"></i>Urgent'], ['amber', '<i class="pri-dot amber"></i>Soon'], ['green', '<i class="pri-dot green"></i>Can wait'], ['', 'No colour']], 'data-k="pri"')}</div>
      ${e.jobAt ? `<div class="two">
        <label class="field">At<input class="input" type="time" name="jobAt" id="j-at" value="${e.jobAt}"></label>
        <label class="field">Takes<select class="input" name="jobMinutes" id="j-min">${JOB_LENS.map((m) => `<option value="${m}" ${+e.jobMinutes === m ? 'selected' : ''}>${D.fmtMinutes(m)}</option>`).join('')}</select></label></div>
        <p class="small muted">It shows on the calendar at that time, and tasks are placed around it.</p>` : ''}`;
  } else {
    const fixed = e.when === 'fixed';
    const p = !fixed && e.name.trim() && e.deadline && e.totalMinutes ? previewBlocks(e) : null;
    const blocks = p ? visibleBlocks(p).filter((b) => !b.done) : [];
    body = `<label class="field">What
        <span class="with-mic"><input class="input" id="t-name" name="name" value="${esc(e.name)}" placeholder="e.g. Prepare MDT presentation" autocomplete="off">${mic}</span>
        <span class="small muted" style="font-weight:600">Tip: say it all, e.g. “ST3 application by Wednesday, about 3 hours”.</span></label>
      <div class="field">When${seg('t-set', e.when, [['auto', 'Find time for me'], ['fixed', 'I’ll pick the time']], 'data-k="when"')}</div>
      ${fixed ? `<div class="field">Day${dayChips('t-day', e.day)}</div>
        <div class="two">
          <label class="field">Start<input class="input" type="time" name="at" id="t-at" value="${e.at || hhmm(Math.min(22 * 60, Math.ceil((nowMin() + 15) / 15) * 15))}"></label>
          <label class="field">Takes<select class="input" name="length" id="t-len">${minuteOptions([5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240], +e.length)}</select></label>
        </div>
        <div class="field">Priority${seg('t-set', e.priority, [['normal', 'Normal'], ['high', 'High']], 'data-k="priority"')}</div>
        <p class="small muted">${isNew ? 'It’s pinned there. Nothing moves it except you.' : 'What’s left of it goes there, pinned. Work already done is kept.'}</p>`
      : `<div class="three">
          <label class="field">Due<input class="input" id="t-deadline" name="deadline" type="date" value="${e.deadline}"></label>
          <label class="field">Total time<select class="input" id="t-total" name="totalMinutes">${minuteOptions(TOTALS, e.totalMinutes)}</select></label>
          <div class="field">Priority${seg('t-set', e.priority, [['normal', 'Normal'], ['high', 'High']], 'data-k="priority"')}</div>
        </div>
        <div class="two">
          <label class="field">Shortest block<select class="input" id="t-min" name="minBlock">${minuteOptions([5, 10, 15, 30, 45, 60], e.minBlock)}</select></label>
          <label class="field">Longest block<select class="input" id="t-max" name="maxBlock">${minuteOptions([15, 30, 45, 60, 90, 120, 180], e.maxBlock)}</select></label>
        </div>
        ${p ? `<div class="preview"><p class="eyebrow">${isNew ? 'It will go here' : 'Planned'} (drag any of them later)</p>
          ${blocks.map((b) => `<span class="pv" style="${tint(e.id)}"><i></i>${D.fmtDay(b.date, today)} · ${hhmm(b.start)}–${hhmm(b.end)}${b.pinned ? ` ${PIN}` : ''}</span>`).join('') || '<span class="small muted">Nothing left to place.</span>'}
          ${p.unplaced ? `<div class="note note-warm"><p>${D.fmtMinutes(p.unplaced)} doesn’t fit before ${D.fmtDay(e.deadline, today)}. Try a later date, pick a time yourself, or make it a job.</p></div>` : ''}</div>` : ''}`}`;
  }
  const del = isNew ? '<span></span>' : ui.confirmDelete
    ? `<span class="row"><span class="small">Delete “${esc(e.name)}”?</span><button type="button" class="btn btn-sm" data-act="task-delete">Delete</button><button type="button" class="btn-text" data-act="task-keep">Keep</button></span>`
    : `<span class="row">${existingJob && !existingJob.done ? '<button type="button" class="btn-text" data-act="job-tomorrow">Move to tomorrow</button>' : ''}${existingTask && taskDoneMinutes(existingTask) < existingTask.totalMinutes ? `<button type="button" class="btn-text" data-act="ob-done" data-id="${existingTask.id}">✓ Did it all</button>` : ''}<button type="button" class="btn-text" data-act="task-ask-delete">Delete</button></span>`;
  openSheet(`${sheetHead(title)}
    <form id="task-form" class="stack">
      ${kind}${body}
      <div class="row" style="justify-content:space-between">${del}
        <span class="row"><button type="button" class="btn" data-close>Cancel</button><button class="btn btn-primary" type="submit">${isNew ? (isJob ? 'Add job' : e.when === 'fixed' ? 'Add at that time' : 'Add to my week') : 'Save'}</button></span>
      </div>
    </form>`, !isJob);
}

function saveTaskDraft() {
  const e = ui.editing;
  if (!e.name.trim()) return toast('Give it a name first.');
  if (e.mode === 'job') {
    const existing = jobById(e.id);
    const data = { text: e.name.trim(), date: e.jobDate || today, where: e.where || undefined, pri: e.pri || undefined, at: e.jobAt ? toMin(e.jobAt) : undefined, minutes: e.jobAt ? +e.jobMinutes : existing?.minutes };
    if (existing) Object.assign(existing, data);
    else (state.jobs ||= []).push({ id: e.id, ...data, createdAt: today });
    for (const k of ['where', 'pri', 'at', 'minutes']) if (data[k] === undefined) delete (existing || jobById(e.id))[k];
    reflowNow();
    closeSheet();
    toast(existing ? 'Saved.' : `Job added${data.date !== today ? ` for ${D.fmtDay(data.date, today).toLowerCase()}` : ''}.`);
    return;
  }
  const existing = taskById(e.id);
  if (e.when === 'fixed' && existing) {
    // put what's left at a time you choose: unticked blocks go, done work stays
    const start = toMin(e.at || hhmm(Math.ceil((nowMin() + 15) / 15) * 15));
    const len = +e.length || 30;
    if (start + len > 24 * 60) return toast('That runs past midnight. Pick an earlier start.');
    existing.name = e.name.trim();
    existing.priority = e.priority;
    existing.blocks = (existing.blocks || []).filter((b) => b.done || b.untimed);
    existing.blocks.push({ id: `${existing.id}-${e.day}-${start}`, date: e.day, start, end: start + len, pinned: true });
    existing.totalMinutes = taskDoneMinutes(existing) + len;
    if (existing.deadline < e.day) existing.deadline = e.day;
    existing.minBlock = Math.min(existing.minBlock || 30, len);
    reflowNow();
    closeSheet();
    toast(`Moved: ${D.fmtDay(e.day, today)} ${hhmm(start)}–${hhmm(start + len)}.`);
    return;
  }
  if (e.when === 'fixed' && !existing) {
    const start = toMin(e.at || hhmm(Math.ceil((nowMin() + 15) / 15) * 15));
    const len = +e.length || 30;
    if (start + len > 24 * 60) return toast('That runs past midnight. Pick an earlier start.');
    state.tasks.push({ id: e.id, name: e.name.trim(), deadline: e.day, totalMinutes: len, minBlock: Math.min(30, len), maxBlock: Math.max(len, 30), priority: e.priority, createdAt: today, tint: nextTint(),
      blocks: [{ id: `${e.id}-${e.day}-${start}`, date: e.day, start, end: start + len, pinned: true }] });
    reflowNow();
    closeSheet();
    toast(`Added: ${D.fmtDay(e.day, today)} ${hhmm(start)}–${hhmm(start + len)}.`);
    return;
  }
  if (!e.deadline) return toast('Pick a due date.');
  const data = { name: e.name.trim(), deadline: e.deadline, totalMinutes: +e.totalMinutes, minBlock: +e.minBlock, maxBlock: Math.max(+e.minBlock, +e.maxBlock), priority: e.priority };
  if (existing) Object.assign(existing, data);
  else state.tasks.push({ id: e.id, ...data, createdAt: today, tint: nextTint(), blocks: [] });
  reflowNow();
  const t = taskById(e.id);
  closeSheet();
  toast(t.unplaced ? `Saved. ${D.fmtMinutes(t.unplaced)} doesn’t fit before the deadline yet.` : existing ? 'Saved. Your week has been re-fitted.' : 'Added to your week.');
}

// ---------- a block: tap for options ----------
function clashNote(date, ref) {
  const c = clashesOn(state, date, calEvents()).find((x) => (x.item.block || x.item.slot || x.item.job) === ref);
  return c ? `<div class="note note-warm"><p>⚠ This sits on top of ${esc(c.with.label)} (${hhmm(c.with.start)}–${hhmm(c.with.end)}).</p></div>` : '';
}
function blockSheet(id, kind, date) {
  if (kind === 'task') {
    const { t, b } = findBlock(id);
    if (!t) return;
    openSheet(`${sheetHead(esc(t.name))}
      <p class="lede">${D.fmtLong(b.date)}, ${hhmm(b.start)}–${hhmm(b.end)} · ${partOf(t, b)} · due ${D.fmtDay(t.deadline, today)}</p>
      ${!b.done ? clashNote(b.date, b) : ''}
      <div class="stack">
        <button class="btn btn-primary" data-act="block-tick" data-id="${b.id}">${b.done ? 'Not done after all' : '✓ Mark done'}</button>
        ${!b.done ? `<button class="btn" data-act="start-timer" data-k="task" data-id="${b.id}">▶ Start a ${b.end - b.start}-minute timer</button>` : ''}
        ${b.pinned && !b.done ? `<button class="btn" data-act="block-unpin" data-id="${b.id}">Let it move again (unpin)</button>` : ''}
        ${!b.done ? `<button class="btn" data-act="block-later" data-id="${b.id}">Not then: find another time</button>` : ''}
        ${timeEdit('block-move', b.id, b.date, b.start, b.end - b.start)}
        <button class="btn-text" data-act="open-task" data-id="${t.id}">Edit the whole task (due date, total time)</button>
      </div>`);
    return;
  }
  if (kind === 'habit') {
    const h = state.habits.find((x) => x.id === id);
    const p = h?.placed?.[date];
    if (!p) return;
    openSheet(`${sheetHead(esc(h.name))}
      <p class="lede">${D.fmtLong(date)}, ${hhmm(p.start)}–${hhmm(p.end)}</p>
      ${!h.log?.[date] ? clashNote(date, p) : ''}
      <div class="stack">
        <button class="btn btn-primary" data-act="habit-tick" data-id="${h.id}" data-date="${date}">${h.log?.[date] ? 'Not done after all' : '✓ Mark done'}</button>
        <button class="btn" data-act="start-timer" data-k="habit" data-id="${h.id}" data-date="${date}">▶ Start a ${p.end - p.start}-minute timer</button>
        ${p.pinned ? `<button class="btn" data-act="clash-move" data-k="habit" data-id="${h.id}|${date}">Let it find a free time</button>` : ''}
        <button class="btn" data-act="habit-skip" data-id="${h.id}" data-date="${date}">Skip this one</button>
        ${timeEdit('habit-move', `${h.id}|${date}`, date, p.start, p.end - p.start)}
      </div>`);
    return;
  }
  if (kind === 'job') { openJob(id); return; }
  if (kind === 'busy') {
    const [, d, bid] = id.split('|');
    const b = state.days[d]?.busy?.find((x) => x.id === bid);
    if (!b) return;
    openSheet(`${sheetHead(esc(b.label))}<p class="lede">${D.fmtLong(d)}, ${hhmm(b.start)}–${hhmm(b.end)}</p>
      <button class="btn" data-act="busy-remove" data-date="${d}" data-id="${bid}">Remove this busy time</button>`);
  }
}
/** Change a block's day, start and length right in its sheet (pinned there). */
function timeEdit(act, id, date, start, len) {
  const lens = [...new Set([5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240, len])].sort((a, b) => a - b);
  return `<div class="time-edit"><p class="eyebrow">Change the time</p>
    <div class="te-row">
      <input class="input" type="date" id="te-date" value="${date}" aria-label="Day">
      <input class="input" type="time" id="te-start" value="${hhmm(start)}" aria-label="Start">
      <select class="input" id="te-len" aria-label="Length">${lens.map((m) => `<option value="${m}" ${m === len ? 'selected' : ''}>${D.fmtMinutes(m)}</option>`).join('')}</select>
      <button class="btn btn-sm" data-act="${act}" data-id="${esc(id)}">Save</button>
    </div></div>`;
}
function openJob(id) {
  const j = jobById(id);
  if (!j) return;
  ui.editing = taskDraft({ mode: 'job', id: j.id, name: j.text, jobDate: j.done ? j.date : j.date < today ? today : j.date, jobAt: j.at != null ? hhmm(j.at) : '', jobMinutes: j.minutes || 15, where: j.where || '', pri: j.pri || '' });
  ui.confirmDelete = false;
  addSheet();
}

// ---------- add a busy time or a habit slot ----------
function busySheet(date = today, from = 18 * 60, habitId = '') {
  const anytime = state.habits;
  openSheet(`${sheetHead('Add to the calendar')}
    <form id="busy-form" class="stack">
      ${seg('busy-kind', ui.busyKind || 'busy', [['busy', 'Busy time'], ['habit', 'A habit']])}
      ${ui.busyKind === 'habit'
        ? (anytime.length ? `<label class="field">Habit<select class="input" name="habit" id="bz-habit">${anytime.map((h) => `<option value="${h.id}" ${h.id === habitId ? 'selected' : ''}>${esc(h.name)} (${h.minutes} min)</option>`).join('')}</select></label>` : '<p class="muted">No habits yet. Add one in Progress.</p>')
        : '<label class="field">What<input class="input" name="label" id="bz-label" placeholder="e.g. Dentist, extra shift, dinner with friends"></label>'}
      <div class="three">
        <label class="field">Day<input class="input" type="date" name="date" id="bz-date" value="${date}"></label>
        <label class="field">From<input class="input" type="time" name="from" id="bz-from" value="${hhmm(from)}"></label>
        ${ui.busyKind === 'habit' ? '<span></span>' : `<label class="field">To<input class="input" type="time" name="to" id="bz-to" value="${hhmm(Math.min(from + 60, 24 * 60 - 1))}"></label>`}
      </div>
      <button class="btn btn-primary" type="submit">Add</button>
      <p class="small muted">${ui.busyKind === 'habit' ? 'It’s pinned where you put it. Drag it later if you like.' : 'Tasks will be placed around it. For regular shifts, add your rota link in Calendars instead. For a quick job at a set time, use ＋ Add → Job.'}</p>
    </form>`);
}

// ---------- Calendars and your hours ----------
function calendarsSheet() {
  const s = state.settings;
  const h = hoursOf(s);
  const links = s.calendars || [];
  const res = state.cal?.results || [];
  const when = state.cal?.fetchedAt ? new Date(state.cal.fetchedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
  const signedIn = Cloud.getStatus().signedIn;
  openSheet(`${sheetHead('Calendars')}
    <div class="stack" style="gap:18px">
      <p class="muted">Busy times from these block your week, so tasks are placed around them. Paste a calendar link (iCal / .ics) from Patchwork, Google Calendar or iCloud.</p>
      ${!signedIn ? '<div class="note note-warm"><p>Sign in to sync first (Settings → Sync across devices). Calendar links are read through your sync account.</p></div>' : ''}
      ${links.map((l, i) => {
        const r = res.find((x) => x.url === l.url);
        return `<div class="cal-row"><span class="dot"></span><span><b>${esc(l.name || 'Calendar')}</b><small>${esc(l.url.replace(/^(\w+:\/\/[^/]+).*/, '$1/…'))}${r ? (r.ok ? ` · ${r.count} events` : ` · couldn’t read it: ${esc(r.error || 'error')}`) : ''}</small></span>
          <button class="btn-text" data-act="cal-remove" data-i="${i}">Remove</button></div>`;
      }).join('')}
      <form id="cal-form" class="stack">
        <div class="two"><label class="field">Name<input class="input" name="name" id="cal-name" placeholder="e.g. Rota" value="${links.length ? '' : 'Rota'}"></label>
        <label class="field">Link<input class="input" name="url" id="cal-url" placeholder="webcal://… or https://….ics" autocomplete="off"></label></div>
        <div class="row"><button class="btn btn-primary btn-sm" type="submit">Add calendar</button>${links.length ? `<button type="button" class="btn btn-sm" data-act="cal-refresh">${ui.calLoading ? 'Checking…' : 'Check now'}</button>` : ''}
        ${when ? `<span class="small muted">Last checked ${when}${state.cal?.error ? ` · ${esc(state.cal.error)}` : ''}</span>` : ''}</div>
        <p class="small muted">In Patchwork: open your rota, look for “Sync to calendar” / “Subscribe”, and copy the link. Shifts are read only; nothing is changed in your calendars.</p>
      </form>
      <div class="stack" style="gap:8px"><span class="field">When tasks can go</span>
        <div class="two">
          <label class="field small">Weekdays from<input class="input" type="time" data-hour="weekdayStart" id="hr-ws" value="${h.weekdayStart}"></label>
          <label class="field small">Weekdays until<input class="input" type="time" data-hour="weekdayEnd" id="hr-we" value="${h.weekdayEnd}"></label>
          <label class="field small">Weekends from<input class="input" type="time" data-hour="weekendStart" id="hr-ss" value="${h.weekendStart}"></label>
          <label class="field small">Sundays until<input class="input" type="time" data-hour="weekendEnd" id="hr-se" value="${h.weekendEnd}"></label>
          <label class="field small">Fri and Sat until<input class="input" type="time" data-hour="friSatEnd" id="hr-fs" value="${h.friSatEnd}"></label>
        </div>
        <label class="check-row"><input type="checkbox" id="hr-night" data-hour="nightRecovery" ${h.nightRecovery ? 'checked' : ''}> After a night shift, keep the day free until 14:00</label>
        <div class="three">
          <label class="field small">Most task time after a long shift (10 h+)<select class="input" id="cap-l" data-cap="capLong"><option value="0" ${(s.capLong ?? 60) === 0 ? 'selected' : ''}>Nothing</option>${minuteOptions([30, 45, 60, 90, 120], s.capLong ?? 60)}</select></label>
          <label class="field small">Most task time on a shorter work day<select class="input" id="cap-w" data-cap="capWork">${minuteOptions([60, 90, 120, 150, 180, 240], s.capWork ?? 120)}</select></label>
          <label class="field small">Most task time on a day off<select class="input" id="cap-o" data-cap="capOff">${minuteOptions([60, 120, 180, 240, 300, 360], s.capOff ?? 180)}</select></label>
        </div>
        <p class="small muted">Habits (gym, physio) and jobs don’t count towards these.</p>
        <p class="small muted">These are only for placing things automatically. You can drag anything to any time.</p>
      </div>
      <button class="btn btn-sm" data-act="export-ics" style="justify-self:start">Add my planned blocks to Apple Calendar (.ics)</button>
    </div>`, true);
}

// ---------- Settings ----------
let appVersion = '…';
function prefsSheet() {
  const s = state.settings;
  openSheet(`${sheetHead('Settings')}
    <div class="stack" style="gap:22px">
      <div class="stack" style="gap:8px"><span class="field">Calendars and your hours</span><button class="btn btn-sm" data-act="calendars" style="justify-self:start">🗓 Rota link and when tasks can go</button></div>
      <div class="two">
        <label class="field">Calories: stay under<input class="input" type="number" inputmode="numeric" min="800" max="6000" step="50" id="p-cal" data-pref="calMax" value="${s.calMax || 1800}"></label>
        <label class="field">Gym sessions a week<select class="input" id="p-gym" data-pref="gymTarget">${[2, 3, 4, 5].map((n) => `<option value="${n}" ${(s.gymTarget || 3) === n ? 'selected' : ''}>${n} or more</option>`).join('')}</select></label>
      </div>
      <div class="stack" style="gap:8px"><span class="field">Plan with Claude</span><button class="btn btn-sm" data-act="claude-setup" style="justify-self:start">${links?.claude ? '✓ Connected · ' : ''}Talk to Claude, and it updates your week here</button></div>
      <div class="stack" style="gap:8px"><span class="field">Apple Health</span><button class="btn btn-sm" data-act="health-setup" style="justify-self:start">${links?.health ? '✓ Connected · ' : ''}Weight, body fat and steps from Apple Health</button></div>
      <div class="stack" style="gap:8px"><span class="field">Garmin</span><button class="btn btn-sm" data-act="garmin-setup" style="justify-self:start">${links?.garmin ? '✓ Connected · ' : ''}Sleep, Body Battery and recovery from Garmin</button></div>
      <div class="stack" style="gap:8px"><span class="field">Body tab: show</span><div class="row">${BODY_TILES.map(([k, label]) => `<button type="button" class="chip" data-act="body-tile" data-k="${k}" aria-pressed="${tileOn(k)}">${label}</button>`).join('')}</div></div>
      <div class="stack" style="gap:8px"><span class="field">Focus timer</span>${focusPanel()}</div>
      ${syncSection()}
      <div class="stack" style="gap:8px"><span class="field">Appearance</span>${seg('pref-theme', s.theme, [['auto', 'Automatic'], ['light', 'Light'], ['dark', 'Dark']])}</div>
      <p class="small muted">Version <span id="app-version">${appVersion}</span></p>
    </div>`);
}

// Body tab tiles (body-tab.js): Garmin's ones start on; steps and weight start off.
const tileOn = (k) => state.settings.bodyTiles?.[k] ?? TILE_DEFAULT[k];

// ---------- habits (managed in Progress) ----------
function habitSheet() {
  const h = ui.editing;
  openSheet(`${sheetHead(h.isNew ? 'New habit' : 'Edit habit')}
    <form id="habit-form" class="stack">
      <label class="field">Habit<input class="input" id="h-name" name="name" value="${esc(h.name)}" placeholder="e.g. Gym, Meta-analysis course"></label>
      <div class="stack" style="gap:6px"><span class="small muted">Area of life</span>
        <div class="days">${AREA_ORDER.map((a) => `<button type="button" class="chip" data-act="h-area" data-v="${a}" aria-pressed="${h.area === a}">${AREAS[a].label}</button>`).join('')}</div></div>
      <label class="field">How long<select class="input" id="h-minutes" name="minutes">${[10, 15, 20, 30, 45, 60, 90].map((m) => `<option value="${m}" ${+h.minutes === m ? 'selected' : ''}>${m} min</option>`).join('')}</select></label>
      <div class="stack" style="gap:6px"><span class="small muted">When</span>
        ${seg('h-when', h.days.length ? 'days' : 'anytime', [['days', 'On set days'], ['anytime', 'Anytime, when I choose']])}
        ${h.days.length ? `<div class="days">${WEEK.map((d) => `<button type="button" class="chip" data-act="h-day" data-v="${d}" aria-pressed="${h.days.includes(d)}">${SHORT_DAY[d]}</button>`).join('')}</div>
          ${seg('h-timed', h.timed ? 'yes' : 'no', [['no', 'Tick it in Check-in'], ['yes', 'Give it a time']])}
          <p class="small muted">${h.timed ? 'It gets a slot on these days, around your rota. Drag it if you like.' : 'It shows in Check-in on these days. Tap it when it’s done; it doesn’t take calendar time.'}</p>`
          : '<p class="small muted">It won’t appear by itself. Add it to a day from the Week (＋ Add → A habit), and it still counts in Progress.</p>'}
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
    id: h.id, name: h.name.trim(), minutes: +h.minutes, days: [...h.days], log: existing?.log || {}, placed: existing?.placed || {},
    area: h.area || 'health', identity: existing?.identity || '', after: existing?.after || '', tiny: existing?.tiny || '',
    since: existing?.since || today, tint: AREAS[h.area || 'health'].tint, timed: !!h.timed || undefined,
  };
  if (existing && existing.timed && !data.timed) data.placed = Object.fromEntries(Object.entries(data.placed).filter(([d]) => d < today || existing.log?.[d]));
  if (existing) Object.assign(existing, data); else state.habits.push(data);
  reflowNow();
  closeSheet();
  toast(existing ? 'Saved.' : data.days.length ? (data.timed ? 'Habit added. It gets a slot on its days.' : 'Habit added. It’s in Check-in on its days.') : 'Habit added. Tick it in Check-in whenever you do it.');
}

// ---------- dictating a task ----------
const SR = typeof window !== 'undefined' && (window.SpeechRecognition || window.webkitSpeechRecognition);
let rec = null;
function toggleMic() {
  if (ui.listening && rec) { rec.stop(); return; }
  try {
    rec = new SR();
    rec.lang = 'en-GB';
    rec.interimResults = true;
    rec.continuous = false;
    rec.onresult = (e) => {
      let txt = '';
      for (const r of e.results) txt += r[0].transcript;
      const box = $('#t-name');
      if (box) box.value = txt;
      if (ui.editing) ui.editing.name = txt;
    };
    rec.onerror = () => toast('The mic isn’t available here. The dictation key on your keyboard works too.');
    rec.onend = () => { ui.listening = false; fillFromWords(); };
    rec.start();
    ui.listening = true;
    $('[data-act="t-mic"]')?.setAttribute('aria-pressed', 'true');
  } catch {
    toast('The mic isn’t available here. The dictation key on your keyboard works too.');
  }
}
// "ST3 application by Wednesday, about 3 hours" fills in the date and the time
function fillFromWords() {
  const e = ui.editing;
  if (!e?.name) return;
  if (e.mode === 'job') {
    const j = parseJob(e.name, today);
    if (j.date == null && j.at == null && !j.where && !j.pri) return;
    if (j.text) e.name = j.text;
    if (j.date) e.jobDate = j.date;
    if (j.at != null) { e.jobAt = hhmm(j.at); if (j.minutes) e.jobMinutes = j.minutes; }
    if (j.where) e.where = j.where;
    if (j.pri) e.pri = j.pri;
    addSheet();
    return;
  }
  const p = parseOne(e.name, today);
  if (!p.deadline && !p.minutes) return;
  if (p.name) e.name = p.name;
  if (p.deadline) e.deadline = p.deadline;
  if (p.minutes) e.totalMinutes = p.minutes;
  if (p.priority === 'high') e.priority = 'high';
  addSheet();
}

// ---------- the week: drag a block to move it (it's pinned there), or its bottom edge to resize ----------
let drag = null;
function weekPoint(e) {
  const cols = [...document.querySelectorAll('.wcol')];
  const col = cols.find((c) => { const r = c.getBoundingClientRect(); return e.clientX >= r.left && e.clientX <= r.right; }) || drag.col;
  const r = col.getBoundingClientRect();
  const min = Math.round(((e.clientY - r.top) / ppm() + H0) / 15) * 15;
  return { col, date: col.dataset.date, min };
}
// Hold a job (about half a second), then drag it up or down to change the order. A normal tap still opens or ticks it.
let jobDrag = null;
document.addEventListener('pointerdown', (e) => {
  const li = e.target.closest('.jobs .jl[data-job]:not(.is-done)');
  if (!li || e.button > 0) return;
  jobDrag = { li, y0: e.clientY, x0: e.clientX, on: false, pid: e.pointerId };
  jobDrag.timer = setTimeout(() => {
    if (!jobDrag) return;
    jobDrag.on = true;
    li.classList.add('lifted');
    li.parentElement.classList.add('reordering');
    navigator.vibrate?.(15);
    try { li.setPointerCapture(e.pointerId); } catch { /* fine without */ }
  }, 450);
});
document.addEventListener('pointermove', (e) => {
  if (!jobDrag) return;
  if (!jobDrag.on) { if (Math.hypot(e.clientX - jobDrag.x0, e.clientY - jobDrag.y0) > 8) { clearTimeout(jobDrag.timer); jobDrag = null; } return; }
  e.preventDefault();
  const { li } = jobDrag;
  const rows = [...li.parentElement.querySelectorAll('.jl[data-job]:not(.is-done)')];
  for (const r of rows) {
    if (r === li) continue;
    const b = r.getBoundingClientRect();
    if (e.clientY < b.top + b.height / 2 && r.compareDocumentPosition(li) & Node.DOCUMENT_POSITION_FOLLOWING) { r.before(li); break; }
    if (e.clientY > b.top + b.height / 2 && li.compareDocumentPosition(r) & Node.DOCUMENT_POSITION_FOLLOWING && r === li.nextElementSibling) { r.after(li); break; }
  }
});
document.addEventListener('touchmove', (e) => { if (jobDrag?.on) e.preventDefault(); }, { passive: false });
function endJobDrag() {
  if (!jobDrag) return;
  clearTimeout(jobDrag.timer);
  const { li, on } = jobDrag;
  jobDrag = null;
  if (!on) return;
  li.classList.remove('lifted');
  li.parentElement.classList.remove('reordering');
  jobHeld = true; // the click that follows the drop shouldn't open the job
  setTimeout(() => { jobHeld = false; }, 400);
  [...li.parentElement.querySelectorAll('.jl[data-job]:not(.is-done)')].forEach((r, i) => { const j = jobById(r.dataset.job); if (j) j.rank = i; });
  persist();
  render();
}
let jobHeld = false;
for (const ev of ['pointerup', 'pointercancel']) document.addEventListener(ev, endJobDrag, true);
document.addEventListener('click', (e) => { if (jobHeld && e.target.closest('.jobs')) { jobHeld = false; e.stopImmediatePropagation(); e.preventDefault(); } }, true);
document.addEventListener('contextmenu', (e) => { if (e.target.closest('.jobs .jl')) e.preventDefault(); });

// Hold a check-in pill (half a second) to skip that habit today; a normal tap still ticks it.
let hold = null;
let held = false;
document.addEventListener('pointerdown', (e) => {
  const el = e.target.closest('[data-hold]');
  if (!el) return;
  held = false;
  clearTimeout(hold);
  el.classList.add('holding');
  hold = setTimeout(() => { held = true; el.classList.remove('holding'); navigator.vibrate?.(15); actions[el.dataset.hold]?.(el); }, 500);
});
for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) document.addEventListener(ev, () => { clearTimeout(hold); document.querySelectorAll('.holding').forEach((x) => x.classList.remove('holding')); }, true);
document.addEventListener('contextmenu', (e) => { if (e.target.closest('[data-hold]')) e.preventDefault(); });
document.addEventListener('click', (e) => { if (held && e.target.closest('[data-hold]')) { held = false; e.stopImmediatePropagation(); e.preventDefault(); } }, true);
document.addEventListener('pointerdown', (e) => {
  const el = e.target.closest('.wb[data-block]');
  if (!el || e.button > 0) return;
  const kind = el.dataset.kind;
  const resize = !!e.target.closest('[data-resize]');
  let start; let end;
  let still = false; // ticked things open on a tap but don't drag
  if (kind === 'task') { const { b } = findBlock(el.dataset.block); if (!b) return; still = !!b.done; start = b.start; end = b.end; }
  else if (kind === 'habit') { const [hid, d] = el.dataset.block.split('|'); const p = state.habits.find((h) => h.id === hid)?.placed?.[d]; if (!p) return; start = p.start; end = p.end; }
  else if (kind === 'job') { const j = jobById(el.dataset.block); if (!j || j.at == null) return; still = !!j.done; start = j.at; end = j.at + (j.minutes || 15); }
  else return; // busy times: a tap opens them (see the click handler)
  drag = { el, kind, still, id: el.dataset.block, resize, top0: el.parentElement.getBoundingClientRect().top, x0: e.clientX, y0: e.clientY, start, end, moved: false, col: el.parentElement, date: el.dataset.date, at: null };
  el.setPointerCapture?.(e.pointerId);
});
document.addEventListener('pointermove', (e) => {
  if (!drag || drag.still) return;
  if (!drag.moved && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 6) return;
  if (!drag.moved) { drag.moved = true; drag.el.classList.add('dragging'); document.body.classList.add('board-dragging'); document.body.dataset.inking = '1'; }
  e.preventDefault();
  const len = drag.end - drag.start;
  const k = ppm();
  if (drag.resize) {
    const end = Math.max(drag.start + 15, Math.min(H1, Math.round((drag.end + (e.clientY - drag.y0) / k) / 15) * 15));
    drag.at = { date: drag.date, start: drag.start, end };
    drag.el.style.height = `${Math.max(18, (end - drag.start) * k)}px`;
  } else {
    const p = weekPoint(e);
    // keep the point you grabbed under your finger
    const offset = Math.round(((drag.y0 - drag.top0) / k + H0 - drag.start) / 15) * 15;
    const start = Math.max(H0, Math.min(H1 - len, p.min - offset));
    drag.at = { date: p.date, start, end: start + len };
    if (drag.el.parentElement !== p.col) p.col.appendChild(drag.el);
    drag.el.style.top = `${(start - H0) * k}px`;
  }
  const small = drag.el.querySelector('small');
  if (small && drag.at) small.textContent = `${hhmm(drag.at.start)}–${hhmm(drag.at.end)} · drop to pin`;
});
function endDrag() {
  if (!drag) return;
  const d = drag;
  drag = null;
  document.body.classList.remove('board-dragging');
  delete document.body.dataset.inking;
  if (d.moved) ui.dragEnded = Date.now();
  if (!d.moved) { blockSheet(d.kind === 'habit' ? d.id.split('|')[0] : d.id, d.kind, d.date); return; }
  if (!d.at) { render(); return; }
  if (d.kind === 'task') {
    const { b } = findBlock(d.id);
    Object.assign(b, { date: d.at.date, start: d.at.start, end: d.at.end, pinned: true });
  } else if (d.kind === 'job') {
    Object.assign(jobById(d.id), { date: d.at.date, at: d.at.start });
  } else {
    const [hid, from] = d.id.split('|');
    const h = state.habits.find((x) => x.id === hid);
    const p = h.placed[from];
    delete h.placed[from];
    h.placed[d.at.date] = { ...p, start: d.at.start, end: d.at.end, pinned: true, auto: false };
  }
  reflowNow();
  render();
  toast(`Pinned: ${D.fmtDay(d.at.date, today)} ${hhmm(d.at.start)}–${hhmm(d.at.end)}. The rest has been re-fitted.`);
}
document.addEventListener('pointerup', endDrag);
document.addEventListener('pointercancel', () => { if (drag) { drag = null; document.body.classList.remove('board-dragging'); delete document.body.dataset.inking; render(); } });
// keyboard: Enter opens a block
document.addEventListener('keydown', (e) => {
  const el = e.target.closest?.('.wb[data-block]');
  if (el && e.key === 'Enter') { const k = el.dataset.kind; blockSheet(k === 'habit' ? el.dataset.block.split('|')[0] : el.dataset.block, k, el.dataset.date); }
});

function readTimeEdit() {
  const date = $('#te-date')?.value;
  const start = toMin($('#te-start')?.value || '');
  const len = +($('#te-len')?.value || 30);
  if (!date) { toast('Pick a day.'); return null; }
  if (start + len > 24 * 60) { toast('That runs past midnight. Pick an earlier start.'); return null; }
  return { date, start, end: start + len };
}

// ---------- chart tooltips (meter) ----------
function showTip(el) {
  const tip = $('#tip') || document.body.appendChild(Object.assign(document.createElement('div'), { id: 'tip', className: 'tip', role: 'tooltip' }));
  tip.textContent = el.dataset.tip;
  tip.hidden = false;
  const r = el.getBoundingClientRect();
  const w = tip.offsetWidth;
  tip.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2))}px`;
  tip.style.top = `${Math.max(8, r.top - tip.offsetHeight - 8)}px`;
}
const hideTip = () => { const t = $('#tip'); if (t) t.hidden = true; };
document.addEventListener('pointerover', (e) => { const el = e.target.closest?.('[data-tip]'); if (el) showTip(el); else hideTip(); });
document.addEventListener('focusin', (e) => { const el = e.target.closest?.('[data-tip]'); if (el) showTip(el); else hideTip(); });
window.addEventListener('scroll', hideTip, { passive: true });
window.addEventListener('hashchange', hideTip);

// ---------- export to Apple Calendar ----------
async function exportICS() {
  const events = [];
  for (const t of state.tasks) for (const b of visibleBlocks(t)) if (!b.done && b.date >= today) events.push({ uid: b.id, date: b.date, time: hhmm(b.start), minutes: b.end - b.start, title: `${t.name} · ${partOf(t, b)}`, description: `Daily Chunker. Due ${D.fmtDay(t.deadline)}.` });
  if (!events.length) return toast('Nothing planned to add.');
  const how = await deliverICS(buildICS(events), 'daily-chunker.ics');
  if (how === 'downloaded') toast(`Calendar file ready with ${events.length} blocks. Open it to add them.`);
  else if (how === 'failed') toast('Couldn’t make the calendar file in this browser.');
}

// ---------- render ----------
const VIEWS = { today: renderToday, week: renderWeek, tasks: renderTasks, progress: () => renderProgress({ state, today, esc, tint, ui, CHECK, nowMin: nowMin() }), body: () => renderBody({ state, today, nowMin: nowMin(), ui }) };
const WIDE = ['today', 'week', 'tasks', 'progress', 'body'];
function currentView() {
  const h = location.hash.slice(1);
  return VIEWS[h] ? h : h === 'planner' ? 'week' : 'today';
}
function render() {
  const name = currentView();
  document.querySelectorAll('[data-tab]').forEach((a) => {
    if (a.dataset.tab === name) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  const view = $('#view');
  view.classList.toggle('wide', WIDE.includes(name));
  const ws = $('#week-scroll');
  const keep = ws ? [ws.scrollLeft, ws.scrollTop] : null;
  view.innerHTML = VIEWS[name]();
  const nws = $('#week-scroll');
  if (nws) {
    if (keep && !ui.scrollWeek) [nws.scrollLeft, nws.scrollTop] = keep;
    else {
      // start at the first thing still to come this week (or 08:00), not at midnight or at "now"
      const inWeek = weekDays().includes(today);
      const from = inWeek ? (ui.weekFirst ?? 8 * 60) : Math.min(ui.weekFirst ?? 8 * 60, 8 * 60);
      nws.scrollTop = Math.max(0, (from - 45 - H0) * ppm());
    }
    ui.scrollWeek = false;
  }
}

// ---------- actions ----------
const habitBy = (id) => state.habits.find((x) => x.id === id);
const actions = {
  'add-task'(el) { ui.editing = taskDraft({ mode: el?.dataset?.mode || 'job' }); ui.confirmDelete = false; addSheet(); setTimeout(() => $('#t-name')?.focus(), 50); },
  'open-task'(el) {
    const t = taskById(el.dataset.id);
    if (!t) return;
    const left = Math.max(5, t.totalMinutes - taskDoneMinutes(t));
    const lens = [5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240];
    ui.editing = taskDraft({ mode: 'task', id: t.id, name: t.name, deadline: t.deadline, totalMinutes: t.totalMinutes, minBlock: t.minBlock || 30, maxBlock: t.maxBlock || 120, priority: t.priority,
      when: el.dataset.when || 'auto', day: t.deadline >= today ? today : today, length: lens.find((m) => m >= left) || 240 });
    ui.confirmDelete = false;
    addSheet();
  },
  't-mode'(el) { ui.editing.mode = el.dataset.v; addSheet(); },
  't-set'(el) {
    const e = ui.editing;
    if (el.dataset.k === 'jobTime') e.jobAt = el.dataset.v === 'set' ? (e.jobAt || hhmm(Math.min(22 * 60, Math.ceil((nowMin() + 15) / 15) * 15))) : '';
    else e[el.dataset.k] = el.dataset.v;
    addSheet();
  },
  'j-day'(el) { ui.editing.jobDate = el.dataset.v === 'today' ? today : el.dataset.v === 'tomorrow' ? D.addDays(today, 1) : D.addDays(today, 2); addSheet(); },
  't-day'(el) { ui.editing.day = el.dataset.v === 'today' ? today : el.dataset.v === 'tomorrow' ? D.addDays(today, 1) : D.addDays(today, 2); addSheet(); },
  // jobs
  'job-tick'(el) {
    const j = jobById(el.dataset.id);
    if (!j) return;
    j.done = !j.done;
    if (j.done) { j.doneOn = today; if (j.date < today) j.date = today; pop(el); toast(WARM[Math.floor(Math.random() * WARM.length)]); } else delete j.doneOn;
    reflowNow();
    if (!$('#sheet').hidden) closeSheet(); else render();
  },
  'job-open'(el) { openJob(el.dataset.id); },
  'job-tomorrow'() {
    const j = jobById(ui.editing.id);
    if (!j) return;
    if (!j.done) noteLetGo(state, j.date < today ? j.date : today, today, { id: `job-${j.id}-${j.date}`, min: jobMin(j), how: 'moved', name: j.text });
    j.date = D.addDays(today, 1);
    reflowNow();
    closeSheet();
    toast('Moved to tomorrow.');
  },
  // a task that doesn't fit before its deadline
  'ob-job'(el) {
    const t = taskById(el.dataset.id);
    if (!t) return;
    const left = t.unplaced || taskLeft(t);
    (state.jobs ||= []).push({ id: uid(), text: t.name, date: today, minutes: left <= 120 ? left : undefined, createdAt: today });
    const covered = (t.blocks || []).filter((b) => b.done || b.kept || b.pinned || b.untimed);
    if (!covered.length) state.tasks = state.tasks.filter((x) => x !== t);
    else { t.blocks = covered; t.totalMinutes = covered.reduce((a, b) => a + b.end - b.start, 0); }
    reflowNow();
    render();
    toast('It’s on your Jobs list now. Tick it off whenever it’s done.');
  },
  'ob-later'(el) {
    const t = taskById(el.dataset.id);
    if (!t) return;
    t.deadline = D.addDays(t.deadline < today ? today : t.deadline, 1);
    reflowNow();
    render();
    toast(t.unplaced ? `Due ${D.fmtDay(t.deadline, today).toLowerCase()}. ${D.fmtMinutes(t.unplaced)} still doesn’t fit.` : `Due ${D.fmtDay(t.deadline, today).toLowerCase()} now, and it fits.`);
  },
  'ob-drop'(el) {
    const t = taskById(el.dataset.id);
    if (!t) return;
    const covered = (t.blocks || []).filter((b) => b.done || b.untimed);
    letGoBlocks(t, (t.blocks || []).filter((b) => !covered.includes(b)), 'dropped', true);
    if (!covered.length) state.tasks = state.tasks.filter((x) => x !== t);
    else { t.blocks = covered; t.totalMinutes = covered.reduce((a, b) => a + b.end - b.start, 0); }
    reflowNow();
    render();
    toast('Dropped. No problem.');
  },
  'clash-move'(el) {
    if (el.dataset.k === 'task') {
      const { t, b } = findBlock(el.dataset.id);
      if (!t) return;
      t.blocks = t.blocks.filter((x) => x !== b);
    } else if (el.dataset.k === 'habit') {
      const [hid, d] = el.dataset.id.split('|');
      const h = habitBy(hid);
      if (h?.placed?.[d]) delete h.placed[d];
      if (h && !h.days?.length) { reflowNow(); render(); closeSheet(); ui.busyKind = 'habit'; busySheet(d, 18 * 60, h.id); return; }
    } else { openJob(el.dataset.id); return; }
    reflowNow();
    if (!$('#sheet').hidden) closeSheet(); else render();
    toast('Moved to a free time.');
  },
  'habit-place'(el) { ui.busyKind = 'habit'; busySheet(el.dataset.date || today, 18 * 60, el.dataset.id); },
  't-mic'() { toggleMic(); },
  'task-ask-delete'() { ui.confirmDelete = true; addSheet(); },
  'task-keep'() { ui.confirmDelete = false; addSheet(); },
  'task-delete'() {
    if (ui.editing.mode === 'job') {
      const j = jobById(ui.editing.id);
      if (j && !j.done && j.date <= today && (j.date < today || (j.createdAt || today) < today)) noteLetGo(state, j.date, today, { id: `job-${j.id}-${j.date}`, min: jobMin(j), how: 'dropped', name: j.text });
      state.jobs = state.jobs.filter((j) => j.id !== ui.editing.id); reflowNow(); closeSheet(); toast('Job deleted.'); return; }
    const gone = taskById(ui.editing.id);
    if (gone) letGoBlocks(gone, gone.blocks || [], 'dropped', true);
    state.tasks = state.tasks.filter((t) => t.id !== ui.editing.id);
    reflowNow();
    closeSheet();
    toast('Task deleted.');
  },
  'block-tick'(el) {
    const { b } = findBlock(el.dataset.id);
    if (!b) return;
    b.done = !b.done;
    if (b.done) { b.doneOn = today; pop(el); toast(WARM[Math.floor(Math.random() * WARM.length)]); } else delete b.doneOn;
    reflowNow();
    if (!$('#sheet').hidden) closeSheet(); else render();
  },
  'ag-open'(el) {
    const k = el.dataset.k;
    if (k === 'job') openJob(el.dataset.id);
    else blockSheet(el.dataset.id, k, el.dataset.date || today);
  },
  'block-move'(el) {
    const { t, b } = findBlock(el.dataset.id);
    if (!t) return;
    const at = readTimeEdit();
    if (!at) return;
    if (!b.done && at.date > b.date) letGoBlocks(t, [{ ...b }], 'moved');
    else if (state.days[at.date]?.letGo) { state.days[at.date].letGo = state.days[at.date].letGo.filter((x) => x.id !== b.id); tidyDay(at.date); } // moved back
    Object.assign(b, at, { pinned: true });
    delete b.kept;
    const covered = (t.blocks || []).reduce((a, x) => a + x.end - x.start, 0);
    if (covered > t.totalMinutes) t.totalMinutes = covered; // a longer block means the task takes longer
    if (t.deadline < at.date && !b.done) t.deadline = at.date;
    reflowNow();
    closeSheet();
    toast(`${b.done ? 'Changed' : 'Pinned'}: ${D.fmtDay(at.date, today)} ${hhmm(at.start)}–${hhmm(at.end)}.`);
  },
  'habit-move'(el) {
    const [hid, from] = el.dataset.id.split('|');
    const h = habitBy(hid);
    const p = h?.placed?.[from];
    const at = readTimeEdit();
    if (!p || !at) return;
    delete h.placed[from];
    h.placed[at.date] = { ...p, start: at.start, end: at.end, pinned: true, auto: false, skipped: undefined, kept: undefined };
    if (h.log?.[from] && from !== at.date) { delete h.log[from]; h.log[at.date] = true; }
    reflowNow();
    closeSheet();
    toast(`${h.name}: ${D.fmtDay(at.date, today)} ${hhmm(at.start)}.`);
  },
  'ob-done'(el) {
    // it got done, just not in a planned block: the rest counts as done today
    const t = taskById(el.dataset.id);
    if (!t) return;
    t.blocks = (t.blocks || []).filter((b) => b.done);
    const left = t.totalMinutes - taskDoneMinutes(t);
    if (left > 0) t.blocks.push({ id: `${t.id}-done-${today}`, date: today, start: 12 * 60, end: 12 * 60 + left, done: true, doneOn: today, untimed: true });
    pop(el);
    reflowNow();
    if (!$('#sheet').hidden) closeSheet(); else render();
    toast(WARM[Math.floor(Math.random() * WARM.length)]);
  },
  'block-unpin'(el) { const { b } = findBlock(el.dataset.id); if (b) delete b.pinned; reflowNow(); closeSheet(); toast('It can move again.'); },
  'block-later'(el) {
    // take it off, keep that time free for this task, and re-fit
    const { t, b } = findBlock(el.dataset.id);
    if (!t) return;
    t.blocks = t.blocks.filter((x) => x !== b);
    const sameDay = () => visibleBlocks(t).some((x) => !x.done && x.date === b.date);
    const busy = { id: uid(), label: '', start: b.start, end: b.end, temp: t.id };
    (state.days[b.date] ||= {}).busy = [...(state.days[b.date].busy || []), busy];
    reflowNow();
    state.days[b.date].busy = state.days[b.date].busy.filter((x) => x !== busy);
    if (!sameDay()) letGoBlocks(t, [b], 'moved');
    tidyDay(b.date);
    persist();
    closeSheet();
    const next = visibleBlocks(t).filter((x) => !x.done && !isPast(x, today, nowMin())).sort((x, y) => x.date.localeCompare(y.date) || x.start - y.start)[0];
    toast(next ? `Moved. Next: ${D.fmtDay(next.date, today)} ${hhmm(next.start)}.` : 'Moved. It needs a little more room before the deadline.');
  },
  'start-timer'(el) {
    if (el.dataset.k === 'habit') {
      const h = habitBy(el.dataset.id);
      const d = el.dataset.date || today;
      const p = h?.placed?.[d];
      startTimer({ id: h.id, kind: 'habit', title: h.name, sub: 'Habit', minutes: p ? p.end - p.start : h.minutes });
      timer.date = d;
    } else {
      const { t, b } = findBlock(el.dataset.id);
      if (!t) return;
      startTimer({ id: b.id, kind: 'block', title: t.name, sub: `Part ${partOf(t, b)}`, minutes: b.end - b.start });
    }
    if (!$('#sheet').hidden) { $('#sheet').hidden = true; document.body.style.overflow = ''; }
  },
  // the review: did it, reschedule, drop
  'rv-done'(el) {
    if (el.dataset.k === 'habit') { const [hid, d] = el.dataset.id.split('|'); const h = habitBy(hid); h.log[d] = true; }
    else { const { b } = findBlock(el.dataset.id); if (b) { b.done = true; b.doneOn = b.date; } }
    pop(el);
    reflowNow();
    render();
    toast('Ticked. Good to know.');
  },
  'rv-later'(el) {
    const { t, b } = findBlock(el.dataset.id);
    if (!t) return;
    letGoBlocks(t, [b], 'moved');
    t.blocks = t.blocks.filter((x) => x !== b);
    reflowNow();
    render();
    const next = visibleBlocks(t).filter((x) => !x.done && !isPast(x, today, nowMin())).sort((x, y) => x.date.localeCompare(y.date) || x.start - y.start)[0];
    toast(next ? `Rescheduled: ${D.fmtDay(next.date, today)} ${hhmm(next.start)}.` : 'Rescheduled. It needs a little more room before the deadline.');
  },
  'rv-drop'(el) {
    if (el.dataset.k === 'habit') { const [hid, d] = el.dataset.id.split('|'); const h = habitBy(hid); if (h.placed[d]) h.placed[d].skipped = true; }
    else {
      const { t, b } = findBlock(el.dataset.id);
      if (!t) return;
      letGoBlocks(t, [b], 'dropped');
      t.blocks = t.blocks.filter((x) => x !== b);
      t.totalMinutes = Math.max(0, t.totalMinutes - (b.end - b.start)); // that time isn't needed after all
    }
    reflowNow();
    render();
    toast('Dropped. No problem.');
  },
  'habit-tick'(el) {
    const h = habitBy(el.dataset.id);
    const d = el.dataset.date || today;
    h.log = h.log || {};
    if (h.log[d]) delete h.log[d];
    else { h.log[d] = true; if (h.skips?.[d]) delete h.skips[d]; pop(el, '👍'); toast(WARM[Math.floor(Math.random() * WARM.length)]); areaCheer(h, d); }
    if (h === gymHabitOf(state)) { const v = day(d); if (h.log[d]) v.gym = true; else delete v.gym; tidyDay(d); }
    persist();
    if (!$('#sheet').hidden) closeSheet(); else render();
  },
  'habit-skip'(el) {
    const h = habitBy(el.dataset.id);
    const p = h?.placed?.[el.dataset.date];
    if (p) delete h.placed[el.dataset.date];
    h.skips = { ...(h.skips || {}), [el.dataset.date]: true };
    reflowNow();
    closeSheet();
    toast('Skipped. One miss never breaks a streak.');
  },
  'habit-skip-toggle'(el) {
    const h = habitBy(el.dataset.id);
    const d = el.dataset.date || today;
    if (!h) return;
    if (h.skips?.[d]) { delete h.skips[d]; toast(`${h.name}: back on for today.`); }
    else {
      h.skips = { ...(h.skips || {}), [d]: true };
      if (h.log?.[d]) delete h.log[d];
      if (h === gymHabitOf(state)) { const v = day(d); delete v.gym; tidyDay(d); }
      toast(`${h.name}: skipped today. One miss never breaks a streak.`);
    }
    persist();
    render();
  },
  'gym-toggle'(el) {
    const d = el.dataset.date || today;
    const v = day(d);
    v.gym = !v.gym;
    const gh = gymHabitOf(state);
    if (gh) { gh.log ||= {}; if (v.gym) gh.log[d] = true; else delete gh.log[d]; }
    tidyDay(d);
    persist();
    if (v.gym) {
      pop(el, '💪');
      const target = state.settings.gymTarget || 3;
      const g = gymStreak(state, today, target);
      if (d >= D.weekStart(today) && d <= today && g.thisWeek === target) { confetti(); pipHop(); toast(`${target} sessions this week. That’s the system working.`); }
      else toast('Gym logged. Nice work.');
    }
    render();
  },
  'cal-cycle'(el) {
    const d = el.dataset.date || today;
    const v = day(d);
    v.cal = !v.cal ? 'in' : v.cal === 'in' ? 'over' : undefined;
    tidyDay(d);
    persist();
    if (v.cal === 'in') { pop(el, '🥗'); toast(`Under ${state.settings.calMax || 1800}. Nicely done.`); }
    else if (v.cal === 'over') toast('Logged. One day over never breaks the run.');
    render();
  },
  'cal-set'(el) {
    const d = el.dataset.date || today;
    const v = day(d);
    v.cal = v.cal === el.dataset.v ? undefined : el.dataset.v;
    tidyDay(d);
    persist();
    render();
  },
  'week-nav'(el) {
    const dir = +el.dataset.v;
    ui.weekStart = dir ? D.addDays(ui.weekStart || D.weekStart(today), 7 * dir) : null;
    ui.scrollWeek = true;
    render();
  },
  'busy-add'() { ui.busyKind = 'busy'; busySheet(); },
  'busy-kind'(el) { ui.busyKind = el.dataset.v; busySheet($('#bz-date')?.value || today, toMin($('#bz-from')?.value || '18:00')); },
  'busy-remove'(el) {
    const d = el.dataset.date;
    state.days[d].busy = (state.days[d].busy || []).filter((b) => b.id !== el.dataset.id);
    tidyDay(d);
    reflowNow();
    closeSheet();
  },
  calendars() { calendarsSheet(); },
  'cal-remove'(el) {
    state.settings.calendars.splice(+el.dataset.i, 1);
    persist();
    refreshCalendars(true);
    calendarsSheet();
  },
  'cal-refresh'() { refreshCalendars(true); calendarsSheet(); },
  'export-ics'() { exportICS(); },
  'log-body'() { bodySheet(); },
  'body-week'(el) { ui.bodyRange = '30'; bodyWeek(el.dataset.k); },
  'body-range'(el) { ui.bodyRange = el.dataset.r; bodyWeek('weight'); },
  'health-setup'() { ui.confirmLink = null; healthSheet(); loadLinks(() => { if ($('#sheet-title')?.textContent === 'Apple Health') healthSheet(); }); },
  'link-new'(el) { ui.confirmLink = el.dataset.k; ({ claude: claudeSheet, garmin: garminSheet }[el.dataset.k] || healthSheet)(); },
  'link-keep'() { const k = ui.confirmLink; ui.confirmLink = null; ({ claude: claudeSheet, garmin: garminSheet }[k] || healthSheet)(); },
  'garmin-setup'() { ui.confirmLink = null; garminSheet(); loadLinks(() => { if ($('#sheet-title')?.textContent === 'Garmin') garminSheet(); }); },
  'garmin-key'() { makeGarminKey(); },
  'body-habit'(el) {
    const { k, d } = el.dataset;
    const day = (state.days ||= {})[d] ||= {};
    const on = k === 'exercise' ? (day.exercise ?? !!day.gym) : !!day[k];
    if (on) { if (k === 'exercise' && day.gym) day.exercise = false; else delete day[k]; } else day[k] = true;
    persist(); render();
  },
  'sleep-span'(el) { ui.sleepSpan = +el.dataset.v; render(); },
  'body-tile'(el) { const k = el.dataset.k; state.settings.bodyTiles = { ...TILE_DEFAULT, ...state.settings.bodyTiles, [k]: !tileOn(k) }; persist(); render(); prefsSheet(); },
  'health-key'() { makeHealthKey(); },
  'claude-setup'() { ui.confirmLink = null; claudeSheet(); loadLinks(() => { if ($('#sheet-title')?.textContent === 'Plan with Claude') claudeSheet(); }); },
  'claude-key'() { makeClaudeKey(); },
  copy(el) { navigator.clipboard?.writeText(el.dataset.v).then(() => toast('Copied.')).catch(() => toast('Press and hold the text to copy it.')); },
  'new-habit'() { ui.editing = { id: uid(), isNew: true, name: '', minutes: 30, area: 'health', days: [] }; habitSheet(); },
  'open-habit'(el) { const h = habitBy(el.dataset.id); ui.editing = { ...h, days: [...h.days] }; habitSheet(); },
  'h-area'(el) { ui.editing.area = el.dataset.v; habitSheet(); },
  'h-timed'(el) { ui.editing.timed = el.dataset.v === 'yes'; habitSheet(); },
  'h-when'(el) { ui.editing.days = el.dataset.v === 'anytime' ? [] : [1, 3, 5]; habitSheet(); },
  'h-day'(el) { const d = +el.dataset.v; const days = ui.editing.days; ui.editing.days = days.includes(d) ? days.filter((x) => x !== d) : [...days, d]; habitSheet(); },
  'delete-habit'() { state.habits = state.habits.filter((h) => h.id !== ui.editing.id); reflowNow(); closeSheet(); toast('Habit removed.'); },
  'pref-theme'(el) { state.settings.theme = el.dataset.v; persist(); applyTheme(); prefsSheet(); },
  'sync-now'() { Cloud.syncNow(); },
  async 'sync-signout'() { await Cloud.signOut(); toast('Signed out. Everything stays on this device.'); },
  'sync-cancel'() { Cloud.cancelEmail(); },
  'sync-google'() { Cloud.signInWithGoogle(); },
  // focus timer
  'timer-pause'() {
    if (timer.startedAt) { timer.elapsed += Date.now() - timer.startedAt; timer.startedAt = null; }
    else timer.startedAt = Date.now();
    saveTimer();
    drawTimer();
  },
  'timer-done'() { markTimerDone(); closeTimer(); reflowNow(); toast(WARM[Math.floor(Math.random() * WARM.length)]); render(); },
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
};

document.addEventListener('click', (e) => {
  if (e.target.closest('[data-close]')) { closeSheet(); return; }
  // the week: tap a busy time to remove it, tap empty space to add something there
  const busy = e.target.closest('.wb[data-kind="busy"]');
  if (busy) { blockSheet(busy.dataset.block, 'busy', busy.dataset.date); return; }
  if (e.target.classList?.contains('wcol') && !(Date.now() - (ui.dragEnded || 0) < 500)) {
    const r = e.target.getBoundingClientRect();
    const min = Math.max(H0, Math.min(H1 - 60, Math.floor(((e.clientY - r.top) / ppm() + H0) / 30) * 30));
    ui.busyKind = ui.busyKind || 'busy';
    busySheet(e.target.dataset.date, min);
    return;
  }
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
  if (form.id === 'task-form') saveTaskDraft();
  else if (form.id === 'garmin-code') {
    const code = form.code.value.trim();
    if (!code) return;
    Cloud.rpc('chunker_set_garmin_code', { p_code: code })
      .then(() => { toast('Sent. Garmin should connect within a minute.'); links = { ...(links || {}), garminError: null }; garminSheet(); })
      .catch((err) => toast(err.message));
  }
  else if (form.id === 'job-quick') {
    const raw = form.text.value.trim();
    if (!raw) return;
    const p = parseJob(raw, today);
    const j = { id: uid(), text: p.text || raw, date: p.date || form.dataset.date || today, createdAt: today };
    if (p.at != null) { j.at = p.at; j.minutes = p.minutes || 15; } else if (p.minutes) j.minutes = p.minutes;
    if (p.where) j.where = p.where;
    if (p.pri) j.pri = p.pri;
    (state.jobs ||= []).push(j);
    reflowNow();
    render();
    $('#job-quick input')?.focus();
    toast(j.date !== today ? `Added for ${D.fmtDay(j.date, today).toLowerCase()}${j.at != null ? ` at ${hhmm(j.at)}` : ''}.` : j.at != null ? `Added at ${hhmm(j.at)}.` : 'Added.');
  }
  else if (form.id === 'habit-form') saveHabit();
  else if (form.id === 'body-form') saveBody(form);
  else if (form.id === 'busy-form') {
    const d = form.date.value || today;
    const from = toMin(form.from.value || '18:00');
    if (ui.busyKind === 'habit') {
      const h = habitBy(form.habit?.value);
      if (!h) return;
      h.placed[d] = { start: from, end: from + h.minutes, pinned: true };
      toast(`${h.name}: ${D.fmtDay(d, today)} ${hhmm(from)}.`);
    } else {
      const to = toMin(form.to.value || '19:00');
      if (to <= from) return toast('The end time needs to be after the start.');
      (state.days[d] ||= {}).busy = [...(state.days[d].busy || []), { id: uid(), label: form.label.value.trim() || 'Busy', start: from, end: to }];
      toast('Added. Tasks will fit around it.');
    }
    reflowNow();
    closeSheet();
  } else if (form.id === 'cal-form') {
    let url = form.url.value.trim();
    if (!/^(webcal|https?):\/\/\S+$/i.test(url)) return toast('That doesn’t look like a calendar link. It should start with webcal:// or https://.');
    url = url.replace(/^webcal:/i, 'https:');
    state.settings.calendars = [...(state.settings.calendars || []), { id: uid(), name: form.name.value.trim() || 'Calendar', url }];
    persist();
    toast('Added. Reading it now…');
    refreshCalendars(true).then(() => calendarsSheet());
    calendarsSheet();
  } else if (form.id === 'email-form') {
    const btn = form.querySelector('button');
    btn.disabled = true;
    Cloud.sendEmailCode(form.email.value).then(() => toast('Code sent. Check your email.')).catch((err) => { toast(err.message); btn.disabled = false; });
  } else if (form.id === 'code-form') {
    Cloud.verifyEmailCode(form.code.value).then((r) => { toast(`Signed in as ${r.email}. Syncing now.`); refreshCalendars(true); }).catch((err) => toast(err.message));
  }
});

document.addEventListener('input', (e) => {
  const el = e.target;
  if (ui.editing && el.closest('#task-form') && el.name) {
    ui.editing[el.name] = ['totalMinutes', 'minBlock', 'maxBlock', 'length', 'jobMinutes'].includes(el.name) ? +el.value : el.value;
    return;
  }
  if (ui.editing && el.closest('#habit-form')) {
    if (el.name === 'name') ui.editing.name = el.value;
    if (el.name === 'minutes') ui.editing.minutes = +el.value;
  }
});

document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.closest('#task-form')) {
    if (el.id === 't-name') { fillFromWords(); return; }
    if (el.name && el.name !== 'name') { addSheet(); return; } // show where it would go now
  }
  if (el.dataset.hour) {
    state.settings.hours = { ...hoursOf(state.settings), [el.dataset.hour]: el.type === 'checkbox' ? el.checked : el.value };
    reflowNow();
    return;
  }
  if (el.dataset.cap) { state.settings[el.dataset.cap] = +el.value; reflowNow(); return; }
  if (el.dataset.pref === 'calMax' && +el.value >= 800) { state.settings.calMax = Math.round(+el.value); persist(); toast('Calorie limit saved.'); }
  if (el.dataset.pref === 'gymTarget') { state.settings.gymTarget = +el.value; persist(); toast('Gym target saved.'); }
  if (el.dataset.focus) { focusSetting(el); redrawFocus(); }
});

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (timer && !timer.min) { timer.min = true; saveTimer(); drawTimer(); }
  else if (!$('#sheet').hidden) closeSheet();
});

$('#open-prefs').addEventListener('click', () => { prefsSheet(); Cloud.loadProviders(); loadLinks(() => { if ($('#sheet-title')?.textContent === 'Settings') prefsSheet(); }); });
window.addEventListener('hashchange', () => { ui.scrollWeek = true; render(); window.scrollTo(0, 0); });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (dayCheck()) render();
  if (timer) tickTimer();
  refreshCalendars();
});
// every few minutes: blocks whose time has come settle, and the day rolls over at midnight
setInterval(() => { if (!dayCheck() && !drag && $('#sheet').hidden) { reflowNow(); render(); } else if (!drag) render(); }, 5 * 60e3);

upgrade();
applyTheme();
state.lastPlanned = today;
reflowNow();
render();
restoreTimer();

Cloud.init({
  getState: () => state,
  onPulled: function pulled() {
    if (drag || document.body.dataset.inking) { setTimeout(pulled, 1500); return; }
    upgrade();
    applyTheme();
    reflowNow();
    render();
  },
  onStatus: refreshSyncBox,
});
if (Cloud.isRedirect()) {
  Cloud.handleRedirect().then((r) => { if (r) toast(r.ok ? `Signed in as ${r.email}. Syncing now.` : r.message); render(); refreshCalendars(true); });
}
refreshCalendars();

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  // Look for a new version on start and whenever the app comes back on screen; reload once when it takes over.
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return;
    reloading = true;
    location.reload();
  });
  navigator.serviceWorker.addEventListener('message', (e) => { if (e.data?.version) { appVersion = e.data.version.replace('chunker-', ''); const v = $('#app-version'); if (v) v.textContent = appVersion; } });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
    const check = () => reg.update().catch(() => {});
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
    navigator.serviceWorker.ready.then((r) => r.active?.postMessage('version'));
  }).catch(() => {});
}

// ---------- pull down to refresh (iPhone home-screen apps have no built-in one) ----------
// Pulling down at the top of any screen syncs now. On the Body tab it also asks Garmin for fresh
// numbers (a GitHub job, about 2 minutes), then syncs again when they should be in.
(() => {
  const PULL = 70; // how far to pull, in pixels
  let y0 = null, dy = 0;
  const pill = document.createElement('div');
  pill.className = 'ptr';
  pill.setAttribute('aria-hidden', 'true');
  document.body.appendChild(pill);
  const show = (text, on) => { pill.textContent = text; pill.classList.toggle('on', on); };
  document.addEventListener('touchstart', (e) => {
    const sheetOpen = !$('#sheet')?.hidden;
    y0 = window.scrollY <= 0 && !sheetOpen && e.touches.length === 1 && !e.target.closest('#week-scroll, .jobs.reordering, input, textarea') ? e.touches[0].clientY : null;
    dy = 0;
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (y0 === null) return;
    dy = e.touches[0].clientY - y0;
    if (window.scrollY > 0 || dy < 10) { show('', false); return; }
    show(dy > PULL ? '↻ Release to refresh' : '↓ Pull to refresh', true);
    pill.style.setProperty('--pull', `${Math.min(dy, PULL * 1.4) / 2}px`);
  }, { passive: true });
  document.addEventListener('touchend', () => {
    const go = y0 !== null && dy > PULL && window.scrollY <= 0;
    y0 = null;
    if (!go) { show('', false); return; }
    refreshNow();
  });
  async function refreshNow() {
    show('Refreshing…', true);
    const signedIn = Cloud.getStatus().signedIn;
    if (!signedIn) { setTimeout(() => show('', false), 600); render(); return; }
    await Cloud.syncNow();
    show('', false);
    if (currentView() !== 'body') { toast('Up to date.'); return; }
    try {
      const r = await Cloud.callFunction('chunker-garmin-now', {});
      if (r?.started) {
        toast('Asking Garmin. New numbers in about 2 minutes.');
        for (const s of [80, 120, 180, 240]) setTimeout(() => Cloud.syncNow(), s * 1000);
      } else if (r?.recent) {
        toast(r.running ? 'Garmin is already being checked. A minute or two.' : 'Garmin was checked a few minutes ago. This is the latest.');
        if (r.running) for (const s of [45, 90, 150]) setTimeout(() => Cloud.syncNow(), s * 1000);
      } else if (r?.needsToken) toast('Synced. To fetch fresh Garmin data too, do the last step in Settings → Garmin.');
      else if (r?.noGarmin) toast('Synced. Connect Garmin in Settings first.');
      else toast(r?.message || 'Synced.');
    } catch (e) { toast(e.message); }
  }
})();
