import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { cleanKept, difficulty, nextPuzzle, puzzleState, rated, recordPuzzle, retried, START_RATING } from '../src/shell/puzzles';
import { addPuzzleFile } from '../src/shell/puzzleStore';
import { playerGames } from '../src/shell/onlineGames';
import { cleanOpponents } from '../src/shell/opponents';
import { inBackup, makeBackup, readBackup, restoreBackup, summary } from '../src/shell/backup';
import type { KnownDb } from '../src/shell/databases';

const stored = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    get length() {
      return stored.size;
    },
    key: (i: number) => [...stored.keys()][i] ?? null,
    getItem: (k: string) => stored.get(k) ?? null,
    setItem: (k: string, v: string) => void stored.set(k, v),
    removeItem: (k: string) => void stored.delete(k),
  },
});

const asked: string[] = [];
/** How many batches Lichess gave: each has puzzles of its own. */
let batches = 0;
let imported: { path: string; text: string }[] = [];
const month = (n: number) => Array.from({ length: n }, (_, i) => `[Event "Live Chess"]\n[Round "${i}"]\n\n1. e4 *\n`).join('\n');

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input), 'http://app.test');
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  if (url.pathname === '/api/parse_pgn') {
    const sans = body.text.replace(' *', '').split(' ');
    return Response.json({ games: [{ nodes: sans.map((san: string, i: number) => ({ san, uci: 'e2e4', fen: `8/8/8/8/8/8/8/8 ${i % 2 ? 'w' : 'b'} - - 0 1` })) }] });
  }
  if (url.pathname === '/api/puzzle_store') return Response.json(null);
  if (url.pathname === '/api/database_pgn') return Response.json(body.path === '/huge' ? { games: 9, pgn: null } : { games: 2, pgn: 'PGN' });
  if (url.pathname === '/api/own_database_path') return Response.json(`/new/${body.name}`);
  if (url.pathname === '/api/import_pgn_text_into') {
    imported.push(body);
    return Response.json({ games: 2, duplicates: 0, database: { path: body.path } });
  }
  asked.push(url.href);
  if (url.host === 'lichess.org') {
    const start = ++batches * 100;
    const puzzles = Array.from({ length: 15 }, (_, i) => ({
      game: { pgn: 'e4 e5 Nf3', players: [{ name: 'A', color: 'white' }, { name: 'B', color: 'black' }] },
      puzzle: { id: `p${start + i}`, rating: 1500, solution: ['e7e5'], themes: ['fork'] },
    }));
    return Response.json({ puzzles });
  }
  assert.equal(url.host, 'api.chess.com');
  if (url.pathname === '/pub/player/nobody/games/archives') return new Response('', { status: 404 });
  if (url.pathname.endsWith('/archives')) {
    return Response.json({ archives: ['https://api.chess.com/pub/player/x/games/2026/10', 'https://api.chess.com/pub/player/x/games/2026/11', 'https://evil.test/games/2026/12'] });
  }
  return new Response(month(40));
}) as typeof fetch;

beforeEach(() => {
  asked.length = 0;
  imported = [];
});

test('the puzzle rating follows the results, and settles', () => {
  assert.equal(rated(1500, 1500, true, 0), 1524);
  assert.equal(rated(1500, 1500, false, 100), 1492);
  assert.ok(rated(1500, 2300, true, 0) > rated(1500, 1500, true, 0));
  assert.equal(rated(400, 400, false, 0), 400);
  assert.deepEqual([700, 1190, 1500, 1700, 2400].map(difficulty), ['easiest', 'easier', 'normal', 'harder', 'hardest']);
});

test('puzzles come one by one, none twice, and the missed ones stay', async () => {
  const seen = new Set<string>();
  for (let i = 0; i < 20; i++) seen.add((await nextPuzzle('fork')).id);
  assert.equal(seen.size, 20);
  assert.ok(asked.every((u) => u.startsWith('https://lichess.org/api/puzzle/batch/fork?')));
  const p = await nextPuzzle('fork');
  assert.deepEqual([p.side, p.from], ['b', 'A – B']);
  recordPuzzle(p, false, 'fork');
  assert.ok(puzzleState().rating < START_RATING);
  assert.deepEqual(puzzleState().missed.map((m) => m.id), [p.id]);
  retried(p, false);
  assert.equal(puzzleState().missed.length, 1);
  retried(p, true);
  assert.deepEqual([puzzleState().missed.length, puzzleState().played], [0, 1]);
});

test('damaged progress and opponents do not break the screens', () => {
  assert.equal(cleanKept('x').rating, START_RATING);
  assert.deepEqual(cleanKept({ rating: 1e9, missed: [{ id: 1 }], waiting: { fork: 'x' }, theme: 'nope' }), { ...cleanKept(null), waiting: { fork: [] } });
  assert.deepEqual(cleanOpponents([{ id: 'a', name: 'A', names: [], dbPath: '/x' }, null, 3]), []);
  assert.equal(cleanOpponents([{ id: 'a', name: 'A', names: ['A'], dbPath: '/x', me: 'q' }])[0].me, 'w');
});

test('Chess.com games come newest month first, until there are enough', async () => {
  await playerGames('chesscom', 'Someone', 30);
  assert.deepEqual(asked.map((u) => u.replace('https://api.chess.com/pub/player/someone/games/', '')), ['archives', '2026/12/pgn']);
  asked.length = 0;
  const all = await playerGames('chesscom', 'someone', 1000);
  assert.equal((all.match(/\[Event /g) ?? []).length, 120);
  assert.ok(asked.every((u) => u.startsWith('https://api.chess.com/pub/player/someone/games/')));
  await assert.rejects(playerGames('chesscom', 'nobody', 5), /no Chess.com player/);
  await assert.rejects(playerGames('chesscom', '../../x', 5), /not a Chess.com user name/);
});

test('a backup has what is the user’s, and no sign-in', async () => {
  stored.clear();
  stored.set('sq.repertoire', '[{"id":"1"}]');
  stored.set('sq.theme', '"dark"');
  stored.set('sq.opponents', '[{"dbPath":"/mine"},{"dbPath":"/mine2"}]');
  stored.set('sq.lichess.token', '"secret"');
  stored.set('sq.online.tokens', '{"a":"secret"}');
  stored.set('sq.engines', '[{"path":"/bin/x"}]');
  stored.set('other', '1');
  const known = [
    { kind: 'mine', path: '/mine', name: 'mine' },
    { kind: 'lichess', path: '/huge', name: 'huge' },
    { kind: 'general', path: '/elsewhere', name: 'elsewhere' },
  ] as KnownDb[];
  const { backup, skipped } = await makeBackup(known, { '/huge': { on: true }, '/elsewhere': { on: false } });
  assert.deepEqual(Object.keys(backup.data).sort(), ['sq.opponents', 'sq.repertoire', 'sq.theme']);
  assert.ok(!JSON.stringify(backup).includes('secret'));
  assert.deepEqual([backup.games.map((g) => g.kind), skipped], [['mine'], ['huge']]);
  assert.deepEqual(summary(backup), { lines: 1, opponents: 2, games: 2 });

  stored.clear();
  stored.set('sq.theme', '"light"');
  stored.set('sq.lichess.token', '"mine"');
  const read = readBackup(JSON.stringify({ ...backup, data: { ...backup.data, 'sq.lichess.token': '"theirs"', 'sq.engines': '[]' } }));
  const added: string[] = [];
  await restoreBackup(read, { known: [], addKnownDatabase: (d) => void added.push(d.path) });
  assert.deepEqual([stored.get('sq.theme'), stored.get('sq.lichess.token'), stored.has('sq.engines')], ['"dark"', '"mine"', false]);
  // An opponent whose games were in a restored database is found in it here.
  assert.equal(stored.get('sq.opponents'), '[{"dbPath":"/new/my-games"},{"dbPath":"/mine2"}]');
  assert.deepEqual([added, imported.map((i) => i.text)], [['/new/my-games'], ['PGN']]);
});

test('files that are no backup are refused', () => {
  for (const bad of ['', '{}', '[]', 'null', '{"format":"4knights-backup","version":1}']) assert.throws(() => readBackup(bad), /not a 4Knights backup/);
  assert.throws(() => readBackup('{"format":"4knights-backup","version":3,"data":{},"games":[]}'), /newer version/);
  assert.ok(!inBackup('sq.lichess.token') && inBackup('sq.opponents') && !inBackup('theme'));
});

test('puzzles kept on the device come first, and Lichess only when they run out', async () => {
  const before = asked.length;
  const kept = [{ id: 'k1', themes: ['pin'] }, { id: 'k2', themes: ['pin'] }].map((p) => ({ ...p, fen: '8/8/8/8/8/8/8/K1k5 w - - 0 1', side: 'w', solution: ['a1a2'], rating: 1500, last: 'c2c1' }));
  const was = globalThis.fetch;
  let online = true;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = String(input);
    if (path === '/api/add_puzzles') return Response.json(2);
    if (path === '/api/puzzle_store') return Response.json({ puzzles: 0, making: null });
    if (path === '/api/stored_puzzles') {
      const { theme, skip } = JSON.parse(String(init?.body)) as { theme?: string; skip: string[] };
      return Response.json(kept.filter((p) => (!theme || p.themes.includes(theme)) && !skip.includes(p.id)).slice(0, 1));
    }
    if (!online && path.startsWith('https:')) throw new TypeError('offline');
    return was(input, init);
  }) as typeof fetch;
  try {
    assert.equal(await addPuzzleFile('/p.csv', 5), 2);
    assert.deepEqual([(await nextPuzzle('pin')).id, (await nextPuzzle('mix')).id].sort(), ['k1', 'k2']);
    assert.equal(asked.length, before, 'nothing was asked of Lichess');
    // Lichess is not asked unless it may be: the oldest one comes again.
    assert.ok((await nextPuzzle('pin', false)).id.startsWith('k'));
    await assert.rejects(nextPuzzle('zugzwang', false), /none of this theme/);
    assert.equal(asked.length, before);
    // Both were seen: Lichess has more.
    const p = await nextPuzzle('pin');
    assert.ok(p.id.startsWith('p'));
    online = false;
    // A theme that neither has while offline says why.
    await assert.rejects(nextPuzzle('zugzwang'), /internet/);
  } finally {
    globalThis.fetch = was;
  }
});
