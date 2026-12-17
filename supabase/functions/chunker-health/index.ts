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
  return text(out === 'saved' ? `Saved to Daily Chunker:${kg ? ` ${kg}` : ''}${fat ? `, body fat ${fat}` : ''}${steps ? `, ${steps} steps` : ''}.` : 'Nothing to save: the numbers looked wrong.');
});
