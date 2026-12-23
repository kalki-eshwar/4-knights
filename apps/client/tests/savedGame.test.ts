import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readSavedGame, type SavedGame } from '../src/game/savedGame';

const kept: SavedGame = {
  mode: 'bot',
  player: 'w',
  level: 3,
  clockId: '5+0',
  startFen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
  moves: [{ uci: 'e2e4', san: 'e4', fen: 'x' }],
  clockLog: [{ w: 300000, b: 300000 }, { w: 298000, b: 300000 }],
  clocks: { w: 298000, b: 281000 },
};

test('a game comes back as it was kept', () => {
  assert.deepEqual(readSavedGame(JSON.parse(JSON.stringify(kept))), kept);
});

test('nothing, a game without moves and anything damaged is no game', () => {
  const bad: unknown[] = [null, 'x', [], {}, { ...kept, moves: [] }, { ...kept, moves: [{ uci: 'e2e4' }] }, { ...kept, player: 'q' }, { ...kept, level: 99 }, { ...kept, clockId: 'none of them' }, { ...kept, clockLog: [] }, { ...kept, clocks: { w: -1, b: Number.NaN } }];
  for (const b of bad) assert.equal(readSavedGame(b), null, JSON.stringify(b));
});
