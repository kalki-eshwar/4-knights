import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { addMove, fromMoves, isMain, keyOf, lineThrough, mainline, newTree, pathTo, promote, remove, sameMain } from '../src/shell/gametree';
import { buildTreePgn } from '../src/shell/pgn';

const mv = (uci: string, san: string) => ({ uci, san, fen: `fen-${uci}` });
const line = () => fromMoves([mv('e2e4', 'e4'), mv('e7e5', 'e5'), mv('g1f3', 'Nf3')]);

describe('game tree', () => {
  test('a line is its own main line', () => {
    const t = line();
    assert.deepEqual(mainline(t), [1, 2, 3]);
    assert.deepEqual(lineThrough(t, 1), [1, 2, 3]);
    assert.deepEqual(pathTo(t, 2), [1, 2]);
  });

  test('a new move from the same place is a variation, and a repeated one is not added twice', () => {
    let t = line();
    const a = addMove(t, 1, mv('c7c5', 'c5'));
    t = a.tree;
    assert.deepEqual(t.nodes[1].children, [2, a.id]);
    assert.equal(isMain(t, a.id), false);
    assert.equal(addMove(t, 1, mv('c7c5', 'c5')).id, a.id);
    assert.equal(t.nodes.length, 5);
    // The main line did not change.
    assert.deepEqual(mainline(t), [1, 2, 3]);
    assert.equal(keyOf(t, a.id), 'e2e4 c7c5');
  });

  test('promote and remove', () => {
    let t = addMove(line(), 1, mv('c7c5', 'c5')).tree;
    const v = t.nodes[1].children[1];
    const p = promote(t, v)!;
    assert.deepEqual(mainline(p).map((n) => p.nodes[n].move!.uci), ['e2e4', 'c7c5']);
    assert.equal(promote(line(), 2), null);
    const r = remove(t, v);
    assert.equal(r.at, 1);
    assert.deepEqual(r.tree.nodes[1].children, [2]);
    assert.equal(sameMain(t, line()), true);
  });

  test('an empty tree', () => {
    assert.deepEqual(mainline(newTree()), []);
  });
});

describe('tree PGN', () => {
  test('variations, symbols, comments and shapes', () => {
    let t = line();
    t = addMove(t, 1, mv('c7c5', 'c5')).tree;
    const c5 = t.nodes[1].children[1];
    t = addMove(t, c5, mv('g1f3', 'Nf3')).tree;
    const pgn = buildTreePgn({
      startFen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      tree: t,
      notes: {
        'e2e4': { symbol: '!', comment: 'Best by test', shapes: [{ from: 'e2', to: 'e4', color: 'G' }, { from: 'd4', color: 'R' }] },
        'e2e4 e7e5': { symbol: '+/-', comment: '', shapes: [] },
      },
    });
    const body = pgn.split('\n\n')[1].replace(/\n/g, ' ').trim();
    assert.equal(body, '1. e4! {[%csl Rd4][%cal Ge2e4] Best by test} 1... e5 $16 (1... c5 2. Nf3) 2. Nf3 *');
  });

  test('a game that starts with Black to move', () => {
    const t = fromMoves([mv('e7e5', 'e5'), mv('g1f3', 'Nf3')]);
    const pgn = buildTreePgn({ startFen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1', tree: t, notes: {} });
    assert.ok(pgn.includes('1... e5 2. Nf3 *'));
  });
});
