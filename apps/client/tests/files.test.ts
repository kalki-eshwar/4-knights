// File names suggested to the save dialog are made from free text.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { safeFileName } from '../src/api';

describe('safeFileName', () => {
  test('ordinary names are kept', () => {
    assert.equal(safeFileName('game.pgn'), 'game.pgn');
    assert.equal(safeFileName('Müller, J.pgn'), 'Müller, J.pgn');
  });

  test('folder separators and refused characters become dashes', () => {
    assert.equal(safeFileName('Smith/Jones.pgn'), 'Smith-Jones.pgn');
    assert.equal(safeFileName('a\\b:c*d?e"f<g>h|i.json'), 'a-b-c-d-e-f-g-h-i.json');
    assert.equal(safeFileName('two\nlines.pgn'), 'two-lines.pgn');
  });

  test('a name cannot climb out or be hidden or empty', () => {
    assert.equal(safeFileName('../x.pgn'), '-x.pgn');
    assert.equal(safeFileName('..'), 'untitled');
    assert.equal(safeFileName('  '), 'untitled');
  });
});
