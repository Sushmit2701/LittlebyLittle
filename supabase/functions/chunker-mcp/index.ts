// Supabase Edge Function: the Daily Chunker connector for Claude. (This is the deployed file.)
// Runs without JWT checks (Claude can't send a Supabase login): the private connector key in the
// link is checked by key-only database functions on every request instead.
// The server code is server.bundle.js from this repository, pinned to an exact commit so it can't change.
// To update: edit server.js (or the app's js/ files), run `node scripts/build-connector.mjs`, commit and
// push, then change the commit id below and redeploy with JWT checks off.
import { handleHttp } from 'https://cdn.jsdelivr.net/gh/Sushmit2701/LittlebyLittle@11f908a2dc8917c80c41a694d7c02b3f33c9b70c/supabase/functions/chunker-mcp/server.bundle.js';

const BASE = Deno.env.get('SUPABASE_URL')!;
// the public key is enough: the database functions only accept a valid connector key
const ANON = Deno.env.get('SUPABASE_ANON_KEY') || 'sb_publishable_ZYPmsHZKv5qvhpqh03bGXQ_y-Rlmceq';

async function rpc(name: string, args: Record<string, unknown>) {
  const res = await fetch(`${BASE}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { apikey: ANON, authorization: `Bearer ${ANON}`, 'content-type': 'application/json' },
    body: JSON.stringify(args),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = body?.message || `Database error (${res.status})`;
    throw new Error(/Unknown connector key/.test(msg)
      ? 'This connector key isn’t valid any more. Make a new one in Daily Chunker: Settings → Claude, and update the link in Claude.'
      : msg);
  }
  return body;
}

const db = {
  check: (key: string) => rpc('chunker_mcp_check', { p_key: key }),
  read: (key: string) => rpc('chunker_mcp_read', { p_key: key }),
  write: (key: string, rows: unknown[]) => rpc('chunker_mcp_write', { p_key: key, p_rows: rows }),
};

Deno.serve((req: Request) => handleHttp(req, { db }));
