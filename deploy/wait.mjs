// Waits until a server runs a version: it installs a new one an hour after it
// was sent, so that nobody's game is cut short without a warning.
//
//   node deploy/wait.mjs https://play.example.com 0.21.0 [seconds between looks]

const [site, version, pause = '15'] = process.argv.slice(2);
if (!site || !version) throw new Error('Say which server and version: node deploy/wait.mjs https://play.example.com 0.21.0');
const every = Number(pause) * 1000;
const MOST = 320; // looks: 80 minutes
const CALLED_OFF = 20; // looks: 5 minutes with nothing announced and the old version
const STEADY = 4; // looks: the machine may restart once more right after

let steady = 0;
let quiet = 0;
let said = '';
for (let i = 0; i < MOST; i++) {
  let now;
  try {
    const r = await fetch(`${site.replace(/\/$/, '')}/api/server`, { signal: AbortSignal.timeout(10_000) });
    now = r.ok ? await r.json() : null;
  } catch {
    now = null;
  }
  const waiting = typeof now?.restart_in === 'number';
  steady = now?.version === version && !waiting ? steady + 1 : 0;
  quiet = steady || waiting ? 0 : quiet + 1;
  const text = !now ? 'The server does not answer.' : waiting ? `It restarts in ${Math.ceil(now.restart_in / 60)} min.` : `It runs ${now.version}.`;
  if (text !== said) console.log((said = text));
  if (steady >= STEADY) process.exit(0);
  if (quiet >= CALLED_OFF) {
    console.error(`The server does not run ${version}, and no restart is announced: it was called off, or the new version did not start (journalctl -u 4knights-apply).`);
    process.exit(1);
  }
  await new Promise((r) => setTimeout(r, every));
}
console.error(`The server still does not run ${version}.`);
process.exit(1);
