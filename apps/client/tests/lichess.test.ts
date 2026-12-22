import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyEvent, canMove, clockLeft, endText, isOver, opensItself, resultOf, speedOf, turnOf } from '../src/shell/lichessGame';
import { ongoingRow, pairable, splitLines } from '../src/shell/lichessPlay';

const full = {
  type: 'gameFull',
  id: 'abc',
  white: { id: 'testuser', name: 'TestUser', rating: 1650 },
  black: { id: 'opp', name: 'Opp', title: 'NM', rating: 1700 },
  initialFen: 'startpos',
  rated: true,
  speed: 'blitz',
  variant: { key: 'standard' },
  clock: { initial: 300000, increment: 2000 },
  state: { type: 'gameState', moves: 'e2e4 e7e5', wtime: 298000, btime: 299000, winc: 2000, binc: 2000, status: 'started' },
};

test('a streamed line may arrive in pieces', () => {
  assert.deepEqual(splitLines('{"a":1}\n{"b"'), { lines: ['{"a":1}'], rest: '{"b"' });
  assert.deepEqual(splitLines('{"a":1}\n\n{"b":2}\n'), { lines: ['{"a":1}', '{"b":2}'], rest: '' });
  assert.deepEqual(splitLines(''), { lines: [], rest: '' });
});

test('the full game gives the players, your side, the moves and the clocks', () => {
  const g = applyEvent(null, full, 'testuser', 1000)!;
  assert.equal(g.you, 'w');
  assert.equal(g.black.title, 'NM');
  assert.deepEqual(g.moves, ['e2e4', 'e7e5']);
  assert.equal(g.wtime, 298000);
  assert.equal(g.winc, 2000);
  assert.equal(g.rated, true);
  assert.ok(g.startFen.startsWith('rnbqkbnr/pppppppp'));
  assert.equal(applyEvent(null, full, 'Somebody', 0)!.you, null, 'a watcher plays neither side');
  assert.equal(applyEvent(null, full, 'OPP', 0)!.you, 'b', 'names are compared without capitals');
});

test('a game state replaces the moves, clocks and result', () => {
  const g0 = applyEvent(null, full, 'testuser', 1000)!;
  const g1 = applyEvent(g0, { type: 'gameState', moves: 'e2e4 e7e5 g1f3', wtime: 297000, btime: 299000, status: 'started', bdraw: true }, 'testuser', 2000)!;
  assert.deepEqual(g1.moves, ['e2e4', 'e7e5', 'g1f3']);
  assert.equal(g1.drawOffer, 'b');
  assert.equal(g1.stamp, 2000);
  const g2 = applyEvent(g1, { type: 'gameState', moves: 'e2e4 e7e5 g1f3', status: 'resign', winner: 'black' }, 'testuser', 3000)!;
  assert.equal(isOver(g2.status), true);
  assert.equal(g2.winner, 'b');
  assert.equal(g2.wtime, 297000, 'a state without a clock keeps the last one');
  assert.equal(applyEvent(null, { type: 'gameState', moves: '' }, 'x', 0), null);
  assert.equal(applyEvent(g0, { type: 'chatLine' }, 'x', 0), g0);
});

test('clocks run only for the side to move, and only after both have moved', () => {
  const g = applyEvent(null, full, 'testuser', 1000)!;
  assert.equal(turnOf(g), 'w');
  assert.equal(clockLeft(g, 'w', 1500), 297500);
  assert.equal(clockLeft(g, 'b', 1500), 299000);
  const early = applyEvent(null, { ...full, state: { ...full.state, moves: 'e2e4' } }, 'testuser', 1000)!;
  assert.equal(clockLeft(early, 'b', 5000), 299000, 'no clock before the second move');
  assert.equal(clockLeft(g, 'w', 1000 + 999999), 0, 'never below zero');
  const over = applyEvent(g, { type: 'gameState', moves: 'e2e4 e7e5', status: 'mate', winner: 'white' }, 'testuser', 1000)!;
  assert.equal(clockLeft(over, 'w', 9000), 298000, 'stopped when the game is over');
});

test('results and their words', () => {
  const g = applyEvent(null, full, 'testuser', 0)!;
  assert.equal(resultOf(g), '*');
  const mate = { ...g, status: 'mate', winner: 'w' as const };
  assert.equal(resultOf(mate), '1-0');
  assert.equal(endText(mate), 'TestUser won by checkmate');
  assert.equal(endText({ ...g, status: 'resign', winner: 'w' }), 'Opp resigned');
  assert.equal(resultOf({ ...g, status: 'draw' }), '1/2-1/2');
  assert.equal(resultOf({ ...g, status: 'aborted' }), '*');
  assert.equal(endText({ ...g, status: 'outoftime', winner: 'b' }), 'TestUser ran out of time');
});

test('speed classes follow lichess', () => {
  assert.equal(speedOf(1, 0), 'bullet');
  assert.equal(speedOf(2, 1), 'bullet');
  assert.equal(speedOf(3, 0), 'blitz');
  assert.equal(speedOf(5, 3), 'blitz');
  assert.equal(speedOf(10, 0), 'rapid');
  assert.equal(speedOf(15, 10), 'rapid');
  assert.equal(speedOf(30, 0), 'classical');
  // The edges, as lichess counts them: time + 40 x increment, in seconds.
  assert.equal(speedOf(3, 0), 'blitz');
  assert.equal(speedOf(8, 0), 'rapid');
  assert.equal(speedOf(7, 3), 'rapid');
  assert.equal(speedOf(25, 0), 'classical');
  assert.equal(speedOf(20, 5), 'rapid');
  assert.equal(speedOf(20, 10), 'classical');
});

test('only rapid and classical can be paired, as lichess allows for other programs', () => {
  for (const [m, i] of [[1, 0], [2, 1], [3, 0], [3, 2], [5, 0], [5, 3]] as const) assert.equal(pairable(m, i), false, `${m}+${i}`);
  for (const [m, i] of [[10, 0], [10, 5], [15, 10], [30, 0], [30, 20]] as const) assert.equal(pairable(m, i), true, `${m}+${i}`);
});

test('you move only on your turn, with the board and Lichess at the same move', () => {
  const g = applyEvent(null, full, 'testuser', 0)!;
  assert.equal(g.you, 'w');
  const shown = ['e2e4', 'e7e5'];
  assert.ok(canMove(g, shown, false));
  // Your move is on its way: the board already shows it, with the opponent to move.
  assert.ok(!canMove(g, [...shown, 'g1f3'], true));
  assert.ok(!canMove(g, shown, true));
  // Lichess has it; it is the opponent's turn.
  const sent = applyEvent(g, { type: 'gameState', moves: 'e2e4 e7e5 g1f3', status: 'started' }, 'testuser', 0)!;
  assert.ok(!canMove(sent, [...shown, 'g1f3'], false));
  // The reply is in, but the board still shows the position before it.
  const reply = applyEvent(g, { type: 'gameState', moves: 'e2e4 e7e5 g1f3 b8c6', status: 'started' }, 'testuser', 0)!;
  assert.ok(!canMove(reply, [...shown, 'g1f3'], false));
  assert.ok(!canMove(reply, [...shown, 'g1f3', 'g8f6'], false));
  assert.ok(canMove(reply, [...shown, 'g1f3', 'b8c6'], false));
  // Over, or only watching.
  assert.ok(!canMove({ ...g, status: 'resign' }, shown, false));
  assert.ok(!canMove({ ...g, you: null }, shown, false));
});

test('a game from a position may begin with Black', () => {
  const g = applyEvent(null, { ...full, initialFen: '4k3/8/8/8/8/8/4P3/4K3 b - - 0 1', state: { ...full.state, moves: '' } }, 'opp', 0)!;
  assert.equal(turnOf(g), 'b');
  assert.ok(canMove(g, [], false));
  assert.equal(turnOf({ ...g, moves: ['e8e7'] }), 'w');
});

test('a game that starts never takes the place of the one being played', () => {
  const open = { playing: false, announced: false, speed: 'rapid' };
  assert.ok(opensItself(open));
  assert.ok(!opensItself({ ...open, playing: true }));
  assert.ok(!opensItself({ ...open, announced: true }));
  assert.ok(!opensItself({ ...open, speed: 'correspondence' }));
});

test('games are read from events as from the list; other variants are left out', () => {
  const x = { fullId: 'abcdefgh1234', gameId: 'abcdefgh', color: 'black', speed: 'rapid', rated: true, isMyTurn: true, opponent: { username: 'Opp', rating: 1700 }, variant: { key: 'standard' } };
  assert.deepEqual(ongoingRow(x), { id: 'abcdefgh', opponent: 'Opp', rating: 1700, color: 'b', speed: 'rapid', rated: true, myTurn: true, secondsLeft: null });
  assert.equal(ongoingRow({ ...x, variant: { key: 'atomic' } }), null);
  assert.equal(ongoingRow({}), null);
});
