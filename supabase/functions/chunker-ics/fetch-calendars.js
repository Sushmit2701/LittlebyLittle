// Reads calendar links (rota apps such as Patchwork, Google, iCloud) on the server, because
// browsers aren't allowed to fetch most calendar links directly. Shared by the app's function
// (chunker-ics) and the Claude connector (chunker-mcp).
import { parseICS } from './icsparse.js';

const MAX_LINKS = 6;
const MAX_BYTES = 4 * 1024 * 1024;
const TIMEOUT = 12000;

/** Only public https calendar links: no local or private network addresses. */
export function safeUrl(raw) {
  let u;
  try { u = new URL(String(raw).trim().replace(/^webcal:/i, 'https:')); } catch { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  u.protocol = 'https:';
  const h = u.hostname.toLowerCase();
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.localhost')) return null;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(':') || h.startsWith('[')) return null; // no raw IP addresses
  if (u.username || u.password) return null;
  return u.toString();
}

async function readCapped(res) {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BYTES) { reader.cancel(); throw new Error('That calendar is too big to read.'); }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let o = 0;
  for (const c of chunks) { all.set(c, o); o += c.length; }
  return new TextDecoder().decode(all);
}

/** → { events, results: [{ url, ok, count, error }] } */
export async function fetchCalendars(urls, { from, to, tz = 'Europe/London' }) {
  const list = (Array.isArray(urls) ? urls : []).slice(0, MAX_LINKS);
  const results = await Promise.all(list.map(async (raw) => {
    const url = safeUrl(raw);
    if (!url) return { url: String(raw), ok: false, count: 0, error: 'That isn’t a calendar link the app can read.', events: [] };
    try {
      const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT), headers: { accept: 'text/calendar, */*' } });
      if (!res.ok) throw new Error(res.status === 404 || res.status === 410 ? 'The link no longer works. Copy a fresh one from the app.' : `The calendar said ${res.status}.`);
      const text = await readCapped(res);
      if (!/BEGIN:VCALENDAR/i.test(text)) throw new Error('That link didn’t give a calendar. Check it’s the subscribe / iCal link.');
      const events = parseICS(text, { from, to, tz });
      return { url: String(raw), ok: true, count: events.length, events };
    } catch (e) {
      const msg = e?.name === 'TimeoutError' ? 'The calendar took too long to answer.' : e?.message || 'Couldn’t read it.';
      return { url: String(raw), ok: false, count: 0, error: msg, events: [] };
    }
  }));
  const events = results.flatMap((r) => r.events);
  return { events, results: results.map(({ events: _e, ...r }) => r) };
}
