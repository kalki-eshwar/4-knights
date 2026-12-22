// Changing stored games: the details form, what follows a database whose
// folder is renamed, and what saving a game must not lose.

import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';
import { loadSaved, moveSaved, save } from '../src/annotations';
import { folderMatches, moved, named, nameOf, remember, type KnownDb } from '../src/shell/databases';
import { checkDetails, detailsOf, pgnDate } from '../src/shell/details';
import { fromMoves, mainline, newTree } from '../src/shell/gametree';
import { buildTreePgn } from '../src/shell/pgn';
import { importGame, type ParsedGame } from '../src/shell/pgnImport';
import { countMoves, mateScore, review } from '../src/shell/review';
import { lineOfGame, notesKey, openLine, originOf } from '../src/shell/storedGame';
import { databaseTabId, homeTab, movedTabs, renumberedTabs, type Tab } from '../src/shell/tabs';
import type { DbInfo, GameHeader, GameJson, MoveJson } from '../src/types';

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

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const header: GameHeader = { id: 5, white: 'A', black: 'B', white_elo: 2100, black_elo: null, event: '?', site: 'Oslo', date: '2024.05.??', round: null, result: '1-0', eco: 'B90', plies: 2 };
const moves: MoveJson[] = [
  { uci: 'e2e4', san: 'e4', fen: 'f1' },
  { uci: 'c7c5', san: 'c5', fen: 'f2' },
];
const parsed: ParsedGame = {
  tags: [],
  start_fen: START,
  intro: '[%evp 0,2] Before [%clk 0:05:00]',
  nodes: [
    { id: 1, parent: 0, uci: 'e2e4', san: 'e4', fen: 'f1', nags: [1, 16, 99], comment: 'Good [%clk 0:03:00][%eval 0.2]' },
    { id: 2, parent: 1, uci: 'c7c5', san: 'c5', fen: 'f2', nags: [99], comment: '[%clk 0:02:59]' },
  ],
  errors: [],
};
const stored: GameJson = { header, start_fen: START, moves, pgn: '', annotated: parsed, db_path: '/db/one.sqdb', truncated: false };
const info = (path: string, name: string, extra: Partial<DbInfo> = {}) => ({ path, name, games: 2, first_year: null, last_year: null, ...extra }) as DbInfo;

describe('game details', () => {
  test('a header goes through the form unchanged', () => {
    const { id: _id, plies: _plies, ...rest } = header;
    assert.deepEqual(checkDetails(detailsOf(header)), rest);
    assert.equal(detailsOf(header).date, '2024.05');
    const none = checkDetails(detailsOf());
    assert.ok(typeof none !== 'string' && none.white === '?' && none.date === '????.??.??' && none.result === '*');
  });

  test('dates are read as people write them', () => {
    for (const [text, want] of [
      ['', '????.??.??'],
      ['1999', '1999.??.??'],
      ['2024-5-7', '2024.05.07'],
      ['2024.02.29', '2024.02.29'],
      ['????.05.17', '????.05.17'],
      ['2023.02.29', null],
      ['2024.13', null],
      ['May 2024', null],
      ['17.05.2024', null],
    ] as const) {
      assert.equal(pgnDate(text), want, text);
    }
  });

  test('what cannot be saved is said', () => {
    const f = detailsOf(header);
    for (const bad of [{ white_elo: '2100x' }, { black_elo: '-5' }, { date: 'soon' }, { eco: 'Z9' }]) {
      assert.equal(typeof checkDetails({ ...f, ...bad }), 'string', JSON.stringify(bad));
    }
  });
});

describe('saving a stored game', () => {
  test('clock times, engine scores and further symbols are written back', () => {
    const { tree, notes } = importGame(parsed);
    const pgn = buildTreePgn({ header, startFen: START, tree, notes }).replace(/\n/g, ' ');
    assert.ok(pgn.includes('{[%clk 0:05:00] [%evp 0,2] Before}'), pgn);
    assert.ok(pgn.includes('1. e4! $16 $99 {[%clk 0:03:00][%eval 0.2] Good}'), pgn);
    assert.ok(pgn.includes('c5 $99 {[%clk 0:02:59]} 1-0'), pgn);
    // They are not notes: nothing shows for them.
    assert.deepEqual(Object.keys(notes), ['', 'e2e4']);
  });

  test('changes kept before clock times were still get them', () => {
    const notes = { e2e4: { symbol: '?', comment: 'Mine', shapes: [] } };
    save(notesKey('/db/one.sqdb', 5)!, { tree: fromMoves(moves), notes, origin: originOf(START, moves) });
    const open = openLine(lineOfGame(stored));
    assert.equal(open.changed, true);
    assert.equal(open.tree.nodes[1].extra?.commands, '[%clk 0:03:00][%eval 0.2]');
    assert.equal(open.notes.e2e4.comment, 'Mine');
  });

  test('a game knows whether it has changes the database lacks', () => {
    const line = lineOfGame(stored);
    const open = openLine(line);
    assert.equal(open.changed, false);
    const key = notesKey('/db/one.sqdb', 5)!;
    const restored = { ...line, imported: { tree: open.tree, notes: open.notes }, origin: open.origin };
    assert.equal(openLine(restored).changed, false);
    save(key, { tree: open.tree, notes: {}, origin: open.origin });
    assert.equal(openLine(line).changed, true);
    assert.equal(openLine(restored).changed, true);
    // Of another game that had the number: not this one's.
    save(key, { tree: newTree(), notes: {}, origin: 'other' });
    assert.equal(openLine(line).changed, false);
    assert.equal(openLine(restored).changed, false);
  });
});

describe('a renamed database', () => {
  test('takes its notes along, and only its own', () => {
    const kept = { tree: fromMoves(moves), notes: {} };
    for (const k of ['/db/one.sqdb#5', '/db/one.sqdb#12', '/db/one.sqdb2#5', '/db/one.sqdb#x#5']) save(k, kept);
    assert.equal(moveSaved('/db/one.sqdb', '/db/New.sqdb'), true);
    assert.ok(loadSaved('/db/New.sqdb#5') && loadSaved('/db/New.sqdb#12'));
    assert.equal(loadSaved('/db/one.sqdb#5'), null);
    assert.ok(loadSaved('/db/one.sqdb2#5') && loadSaved('/db/one.sqdb#x#5'));
    full = true;
    assert.equal(moveSaved('/db/New.sqdb', '/db/Longer name.sqdb'), false);
    assert.ok(loadSaved('/db/New.sqdb#5'));
  });

  test('takes its tabs along', () => {
    const from = '/db/one.sqdb';
    const to = '/db/New.sqdb';
    const list = { query: {}, dbPath: from, ids: [5], index: 0, total: 1 };
    const tabs: Tab[] = [
      homeTab(),
      { id: databaseTabId(from), kind: 'screen', module: 'database', dbPath: from },
      { id: databaseTabId('/db/two'), kind: 'screen', module: 'database', dbPath: '/db/two' },
      { id: 'g', kind: 'game', line: { startFen: START, moves, dbPath: from }, list },
    ];
    const r = movedTabs(tabs, from, to);
    assert.deepEqual(r.tabs[0], tabs[0]);
    assert.equal(r.tabs[1].id, databaseTabId(to));
    assert.equal(r.idOf(tabs[1].id), databaseTabId(to));
    assert.equal(r.tabs[1].dbPath, to);
    assert.deepEqual(r.tabs[2], tabs[2]);
    assert.equal(r.tabs[3].id, 'g');
    assert.equal(r.tabs[3].line!.dbPath, to);
    assert.equal(r.tabs[3].list!.dbPath, to);
    assert.equal(r.tabs[3].dbPath, undefined);
  });

  test('keeps its place and kind in the list, under the stored name', () => {
    const list: KnownDb[] = [
      { path: '/db/two', name: 'two', games: 1, years: '', seen: 1 },
      { path: '/db/one.sqdb', name: 'one.sqdb', label: 'Old label', kind: 'mine', games: 2, years: '', seen: 1 },
    ];
    const db = info('/db/New.sqdb', 'New', { named: true });
    const next = moved(list, '/db/one.sqdb', db);
    assert.deepEqual(next.map((d) => [d.path, nameOf(d), d.kind]), [['/db/two', 'two', undefined], ['/db/New.sqdb', 'New', 'mine']]);
    assert.equal(named(db, next)!.name, 'New');
    // An old label on this device does not hide a name stored elsewhere.
    assert.equal(nameOf(remember(list, info('/db/one.sqdb', 'Stored', { named: true }))[0]), 'Stored');
    assert.equal(nameOf(remember(list, info('/db/one.sqdb', 'one.sqdb'))[0]), 'Old label');
  });

  test('a folder that is called nearly the same matches', () => {
    assert.ok(folderMatches('/x/my-games.sqdb', 'My games'));
    assert.ok(folderMatches('C:\\x\\Партии 2024', 'партии-2024'));
    assert.ok(!folderMatches('/x/my-games.sqdb', 'Open Chess Database'));
    assert.equal(nameOf({ name: 'lichess.sqdb' }), 'lichess');
  });
});

describe('lists after games changed', () => {
  const tab = (index: number): Tab => ({ id: 'g', kind: 'game', list: { query: {}, dbPath: '/db', ids: [3, 5, 7, 9], index, total: 10 } });
  const after = (index: number, changed: [number, number | null][], db = '/db') => {
    const l = renumberedTabs([tab(index)], db, new Map(changed))[0].list!;
    return [l.ids, l.index, l.total];
  };
  test('step to games that are there', () => {
    assert.deepEqual(after(2, [[7, 12]]), [[3, 5, 12, 9], 2, 10]);
    assert.deepEqual(after(2, [[3, null], [9, null]]), [[5, 7], 1, 8]);
    // The game shown was deleted: the next one is the one after it.
    assert.deepEqual(after(2, [[7, null]]), [[3, 5, 9], 1, 9]);
    assert.deepEqual(after(-1, [[3, null]]), [[5, 7, 9], -1, 9]);
    assert.deepEqual(after(2, [[7, null]], '/other'), [[3, 5, 7, 9], 2, 10]);
  });
});

test('a game of 77 half-moves has 39 moves', () => {
  assert.equal(countMoves(77, START), '39 moves');
  assert.equal(countMoves(78, START), '39 moves');
  assert.equal(countMoves(1, START), '1 move');
  // 1... e5 2. Nf3 Nc6
  assert.equal(countMoves(3, START.replace(' w ', ' b ')), '2 moves');
  assert.equal(mainline(fromMoves(moves)).length, 2);
});

test('the move that mates is not a mistake', () => {
  const white = START.replace(' w ', ' b ');
  assert.equal(mateScore('Qxf7#', white), 1000);
  assert.equal(mateScore('Qh4#', START), -1000);
  assert.equal(mateScore('Qxf7+', white), null);
  assert.equal(mateScore(undefined, START), null);
  const r = review([990, mateScore('Qxf7#', white)!], [{ san: 'Qxf7#' }], START);
  assert.equal(r.moves[0].cls, 'ok');
});
