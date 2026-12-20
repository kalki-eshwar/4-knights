// Board helpers used for drawing.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  evalText,
  fullmoveOf,
  moveLabel,
  parseBoard,
  samePosition,
  squareIndex,
  squareName,
  START_FEN,
  turnOf,
  whiteShare,
} from '../src/chess';

describe('chess helpers', () => {
  test('parseBoard reads a8 first and pads short boards', () => {
    const b = parseBoard(START_FEN);
    assert.equal(b.length, 64);
    assert.deepEqual(b[0], { color: 'b', role: 'r' });
    assert.deepEqual(b[60], { color: 'w', role: 'k' });
    assert.equal(b[27], null);
    assert.equal(parseBoard('8').length, 64);
  });
  test('square names and indexes round-trip', () => {
    for (let i = 0; i < 64; i++) assert.equal(squareIndex(squareName(i)), i);
    assert.equal(squareName(0), 'a8');
    assert.equal(squareName(63), 'h1');
  });
  test('turn and move numbers', () => {
    assert.equal(turnOf(START_FEN), 'w');
    assert.equal(turnOf('8/8/8/8/8/8/8/8 b - - 0 12'), 'b');
    assert.equal(fullmoveOf('8/8/8/8/8/8/8/8 b - - 0 12'), 12);
    assert.equal(fullmoveOf('8/8/8/8/8/8/8/8 w - -'), 1);
    assert.equal(moveLabel(START_FEN, 0), '1.');
    assert.equal(moveLabel(START_FEN, 1), '1…');
    assert.equal(moveLabel('8/8/8/8/8/8/8/8 b - - 0 7', 0), '7…');
    assert.equal(moveLabel('8/8/8/8/8/8/8/8 b - - 0 7', 1), '8.');
  });
  test('evaluation bar and text', () => {
    assert.equal(whiteShare(null, 0, '8/8/8/8/8/8/8/8 w - - 0 1'), 0);
    assert.equal(whiteShare(null, 0, '8/8/8/8/8/8/8/8 b - - 0 1'), 100);
    assert.equal(whiteShare(null, 3, START_FEN), 100);
    assert.equal(whiteShare(null, -2, START_FEN), 0);
    assert.equal(whiteShare(null, null, START_FEN), 50);
    assert.equal(whiteShare(0, null, START_FEN), 50);
    assert.ok(whiteShare(300, null, START_FEN) > 70);
    assert.equal(evalText('#0', 0, '8/8/8/8/8/8/8/8 w - - 0 1'), '0-1');
    assert.equal(evalText('+0.3', null, START_FEN), '+0.3');
  });
});

test('the same position is told by placement, side, castling and en passant, not move counters', () => {
  const a = 'r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3';
  assert.equal(samePosition(a, 'r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 0 9'), true);
  assert.equal(samePosition(a, a.replace(' b ', ' w ')), false);
  assert.equal(samePosition(a, a.replace('KQkq', 'Kkq')), false);
  assert.equal(samePosition(a, '  ' + a + ' '), true);
});
