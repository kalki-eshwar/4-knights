// Checks a server from outside, as somebody new would use it: makes an
// account, signs in to it, sees that cloud storage takes an invitation, and
// deletes the account again. Runs after every deployment.
//
//   node deploy/check.mjs https://play.example.com

import { randomBytes } from 'node:crypto';

const site = process.argv[2]?.replace(/\/$/, '');
if (!site) throw new Error('Say which server: node deploy/check.mjs https://play.example.com');
const hex = (bytes) => randomBytes(bytes).toString('hex');
const name = `check-${hex(6)}`;
// The app makes these from the password; the server sees no more than this.
const keys = { salt: hex(16), auth: hex(32), wrapped: hex(60), recovery_auth: hex(32), recovery_wrapped: hex(60) };
// Where the installed apps ask from: their address is not the server's.
const Origin = 'tauri://localhost';

async function ask(what, method, path, { token, body, expect = [200] } = {}) {
  const r = await fetch(site + path, {
    method,
    headers: { Origin, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body && (typeof body === 'string' ? body : JSON.stringify(body)),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await r.text();
  if (!expect.includes(r.status)) throw new Error(`${what}: ${r.status} ${text.slice(0, 200)}`);
  if (r.headers.get('access-control-allow-origin') !== '*') throw new Error(`${what}: the installed apps may not read the answer`);
  console.log(`ok  ${what}`);
  return text.startsWith('{') ? JSON.parse(text) : null;
}

const page = await fetch(site, { signal: AbortSignal.timeout(30_000) });
if (!page.ok || !(await page.text()).includes('<div id="root">')) throw new Error(`The website does not come up: ${page.status}`);
console.log('ok  the website comes up');

const about = await ask('the server says what it offers', 'GET', '/api/server');
const { token } = await ask('a new account', 'POST', '/api/account/register', { body: { name, ...keys } });
try {
  const salt = await ask('its salt', 'POST', '/api/account/salt', { body: { name } });
  if (salt.salt !== keys.salt) throw new Error('The salt is not the one that was sent.');
  const signed = await ask('signing in', 'POST', '/api/account/login', { body: { name, auth: keys.auth } });
  if (signed.wrapped !== keys.wrapped) throw new Error('The locked key is not the one that was sent.');
  await ask('a file without a sign-in is refused', 'GET', '/api/cloud', { expect: [401] });
  if (about.cloud) {
    const free = !about.cloud.by_invitation;
    await ask(free ? 'a file is stored' : 'a file without an invitation is refused', 'PUT', `/api/cloud/${hex(16)}?was=0`, { token, body: 'x', expect: [free ? 200 : 403] });
  }
} finally {
  await ask('the account is deleted again', 'POST', '/api/account/delete', { token, body: { auth: keys.auth }, expect: [204] });
}
