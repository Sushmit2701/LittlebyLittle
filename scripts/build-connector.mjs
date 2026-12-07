// Builds the Claude connector from the app's own planning code, so Claude plans exactly like the app.
// Run after changing js/calendar.js, icsparse.js, life.js and friends:  node scripts/build-connector.mjs
// Then redeploy supabase/functions/chunker-mcp (index.ts + server.bundle.js), with JWT checks off.
import { copyFileSync, mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';
const files = ['dates.js', 'store.js', 'life.js', 'sync-merge.js', 'calendar.js', 'icsparse.js', 'meter.js'];
const dir = 'supabase/functions/chunker-mcp';
mkdirSync(`${dir}/lib`, { recursive: true });
for (const f of files) copyFileSync(`js/${f}`, `${dir}/lib/${f}`);
copyFileSync('supabase/functions/chunker-ics/fetch-calendars.js', `${dir}/lib/fetch-calendars.js`);
copyFileSync('js/icsparse.js', 'supabase/functions/chunker-ics/icsparse.js');
execSync(`npx -y esbuild@0.24.0 ${dir}/server.js --bundle --format=esm --minify --target=es2022 --outfile=${dir}/server.bundle.js`, { stdio: 'inherit' });
console.log('Connector built: index.ts + server.bundle.js are ready to deploy.');
