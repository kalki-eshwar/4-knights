// Correspondence games: what the list and the messages say, and the requests.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CloudServer } from '../src/shell/cloud/server';
import { Mail, news, sorted, timeLeft, type MailGame } from '../src/shell/mail';

const game = (id: string, more: Partial<MailGame> = {}): MailGame => ({
  id, white: 'Ann', black: 'Ben', you: 'white', days: 3, ply: 0, fen: '', last: null, turn: 'white', left: 100, draw: null, result: null, reason: null, ended: null, ...more,
});

test('the time left is never said to be more than it is', () => {
  const day = 86400;
  assert.deepEqual([0, 59, 60, 3599, 3600, day, 2 * day - 1, 2 * day, 3 * day - 1, 14 * day].map(timeLeft), [
    'less than a minute', 'less than a minute', '1 minute', '59 minutes', '1 hour', '1 day', '1 day 23 hours', '2 days', '2 days 23 hours', '14 days',
  ]);
});

test('games are sorted by whom they wait for, in the order they came', () => {
  const s = sorted([game('a'), game('b', { turn: 'black' }), game('c'), game('d', { you: 'black', turn: 'black' }), game('e', { ended: 5, left: null })]);
  assert.deepEqual([s.yours, s.theirs, s.over].map((l) => l.map((g) => g.id)), [['a', 'c', 'd'], ['b'], ['e']]);
});

test('only what is new is told', () => {
  assert.equal(news(null, { games: 0, offers: 0 }), null);
  assert.equal(news(null, { games: 1, offers: 1 }), 'It is your move in a correspondence game.');
  assert.equal(news({ games: 1, offers: 0 }, { games: 3, offers: 0 }), 'It is your move in 3 correspondence games.');
  assert.equal(news({ games: 3, offers: 0 }, { games: 2, offers: 1 }), 'Somebody asks you for a correspondence game.');
  assert.equal(news({ games: 3, offers: 1 }, { games: 3, offers: 1 }), null);
});

test('a move says which position it is for, and an older server is explained', async () => {
  const asked: string[] = [];
  let status = 200;
  const mail = new Mail(
    new CloudServer('https://x.test', 'tok', async (url, init) => {
      asked.push(`${init?.method} ${String(url)} ${init?.body ?? ''}`);
      return new Response(status === 200 ? '{"games":[],"offers":[]}' : null, { status });
    }),
  );
  await mail.move('g1', 'e2e4', 0);
  assert.deepEqual(await mail.list(), { games: [], offers: [] });
  assert.deepEqual(asked, ['POST https://x.test/api/mail/games/g1 {"uci":"e2e4","ply":0}', 'GET https://x.test/api/mail ']);
  status = 404;
  await assert.rejects(mail.list(), /This server has no correspondence games yet/);
});
