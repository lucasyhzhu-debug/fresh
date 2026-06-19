#!/usr/bin/env node
// Resolve the AUTHORITATIVE next 5h usage-window reset for /fresh.
// Priority: statusline OAuth cache -> live OAuth usage endpoint -> ccusage (heuristic, EARLY).
// Prints one JSON line: {reset_utc, reset_local, source, utilization_pct}.
// .cjs allows top-level return (CommonJS module wrapper).
const fs = require('fs'), os = require('os'), path = require('path');
const freshFile = (p, sec) => { try { return (Date.now() - fs.statSync(p).mtimeMs) / 1000 <= sec; } catch { return false; } };
const jsonOr = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } };
function out(iso, source, pct) {
  console.log(JSON.stringify({ reset_utc: iso, reset_local: new Date(iso).toString(), source, utilization_pct: pct }));
  process.exit(0);
}

// 1) statusline cache: already-fetched, no extra rate-limit risk (the same value the 5h line shows)
const cacheFile = path.join(os.tmpdir(), 'gsd-sl-slow.json');
if (freshFile(cacheFile, 300)) {
  const c = jsonOr(cacheFile, {});
  if (c.fetchOk === 'ok' && c.fiveEpoch > 0) out(new Date(c.fiveEpoch * 1000).toISOString(), 'statusline-cache', c.fivePct);
}
// 2) live OAuth usage endpoint: authoritative (may 429 when you are maxed out)
try {
  const creds = jsonOr(path.join(os.homedir(), '.claude', '.credentials.json'), null);
  const token = creds && creds.claudeAiOauth && creds.claudeAiOauth.accessToken;
  if (token) {
    const { spawnSync } = require('child_process');
    const script = `const https=require('https');const r=https.request({hostname:'api.anthropic.com',path:'/api/oauth/usage',method:'GET',headers:{Authorization:'Bearer '+${JSON.stringify(token)},'anthropic-beta':'oauth-2025-04-20'}},res=>{let b='';res.on('data',d=>b+=d);res.on('end',()=>process.stdout.write(b));});r.on('error',()=>process.exit(1));r.end();`;
    const res = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 5000 });
    if (res.status === 0) {
      const u = JSON.parse(res.stdout);
      if (u.five_hour && u.five_hour.resets_at) out(u.five_hour.resets_at, 'oauth-live', Math.floor(u.five_hour.utilization || 0));
    }
  }
} catch {}
// 3) ccusage fallback: block start is floored to the UTC hour, so endTime is EARLY (up to 59 min)
try {
  const { execSync } = require('child_process');
  const j = JSON.parse(execSync('npx ccusage@latest blocks --active --json', { encoding: 'utf8', timeout: 30000 }));
  const b = (j.blocks || []).find(x => x.isActive);
  if (b && b.endTime) out(b.endTime, 'ccusage-heuristic-EARLY', null);
} catch {}
console.log(JSON.stringify({ error: 'no source available — ask user for the /usage reset time' }));
