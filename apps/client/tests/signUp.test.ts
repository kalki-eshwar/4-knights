import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CloudError } from '../src/shell/cloud/server';
import type { NewKeys } from '../src/shell/cloud/crypto';
import { checkNewName, SignUp } from '../src/shell/cloud/signUp';

/** Keeps accounts as the server does; `fail` decides what happens to an answer. */
class Fake {
  accounts = new Map<string, string>();
  fail: 'answer lost' | 'not sent' | null = null;
  register = async (name: string, keys: NewKeys) => {
    if (this.fail === 'not sent') throw new CloudError('Could not reach the 4Knights server.', 0);
    if (this.accounts.has(name)) throw new CloudError('That name is taken.', 400);
    this.accounts.set(name, keys.auth);
    if (this.fail === 'answer lost') throw new CloudError('Could not reach the 4Knights server.', 0);
    return { name, token: 't' };
  };
  login = async (name: string, auth: string) => {
    if (this.accounts.get(name) !== auth) throw new CloudError('Wrong name or password.', 400);
    return { name, token: 't2', wrapped: 'w' };
  };
}
let made = 0;
const signUp = () =>
  new SignUp(async () => {
    const n = String(++made);
    return { master: new Uint8Array(32), code: `code ${n}`, keys: { salt: '', auth: `auth ${n}`, wrapped: '', recovery_auth: '', recovery_wrapped: '' } };
  });

test('an answer lost on its way does not lose the account', async () => {
  const server = new Fake();
  const s = signUp();
  server.fail = 'answer lost';
  await assert.rejects(s.go(server, 'at', 'anna', 'pass'), /reach/);
  server.fail = null;
  const { answer, attempt } = await s.go(server, 'at', 'anna', 'pass');
  assert.equal(answer.token, 't2');
  // The code shown is the one the server has.
  assert.equal(server.accounts.get('anna'), attempt.keys.auth);
  assert.equal(attempt.code.slice(5), attempt.keys.auth.slice(5));
  // It is over: the name is taken for the next one.
  await assert.rejects(s.go(server, 'at', 'anna', 'pass'), /taken/);
});

test('what never arrived is simply sent again', async () => {
  const server = new Fake();
  const s = signUp();
  server.fail = 'not sent';
  await assert.rejects(s.go(server, 'at', 'ben', 'pass'), /reach/);
  server.fail = null;
  assert.equal((await s.go(server, 'at', 'ben', 'pass')).answer.token, 't');
});

test('somebody else’s name stays taken, also after a lost answer', async () => {
  const server = new Fake();
  server.accounts.set('cleo', 'hers');
  const s = signUp();
  await assert.rejects(s.go(server, 'at', 'cleo', 'pass'), /taken/);
  server.fail = 'not sent';
  await assert.rejects(s.go(server, 'at', 'cleo', 'pass'), /reach/);
  server.fail = null;
  await assert.rejects(s.go(server, 'at', 'cleo', 'pass'), /taken/);
  assert.equal(server.accounts.get('cleo'), 'hers');
});

test('a name that will be refused is explained before it is sent', () => {
  for (const good of ['Anna', 'anna_k-2', 'abc', 'a'.repeat(20), '  Anna ']) assert.equal(checkNewName(good), null, good);
  const why: [string, RegExp][] = [
    ['', /Choose a name/],
    ['anna@example.com', /not an email/],
    ['Anna K', /no spaces/],
    ['Ännä', /letters A to Z/],
    ['2anna', /starts with a letter/],
    ['ab', /at least 3/],
    ['a'.repeat(21), /at most 20/],
    ['Guest7', /kept for guests/],
  ];
  for (const [name, reason] of why) assert.ok(reason.test(checkNewName(name) ?? ''), name);
});
