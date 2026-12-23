import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { addMove, followGame, fromMoves, isMain, keyOf, lineThrough, mainline, newTree, notesByMove, pathTo, promote, remove, sameMain } from '../src/shell/gametree';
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

describe('following a game that is being played', () => {
  const more = () => fromMoves([mv('e2e4', 'e4'), mv('e7e5', 'e5'), mv('g1f3', 'Nf3'), mv('b8c6', 'Nc6'), mv('f1b5', 'Bb5')]);
  const sans = (t: ReturnType<typeof line>) => mainline(t).map((n) => t.nodes[n].move!.san);

  test('whoever is at the last move goes along, others stay', () => {
    const at = followGame(line(), 3, more(), line());
    assert.deepEqual(sans(at.tree), ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5']);
    assert.equal(at.tree.nodes[at.cur].move!.san, 'Bb5');
    assert.equal(followGame(line(), 1, more(), line()).cur, 1);
    // From before the first move.
    const start = followGame(newTree(), 0, line(), newTree());
    assert.equal(start.tree.nodes[start.cur].move!.san, 'Nf3');
  });

  test('what the user tried stays as a variation', () => {
    const tried = addMove(line(), 3, mv('d7d6', 'd6'));
    const at = followGame(tried.tree, tried.id, more(), line());
    assert.deepEqual(sans(at.tree), ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5']);
    assert.equal(at.cur, tried.id);
    assert.equal(at.tree.nodes[tried.id].move!.san, 'd6');
    assert.equal(isMain(at.tree, tried.id), false);
  });

  test('a move that was put right becomes the main line, and clocks come along', () => {
    const right = fromMoves([mv('e2e4', 'e4'), mv('c7c5', 'c5')]);
    right.nodes[2] = { ...right.nodes[2], extra: { commands: '[%clk 1:00:00]' } };
    const at = followGame(line(), 3, right, line());
    assert.deepEqual(sans(at.tree), ['e4', 'c5']);
    assert.equal(at.tree.nodes[at.cur].extra?.commands, '[%clk 1:00:00]');
  });
});

test('each note finds its move, also in a very long game', () => {
  let t = line();
  const side = addMove(t, 1, mv('c7c5', 'c5'));
  t = side.tree;
  const notes = { '': 'start', 'e2e4 c7c5': 'side', 'e2e4 e7e5 g1f3': 'main', 'e2e4 h7h5': 'gone' };
  assert.deepEqual([...notesByMove(t, notes)], [[0, 'start'], [side.id, 'side'], [3, 'main']]);
  for (const [id, note] of notesByMove(t, notes)) assert.equal(notes[keyOf(t, id) as keyof typeof notes], note);

  const moves = Array.from({ length: 6000 }, (_, i) => mv(['g1f3', 'g8f6', 'f3g1', 'f6g8'][i % 4], ['Nf3', 'Nf6', 'Ng1', 'Ng8'][i % 4]));
  const long = fromMoves(moves);
  const last = { symbol: '!', comment: 'at last', shapes: [] };
  const start = performance.now();
  const pgn = buildTreePgn({ startFen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', tree: long, notes: { [keyOf(long, 6000)]: last } });
  assert.ok(performance.now() - start < 1000, 'it took far longer when every move was named to look for its note');
  assert.match(pgn, /Ng8!\s+\{at last\}/);
});
