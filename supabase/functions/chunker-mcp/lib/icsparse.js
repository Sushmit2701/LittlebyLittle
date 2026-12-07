// Reads calendar files (.ics, iCal): rota apps such as Patchwork, Google Calendar, iCloud.
// Returns events in your local time, split at midnight (a night shift becomes two pieces),
// as [{ date: 'YYYY-MM-DD', start: minutes, end: minutes, title, allDay }].
// Handles time zones, all-day events, repeating events (daily / weekly / monthly / yearly with
// INTERVAL, COUNT, UNTIL, BYDAY), exceptions (EXDATE), moved instances and cancellations.

const pad = (n) => String(n).padStart(2, '0');

/** How far a time zone is ahead of UTC at a moment, in ms. */
function tzOffset(utcMs, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(utcMs)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - utcMs;
}
/** A wall-clock time in a time zone → UTC ms. */
function wallToUtc(y, mo, d, h, mi, tz) {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  let utc = guess - tzOffset(guess, tz);
  const again = guess - tzOffset(utc, tz);
  if (again !== utc) utc = again;
  return utc;
}
/** UTC ms → local date and minutes in a time zone. */
function toLocal(utcMs, tz) {
  const t = new Date(utcMs + tzOffset(utcMs, tz));
  return { date: `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`, min: t.getUTCHours() * 60 + t.getUTCMinutes() };
}

function validTz(tz) {
  try { new Intl.DateTimeFormat('en-GB', { timeZone: tz }); return true; } catch { return false; }
}
// Windows-style names some calendars use
const WIN_TZ = { 'GMT Standard Time': 'Europe/London', 'W. Europe Standard Time': 'Europe/Berlin', 'Romance Standard Time': 'Europe/Paris', UTC: 'UTC', 'Eastern Standard Time': 'America/New_York' };

/** A date or date-time value → { utc, allDay, date } (utc in ms; for all-day, date only). */
function readTime(value, params, defTz) {
  const v = value.trim();
  if (params.VALUE === 'DATE' || /^\d{8}$/.test(v)) return { allDay: true, date: `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}` };
  const m = v.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/);
  if (!m) return null;
  const [, y, mo, d, h, mi, , z] = m;
  if (z) return { utc: Date.UTC(+y, +mo - 1, +d, +h, +mi) };
  let tz = (params.TZID || '').replace(/^"|"$/g, '');
  tz = WIN_TZ[tz] || tz;
  if (!tz || !validTz(tz)) tz = defTz; // floating time, or a zone we don't know: treat as local
  return { utc: wallToUtc(+y, +mo, +d, +h, +mi, tz) };
}

function parseDuration(s) {
  const m = String(s).match(/^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/);
  if (!m) return 0;
  const [, sign, w, d, h, mi] = m;
  return (sign === '-' ? -1 : 1) * ((+(w || 0) * 7 + +(d || 0)) * 1440 + +(h || 0) * 60 + +(mi || 0)) * 60000;
}

function lines(text) {
  return String(text).replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n');
}
function prop(line) {
  const i = line.indexOf(':');
  if (i < 0) return null;
  const head = line.slice(0, i);
  const value = line.slice(i + 1);
  const [name, ...ps] = head.split(';');
  const params = {};
  for (const p of ps) { const j = p.indexOf('='); if (j > 0) params[p.slice(0, j).toUpperCase()] = p.slice(j + 1); }
  return { name: name.toUpperCase(), params, value };
}
const unescape = (s) => s.replace(/\\n/gi, ' ').replace(/\\([,;\\])/g, '$1').trim();

const DAY_CODES = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

/** Start times of every occurrence between from and to (UTC ms), following a simple RRULE. */
function occurrences(startUtc, rule, fromMs, toMs, tz) {
  const r = Object.fromEntries(rule.split(';').map((kv) => kv.split('=')));
  const freq = r.FREQ;
  const interval = Math.max(1, +(r.INTERVAL || 1));
  const count = r.COUNT ? +r.COUNT : Infinity;
  let until = Infinity;
  if (r.UNTIL) { const u = readTime(r.UNTIL, {}, tz); until = u?.utc ?? (u?.date ? Date.parse(`${u.date}T23:59:59Z`) : Infinity); }
  const byday = r.BYDAY ? r.BYDAY.split(',').map((x) => DAY_CODES[x.slice(-2)]).filter((x) => x != null) : null;
  // walk in local wall time so a 08:00 shift stays at 08:00 across clock changes
  const first = toLocal(startUtc, tz);
  const [y0, m0, d0] = first.date.split('-').map(Number);
  const h0 = Math.floor(first.min / 60);
  const mi0 = first.min % 60;
  const out = [];
  let n = 0;
  const at = (y, m, d) => wallToUtc(y, m, d, h0, mi0, tz);
  const push = (utc) => {
    if (utc < startUtc) return true;
    if (utc > until || n >= count) return false;
    n++;
    if (utc >= fromMs - 864e5 && utc <= toMs) out.push(utc);
    return utc <= toMs;
  };
  for (let i = 0; i < 2000; i++) {
    const base = new Date(Date.UTC(y0, m0 - 1, d0));
    if (freq === 'DAILY') base.setUTCDate(base.getUTCDate() + i * interval);
    else if (freq === 'WEEKLY') base.setUTCDate(base.getUTCDate() + i * 7 * interval);
    else if (freq === 'MONTHLY') base.setUTCMonth(base.getUTCMonth() + i * interval);
    else if (freq === 'YEARLY') base.setUTCFullYear(base.getUTCFullYear() + i * interval);
    else return [startUtc];
    let go = true;
    if (freq === 'WEEKLY' && byday) {
      // every chosen weekday in this week (weeks start on Monday)
      const mon = new Date(base);
      mon.setUTCDate(mon.getUTCDate() - ((mon.getUTCDay() + 6) % 7));
      for (let k = 0; k < 7 && go; k++) {
        const dd = new Date(mon);
        dd.setUTCDate(mon.getUTCDate() + k);
        if (byday.includes(dd.getUTCDay())) go = push(at(dd.getUTCFullYear(), dd.getUTCMonth() + 1, dd.getUTCDate()));
      }
    } else {
      go = push(at(base.getUTCFullYear(), base.getUTCMonth() + 1, base.getUTCDate()));
    }
    if (!go) break;
  }
  return out;
}

/**
 * Parse calendar text. from/to: 'YYYY-MM-DD' (inclusive). tz: your time zone.
 */
export function parseICS(text, { from, to, tz = 'Europe/London' } = {}) {
  const fromMs = Date.parse(`${from}T00:00:00Z`) - 864e5;
  const toMs = Date.parse(`${to}T23:59:59Z`) + 864e5;
  const events = [];
  let cur = null;
  for (const line of lines(text)) {
    if (line === 'BEGIN:VEVENT') { cur = { ex: [] }; continue; }
    if (line === 'END:VEVENT') { if (cur) events.push(cur); cur = null; continue; }
    if (!cur) continue;
    const p = prop(line);
    if (!p) continue;
    if (p.name === 'DTSTART') cur.start = readTime(p.value, p.params, tz);
    else if (p.name === 'DTEND') cur.end = readTime(p.value, p.params, tz);
    else if (p.name === 'DURATION') cur.duration = parseDuration(p.value);
    else if (p.name === 'SUMMARY') cur.title = unescape(p.value);
    else if (p.name === 'RRULE') cur.rrule = p.value;
    else if (p.name === 'STATUS') cur.status = p.value.trim().toUpperCase();
    else if (p.name === 'TRANSP') cur.transp = p.value.trim().toUpperCase();
    else if (p.name === 'UID') cur.uid = p.value.trim();
    else if (p.name === 'RECURRENCE-ID') cur.recurrence = readTime(p.value, p.params, tz);
    else if (p.name === 'EXDATE') for (const v of p.value.split(',')) { const x = readTime(v, p.params, tz); if (x) cur.ex.push(x.utc ?? x.date); }
  }
  // moved or cancelled single instances replace their place in the series
  const moved = new Set(events.filter((e) => e.recurrence).map((e) => `${e.uid}|${e.recurrence.utc ?? e.recurrence.date}`));

  const out = [];
  const addPiece = (sUtc, eUtc, title) => {
    // split at local midnight, so a night shift shows on both days
    let s = sUtc;
    for (let guard = 0; guard < 14 && s < eUtc; guard++) {
      const a = toLocal(s, tz);
      const next = new Date(Date.parse(`${a.date}T12:00:00Z`) + 864e5).toISOString().slice(0, 10);
      const midnight = wallToUtc(...next.split('-').map(Number), 0, 0, tz);
      const pieceEnd = Math.min(eUtc, midnight);
      const endM = pieceEnd === midnight ? 24 * 60 : toLocal(pieceEnd, tz).min;
      if (a.date >= from && a.date <= to && endM > a.min) out.push({ date: a.date, start: a.min, end: endM, title, allDay: false });
      s = pieceEnd;
    }
  };
  for (const e of events) {
    if (!e.start || e.status === 'CANCELLED') continue;
    const title = e.title || 'Busy';
    if (e.start.allDay) {
      // all-day events (leave, "off", bank holidays) are labels, not busy time
      const days = e.end?.allDay ? Math.max(1, Math.round((Date.parse(e.end.date) - Date.parse(e.start.date)) / 864e5)) : 1;
      const starts = e.rrule ? occurrences(Date.parse(`${e.start.date}T12:00:00Z`), e.rrule, fromMs, toMs, 'UTC').map((u) => new Date(u).toISOString().slice(0, 10)) : [e.start.date];
      for (const sd of starts) {
        if (e.ex.includes(sd)) continue;
        for (let i = 0; i < days; i++) {
          const d = new Date(Date.parse(`${sd}T12:00:00Z`) + i * 864e5).toISOString().slice(0, 10);
          if (d >= from && d <= to) out.push({ date: d, start: 0, end: 0, title, allDay: true });
        }
      }
      continue;
    }
    if (e.transp === 'TRANSPARENT') continue; // marked as "free" in the calendar
    const len = e.end?.utc != null ? e.end.utc - e.start.utc : e.duration || 3600e3;
    if (len <= 0) continue;
    const starts = e.rrule && !e.recurrence ? occurrences(e.start.utc, e.rrule, fromMs, toMs, tz) : [e.start.utc];
    for (const s of starts) {
      if (e.ex.includes(s)) continue;
      if (e.rrule && !e.recurrence && moved.has(`${e.uid}|${s}`)) continue;
      if (s + len < fromMs || s > toMs) continue;
      addPiece(s, s + len, title);
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start);
}
