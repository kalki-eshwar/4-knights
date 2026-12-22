import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { clockRuns, dateRange, firstView, groupCurrent, roundStatus, splitGames, timeLeft, who, withPositions, type BroadcastPreview } from '../src/shell/broadcasts';

const game = (n: number, result: string, moves: string) => `[Event "Round 9: A${n} - B${n}"]
[Site "https://lichess.org/broadcast/x/round-9/abc/G${n}"]
[Round "9.${n}"]
[White "A${n}"]
[Black "B${n}"]
[Result "${result}"]
[WhiteElo "2631"]
[WhiteTitle "GM"]
[BlackElo "2502"]
[GameURL "https://lichess.org/broadcast/x/round-9/abc/G${n}"]

${moves}
`;

describe('splitGames', () => {
  const pgn = [
    game(1, '1-0', '1. e4 { [%eval 0.18] [%clk 1:30:55] } 1... e5 { [%clk 1:30:27] } 2. Nf3 Nc6 3. Bc4 1-0'),
    game(2, '*', '1. d4 d5 2. c4 *'),
    game(3, '1/2-1/2', '1/2-1/2'),
  ].join('\n');

  test('one entry per game, with the tags the list shows', () => {
    const g = splitGames(pgn);
    assert.equal(g.length, 3);
    assert.equal(g[0].white, 'A1');
    assert.equal(g[0].black, 'B1');
    assert.equal(g[0].whiteTitle, 'GM');
    assert.equal(g[0].whiteElo, '2631');
    assert.equal(g[0].board, '1');
    assert.equal(g[2].board, '3');
    assert.ok(g[0].pgn.startsWith('[Event '));
    assert.ok(g[0].pgn.includes('1. e4'));
  });

  test('moves are counted outside comments and a game without a result is live', () => {
    const g = splitGames(pgn);
    assert.equal(g[0].moves, 3);
    assert.equal(g[1].moves, 2);
    assert.equal(g[1].live, true);
    assert.equal(g[0].live, false);
    assert.equal(g[2].moves, 0);
  });

  test('each game keeps its own text and a key that follows it', () => {
    const g = splitGames(pgn);
    assert.ok(!g[0].pgn.includes('A2'));
    assert.equal(new Set(g.map((x) => x.key)).size, 3);
    assert.equal(g[1].key, 'https://lichess.org/broadcast/x/round-9/abc/G2');
  });

  test('empty or odd text gives no games', () => {
    assert.deepEqual(splitGames(''), []);
    assert.deepEqual(splitGames('not a pgn'), []);
    assert.equal(splitGames(pgn.replace(/\n/g, '\r\n')).length, 3);
  });
});

describe('roundStatus', () => {
  const now = 1_000_000;
  test('live, upcoming and finished', () => {
    assert.equal(roundStatus({ id: 'a', name: 'R', ongoing: true }, now), 'live');
    assert.equal(roundStatus({ id: 'a', name: 'R', finished: true, startsAt: 5 }, now), 'finished');
    assert.equal(roundStatus({ id: 'a', name: 'R', startsAt: now + 1 }, now), 'upcoming');
    assert.equal(roundStatus({ id: 'a', name: 'R', startsAt: now - 1 }, now), 'live');
    assert.equal(roundStatus({ id: 'a', name: 'R' }, now), 'upcoming');
  });
});

test('players read the way lichess lists them', () => {
  assert.equal(who('Carlsen, Magnus', 'GM', '2830'), 'GM Carlsen, Magnus 2830');
  assert.equal(who('Anna', '', ''), 'Anna');
});

const prev = (id: string, round: BroadcastPreview['round']): BroadcastPreview => ({ tour: { id, name: id }, round });

describe('the current broadcasts', () => {
  const now = 1_000_000;
  const live = prev('live1', { id: 'r1', name: 'R1', ongoing: true, startsAt: now - 5 });
  const soonLate = prev('soon2', { id: 'r2', name: 'R2', startsAt: now + 9000 });
  const soonEarly = prev('soon1', { id: 'r3', name: 'R3', startsAt: now + 100 });
  const between = prev('between', { id: 'r4', name: 'R4', finished: true, startsAt: now - 900 });
  const unscheduled = prev('nodate', { id: 'r5', name: 'R5' });

  test('sorted into live and soon, the soonest first, a tournament between rounds counting as soon', () => {
    const g = groupCurrent([live, soonLate, between], [soonEarly, unscheduled], now);
    assert.deepEqual(g.live.map((p) => p.tour.id), ['live1']);
    assert.deepEqual(g.soon.map((p) => p.tour.id), ['soon1', 'soon2', 'between', 'nodate']);
  });

  test('a tournament in both lists is shown once', () => {
    const g = groupCurrent([live], [live, soonEarly], now);
    assert.equal(g.live.length + g.soon.length, 2);
  });

  test('the first view is the one that has something in it', () => {
    assert.equal(firstView({ live: 2, soon: 5 }), 'live');
    assert.equal(firstView({ live: 0, soon: 5 }), 'soon');
    assert.equal(firstView({ live: 0, soon: 0 }), 'finished');
  });
});

test('dates collapse to one when the start and end are the same day', () => {
  const day = Date.UTC(2026, 11, 12, 12);
  assert.equal(dateRange(undefined), '');
  assert.equal(dateRange([day]), dateRange([day, day + 1000]));
});

describe('clocks and positions', () => {
  const pgn = [game(1, '*', '1. e4 { [%eval 0.18] [%clk 1:30:55] } 1... e5 { [%clk 1:30:27] } 2. Nf3 { [%clk 1:29:00] } *'), game(2, '1-0', '1. d4 d5 1-0')].join('\n');
  const fen = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2';
  const playing = [{ id: 'G1', fen, lastMove: 'g1f3', thinkTime: 60, players: [{ clock: 534000 }, { clock: 542700 }] }];

  test('the last clock time of each player is read from the moves', () => {
    const [a, b] = splitGames(pgn);
    assert.deepEqual(a.clock, { w: 5340000, b: 5427000 });
    assert.deepEqual(b.clock, { w: null, b: null });
    assert.equal(clockRuns(a), null, 'it stands still while the last move time is not known');
    assert.equal(timeLeft(a, 'b'), 5427000);
  });

  test('the clock of the player to move in a live game counts down', () => {
    const [a, b] = withPositions(splitGames(pgn), playing, 1_000_000);
    assert.equal(a.fen, fen);
    assert.equal(clockRuns(a), 'b');
    assert.equal(timeLeft(a, 'b', 1_000_000), 5427000 - 60000);
    assert.equal(timeLeft(a, 'b', 1_005_000), 5427000 - 65000);
    assert.equal(timeLeft(a, 'w', 1_005_000), 5340000);
    assert.equal(timeLeft(a, 'b', 99_000_000), 0);
    // A game Lichess does not mention stays as it was.
    assert.equal(b.fen, null);
  });

  test('odd answers change nothing', () => {
    assert.deepEqual(withPositions(splitGames(pgn), undefined), splitGames(pgn));
    assert.deepEqual(withPositions(splitGames(pgn), [null, {}, { id: 'zz' }]), splitGames(pgn));
  });
});
