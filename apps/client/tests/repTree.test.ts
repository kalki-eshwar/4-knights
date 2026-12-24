import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fitting, linesOf, nameLines, newLines, pathTo, pruned, treeOf, undecided } from '../src/shell/repTree';
import type { MoveJson } from '../src/types';

const game = (text: string) => ({ moves: text.split(' ').map((uci): MoveJson => ({ uci, san: uci, fen: `after ${uci}` })) });
const text = (lines: MoveJson[][]) => lines.map((l) => l.map((m) => m.uci).join(' '));
const GAMES = [game('e2e4 c7c5 g1f3 d7d6'), game('e2e4 c7c5 g1f3 b8c6'), game('e2e4 e7e5 g1f3'), game('d2d4 d7d5')];

describe('the opening tree of a repertoire', () => {
  test('games share what they have in common, the most played first', () => {
    const t = treeOf(GAMES);
    assert.deepEqual(t.next.map((n) => [n.key, n.count]), [['e2e4', 3], ['d2d4', 1]]);
    assert.deepEqual(pathTo(t, 'e2e4 c7c5').map((n) => n.count), [4, 3, 2]);
    assert.equal(pathTo(t, 'e2e4 a7a6 x').length, 2, 'as far as it goes');
  });

  test('lines end with the user’s own move, each once', () => {
    const t = treeOf(GAMES);
    assert.deepEqual(text(linesOf(t, 'w')), ['e2e4 c7c5 g1f3', 'e2e4 e7e5 g1f3', 'd2d4']);
    assert.deepEqual(text(linesOf(t, 'b')), ['e2e4 c7c5 g1f3 d7d6', 'e2e4 c7c5 g1f3 b8c6', 'e2e4 e7e5', 'd2d4 d7d5']);
    assert.deepEqual(linesOf(treeOf([]), 'w'), []);
    // A line that is only the start of another is not one of its own.
    assert.deepEqual(text(linesOf(treeOf([game('e2e4 c7c5'), game('e2e4 e7e5 g1f3')]), 'w')), ['e2e4 e7e5 g1f3']);
  });

  test('only up to a move, only what was played often enough, and without what was left out', () => {
    assert.deepEqual(text(linesOf(treeOf(GAMES, 2), 'w')), ['e2e4', 'd2d4']);
    assert.deepEqual(text(linesOf(pruned(treeOf(GAMES), new Set(), 2), 'w')), ['e2e4 c7c5 g1f3']);
    assert.deepEqual(text(linesOf(pruned(treeOf(GAMES), new Set(['e2e4 c7c5'])), 'w')), ['e2e4 e7e5 g1f3', 'd2d4']);
  });

  test('a big tree is shown without what was played least', () => {
    assert.equal(fitting(treeOf(GAMES), 100).least, 1);
    const small = fitting(treeOf(GAMES), 5);
    assert.deepEqual([small.least, small.tree.next.map((n) => n.key)], [2, ['e2e4']]);
    assert.deepEqual(fitting(treeOf([]), 0).tree.next, []);
  });

  test('what the repertoire has is not added again', () => {
    const lines = linesOf(treeOf(GAMES), 'w');
    const have = [{ color: 'w' as const, moves: game('e2e4 c7c5 g1f3 d7d6 d2d4').moves }, { color: 'b' as const, moves: game('d2d4').moves }];
    assert.deepEqual(text(newLines(lines, have, 'w')), ['e2e4 e7e5 g1f3', 'd2d4']);
  });

  test('names say where a line goes its own way', () => {
    assert.deepEqual(nameLines('Mine', linesOf(treeOf(GAMES), 'w')), ['Mine: 1… c7c5', 'Mine: 1… e7e5', 'Mine: 1. d2d4']);
    assert.deepEqual(nameLines('Mine', [GAMES[0].moves]), ['Mine']);
  });

  test('more than one move of one’s own is pointed out', () => {
    assert.deepEqual(undecided(treeOf(GAMES), 'w').map((n) => n.key), ['']);
    assert.deepEqual(undecided(treeOf(GAMES), 'b').map((n) => n.key), ['e2e4', 'e2e4 c7c5 g1f3']);
  });
});
