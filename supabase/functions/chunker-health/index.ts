// Supabase Edge Function: Apple Health → Daily Chunker, made easy for Apple Shortcuts.
// The Shortcut just opens one link with the numbers on the end:
//   .../functions/v1/chunker-health?key=YOUR_HEALTH_KEY&kg=73.2&fat=18.4&steps=8432
// GET or POST both work; kg and fat can be "73.2 kg", "18.4%" or "0.184" (all understood).
// Runs without JWT checks: the private Health key in the link is checked by chunker_log_body,
// which can only add weight and body fat to that one account.
const BASE = Deno.env.get('SUPABASE_URL')!;
const ANON = Deno.env.get('SUPABASE_ANON_KEY') || 'sb_publishable_ZYPmsHZKv5qvhpqh03bGXQ_y-Rlmceq';

const text = (body: string, status = 200) =>
  new Response(body, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'access-control-allow-origin': '*' } });

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const pad = (n: number) => String(n).padStart(2, '0');
/** "18 Dec 2026 at 00:00", "18/12/2026, 00:00", "2026-12-18…" or "December 18, 2026" → "2026-12-18" (UK order for numbers). */
function toDate(s: string): string | null {
  const t = s.toLowerCase();
  let m = t.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${pad(+m[2])}-${pad(+m[3])}`;
  m = t.match(/(\d{1,2})[\/.](\d{1,2})[\/.](\d{2,4})/);
  if (m) return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${pad(+m[2])}-${pad(+m[1])}`;
  m = t.match(/(\d{1,2})\s+([a-z]{3})[a-z]*\.?,?\s+(\d{4})/);
  if (m && MONTHS.includes(m[2])) return `${m[3]}-${pad(MONTHS.indexOf(m[2]) + 1)}-${pad(+m[1])}`;
  m = t.match(/([a-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/);
  if (m && MONTHS.includes(m[1])) return `${m[3]}-${pad(MONTHS.indexOf(m[1]) + 1)}-${pad(+m[2])}`;
  return null;
}
async function log(key: string, args: Record<string, unknown>): Promise<{ error?: string }> {
  const res = await fetch(`${BASE}/rest/v1/rpc/chunker_log_body`, {
    method: 'POST',
    headers: { apikey: ANON, authorization: `Bearer ${ANON}`, 'content-type': 'application/json' },
    body: JSON.stringify({ p_key: key, p_kg: null, p_fat: null, p_date: null, p_steps: null, ...args }),
  });
  if (res.ok) return {};
  const out = await res.json().catch(() => null);
  const msg = out?.message || `error ${res.status}`;
  return { error: /Unknown Health key/.test(msg) ? 'That Health key isn’t valid any more. Make a new one in Daily Chunker: Settings → Apple Health.' : `Couldn’t save: ${msg}` };
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return text('', 204);
  const url = new URL(req.url);
  const p: Record<string, string> = Object.fromEntries(url.searchParams);
  if (req.method === 'POST') {
    try {
      const raw = await req.text();
      const body = raw.trim().startsWith('{') ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
      for (const [k, v] of Object.entries(body)) if (v != null && p[k] == null) p[k] = String(v);
    } catch { /* the link's own numbers are enough */ }
  }
  const key = p.key || p.p_key || '';
  const kg = p.kg || p.weight || p.p_kg || '';
  const fat = p.fat || p.bodyfat || p.p_fat || '';
  const steps = p.steps || p.p_steps || '';
  if (!key) return text('Missing the Health key. Make one in Daily Chunker: Settings → Apple Health.', 400);
  // A week of steps in one go: days=<start dates>&steps=<daily totals>, one per line or split by ";"
  // (from Find Health Samples grouped by day). Each day is saved on its own date, so past days fix themselves.
  const dayList = (p.days || '').split(/\r?\n|;/).map((x) => x.trim()).filter(Boolean);
  if (dayList.length) {
    const vals = steps.split(/\r?\n|;/).map((x) => x.trim());
    const saved: string[] = [];
    for (let i = 0; i < Math.min(dayList.length, 31); i++) {
      const d = toDate(dayList[i]);
      if (!d || !vals[i]) continue;
      const r = await log(key, { p_date: d, p_steps: vals[i] });
      if (r.error) return text(r.error, 400);
      saved.push(`${d.slice(8)}/${d.slice(5, 7)}: ${vals[i]}`);
    }
    if (kg || fat) { const r = await log(key, { p_kg: kg || null, p_fat: fat || null, p_date: p.date || null }); if (r.error) return text(r.error, 400); }
    return text(saved.length ? `Saved to Daily Chunker. Steps ${saved.join(', ')}${kg ? `; weight ${kg}` : ''}${fat ? `; body fat ${fat}` : ''}.` : `Couldn’t read the dates: ${dayList[0]}`, saved.length ? 200 : 400);
  }
  if (!kg && !fat && !steps) return text('No numbers came through. Check the Shortcut adds the weight (and body fat) to the end of the link.', 400);
  const res = await fetch(`${BASE}/rest/v1/rpc/chunker_log_body`, {
    method: 'POST',
    headers: { apikey: ANON, authorization: `Bearer ${ANON}`, 'content-type': 'application/json' },
    body: JSON.stringify({ p_key: key, p_kg: kg || null, p_fat: fat || null, p_date: p.date || null, p_steps: steps || null }),
  });
  const out = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = out?.message || `error ${res.status}`;
    return text(/Unknown Health key/.test(msg) ? 'That Health key isn’t valid any more. Make a new one in Daily Chunker: Settings → Apple Health.' : `Couldn’t save: ${msg}`, 400);
  }
  const num = (v: string) => parseFloat(String(v).replace(',', '.'));
  const parts = [
    kg && !isNaN(num(kg)) ? `${num(kg).toFixed(1)} kg` : '',
    fat && !isNaN(num(fat)) ? `body fat ${(num(fat) < 1 ? num(fat) * 100 : num(fat)).toFixed(1)}%` : '',
    steps && !isNaN(num(steps.replace(/,/g, ''))) ? `${Math.round(num(steps.replace(/,/g, ''))).toLocaleString('en-GB')} steps` : '',
  ].filter(Boolean);
  return text(out === 'saved' ? `Saved: ${parts.join(', ')}.` : 'Nothing to save: the numbers looked wrong.');
});
