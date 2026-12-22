// Games of a database on the board: what they open with, whose notes are
// whose, and undo. Losing or mixing up notes is losing the user's work.

import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';
import { loadSaved, notesIn, save, type Notes } from '../src/annotations';
import { addMove, fromMoves, keyOf, mainline, promote, remove, type GTree } from '../src/shell/gametree';
import { emptyHistory, record, redo, undo, type BoardState } from '../src/shell/history';
import { buildTreePgn } from '../src/shell/pgn';
import { lineOfGame, nodeAfter, notesKey, openLine, originOf, sameGame } from '../src/shell/storedGame';
import type { GameJson } from '../src/types';

const store = new Map<string, string>();
let full = false;
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => {
      if (full) throw new Error('QuotaExceededError');
      store.set(k, String(v));
    },
    removeItem: (k: string) => void store.delete(k),
  },
});
beforeEach(() => {
  store.clear();
  full = false;
});

const mv = (uci: string) => ({ uci, san: uci, fen: `after ${uci}` });
const note = (comment: string) => ({ symbol: '', comment, shapes: [] });
const header = { id: 7, white: 'A', black: 'B', white_elo: null, black_elo: null, event: '?', site: '?', date: '?', round: null, result: '*', eco: null, plies: 3 };
const stored = (over: Partial<GameJson> = {}): GameJson => ({
  header,
  start_fen: 'start',
  moves: [mv('e2e4'), mv('e7e5'), mv('g1f3')],
  pgn: '',
  annotated: null,
  db_path: '/db',
  truncated: false,
  ...over,
});
const node = (id: number, parent: number, uci: string, comment = '', nags: number[] = []) => ({ id, parent, ...mv(uci), nags, comment });
/** 1. e4 {Best} e5 (1... c5 {Sicilian}) 2. Nf3, with a word before the first move. */
const annotated = {
  tags: [] as [string, string][],
  start_fen: 'start',
  intro: 'A famous game',
  nodes: [node(1, 0, 'e2e4', 'Best', [1]), node(2, 1, 'e7e5'), node(3, 1, 'c7c5', 'Sicilian'), node(4, 2, 'g1f3')],
  errors: [],
};
const key = notesKey('/db', 7)!;
const uciLine = (t: GTree) => mainline(t).map((n) => t.nodes[n].move!.uci);

describe('opening a stored game', () => {
  test('its comments and variations come with it', () => {
    const g = openLine(lineOfGame(stored({ annotated })));
    assert.equal(g.tree.nodes.length, 5);
    assert.equal(g.notes['e2e4'].comment, 'Best');
    assert.equal(g.notes['e2e4'].symbol, '!');
    assert.equal(g.notes['e2e4 c7c5'].comment, 'Sicilian');
    assert.equal(g.notes[''].comment, 'A famous game');
    assert.deepEqual(uciLine(g.tree), ['e2e4', 'e7e5', 'g1f3']);
  });

  test('a text that is another game than the moves is not used', () => {
    const line = lineOfGame(stored({ annotated: { ...annotated, nodes: [node(1, 0, 'd2d4')] } }));
    assert.equal(line.stored, undefined);
    assert.deepEqual(uciLine(openLine(line).tree), ['e2e4', 'e7e5', 'g1f3']);
  });

  test('a comment on the starting position is written before the first move', () => {
    const pgn = buildTreePgn({ startFen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', tree: fromMoves([mv('e4')]), notes: { '': note('Intro') } });
    assert.equal(pgn.split('\n\n')[1].trim(), '{Intro} 1. e4 *');
  });
});

describe('notes kept for a stored game', () => {
  const line = () => lineOfGame(stored());
  const origin = originOf('start', stored().moves);

  test('they are only for that game of that database', () => {
    const tree = fromMoves(stored().moves);
    save(key, { tree, notes: { e2e4: note('mine') }, origin });
    assert.equal(openLine(line()).notes['e2e4'].comment, 'mine');
    assert.deepEqual(openLine(lineOfGame(stored({ db_path: '/other' }))).notes, {});
    // The same number, but another game (the database was made anew).
    assert.deepEqual(openLine(lineOfGame(stored({ moves: [mv('d2d4')] }))).notes, {});
    assert.notEqual(loadSaved(key), null);
    assert.equal(notesKey(undefined, 7), null);
    assert.equal(notesKey('/db', 0), null);
  });

  test('a variation made the main line comes back', () => {
    const added = addMove(fromMoves(stored().moves), 1, mv('c7c5'));
    const tree = promote(added.tree, added.id)!;
    save(key, { tree, notes: { 'e2e4 c7c5': note('better') }, origin });
    const g = openLine(line());
    assert.deepEqual(uciLine(g.tree), ['e2e4', 'c7c5']);
    assert.equal(g.notes['e2e4 c7c5'].comment, 'better');
    // As kept by a version that did not say which game it was.
    save(key, { tree, notes: { 'e2e4 c7c5': note('better') } });
    assert.deepEqual(uciLine(openLine(line()).tree), ['e2e4', 'c7c5']);
  });

  test('a shortened game comes back shortened', () => {
    const { tree } = remove(fromMoves(stored().moves), 2);
    save(key, { tree, notes: {}, origin });
    assert.deepEqual(uciLine(openLine(line()).tree), ['e2e4']);
  });

  test('older notes are shown together with what is stored, newer ones as they were left', () => {
    const tree = fromMoves(stored().moves);
    const old = { tree, notes: { e2e4: note('mine') } };
    save(key, old);
    const merged = openLine(lineOfGame(stored({ annotated })));
    assert.equal(merged.notes['e2e4'].comment, 'mine');
    assert.equal(merged.notes['e2e4 c7c5'].comment, 'Sicilian');
    assert.equal(merged.tree.nodes.length, 5);
    save(key, { ...old, origin });
    assert.equal(openLine(lineOfGame(stored({ annotated }))).notes['e2e4 c7c5'], undefined);
  });

  test('a full device is reported', () => {
    full = true;
    assert.equal(save(key, { tree: fromMoves([]), notes: {}, origin }), false);
  });

  test('a restored tab opens as it was, whatever is kept', () => {
    save(key, { tree: fromMoves(stored().moves), notes: { e2e4: note('kept') }, origin });
    const tree = fromMoves([mv('d2d4')]);
    const g = openLine({ startFen: 'start', moves: [], header, dbPath: '/db', imported: { tree, notes: {} } });
    assert.equal(g.tree, tree);
    assert.deepEqual(g.notes, {});
  });
});

describe('the game compared and searched', () => {
  test('numbering does not matter, moves and notes do', () => {
    const a = addMove(fromMoves([mv('a'), mv('b')]), 1, mv('c'));
    const more = addMove(a.tree, a.id, mv('d'));
    const back = remove(more.tree, more.id);
    assert.equal(sameGame({ tree: a.tree, notes: {} }, { tree: back.tree, notes: {} }), true);
    assert.equal(sameGame({ tree: a.tree, notes: {} }, { tree: more.tree, notes: {} }), false);
    assert.equal(sameGame({ tree: a.tree, notes: {} }, { tree: a.tree, notes: { a: note('x') } }), false);
    assert.equal(sameGame({ tree: a.tree, notes: {} }, { tree: promote(a.tree, a.id)!, notes: {} }), false);
  });

  test('a position is found along the stored moves, also when they are a variation now', () => {
    const added = addMove(fromMoves([mv('a'), mv('b')]), 1, mv('c'));
    const t = promote(added.tree, added.id)!;
    assert.equal(keyOf(t, nodeAfter(t, [mv('a'), mv('b')])), 'a b');
    assert.equal(keyOf(t, nodeAfter(t, [mv('a'), mv('zzz')])), 'a');
  });
});

describe('undo', () => {
  const state = (tree: GTree, notes: Notes, cur: number): BoardState => ({ tree, notes, cur });

  test('deleted moves and their notes come back, and can be deleted again', () => {
    const tree = fromMoves([mv('a'), mv('b'), mv('c')]);
    const before = state(tree, { a: note('one'), 'a b': note('two') }, 2);
    const r = remove(tree, 2);
    const after = state(r.tree, notesIn(r.tree, before.notes), r.at);
    assert.deepEqual(Object.keys(after.notes), ['a']);
    const h = record(emptyHistory(), before, after);
    const back = undo(h, after)!;
    assert.equal(back.state, before);
    assert.equal(undo(back.history, back.state), null);
    assert.equal(redo(back.history, back.state)!.state, after);
  });

  test('typing a comment is one step', () => {
    const tree = fromMoves([mv('a'), mv('b')]);
    const steps: Notes[] = [{}, { a: note('G') }, { a: note('Go') }, { a: note('Go'), 'a b': note('x') }];
    const s = steps.map((n) => state(tree, n, 1));
    let h = emptyHistory();
    for (let i = 1; i < s.length; i++) h = record(h, s[i - 1], s[i]);
    const one = undo(h, s[3])!;
    assert.equal(one.state, s[2]);
    assert.equal(undo(one.history, one.state)!.state, s[0]);
  });

  test('a new change after an undo ends the redo', () => {
    const t = fromMoves([mv('a')]);
    const a = state(t, {}, 0);
    const b = state(addMove(t, 0, mv('b')).tree, {}, 2);
    const back = undo(record(emptyHistory(), a, b), b)!;
    const c = state(addMove(t, 0, mv('c')).tree, {}, 2);
    assert.equal(redo(record(back.history, a, c), c), null);
  });
});
