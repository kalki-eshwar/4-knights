// Opening books arrive as files and from storage: a damaged one must be
// refused, not shown (the screens listing a position's book moves would
// break on a position that is not a list of moves).

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { isBook } from '../src/books';

const move = { uci: 'e2e4', san: 'e4', games: 10, weight: 100 };
const book = (positions: unknown) => ({ format: '4knights-book', version: 1, name: 'B', positions });

describe('isBook', () => {
  test('a well-formed book passes', () => {
    assert.equal(isBook(book({})), true);
    assert.equal(isBook(book({ 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -': [move] })), true);
  });

  test('other formats and versions are refused', () => {
    assert.equal(isBook(null), false);
    assert.equal(isBook('book'), false);
    assert.equal(isBook({ ...book({}), format: 'polyglot' }), false);
    assert.equal(isBook({ ...book({}), version: 2 }), false);
  });

  test('positions that are not lists of moves are refused', () => {
    assert.equal(isBook(book([])), false);
    assert.equal(isBook(book({ k: 5 })), false);
    assert.equal(isBook(book({ k: [null] })), false);
    assert.equal(isBook(book({ k: [{ ...move, uci: 1 }] })), false);
    assert.equal(isBook(book({ k: [{ ...move, games: 'many' }] })), false);
  });
});
