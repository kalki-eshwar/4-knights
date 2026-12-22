import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { dateRange, matches, roundStatus, splitGames, who } from '../src/shell/broadcasts';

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

test('a search needs every word', () => {
  const p = { tour: { id: 'x', name: 'Sunway Sitges 2026 | Group A', info: { location: 'Sitges, Spain' } }, round: { id: 'r', name: 'Round 10' } };
  assert.equal(matches(p, ''), true);
  assert.equal(matches(p, 'sitges group'), true);
  assert.equal(matches(p, 'spain round'), true);
  assert.equal(matches(p, 'sitges tcec'), false);
});

test('dates collapse to one when the start and end are the same day', () => {
  const day = Date.UTC(2026, 11, 12, 12);
  assert.equal(dateRange(undefined), '');
  assert.equal(dateRange([day]), dateRange([day, day + 1000]));
});
