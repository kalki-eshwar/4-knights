// The tab list: opening, closing, stepping through a list of games, and
// what is saved for the next start (a damaged save must never open a broken tab).

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { addMove, fromMoves, mainline, remove } from '../src/shell/gametree';
import {
  HOME_ID,
  MAX_SAVED,
  databaseTabId,
  lineFen,
  lineLength,
  afterClose,
  homeTab,
  indexInList,
  moveTab,
  lastGameTab,
  restoreTabs,
  roundIndexOf,
  saveTabs,
  stepIndex,
  stepRoundIndex,
  tabTitle,
  validTree,
  withTab,
  withoutTab,
  type Tab,
} from '../src/shell/tabs';
import type { MoveJson } from '../src/types';

const mv = (uci: string): MoveJson => ({ uci, san: uci, fen: `fen after ${uci}`, ...({} as object) }) as MoveJson;
const game = (id: string, white = 'A', black = 'B'): Tab => {
  const tree = fromMoves([mv('e2e4'), mv('e7e5')]);
  return {
    id,
    kind: 'game',
    version: 1,
    line: { startFen: 'start', moves: [] },
    snap: {
      startFen: 'start',
      tree,
      notes: {},
      cur: 2,
      fen: 'x',
      plies: 2,
      header: { id: 7, white, black, white_elo: null, black_elo: null, event: '?', site: '?', date: '?', round: null, result: '1-0', eco: null, plies: 2 },
      orientation: 'w',
    },
  };
};
const screen = (m: string): Tab => ({ id: `screen:${m}`, kind: 'screen', module: m, section: 'database' });
const SCREENS = ['database', 'settings', 'play'];
const SECTIONS = ['play', 'analyse', 'prepare', 'database'];

describe('tabs', () => {
  test('a screen is opened once, games always', () => {
    let tabs = [homeTab()];
    tabs = withTab(tabs, screen('database'));
    tabs = withTab(tabs, screen('database'));
    tabs = withTab(tabs, game('g1'));
    tabs = withTab(tabs, game('g2'));
    assert.deepEqual(tabs.map((t) => t.id), [HOME_ID, 'screen:database', 'g1', 'g2']);
  });

  test('closing shows the tab to the right, else the left; Home stays', () => {
    const tabs = [homeTab(), game('a'), game('b'), game('c')];
    assert.equal(afterClose(tabs, 'b', 'b'), 'c');
    assert.equal(afterClose(tabs, 'c', 'c'), 'b');
    assert.equal(afterClose(tabs, 'a', 'c'), 'a');
    assert.equal(afterClose([homeTab(), game('a')], 'a', 'a'), HOME_ID);
    assert.equal(withoutTab(tabs, HOME_ID).length, 4);
    assert.deepEqual(withoutTab(tabs, 'b').map((t) => t.id), [HOME_ID, 'a', 'c']);
  });

  test('tabs can be reordered, but Home stays first', () => {
    const tabs = [homeTab(), game('a'), game('b'), game('c')];
    assert.deepEqual(moveTab(tabs, 'c', 1).map((t) => t.id), [HOME_ID, 'c', 'a', 'b']);
    assert.deepEqual(moveTab(tabs, 'a', 3).map((t) => t.id), [HOME_ID, 'b', 'c', 'a']);
    assert.deepEqual(moveTab(tabs, 'b', 0).map((t) => t.id), [HOME_ID, 'b', 'a', 'c']);
    assert.deepEqual(moveTab(tabs, 'a', 99).map((t) => t.id), [HOME_ID, 'b', 'c', 'a']);
    assert.equal(moveTab(tabs, HOME_ID, 2), tabs);
    assert.equal(moveTab(tabs, 'zzz', 2), tabs);
    assert.equal(moveTab(tabs, 'b', 2), tabs);
  });

  test('the game on the board is the last one used, else the last open', () => {
    const tabs = [homeTab(), game('a'), screen('settings'), game('b')];
    assert.equal(lastGameTab(tabs, 'a')?.id, 'a');
    assert.equal(lastGameTab(tabs, 'gone')?.id, 'b');
    assert.equal(lastGameTab([homeTab(), screen('play')], null), null);
  });

  test('stepping through a list of games', () => {
    const list = { ids: [10, 20, 30], index: 1, total: 3 };
    assert.equal(stepIndex(list, 1), 2);
    assert.equal(stepIndex(list, -1), 0);
    assert.equal(stepIndex({ ...list, index: 2 }, 1), null);
    assert.equal(stepIndex({ ...list, index: 0 }, -1), null);
    assert.equal(stepIndex({ ids: null, index: -1, total: 3 }, 1), null);
    assert.equal(stepIndex({ ids: [1], index: -1, total: 1 }, 1), null);
    assert.equal(indexInList([5, 6, 7], 7), 2);
    assert.equal(indexInList([5, 6, 7], 6, 1), 1);
    assert.equal(indexInList([5, 6, 7], 9), -1);
    assert.equal(indexInList([5, 6, 7], undefined), -1);
  });

  test('titles', () => {
    const label = (m: string) => m.toUpperCase();
    assert.equal(tabTitle(homeTab(), label), 'Home');
    assert.equal(tabTitle(screen('play'), label), 'PLAY');
    assert.equal(tabTitle(game('g', 'Carlsen', 'Nepo'), label), 'Carlsen – Nepo');
    assert.equal(tabTitle({ id: 'x', kind: 'game', line: { startFen: 's', moves: [] } }, label), 'Analysis board');
  });

  test('saved tabs read back the same, with their search but not their ids', () => {
    const g = game('g1');
    g.list = { query: { player: 'Carlsen' }, fen: 'f', label: 'l', dbPath: '/db', ids: [1, 2, 3], index: 1, total: 3 };
    const saved = JSON.parse(JSON.stringify(saveTabs([homeTab(), screen('database'), g], 'g1')));
    assert.equal(saved.tabs.length, 2);
    assert.equal(saved.tabs[1].list.ids, undefined);
    const back = restoreTabs(saved, SCREENS, SECTIONS)!;
    assert.deepEqual(back.tabs.map((t) => t.id), [HOME_ID, 'screen:database', 'g1']);
    assert.equal(back.active, 'g1');
    const t = back.tabs[2];
    assert.equal(t.line!.cur, 2);
    assert.equal(t.line!.imported!.tree.nodes.length, 3);
    assert.equal(t.line!.header!.white, 'A');
    assert.deepEqual(t.list, { query: { player: 'Carlsen' }, fen: 'f', label: 'l', dbPath: '/db', ids: null, index: 1, total: 3 });
  });

  test('damaged saves open nothing broken', () => {
    assert.equal(restoreTabs(null, SCREENS, SECTIONS), null);
    assert.equal(restoreTabs({ v: 2, tabs: [] }, SCREENS, SECTIONS), null);
    const saved = JSON.parse(JSON.stringify(saveTabs([homeTab(), screen('play'), game('g1'), game('g2')], 'g2')));
    saved.tabs[0].module = 'a-screen-that-is-gone';
    saved.tabs[1].game.tree.nodes[1].parent = 99;
    saved.tabs[2].game.cur = 500;
    saved.active = 'nope';
    const back = restoreTabs(saved, SCREENS, SECTIONS)!;
    assert.deepEqual(back.tabs.map((t) => t.id), [HOME_ID, 'g2']);
    assert.equal(back.tabs[1].line!.cur, 0);
    assert.equal(back.active, HOME_ID);
    assert.deepEqual(restoreTabs({ v: 1, active: 'x', tabs: [{ id: 'home', kind: 'screen', module: 'play' }] }, SCREENS, SECTIONS)!.tabs.map((t) => t.id), [HOME_ID]);
  });

  test('a game tree must be linked both ways', () => {
    assert.equal(validTree(fromMoves([mv('e2e4')])), true);
    assert.equal(validTree({ nodes: [] }), false);
    assert.equal(validTree({ nodes: [{ id: 0, move: null, parent: -1, children: [1] }] }), false);
    const t = fromMoves([mv('e2e4'), mv('e7e5')]);
    t.nodes[1].children = [];
    assert.equal(validTree(t), false);
  });

  test('a game with deleted moves comes back, also from a save that still holds them', () => {
    const g = game('g1');
    g.snap!.tree = remove(g.snap!.tree, 2).tree;
    g.snap!.cur = 1;
    const back = restoreTabs(JSON.parse(JSON.stringify(saveTabs([homeTab(), g], 'g1'))), SCREENS, SECTIONS)!;
    assert.equal(back.tabs[1].line!.imported!.tree.nodes.length, 2);
    // As an older version left it: the deleted move loose in the tree, a later one numbered after it.
    const saved = JSON.parse(JSON.stringify(saveTabs([homeTab(), game('g2')], 'g2')));
    const tree = addMove(fromMoves([mv('e2e4'), mv('e7e5')]), 1, mv('c7c5')).tree;
    tree.nodes[1] = { ...tree.nodes[1], children: [3] };
    saved.tabs[0].game.tree = tree;
    saved.tabs[0].game.cur = 3;
    const line = restoreTabs(saved, SCREENS, SECTIONS)!.tabs[1].line!;
    const kept = line.imported!.tree;
    assert.equal(validTree(kept), true);
    assert.deepEqual(mainline(kept).map((n) => kept.nodes[n].move!.uci), ['e2e4', 'c7c5']);
    assert.equal(line.cur, 2);
  });

  test('a game tab remembers which database its game is from', () => {
    const g = game('g1');
    g.snap = { ...g.snap!, dbPath: '/db', origin: 'start|e2e4 e7e5' };
    const read = (t: Tab) => restoreTabs(JSON.parse(JSON.stringify(saveTabs([homeTab(), t], 'g1'))), SCREENS, SECTIONS)!.tabs[1].line!;
    assert.equal(read(g).dbPath, '/db');
    assert.equal(read(g).origin, 'start|e2e4 e7e5');
    // A tab kept before that was so has it from its list.
    const old = game('g1');
    old.list = { query: {}, dbPath: '/list', ids: null, index: 0, total: 1 };
    assert.equal(read(old).dbPath, '/list');
    assert.equal(read(game('g1')).dbPath, undefined);
  });

  test('only the newest tabs are kept, and the active one stays', () => {
    const many = [homeTab(), ...Array.from({ length: MAX_SAVED + 5 }, (_, i) => game(`g${i}`))];
    const saved = saveTabs(many, 'g0');
    assert.equal(saved.tabs.length, MAX_SAVED);
    assert.ok(saved.tabs.some((t) => t.id === 'g0'));
    assert.ok(saved.tabs.some((t) => t.id === `g${MAX_SAVED + 4}`));
  });
});

describe('database tabs', () => {
  const screens = ['database', 'manager', 'play'];
  const label = (m: string) => m.toUpperCase();
  const dbTab = (path: string): Tab => ({ id: databaseTabId(path), kind: 'screen', module: 'database', dbPath: path, section: 'database' });

  test('there is one tab for each database, named after it', () => {
    assert.notEqual(databaseTabId('/a'), databaseTabId('/b'));
    const name = (p: string) => (p === '/a' ? 'Lichess' : undefined);
    assert.equal(tabTitle(dbTab('/a'), label, name), 'Lichess');
    // A database that is not known is called by the screen's name.
    assert.equal(tabTitle(dbTab('/zzz'), label, name), 'DATABASE');
    // An older tab without a database is the screen.
    assert.equal(tabTitle({ id: 'screen:database', kind: 'screen', module: 'database' }, label, name), 'DATABASE');
  });

  test('the database of a tab is saved and read back', () => {
    const tabs = [homeTab(), dbTab('/a'), dbTab('/b')];
    const back = restoreTabs(JSON.parse(JSON.stringify(saveTabs(tabs, databaseTabId('/b')))), screens, ['database']);
    assert.deepEqual(back?.tabs.map((t) => t.dbPath), [undefined, '/a', '/b']);
    assert.equal(back?.active, databaseTabId('/b'));
  });

  test('a database path on any other screen, or a damaged one, is dropped', () => {
    const raw = {
      v: 1,
      active: 'home',
      tabs: [
        { id: 'screen:play', kind: 'screen', module: 'play', dbPath: '/a' },
        { id: 'screen:database:1', kind: 'screen', module: 'database', dbPath: 5 },
        { id: 'screen:database:2', kind: 'screen', module: 'database', dbPath: '' },
      ],
    };
    const back = restoreTabs(raw, screens, []);
    assert.deepEqual(back?.tabs.map((t) => t.dbPath), [undefined, undefined, undefined, undefined]);
  });
});

describe('the position a game tab shows', () => {
  const m = (uci: string): MoveJson => ({ uci, san: uci, fen: `after ${uci}` }) as MoveJson;
  test('a plain line opens at its half-move', () => {
    const moves = [m('e2e4'), m('e7e5'), m('g1f3')];
    assert.equal(lineFen({ startFen: 'start', moves }), 'start');
    assert.equal(lineFen({ startFen: 'start', moves, cur: 2 }), 'after e7e5');
    assert.equal(lineFen({ startFen: 'start', moves, cur: 99 }), 'start');
    assert.equal(lineLength({ startFen: 'start', moves }), 3);
  });
  test('a game with variations opens at its node', () => {
    const tree = fromMoves([m('e2e4'), m('e7e5')]);
    assert.equal(lineFen({ startFen: 'start', moves: [], imported: { tree, notes: {} }, cur: 2 }), 'after e7e5');
    assert.equal(lineFen({ startFen: 'start', moves: [], imported: { tree, notes: {} }, cur: 0 }), 'start');
    assert.equal(lineFen({ startFen: 'start', moves: [], imported: { tree, notes: {} }, cur: 77 }), 'start');
    assert.equal(lineLength({ startFen: 'start', moves: [], imported: { tree, notes: {} } }), 2);
  });
});

describe('the games of a broadcast round', () => {
  const g = (key: string) => ({ key }) as { key: string };
  const games = [g('a'), g('b'), g('c')] as never;

  test('steps one game on or back, and stops at the ends or when the games are not read yet', () => {
    assert.equal(stepRoundIndex({ games, index: 1 }, 1), 2);
    assert.equal(stepRoundIndex({ games, index: 1 }, -1), 0);
    assert.equal(stepRoundIndex({ games, index: 2 }, 1), null);
    assert.equal(stepRoundIndex({ games, index: 0 }, -1), null);
    assert.equal(stepRoundIndex({ games: null, index: 0 }, 1), null);
    assert.equal(stepRoundIndex({ games, index: -1 }, 1), null);
  });

  test('a game is found again by its key when the round is read again, else by its old place', () => {
    assert.equal(roundIndexOf([g('x'), g('a'), g('b')], 'b', 1), 2);
    assert.equal(roundIndexOf([g('x'), g('y')], 'gone', 1), -1, 'another game is not the one that was there');
    assert.equal(roundIndexOf([g('x'), g('y')], '', 1), 1);
    assert.equal(roundIndexOf([g('x')], '', 5), -1);
    assert.equal(roundIndexOf([g('x')], 'gone', -1), -1);
  });

  test('a round tab is saved with where it is, not its games, and read back without them', () => {
    const t = game('g9');
    t.round = { tourId: 'XksmkCyx', tourName: 'Sunway', roundId: 'TCfEavbS', roundName: 'Round 10', rounds: [{ id: 'r', name: 'R' }], games: games, key: 'b', index: 1, readAt: 5 };
    const saved = JSON.parse(JSON.stringify(saveTabs([homeTab(), t], 'g9')));
    assert.deepEqual(saved.tabs[0].round, { tourId: 'XksmkCyx', tourName: 'Sunway', roundId: 'TCfEavbS', roundName: 'Round 10', key: 'b', index: 1 });
    const back = restoreTabs(saved, SCREENS, SECTIONS)!.tabs[1];
    assert.deepEqual(back.round, { tourId: 'XksmkCyx', tourName: 'Sunway', roundId: 'TCfEavbS', roundName: 'Round 10', rounds: null, games: null, key: 'b', index: 1, readAt: 0 });
  });

  test('a damaged round is dropped and the game still opens', () => {
    const t = game('g9');
    const saved = JSON.parse(JSON.stringify(saveTabs([homeTab(), t], 'g9')));
    saved.tabs[0].round = { tourId: 5, roundId: '' };
    const back = restoreTabs(saved, SCREENS, SECTIONS)!.tabs[1];
    assert.equal(back.round, undefined);
    assert.equal(back.kind, 'game');
  });
});
