// The position editor turns what is on its board and in its boxes into a FEN
// for the database search, and a pasted FEN back into the boxes.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { START_FEN } from '../src/chess';
import { castlingPossible, editorFen, emptyState, epFiles, parseEditorFen, startState } from '../src/positionEditor';

describe('position editor', () => {
  test('the start position round-trips, with the counters a search does not need', () => {
    assert.equal(editorFen(startState()), 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
    assert.equal(editorFen(parseEditorFen(START_FEN)!), editorFen(startState()));
  });

  test('a FEN without counters, or with lower case colours, is read', () => {
    const s = parseEditorFen('4k3/8/8/8/8/8/8/4K2R b K -')!;
    assert.equal(s.turn, 'b');
    assert.deepEqual(s.castling, { K: true, Q: false, k: false, q: false });
    assert.equal(editorFen(s), '4k3/8/8/8/8/8/8/4K2R b K - 0 1');
  });

  test('things that are not a FEN are refused', () => {
    for (const bad of ['', 'hello', '8/8/8/8/8/8/8 w - -', '9/8/8/8/8/8/8/8 w - -', 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNX w - -', '8/8/8/8/8/8/8/8 x - -', '8/8/8/8/8/8/8/8 w Z -', '8/8/8/8/8/8/8/8 w - e5']) {
      assert.equal(parseEditorFen(bad), null, bad);
    }
  });

  test('castling rights need a king and a rook on their home squares', () => {
    const s = parseEditorFen('r3k2r/8/8/8/8/8/8/R3K1N1 w KQkq - 0 1')!;
    // White's rook on h1 is gone, so only queenside is left for White.
    assert.deepEqual(s.castling, { K: false, Q: true, k: true, q: true });
    assert.deepEqual(castlingPossible(emptyState().board), { K: false, Q: false, k: false, q: false });
    assert.equal(editorFen(s), 'r3k2r/8/8/8/8/8/8/R3K1N1 w Qkq - 0 1');
  });

  test('en passant is only offered where a capture could be made', () => {
    // Black has just played ...d5 next to White's pawn on e5.
    const board = parseEditorFen('4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1')!;
    assert.equal(board.ep, 'd');
    assert.equal(editorFen(board), '4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1');
    assert.deepEqual(epFiles(board.board, 'w'), ['d']);
    // With Black to move, the same board offers nothing, and the right is dropped.
    assert.deepEqual(epFiles(board.board, 'b'), []);
    assert.equal(parseEditorFen('4k3/8/8/3pP3/8/8/8/4K3 b - d6 0 1')!.ep, '');
    // No pawn beside the d-pawn: nothing to capture with.
    assert.deepEqual(epFiles(parseEditorFen('4k3/8/8/3p4/8/8/8/4K3 w - - 0 1')!.board, 'w'), []);
    // The pawn cannot have come from a square that is occupied.
    assert.deepEqual(epFiles(parseEditorFen('3nk3/3p4/8/3pP3/8/8/8/4K3 w - - 0 1')!.board, 'w'), []);
  });

  test('black to move: a white pawn on the fourth rank', () => {
    const s = parseEditorFen('4k3/8/8/8/3Pp3/8/8/4K3 b - d3 0 1')!;
    assert.equal(s.ep, 'd');
    assert.equal(editorFen(s), '4k3/8/8/8/3Pp3/8/8/4K3 b - d3 0 1');
  });
});
