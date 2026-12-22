import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RoundGame } from '../src/shell/broadcasts';
import { fromMoves, mainline } from '../src/shell/gametree';
import type { Imported } from '../src/shell/pgnImport';
import { withLastMove } from '../src/shell/roundGame';

const e4 = { uci: 'e2e4', san: 'e4', fen: 'after-e4 b KQkq - 0 1' };
const e5 = { uci: 'e7e5', san: 'e5', fen: 'after-e5 w KQkq - 0 2' };
const got = (): Imported => ({ line: { startFen: 'start w KQkq - 0 1', moves: [e4] }, tree: fromMoves([e4]), notes: {} });
const game = (more: Partial<RoundGame>) => ({ live: true, fen: 'after-e5 w KQkq - 0 2', lastMove: 'e7e5', clock: { w: null, b: 3723000 }, ...more }) as RoundGame;
const play = async (fen: string, uci: string) => {
  if (fen !== e4.fen || uci !== 'e7e5') throw new Error('illegal');
  return e5;
};

test('the move the position is ahead by is added, with its clock', async () => {
  const r = await withLastMove(got(), game({}), play);
  assert.deepEqual(r.line.moves.map((m) => m.san), ['e4', 'e5']);
  assert.equal(r.tree.nodes[mainline(r.tree)[1]].extra?.commands, '[%clk 1:02:03]');
});

test('nothing is added when the moves are up to date, further on, or too far behind', async () => {
  for (const g of [game({ fen: 'after-e4 b - - 0 1' }), game({ lastMove: 'g1f3' }), game({ fen: 'elsewhere w - - 0 9' }), game({ live: false }), game({ fen: null })]) {
    const g0 = got();
    assert.equal(await withLastMove(g0, g, play), g0);
  }
});
