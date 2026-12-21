import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bookMoves, pickBookMove, type Book, type BookMove } from '../src/books';
import { lineTokens, OPENING_LINES } from '../src/openingLines';

const mv = (san: string, games: number): BookMove => ({ uci: san, san, games, weight: 0 });

test('a book move is chosen in proportion to how often it was played', () => {
  const moves = [mv('e4', 70), mv('d4', 20), mv('c4', 10)];
  assert.equal(pickBookMove(moves, 0)?.san, 'e4');
  assert.equal(pickBookMove(moves, 0.69)?.san, 'e4');
  assert.equal(pickBookMove(moves, 0.71)?.san, 'd4');
  assert.equal(pickBookMove(moves, 0.95)?.san, 'c4');
  assert.equal(pickBookMove(moves, 1)?.san, 'c4', 'a roll of exactly 1 still picks a move');
  assert.equal(pickBookMove([], 0.5), null);
  assert.equal(pickBookMove([mv('a', 0), mv('b', 0)], 0.9)?.san, 'b', 'moves with no games are still picked, evenly');
});

test('book moves are looked up by position, ignoring the move counters', () => {
  const key = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -';
  const book: Book = { format: '4knights-book', version: 1, name: 't', positions: { [key]: [mv('e4', 1)] } };
  assert.equal(bookMoves(book, `${key} 0 1`).length, 1);
  assert.equal(bookMoves(book, `${key} 12 30`).length, 1);
  assert.equal(bookMoves(book, '8/8/8/8/8/8/8/K6k w - - 0 1').length, 0);
  assert.deepEqual(bookMoves(null, key), []);
});

test('the popular openings are well formed', () => {
  assert.ok(OPENING_LINES.length >= 20);
  const keys = new Set<string>();
  for (const o of OPENING_LINES) {
    const k = `${o.side}:${o.name}`;
    assert.ok(!keys.has(k), `${k} is listed twice`);
    keys.add(k);
    assert.ok(o.name && o.about, `${k} needs a name and a note`);
    const t = lineTokens(o.moves);
    assert.ok(t.length >= 6 && t.length <= 30, `${k} has ${t.length} moves`);
    assert.ok(t.every((m) => /^([KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h]x?[a-h]?[1-8](=[QRBN])?|O-O(-O)?)[+#]?$/.test(m)), `${k} has a move that is not SAN`);
  }
  assert.deepEqual(lineTokens('1. e4 e5 2. Nf3'), ['e4', 'e5', 'Nf3']);
});
