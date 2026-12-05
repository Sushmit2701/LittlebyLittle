// The morning briefing: say what today holds, and get a gentle plan for the day.
// Two pure parts, so they can be tested in Node:
//   parseBriefing(text) → what you said, sorted into groups
//   planDay(...)        → a suggested timeline around your busy times
// Later, events from your calendar can be passed in as `busy` too.
import { parseDuration, normalise } from './parser.js';

// ---------- clock helpers (minutes since midnight) ----------
export const toMin = (hhmm) => { const [h, m] = String(hhmm).split(':').map(Number); return h * 60 + (m || 0); };
/** Bedtime in minutes; times before 6am mean after midnight ("00:30" → 24:30). */
export const bedMin = (hhmm) => { const m = toMin(hhmm); return m < 6 * 60 ? m + 24 * 60 : m; };
/** Your bedtime for a date: Friday and Saturday nights can be later. */
export const bedFor = (settings, date) => {
  const wd = new Date(`${date}T12:00:00`).getDay();
  return (wd === 5 || wd === 6) && settings.bedWeekend ? settings.bedWeekend : (settings.bed || '22:30');
};
export const toHHMM = (min) => `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

const TIME = String.raw`(?:noon|midday|midnight|half\s+(?:past\s+)?\d{1,2}|\d{1,2}(?::\d{2}|\.\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)?)`;

/** "8", "8:30", "5pm", "half 8", "noon" → minutes. `pmHint` makes 1–7 o'clock mean afternoon. */
export function readTime(t, pmHint = false) {
  const s = t.trim().toLowerCase().replace(/\./g, ':').replace(/:(?=\s*[ap]m)/, '');
  if (s === 'noon' || s === 'midday') return 12 * 60;
  if (s === 'midnight') return 24 * 60;
  let m = s.match(/^half\s+(?:past\s+)?(\d{1,2})$/);
  if (m) return readTime(m[1], pmHint) + 30;
  m = s.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a:m:|p:m:)?$/);
  if (!m) return null;
  let h = +m[1];
  const min = +(m[2] || 0);
  const ap = m[3]?.[0];
  if (ap === 'p' && h < 12) h += 12;
  if (ap === 'a' && h === 12) h = 0;
  if (!ap && pmHint && h >= 1 && h <= 7) h += 12;
  return h * 60 + min;
}

// ---------- what you said ----------

const WORD_NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
/** "eight till five", "half past six" → digits, but only next to time words, so "one thing" stays as it is. */
function spokenTimes(t) {
  const w = Object.keys(WORD_NUM).join('|');
  return t
    .replace(new RegExp(String.raw`\b(at|from|till|til|until|to|by|half\s+past|half)\s+(${w})\b`, 'gi'), (m, p, n) => `${p} ${WORD_NUM[n.toLowerCase()]}`)
    .replace(new RegExp(String.raw`\b(${w})(?=\s*(?:am|pm|o'?clock|till|til|until|to\s+(?:${w}|\d)|-))`, 'gi'), (n) => WORD_NUM[n.toLowerCase()])
    .replace(/\bo'?clock\b/gi, '');
}

const MARKERS = [
  ['one', String.raw`(?:my\s+)?(?:(?:single\s+)?most\s+important(?:\s+(?:task|thing|job))?s?|top\s+priority|main\s+(?:task|thing|priority)|number\s+one(?:\s+(?:task|thing))?|biggest\s+(?:task|thing)|one\s+thing)`],
  ['important', String.raw`(?:(?:my\s+)?(?:other|also|second(?:ary)?|next)\s+important(?:\s+(?:tasks?|things?|jobs?))?|also\s+important|important\s+too|after\s+that|then\s+i\s+(?:need|have|want)\s+to|i\s+also\s+(?:need|have|want)\s+to)`],
  ['small', String.raw`(?:(?:some\s+|a\s+few\s+)?(?:small|little|quick|minor|tiny)\s+(?:stuff|things?|tasks?|jobs?|bits)|(?:some\s+)?errands|(?:little\s+)?admin\s+bits)`],
  ['fun', String.raw`(?:(?:just\s+)?for\s+fun|for\s+chill(?:ing)?|to\s+chill|chill(?:ing)?\s+(?:time|out)|to\s+relax|for\s+(?:me|myself)|treat\s+myself|something\s+fun|(?:in\s+the\s+)?evening\s+i\s+(?:want|would\s+like|'d\s+like)\s+to|i\s+(?:want|would\s+like|'d\s+like)\s+to\s+(?:chill|relax|unwind))`],
];
const MARKER_RE = new RegExp(MARKERS.map(([k, re]) => `(?<${k}>${re})`).join('|'), 'gi');
const LEAD_OUT = /^\s*(?:today\s+)?(?:is|are|will\s+be|would\s+be|:|-|–|—|,)?\s*(?:to\s+)?/i;

const BUSY_WORDS = String.raw`(?:at\s+work|work(?:ing)?|in\s+theatre|theatre|clinic|ward\s+round|on\s+the\s+ward|on\s+call|shift|meeting|teaching|appointment|class|lecture|exam)`;
const BUSY_PATTERNS = [
  // "at work 8 till 5", "theatre from 8:30 to 6pm"
  new RegExp(String.raw`(?:i(?:'m|\s+am)\s+)?(?<label>${BUSY_WORDS}(?:\s+(?!from\b|at\b|till\b|until\b|to\b|today\b)\w+)?)\s*(?:today\s*)?(?:is\s+)?(?:from\s+)?(?<from>${TIME})\s*(?:-|–|to|till|until|til)\s*(?<to>${TIME})`, 'gi'),
  // "8 to 5 at work", "from 2 to 3 a meeting"
  new RegExp(String.raw`(?:from\s+)?(?<from>${TIME})\s*(?:-|–|to|till|until|til)\s*(?<to>${TIME})\s*(?:i(?:'m|\s+am)\s+)?(?:at\s+|in\s+|for\s+|a\s+|an\s+)?(?<label>${BUSY_WORDS}|[a-z]+(?:\s+[a-z]+)?)`, 'gi'),
  // "a meeting at 3", "dentist at 5:30pm"
  new RegExp(String.raw`(?:(?:a|an|my)\s+)?(?<label>${BUSY_WORDS}|dentist|doctor|gp|haircut|call|interview|lunch\s+with\s+\w+|dinner\s+with\s+\w+)\s+at\s+(?<from>${TIME})`, 'gi'),
];
const DAY_OFF = /\b(?:day\s+off|not\s+working(?:\s+today)?|no\s+work(?:\s+today)?|off\s+today|annual\s+leave|on\s+leave|study\s+leave)\b/i;
const ON_CALL = /\bon\s*call\s+(?:tonight|this\s+evening|later)\b/i;

function cleanItem(s) {
  let t = s.replace(/\s+/g, ' ').trim();
  t = t.replace(/^(?:(?:and|also|then|plus|to|is|are|i\s+(?:need|have|want|should|must)\s+to|need\s+to|have\s+to|got\s+to|maybe|probably|like)\s+)+/i, '');
  t = t.replace(/[\s,;:.\-–—]+$/g, '').replace(/^[\s,;:.\-–—]+/, '');
  return t ? t[0].toUpperCase() + t.slice(1) : '';
}

// "book the course and tidy the room" is two jobs; "fish and chips" is one
const VERBS = 'book|tidy|call|ring|phone|email|e-mail|text|message|buy|get|pick|write|finish|send|clean|read|pay|order|reply|prepare|review|submit|sort|fix|plan|cook|go|do|make|check|update|start|study|revise|practise|practice|watch|play|meet|see|visit|walk|run|wash|iron|hoover|vacuum|post|collect|renew|fill|file|draft|print|chase|organise|organize|apply|register|cancel|return|change|ask|tell|book';
const DURATION_ONLY = /^(?:about|around|roughly|maybe|probably|approx(?:imately)?|it'?ll\s+take|takes|should\s+take|for)?\s*(?:an?\s+|one\s+)?(?:[\d.]+\s*(?:hours?|hrs?|h|minutes?|mins?|m)(?:\s+(?:and\s+)?\d+\s*(?:minutes?|mins?))?|hour|half\s+an\s+hour|an\s+hour(?:\s+and\s+a\s+half)?)$/i;

function splitItems(chunk, kind) {
  // small things and fun ideas are usually listed: "buy oats, call the bank and reply to Sam"
  let parts = kind === 'small' || kind === 'fun'
    ? chunk.split(/\s*(?:,|;|\.(?!\d)|\n|\band\s+(?:also\s+)?|\bplus\b|\balso\b)\s*/i)
    : chunk.split(new RegExp(String.raw`\s*(?:;|\.(?!\d)|\n|,\s*(?:and\s+)?(?:then\s+)?|\band\s+then\b|\band\s+also\b|\band\s+(?=(?:${VERBS})\b))\s*`, 'i'));
  parts = parts.map((p) => p.trim()).filter(Boolean);
  // "the portfolio reflection, about 2 hours": the time belongs to the job before it
  const merged = [];
  for (const p of parts) {
    if (merged.length && DURATION_ONLY.test(p.replace(/[.,]$/, ''))) merged[merged.length - 1] += ` ${p}`;
    else merged.push(p);
  }
  return merged.map(cleanItem).filter((t) => t && t.split(' ').length <= 16 && !/^(?:that'?s\s+(?:it|all)|thanks?|okay|ok|um+|uh+)$/i.test(t));
}

/**
 * Sort a dictated morning briefing into groups.
 * Returns { dayOff, busy:[{label, from, to}], one:[], important:[], small:[], fun:[] } (times in minutes).
 */
export function parseBriefing(text, defaults = {}) {
  let s = ` ${normalise(spokenTimes(String(text || '')))} `;
  const out = { dayOff: DAY_OFF.test(s), busy: [], one: [], important: [], small: [], fun: [] };

  // busy times first, so their words don't end up as tasks
  for (const re of BUSY_PATTERNS) {
    s = s.replace(re, (m, ...args) => {
      const g = args[args.length - 1];
      // "dentist at 5:30" means the afternoon; a range like "8 till 5" starts in the morning
      const from = readTime(g.from, !g.to && !/\b(?:am|a\.m\.)\b/i.test(g.from));
      if (from == null) return m;
      let to = g.to ? readTime(g.to, true) : from + 60;
      if (to == null) return m;
      if (to <= from) to += 12 * 60;
      if (to > 24 * 60) to = 24 * 60;
      let label = cleanItem(g.label || 'Busy');
      if (/^(?:at\s+)?work(?:ing)?\b/i.test(label)) label = 'Work';
      out.busy.push({ label, from, to });
      return ' . ';
    });
  }
  if (ON_CALL.test(s)) {
    out.busy.push({ label: 'On call', from: toMin(defaults.workEnd || '17:00'), to: toMin(defaults.bed || '22:30') });
    s = s.replace(ON_CALL, ' . ');
  }
  // "I'm at work today" with no times: use your usual hours
  if (!out.dayOff && !out.busy.some((b) => b.label === 'Work') && /\b(?:i'?m\s+at\s+work|working\s+today|at\s+work\s+today|work\s+today)\b/i.test(s)) {
    out.busy.push({ label: 'Work', from: toMin(defaults.workStart || '08:00'), to: toMin(defaults.workEnd || '17:00') });
  }
  s = s.replace(/\b(?:i'?m\s+at\s+work|working\s+today|at\s+work\s+today|work\s+today)\b/gi, ' . ').replace(DAY_OFF, ' . ');

  // then the groups: everything after a marker belongs to it, until the next marker
  const marks = [];
  for (const m of s.matchAll(MARKER_RE)) {
    const kind = Object.entries(m.groups).find(([, v]) => v)[0];
    marks.push({ kind, start: m.index, end: m.index + m[0].length });
  }
  const before = s.slice(0, marks[0]?.start ?? s.length);
  // anything said before the first marker: the first thing is your One Thing, the rest also important
  const loose = splitItems(before.replace(/^\s*(?:today|so|right|okay|ok|well|morning|good\s+morning)\b[\s,]*/gi, ''), 'important')
    .filter((t) => !/^(?:today|so|right|okay|well)$/i.test(t));
  marks.forEach((mk, i) => {
    const body = s.slice(mk.end, marks[i + 1]?.start ?? s.length).replace(LEAD_OUT, '');
    out[mk.kind].push(...splitItems(body, mk.kind));
  });
  if (loose.length) {
    if (!out.one.length) out.one.push(loose.shift());
    out.important.unshift(...loose);
  }
  // "most important" said with two things: keep one as the One Thing
  if (out.one.length > 1) out.important.unshift(...out.one.splice(1));
  // estimated times said out loud ("about an hour") become the block's length
  const withTime = (list, fallback) => list.map((t) => {
    const d = parseDuration(normalise(t));
    const text = d ? cleanItem(normalise(t).replace(d.match, ' ')) || t : t;
    return { text, minutes: d?.minutes || fallback };
  });
  return {
    dayOff: out.dayOff,
    busy: out.busy.sort((a, b) => a.from - b.from),
    one: withTime(out.one, 90),
    important: withTime(out.important, 45),
    small: withTime(out.small, 5),
    fun: withTime(out.fun, 90),
  };
}

// ---------- the suggested day ----------

/** Free stretches of the day between wake and bed, outside busy times (with a little travel time). */
export function freeSlots(from, to, busy, gap = 15) {
  const blocks = busy.map((b) => [b.from - gap, b.to + gap]).sort((a, b) => a[0] - b[0]);
  const out = [];
  let t = from;
  for (const [a, b] of blocks) {
    if (a > t) out.push([t, Math.min(a, to)]);
    t = Math.max(t, b);
    if (t >= to) break;
  }
  if (t < to) out.push([t, to]);
  return out.filter(([a, b]) => b - a >= 10);
}

/**
 * Suggest a day. Items: [{ id, kind: 'one'|'important'|'small'|'fun', text, minutes }].
 * chunks / habits: today's, with { id, text, minutes, wake? }.
 * Returns { blocks: [{ start, end, type, ref, label, kind }], later: [items that didn't fit] }.
 *
 * - Your One Thing gets the best (earliest long) free stretch: do the hard thing first.
 * - Small things are batched into one sweep instead of scattered through the day.
 * - Fun sits in the evening, protected, with a wind-down before bed.
 * - 10 minutes of breathing room after every block, and the day is never packed full.
 */
export function planDay({ wake = '06:30', bed = '22:30', now = null, busy = [], items = [], chunks = [], habits = [], lighter = false }) {
  const start = Math.max(toMin(wake), now == null ? 0 : Math.ceil(now / 5) * 5);
  const end = bedMin(bed);
  const WIND = 30; // the wind-down before bed is protected for everything
  let slots = freeSlots(start, end - WIND, busy);
  const blocks = busy.map((b) => ({ start: b.from, end: b.to, type: 'busy', label: b.label, kind: 'busy' }));
  const later = [];
  const BREATHE = 10;
  const freeTotal = slots.reduce((a, [x, y]) => a + (y - x), 0);
  const budget = freeTotal * (lighter ? 0.45 : 0.7); // never fill the whole day
  let used = 0;

  // take time from the first stretch that fits (or the latest, for evening things)
  const take = (minutes, { min = Math.min(minutes, 25), latest = false, after = 0 } = {}) => {
    const order = slots.map((s, i) => [s, i]).filter(([[a, b]]) => b > after);
    if (latest) order.reverse();
    for (const [[a0, b], i] of order) {
      const a = Math.ceil(Math.max(a0, after) / 5) * 5; // tidy times: on the 5s
      const len = Math.min(minutes, latest ? Math.floor(b / 5) * 5 - a : b - a);
      if (len < min) continue;
      const s = latest ? Math.floor(b / 5) * 5 - len : a;
      const e = s + len;
      // cut the slot, leaving breathing room around the block
      const rest = [];
      if (s - a0 >= 10) rest.push([a0, s]);
      if (b - (e + BREATHE) >= 10) rest.push([e + BREATHE, b]);
      slots.splice(i, 1, ...rest);
      slots.sort((x, y) => x[0] - y[0]);
      used += len;
      return [s, e];
    }
    return null;
  };
  const place = (minutes, info, opts) => {
    if (used + Math.min(minutes, 25) > budget && info.kind !== 'one' && info.typeTag !== 'habit-wake') { later.push(info.item || info); return; }
    const got = take(minutes, opts);
    if (got) blocks.push({ start: got[0], end: got[1], ...info, item: undefined });
    else later.push(info.item || info);
  };

  // 1. habits that start the day ("after I wake up"), unless the morning has already gone
  const morning = now == null || now < toMin(wake) + 120;
  if (!morning) habits = habits.filter((x) => !x.wake);
  for (const h of habits.filter((x) => x.wake)) place(h.minutes, { type: 'habit', ref: h.id, label: h.text, kind: 'habit', typeTag: 'habit-wake' }, { min: Math.min(h.minutes, 2) });
  const byKind = (k) => items.filter((i) => i.kind === k);
  // 2. the One Thing: the first stretch long enough for real focus
  for (const it of byKind('one')) place(it.minutes, { type: 'item', ref: it.id, label: it.text, kind: 'one', item: it }, { min: Math.min(it.minutes, 45) });
  // 3. also important
  const important = byKind('important');
  important.forEach((it, i) => {
    if (lighter && i >= 1) { later.push(it); return; }
    place(it.minutes, { type: 'item', ref: it.id, label: it.text, kind: 'important', item: it }, { min: Math.min(it.minutes, 25) });
  });
  // 4. today's chunks from your tasks
  chunks.forEach((c, i) => {
    if (lighter && i >= 1) { later.push({ ...c, kind: 'chunk' }); return; }
    place(c.minutes, { type: 'chunk', ref: c.id, label: c.text, kind: 'chunk', item: { ...c, kind: 'chunk' } }, { min: Math.min(c.minutes, 10) });
  });
  // 5. fun is protected: it gets its evening slot, before a 30-minute wind-down, ahead of the extras
  for (const it of byKind('fun')) {
    const got = take(it.minutes, { min: Math.min(it.minutes, 30), latest: true });
    if (got) used -= got[1] - got[0]; // rest isn't work: fun never counts against the day's limit
    if (got) blocks.push({ start: got[0], end: got[1], type: 'item', ref: it.id, label: it.text, kind: 'fun' });
    else later.push(it);
  }
  // 6. small things, batched into one sweep
  const small = byKind('small');
  if (small.length) {
    const mins = Math.min(45, Math.max(15, small.reduce((a, s) => a + (s.minutes || 5), 0)));
    const mid = Math.max(start, 12 * 60);
    place(mins, { type: 'sweep', ref: small.map((s) => s.id).join(','), label: `Quick sweep: ${small.map((s) => s.text).join(', ')}`, kind: 'small' }, { min: 15, after: mid });
  }
  // 7. other habits for today
  for (const h of habits.filter((x) => !x.wake)) place(h.minutes, { type: 'habit', ref: h.id, label: h.text, kind: 'habit' }, { min: Math.min(h.minutes, 10) });
  blocks.push({ start: end - WIND, end, type: 'wind', label: 'Wind down', kind: 'wind' });
  blocks.forEach((b) => delete b.typeTag);
  blocks.sort((a, b) => a.start - b.start || (a.type === 'busy' ? -1 : 1));
  return { blocks, later };
}
