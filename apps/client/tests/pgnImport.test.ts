import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { tacticPgn } from '../src/shell/tactic';
import type { MoveJson } from '../src/types';
import { cleanName, edit, forget, kindOf, named, nameOf, remember, KINDS, type KnownDb } from '../src/shell/databases';
import { looksLikeFen } from '../src/shell/paste';
import { headerOf, importGame, readShapes, type ParsedGame } from '../src/shell/pgnImport';
import { keyOf, mainline } from '../src/shell/gametree';

const node = (id: number, parent: number, uci: string, san: string, extra: object = {}) => ({
  id,
  parent,
  uci,
  san,
  fen: `fen-${id}`,
  nags: [] as number[],
  comment: '',
  ...extra,
});

describe('reading pasted PGN', () => {
  test('shape commands come out of the comment', () => {
    const r = readShapes('Strong. [%csl Gd4,Re5][%cal Ge2e4,Rd1h5] [%clk 0:10:00]');
    assert.equal(r.text, 'Strong.');
    assert.deepEqual(r.shapes, [
      { color: 'G', from: 'd4', to: undefined },
      { color: 'R', from: 'e5', to: undefined },
      { color: 'G', from: 'e2', to: 'e4' },
      { color: 'R', from: 'd1', to: 'h5' },
    ]);
    assert.deepEqual(readShapes('plain').shapes, []);
  });

  test('variations, symbols and comments are kept', () => {
    // 1. e4 $1 {Best} e5 (1... c5 2. Nf3) 2. Nf3
    const g: ParsedGame = {
      tags: [
        ['White', 'Ann'],
        ['Black', 'Bob'],
        ['WhiteElo', '2100'],
        ['Result', '1-0'],
      ],
      start_fen: 'start',
      errors: [],
      nodes: [
        node(1, 0, 'e2e4', 'e4', { nags: [1], comment: 'Best' }),
        node(2, 1, 'e7e5', 'e5'),
        node(3, 1, 'c7c5', 'c5'),
        node(4, 3, 'g1f3', 'Nf3'),
        node(5, 2, 'g1f3', 'Nf3'),
      ],
    };
    const done = importGame(g);
    assert.deepEqual(done.line.moves.map((m) => m.san), ['e4', 'e5', 'Nf3']);
    assert.equal(done.tree.nodes.length, 6);
    assert.deepEqual(done.tree.nodes[1].children.length, 2, 'e5 and c5 follow e4');
    assert.deepEqual(mainline(done.tree), [1, 2, 5]);
    assert.deepEqual(done.notes[keyOf(done.tree, 1)], { symbol: '!', comment: 'Best', shapes: [] });
    assert.equal(done.line.header?.white, 'Ann');
    assert.equal(done.line.header?.white_elo, 2100);
    assert.equal(done.line.header?.id, 0, 'not a database game');
    assert.equal(done.line.header?.plies, 3);
  });

  test('a header with nothing in it still reads', () => {
    const h = headerOf([]);
    assert.equal(h.white, '?');
    assert.equal(h.result, '*');
    assert.equal(h.white_elo, null);
  });

  test('FENs are told from PGN', () => {
    assert.ok(looksLikeFen('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'));
    assert.ok(!looksLikeFen('[Event "x"]'));
    assert.ok(!looksLikeFen('1. e4 e5'));
  });
});

describe('known databases', () => {
  const db = (path: string, games: number, first: number | null = null, last: number | null = null) => ({
    path,
    name: path.split('/').pop()!,
    games,
    players: 0,
    events: 0,
    annotated: 0,
    first_year: first,
    last_year: last,
    index_positions: 0,
    white_wins: 0,
    draws: 0,
    black_wins: 0,
  });

  test('the newest is first and each path appears once', () => {
    // localStorage does not exist under node: the list itself is what is tested.
    (globalThis as { localStorage?: unknown }).localStorage = { setItem() {}, getItem: () => null };
    let list: KnownDb[] = [];
    list = remember(list, db('/a', 10), 1);
    list = remember(list, db('/b', 20, 1990, 2020), 2);
    list = remember(list, db('/a', 11, 2001, 2001), 3);
    assert.deepEqual(list.map((d) => [d.path, d.games, d.years]), [['/a', 11, '2001'], ['/b', 20, '1990–2020']]);
    assert.deepEqual(forget(list, '/a').map((d) => d.path), ['/b']);
  });

  test('the name and kind a user gave are kept when the database is remembered again', () => {
    (globalThis as { localStorage?: unknown }).localStorage = { setItem() {}, getItem: () => null };
    let list = remember([], db('/a', 10), 1);
    list = edit(list, '/a', { label: '  My   lichess games ', kind: 'lichess' });
    assert.equal(nameOf(list[0]), 'My lichess games');
    list = remember(list, db('/a', 25, 2001, 2001), 5);
    assert.equal(list[0].label, 'My lichess games');
    assert.equal(list[0].kind, 'lichess');
    assert.equal(list[0].games, 25);
    // Emptying the name goes back to the folder's own.
    list = edit(list, '/a', { label: '   ' });
    assert.equal(nameOf(list[0]), list[0].name);
    list = edit(list, '/a', { label: 'X' });
    list = edit(list, '/a', { label: null });
    assert.equal(list[0].label, undefined);
    // Editing one leaves the others.
    list = remember(list, db('/b', 1), 6);
    list = edit(list, '/b', { kind: 'tactics' });
    assert.equal(list.find((d) => d.path === '/a')?.kind, 'lichess');
    assert.equal(list.find((d) => d.path === '/b')?.kind, 'tactics');
  });

  test('the database that is open shows under its new name', () => {
    (globalThis as { localStorage?: unknown }).localStorage = { setItem() {}, getItem: () => null };
    const info = db('/a', 3);
    assert.equal(named(info, [])?.name, info.name);
    assert.equal(named(null, []), null);
    const list = edit(remember([], info, 1), '/a', { label: 'Mine' });
    assert.equal(named(info, list)?.name, 'Mine');
    assert.equal(named(info, list)?.games, 3);
  });

  test('the built-in databases have a kind from the start, and names are cleaned', () => {
    assert.equal(kindOf({ name: 'Masters Chess Database' }), 'masters');
    assert.equal(kindOf({ name: 'Open Chess Database' }), 'reference');
    assert.equal(kindOf({ name: 'whatever' }), 'general');
    assert.equal(kindOf({ name: 'Masters Chess Database', kind: 'favourites' }), 'favourites');
    assert.equal(cleanName('  a\n\tb  '), 'a b');
    assert.equal(cleanName('   '), null);
    assert.equal(cleanName('x'.repeat(200))?.length, 60);
    assert.equal(new Set(KINDS.map((k) => k.id)).size, KINDS.length);
    assert.equal(new Set(KINDS.map((k) => k.icon)).size, KINDS.length);
  });
});

describe('a tactic as a database holds it', () => {
  const m = (san: string, fen: string): MoveJson => ({ uci: '', san, fen }) as MoveJson;
  const start = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const line = { startFen: start, moves: [m('e4', 'F1'), m('e5', 'F2'), m('Qh5', 'F3'), m('Nc6', 'F4')] };

  test('the position and the moves after it are written as a game that starts there', () => {
    const pgn = tacticPgn(line, 'F2');
    assert.ok(pgn.includes('[FEN "F2"]'), pgn);
    assert.ok(pgn.includes('[SetUp "1"]'), pgn);
    assert.ok(pgn.includes('[Event "Tactic"]'), pgn);
    assert.ok(/Qh5.*Nc6/.test(pgn), pgn);
    assert.ok(!/e4|e5/.test(pgn.split('\n\n')[1]), pgn);
  });

  test('from the start of the game, the whole line is the solution', () => {
    assert.ok(/e4.*e5.*Qh5.*Nc6/.test(tacticPgn(line, start).split('\n\n')[1]));
  });

  test('with no moves after it, or off the main line, it says what to do', () => {
    const why = (f: () => string): string => {
      try {
        f();
      } catch (e) {
        return (e as Error).message;
      }
      return '';
    };
    assert.ok(/Play the solution/.test(why(() => tacticPgn(line, 'F4'))));
    assert.ok(/main line/.test(why(() => tacticPgn(line, 'somewhere else'))));
    assert.ok(/Play the solution/.test(why(() => tacticPgn({ startFen: start, moves: [] }, start))));
  });
});
