// The Play screen's stored setup and Take back.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { CLOCKS, DEFAULT_SETUP, readSetup, takebackKeep } from '../src/game/playSetup';

describe('readSetup', () => {
  test('a good entry is kept', () => {
    const s = { mode: 'local', color: 'random', level: 8, clock: '15+10', odds: 'rook', adapt: true };
    assert.deepEqual(readSetup(s), s);
  });
  test('null, arrays and other junk give the default', () => {
    for (const raw of [null, undefined, 5, 'bot', [], [1, 2]]) assert.deepEqual(readSetup(raw), DEFAULT_SETUP);
  });
  test('each bad field falls back on its own', () => {
    assert.deepEqual(readSetup({ mode: 'zzz', color: 'q', level: 'x', clock: 5 }), DEFAULT_SETUP);
    assert.deepEqual(readSetup({ mode: 'local', color: 'b', level: 0, clock: '2+1' }), {
      mode: 'local',
      color: 'b',
      level: DEFAULT_SETUP.level,
      clock: DEFAULT_SETUP.clock,
      odds: 'none',
      adapt: false,
    });
    assert.equal(readSetup({ level: 9 }).level, DEFAULT_SETUP.level);
    assert.equal(readSetup({ level: 2.5 }).level, DEFAULT_SETUP.level);
    assert.equal(readSetup({ level: 1 }).level, 1);
  });
  test('every listed clock is accepted', () => {
    for (const c of CLOCKS) assert.equal(readSetup({ clock: c.id }).clock, c.id);
  });
});

describe('takebackKeep', () => {
  test('two players: one move goes', () => {
    assert.equal(takebackKeep({ mode: 'local', player: 'w', turn: 'b', plies: 1 }), 0);
    assert.equal(takebackKeep({ mode: 'local', player: 'w', turn: 'w', plies: 4 }), 3);
  });
  test('against the engine, the move and the reply go', () => {
    assert.equal(takebackKeep({ mode: 'bot', player: 'w', turn: 'w', plies: 4 }), 2);
    assert.equal(takebackKeep({ mode: 'bot', player: 'w', turn: 'w', plies: 2 }), 0);
    assert.equal(takebackKeep({ mode: 'bot', player: 'b', turn: 'b', plies: 3 }), 1);
  });
  test('only the player move goes while the engine has not replied', () => {
    assert.equal(takebackKeep({ mode: 'bot', player: 'w', turn: 'b', plies: 1 }), 0);
    assert.equal(takebackKeep({ mode: 'bot', player: 'b', turn: 'w', plies: 2 }), 1);
  });
  test('nothing to take back: only the engine opening move, or no moves', () => {
    // The button was enabled here and did nothing but start the game over.
    assert.equal(takebackKeep({ mode: 'bot', player: 'b', turn: 'b', plies: 1 }), 1);
    assert.equal(takebackKeep({ mode: 'bot', player: 'b', turn: 'w', plies: 0 }), 0);
    assert.equal(takebackKeep({ mode: 'local', player: 'w', turn: 'w', plies: 0 }), 0);
  });
});

import { oddsFen } from '../src/game/playSetup';
describe('oddsFen', () => {
  test('the computer starts without the piece', () => {
    assert.equal(oddsFen('queen', 'w'), 'rnb1kbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
    assert.equal(oddsFen('queen', 'b'), 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNB1KBNR w KQkq - 0 1');
    assert.equal(oddsFen('knight', 'w'), 'r1bqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
    assert.equal(oddsFen('rook', 'w'), '1nbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQk - 0 1');
    assert.equal(oddsFen('rook', 'b'), 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/1NBQKBNR w Kkq - 0 1');
    assert.equal(oddsFen('pawn', 'w'), 'rnbqkbnr/ppppp1pp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
    assert.equal(oddsFen('pawn', 'b'), 'rnbqkbnr/pppppppp/8/8/8/8/PPPPP1PP/RNBQKBNR w KQkq - 0 1');
  });
});
