// Supabase Edge Function: "pull down to refresh" in the Body tab asks GitHub to run the Garmin pull now.
// Deployed with JWT checks ON: only someone signed in to the app (with a Garmin key) can use it.
// Needs the Edge Function secret GITHUB_ACTIONS_TOKEN: a fine-grained GitHub token for this one
// repository with "Actions: Read and write". It never reaches the browser.
// Reply: { started: true } | { recent: true, at } | { needsToken: true } | { noGarmin: true }
const REPO = 'Sushmit2701/LittlebyLittle';
const WORKFLOW = 'garmin.yml';
const GAP_MIN = 10; // at most one pull every 10 minutes

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info',
  'access-control-allow-methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'content-type': 'application/json' } });

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ message: 'Use POST.' }, 405);

  // Is this person signed in, with Garmin set up? (asked as them, so it's their own link status)
  const status = await fetch(`${Deno.env.get('SUPABASE_URL')}/rest/v1/rpc/chunker_link_status`, {
    method: 'POST',
    headers: { authorization: req.headers.get('authorization') ?? '', apikey: req.headers.get('apikey') ?? Deno.env.get('SUPABASE_ANON_KEY') ?? '', 'content-type': 'application/json' },
    body: '{}',
  });
  if (!status.ok) return json({ message: 'Sign in first.' }, 401);
  const links = await status.json();
  if (!links?.garmin) return json({ noGarmin: true });

  const token = Deno.env.get('GITHUB_ACTIONS_TOKEN');
  if (!token) return json({ needsToken: true });
  const gh = (path: string, init: RequestInit = {}) => fetch(`https://api.github.com/repos/${REPO}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'daily-chunker', 'x-github-api-version': '2022-11-28' },
  });

  // Don't start another if one is running or ran in the last few minutes.
  const runs = await gh(`/actions/workflows/${WORKFLOW}/runs?per_page=1`);
  if (runs.status === 401 || runs.status === 403) return json({ needsToken: true, message: 'The GitHub token was refused.' });
  const last = (await runs.json())?.workflow_runs?.[0];
  if (last && (last.status !== 'completed' || Date.now() - new Date(last.created_at).getTime() < GAP_MIN * 60000)) {
    return json({ recent: true, at: last.created_at, running: last.status !== 'completed' });
  }
  const repo = await (await gh('')).json();
  const go = await gh(`/actions/workflows/${WORKFLOW}/dispatches`, {
    method: 'POST',
    body: JSON.stringify({ ref: repo.default_branch, inputs: { days: '2' } }),
  });
  if (!go.ok) return json({ message: `GitHub said ${go.status}.`, needsToken: go.status === 401 || go.status === 403 });
  return json({ started: true });
});
