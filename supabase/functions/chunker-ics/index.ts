// Supabase Edge Function: reads your calendar links (e.g. the Patchwork rota) for Daily Chunker.
// Deployed with JWT checks ON: only someone signed in to the app can use it.
// Body: { urls: string[], from: 'YYYY-MM-DD', to: 'YYYY-MM-DD', tz?: string }
// Reply: { events: [{ date, start, end, title, allDay }], results: [{ url, ok, count, error }] }
import { fetchCalendars } from './fetch-calendars.js';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info',
  'access-control-allow-methods': 'POST, OPTIONS',
};
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'content-type': 'application/json' } });

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ message: 'Use POST.' }, 405);
  let body: { urls?: unknown; from?: string; to?: string; tz?: string };
  try { body = await req.json(); } catch { return json({ message: 'Send JSON.' }, 400); }
  const { urls, from, to } = body;
  if (!Array.isArray(urls) || !DAY.test(String(from)) || !DAY.test(String(to))) return json({ message: 'Needs urls, from and to.' }, 400);
  let tz = String(body.tz || 'Europe/London');
  try { new Intl.DateTimeFormat('en-GB', { timeZone: tz }); } catch { tz = 'Europe/London'; }
  return json(await fetchCalendars(urls, { from: from!, to: to!, tz }));
});
