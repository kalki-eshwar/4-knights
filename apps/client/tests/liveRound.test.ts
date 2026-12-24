// Following a live round: streamed games, the round read now and then, and
// what happens when either fails or is behind.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { clockRuns, gameSplitter, heldBack, pliesAt, splitGames, toMove, withPositions, type RoundGame } from '../src/shell/broadcasts';
import { followRound, newer, sharedRounds, type Following, type Sources } from '../src/shell/liveRound';
import type { Clock } from '../src/shell/every';

const pgn = (id: string, moves: string, result = '*') => `[Event "Cup"]\n[White "A"]\n[Black "B"]\n[Result "${result}"]\n[GameURL "https://lichess.org/broadcast/cup/round-1/abcdefgh/${id}"]\n\n${moves} ${result}\n`;
const E4 = '1. e4 { [%clk 1:00:00] }';
const E5 = `${E4} 1... e5 { [%clk 0:59:00] }`;
const games = (...p: string[]) => splitGames(p.join('\n'));
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

/** Lichess, moved by hand. */
function lichess(first: RoundGame[]) {
  let now = 1_000_000;
  let due: { at: number; run: () => void } | null = null;
  const l = {
    round: first as RoundGame[] | Error,
    reads: 0,
    streams: 0,
    waited: [] as number[],
    send: (_: string) => {},
    drop: () => {},
    refuse: false,
    shown: [] as Following[],
    pass: async (ms: number) => {
      const end = now + ms;
      while (due && due.at <= end) {
        const d = due;
        due = null;
        now = Math.max(now, d.at);
        d.run();
        await settle();
      }
      now = end;
      await settle();
    },
  };
  const clock: Clock = { now: () => now, set: (run, ms) => (due = { at: now + ms, run }), clear: () => (due = null), onShown: () => () => {} };
  const from: Sources = {
    now: () => now,
    clock,
    wait: (ms) => {
      l.waited.push(ms);
      return new Promise((r) => setTimeout(r, 0));
    },
    read: async () => {
      l.reads++;
      if (l.round instanceof Error) throw l.round;
      return l.round;
    },
    stream: (_id, onOpen, onGame, signal) => {
      l.streams++;
      if (l.refuse) return new Promise(() => {});
      onOpen();
      l.send = onGame;
      return new Promise((done) => {
        l.drop = done;
        signal.addEventListener('abort', () => done());
      });
    },
    position: async (text) => (text.includes('e5 {') ? { fen: 'after-e5 w KQkq - 0 2', lastMove: 'e7e5' } : { fen: 'after-e4 b KQkq - 0 1', lastMove: 'e2e4' }),
  };
  const stop = followRound('abcdefgh', { games: first, at: now }, (f) => l.shown.push(f), from);
  return { ...l, l, stop, last: () => l.shown[l.shown.length - 1], now: () => now };
}

describe('the moves of a game', () => {
  test('are counted without comments, side lines and marks', () => {
    const [g] = games(pgn('g1', '1. e4 { good [%clk 1:00:00] } 1... c5 (1... e5 2. Nf3 (2. f4)) 2. Nf3 $1 d6 3. O-O'));
    assert.equal(g.plies, 5);
    assert.equal(games(pgn('g1', '1.e4 e5 2.Nxe5+ Qe7 3.exd8=Q# O-O-O'))[0].plies, 6);
    assert.equal(games(pgn('g1', ''))[0].plies, 0);
  });
  test('go on from the position a game began at', () => {
    assert.equal(pliesAt('8/8/8/8/8/8/8/8 b - - 0 11'), 21);
    assert.equal(games(pgn('g1', '11... Kd7').replace('[Result', '[FEN "8/8/8/8/8/8/8/8 b - - 0 11"]\n[Result'))[0].plies, 22);
  });
  test('win over a position that is older than they are', () => {
    const [g] = games(pgn('g1', E5));
    const [same] = withPositions([g], [{ id: 'g1', fen: 'x b KQkq - 0 1', lastMove: 'e2e4', thinkTime: 5 }], 1000);
    assert.equal(same, g);
  });
});

test('a stream is cut into games wherever its pieces end', () => {
  const got: string[] = [];
  const take = gameSplitter((p) => got.push(p));
  const text = `${pgn('g1', E4)}\n\n${pgn('g2', E5)}\n\n\n`;
  for (const c of text) take(c);
  assert.equal(got.length, 2);
  assert.equal(splitGames(got[1])[0].plies, 2);
});

test('a streamed move is shown at once, and the other clock runs from then on', async () => {
  const f = lichess(games(pgn('g1', E4), pgn('g2', E4)));
  await settle();
  assert.equal(f.last().streaming, true);
  await f.pass(4000);
  f.l.send(pgn('g1', E5));
  await settle();
  const [g, other] = f.last().games;
  assert.deepEqual([g.plies, g.fen, g.lastMove, g.movedAt], [2, 'after-e5 w KQkq - 0 2', 'e7e5', f.now()]);
  assert.deepEqual([toMove(g), clockRuns(g), g.clock], ['w', 'w', { w: 3_600_000, b: 3_540_000 }]);
  assert.equal(other.plies, 1);
  // The game over: no clock runs, no one is to move.
  f.l.send(pgn('g1', E5, '1-0'));
  await settle();
  assert.deepEqual([f.last().games[0].live, toMove(f.last().games[0]), clockRuns(f.last().games[0])], [false, null, null]);
  f.stop();
});

test('a reading that is a moment ahead of the stream does not end it', async () => {
  const f = lichess(games(pgn('g1', E4)));
  await settle();
  f.l.round = games(pgn('g1', E5));
  await f.pass(15_000);
  assert.equal(f.last().games[0].plies, 2);
  f.l.send(pgn('g1', E5));
  await settle();
  await f.pass(60_000);
  assert.deepEqual([f.l.streams, f.last().streaming, f.l.reads], [1, true, 5]);
  f.stop();
});

test('moves that are held back say so, also when they are streamed', async () => {
  assert.deepEqual([heldBack({ delay: 900 }), heldBack({ delay: 60 }), heldBack({ delay: 20 }), heldBack({ delay: 0 }), heldBack(undefined)], ['15 minutes', 'a minute', '20 seconds', null, null]);
  const f = lichess(games(pgn('g1', E4)).map((g) => ({ ...g, delay: 900 })));
  await settle();
  f.l.send(pgn('g1', E5));
  f.l.send(pgn('g2', E4));
  await settle();
  assert.deepEqual(f.last().games.map((g) => g.delay), [900, 900]);
  f.stop();
});

test('no stream: the round is read, and failing to is said', async () => {
  const f = lichess(games(pgn('g1', E4)));
  f.l.refuse = true;
  f.l.drop();
  await settle();
  assert.equal(f.last().streaming, false);
  f.l.round = games(pgn('g1', E5));
  await f.pass(15_000);
  assert.equal(f.last().games[0].plies, 2);
  f.l.round = new Error('offline');
  await f.pass(15_000);
  assert.deepEqual([f.last().stale, f.last().games[0].plies], [true, 2]);
  f.stop();
  const n = f.l.shown.length;
  await f.pass(60_000);
  assert.equal(f.l.shown.length, n);
});

test('a stream that ends, or goes quiet while moves are made, is begun again', async () => {
  const f = lichess(games(pgn('g1', E4)));
  await settle();
  f.l.drop();
  await settle();
  assert.equal(f.l.streams, 2);
  f.l.round = games(pgn('g1', E5));
  await f.pass(15_000);
  assert.equal(f.last().games[0].plies, 2);
  await f.pass(15_000);
  assert.equal(f.l.streams, 3);
  f.stop();
});

test('a move lost on the way is read, and the connection that brings the others stays', async () => {
  const f = lichess(games(pgn('g1', E4), pgn('g2', E4)));
  await settle();
  f.l.round = games(pgn('g1', E5), pgn('g2', E4));
  // Another game goes on being streamed all the while.
  for (let i = 0; i < 4; i++) {
    await f.pass(14_000);
    f.l.send(pgn('g2', i % 2 ? E5 : E4));
    await settle();
    await f.pass(1000);
  }
  assert.equal(f.last().games[0].plies, 2);
  assert.equal(f.l.streams, 1);
  assert.deepEqual(f.l.waited, []);
  f.stop();
});

test('a lost connection is asked for again at once, every time, and the round read every few seconds until then', async () => {
  const f = lichess(games(pgn('g1', E4)));
  await settle();
  for (let i = 0; i < 6; i++) {
    f.l.drop();
    await settle();
  }
  assert.equal(f.l.streams, 7);
  assert.deepEqual([...new Set(f.l.waited)], [1000]);
  f.l.refuse = true;
  f.l.drop();
  await settle();
  const reads = f.l.reads;
  await f.pass(30_000);
  assert.ok(f.l.reads - reads >= 5, String(f.l.reads - reads));
  f.stop();
});

test('a round read from an older copy does not take a streamed move back', () => {
  const [e4] = games(pgn('g1', E4));
  const [e5] = games(pgn('g1', E5)).map((g) => ({ ...g, movedAt: 50 }));
  assert.equal(newer(e5, e4, true), e5);
  // But a move that was taken back in the broadcast goes, once the stream has been quiet.
  assert.equal(newer(e5, e4, false), e4);
  assert.equal(newer(e4, e5, true), e5);
  // Lichess knows better how long the player has been thinking.
  assert.equal(newer(e5, { ...e5, movedAt: 40 }, true).movedAt, 40);
  assert.equal(newer(e5, { ...e5, movedAt: null }, false).movedAt, 50);
});

test('screens that show the same round share one stream; another round closes what is not shown', async () => {
  const open: string[] = [];
  let send = (_: string) => {};
  const from: Sources = {
    now: () => 1,
    clock: { now: () => 1, set: () => {}, clear: () => {}, onShown: () => () => {} },
    wait: () => new Promise((r) => setTimeout(r, 0)),
    read: async () => [],
    stream: (id, onOpen, onGame, signal) => {
      open.push(id);
      send = onGame;
      onOpen();
      return new Promise((done) => signal.addEventListener('abort', () => (open.splice(open.indexOf(id), 1), done())));
    },
    position: async () => ({ fen: 'x w - - 0 2', lastMove: 'e7e5' }),
  };
  const watch = sharedRounds(from, 20);
  const start = { games: games(pgn('g1', E4)), at: 1 };
  const list: Following[] = [], board: Following[] = [];
  const leaveList = watch('one', start, (f) => list.push(f));
  await settle();
  send(pgn('g1', E5));
  await settle();
  leaveList();
  const heard = list.length;
  const leaveBoard = watch('one', start, (f) => board.push(f));
  // What came in meanwhile is there at once, over the same connection.
  assert.deepEqual([board[0].games[0].plies, open], [2, ['one']]);
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual([open, list.length], [['one'], heard]);
  leaveBoard();
  const leave = watch('two', start, () => {});
  assert.deepEqual(open, ['two']);
  leave();
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(open, []);
});
