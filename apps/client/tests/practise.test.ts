// Practising a line of the repertoire: only the user's own moves are judged.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { attempt, newDrill, prompt, reply, reveal } from '../src/shell/practise';

describe('practising a line', () => {
  test('a wrong move is said once, not again after the other side has played', () => {
    let d = attempt(newDrill(), 'd2d4', 'e2e4');
    assert.equal(prompt(d, true), 'Not that one. Try again.');
    d = attempt(d, 'e2e4', 'e2e4');
    assert.equal(prompt(d, false), '…');
    d = reply(d);
    assert.equal(prompt(d, true), 'Your move.');
    assert.deepEqual([d.step, d.mistakes], [2, 1]);
  });

  test('the other side is never judged, whichever side the user has', () => {
    // Black's line: the first move is not the user's.
    const d = reply(newDrill());
    assert.deepEqual([d.step, d.mistakes, prompt(d, true)], [1, 0, 'Your move.']);
  });

  test('looking at the move counts as one mistake and ends with that move', () => {
    let d = reveal(newDrill());
    assert.deepEqual([d.mistakes, d.shown, prompt(d, true)], [1, true, 'Your move.']);
    assert.equal(reveal(attempt(newDrill(), 'a2a3', 'e2e4')).mistakes, 1);
    d = attempt(d, 'e2e4', 'e2e4');
    assert.deepEqual([d.shown, d.mistakes], [false, 1]);
  });
});
