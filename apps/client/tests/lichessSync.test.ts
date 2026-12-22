import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { timeLimit } from '../src/api';
import { gameIds, lastSynced, startTimes, syncGames } from '../src/shell/lichessSync';

// A pretend Lichess and a pretend app: the sync itself is the real one.

interface Game {
  id: string;
  start: number;
  result: string;
}
const stored = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v), removeItem: (k: string) => void stored.delete(k) },
});

let games: Game[] = [];
let kept: string[] = [];
let asked: URL[] = [];
/** Makes the nth request for finished games fail. */
let failPage = 0;

const START = Date.UTC(2026, 0, 1);
const two = (n: number) => String(n).padStart(2, '0');
function pgn(g: Game): string {
  const d = new Date(g.start);
  return `[Event "Rated rapid game"]
[Site "https://lichess.org/${g.id}"]
[UTCDate "${d.getUTCFullYear()}.${two(d.getUTCMonth() + 1)}.${two(d.getUTCDate())}"]
[UTCTime "${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}"]
[Result "${g.result}"]

1. e4 ${g.result}

`;
}
const game = (n: number, result = '1-0'): Game => ({ id: `g${String(n).padStart(7, '0')}`, start: START + n * 60_000, result });

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input), 'http://app.test');
  if (url.pathname === '/api/import_pgn_text_into') {
    const ids = gameIds(JSON.parse(String(init?.body)).text);
    const fresh = ids.filter((id) => !kept.includes(id));
    kept.push(...fresh);
    return Response.json({ file: '', games: fresh.length, duplicates: ids.length - fresh.length, errors: 0, seconds: 0, games_per_second: 0, database: { path: '/lichess.sqdb' } });
  }
  assert.equal(url.host, 'lichess.org');
  asked.push(url);
  if (url.pathname.startsWith('/game/export/')) {
    const g = games.find((x) => url.pathname.endsWith(x.id));
    return g ? new Response(pgn(g)) : new Response('', { status: 404 });
  }
  const q = url.searchParams;
  if (q.get('ongoing') === 'true') return new Response(games.filter((g) => g.result === '*').map(pgn).join(''));
  if (failPage && --failPage === 0) return new Response('', { status: 429 });
  let list = games.filter((g) => g.result !== '*').sort((a, b) => a.start - b.start);
  if (q.has('since')) list = list.filter((g) => g.start >= Number(q.get('since')));
  if (q.get('sort') !== 'dateAsc') list.reverse();
  return new Response(list.slice(0, Number(q.get('max'))).map(pgn).join(''));
}) as typeof fetch;

const shell = { known: [{ kind: 'lichess', path: '/lichess.sqdb' }], addKnownDatabase: () => undefined, setDb: () => undefined, db: null } as unknown as Parameters<typeof syncGames>[0];
const sync = () => syncGames(shell, 'Someone', START + 1e10);

beforeEach(() => {
  stored.clear();
  games = [];
  kept = [];
  asked = [];
  failPage = 0;
});

test('the start and id of each game are read from the PGN', () => {
  const text = pgn(game(1)) + pgn(game(2, '*'));
  assert.deepEqual(startTimes(text), [START + 60_000, START + 120_000]);
  assert.deepEqual(gameIds(text), ['g0000001', 'g0000002']);
});

test('the first sync brings the latest games, the next only what is new', async () => {
  games = Array.from({ length: 400 }, (_, i) => game(i));
  assert.equal((await sync())?.games, 300);
  games.push(game(400), game(401));
  assert.equal((await sync())?.games, 2);
  assert.equal((await sync())?.games, 0);
  assert.equal(lastSynced('someone'), START + 1e10);
});

test('a game still being played at one sync is brought in once it ends', async () => {
  games = [game(1), game(2, '*'), game(3)];
  await sync();
  assert.deepEqual(kept.sort(), ['g0000001', 'g0000003']);
  // It goes on for a while; others start and end meanwhile.
  games.push(game(4));
  await sync();
  assert.ok(!kept.includes('g0000002'));
  games[1].result = '0-1';
  assert.equal((await sync())?.games, 1);
  assert.ok(kept.includes('g0000002'));
  // It is not asked for again.
  asked = [];
  await sync();
  assert.ok(!asked.some((u) => u.pathname.startsWith('/game/export/')));
});

test('an unfinished game that was aborted is let go', async () => {
  games = [game(1), game(2, '*')];
  await sync();
  games = [game(1)];
  await sync();
  asked = [];
  await sync();
  assert.ok(!asked.some((u) => u.pathname.startsWith('/game/export/')));
});

test('more new games than one page holds are all brought in', async () => {
  games = [game(0)];
  await sync();
  games = Array.from({ length: 2500 }, (_, i) => game(i));
  assert.equal((await sync())?.games, 2499);
  assert.equal(kept.length, 2500);
});

test('a sync that fails part of the way goes on from there', async () => {
  games = [game(0)];
  await sync();
  games = Array.from({ length: 2500 }, (_, i) => game(i));
  failPage = 2;
  const failure = await sync().then(
    () => '',
    (e: Error) => e.message,
  );
  assert.ok(failure.includes('pause'), failure);
  assert.equal(kept.length, 1000);
  asked = [];
  await sync();
  assert.equal(kept.length, 2500);
  assert.equal(Number(asked.find((u) => u.searchParams.has('since'))?.searchParams.get('since')), game(999).start);
});

test('after a sync by an earlier version, the month before it is looked through again', async () => {
  games = [game(1), game(2)];
  stored.set('sq.lichess.synced', JSON.stringify({ someone: START + 10 * 60_000 }));
  assert.equal((await sync())?.games, 2);
});

test('waiting for the sign-in and long database work have no time limit', () => {
  for (const cmd of ['oauth_wait', 'merge_database', 'export_database', 'import_pgn_text_into']) assert.equal(timeLimit(cmd), null, cmd);
  assert.equal(timeLimit('position'), 90_000);
});
