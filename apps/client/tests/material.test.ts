// Material difference in the player bars.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { START_FEN } from '../src/chess';
import { materialDiff } from '../src/game/material';

describe('materialDiff', () => {
  test('level at the start', () => {
    assert.deepEqual(materialDiff(START_FEN), { w: { extra: [], lead: 0 }, b: { extra: [], lead: 0 } });
  });
  test('a captured piece', () => {
    const d = materialDiff('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBN1 w Qkq - 0 1');
    assert.deepEqual(d.b, { extra: ['r'], lead: 5 });
    assert.deepEqual(d.w, { extra: [], lead: 0 });
  });
  test('after a promotion: the queen counts, the pawn is gone', () => {
    // White has promoted (two queens, seven pawns).
    const d = materialDiff('rnbqkbnr/pppppppp/8/8/8/Q7/1PPPPPPP/RNBQKBNR w KQkq - 0 1');
    assert.deepEqual(d.w, { extra: ['q'], lead: 8 });
    assert.deepEqual(d.b, { extra: ['p'], lead: 0 });
    // ...and having captured a rook with it.
    const e = materialDiff('1nbqkbnr/pppppppp/8/8/8/Q7/1PPPPPPP/RNBQKBNR w KQk - 0 1');
    assert.deepEqual(e.w, { extra: ['q', 'r'], lead: 13 });
  });
  test('an underpromotion and level material', () => {
    // White: knight instead of a pawn; Black: a bishop for a knight.
    const d = materialDiff('4k3/8/8/8/8/8/8/2N1K1N1 w - - 0 1');
    assert.deepEqual(d.w, { extra: ['n', 'n'], lead: 6 });
    const e = materialDiff('4k1b1/8/8/8/8/8/8/4K1N1 w - - 0 1');
    assert.deepEqual(e.w, { extra: ['n'], lead: 0 });
    assert.deepEqual(e.b, { extra: ['b'], lead: 0 });
  });
});
