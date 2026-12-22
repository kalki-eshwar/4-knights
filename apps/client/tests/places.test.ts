// Where things open: in place of what is there, or in a new tab; the way
// back; and the tools on the bar.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { fromMoves } from '../src/shell/gametree';
import { SECTIONS, sectionOf } from '../src/shell/sections';
import { asksForTab, backFrom, boardToReuse, homeTab, movedTabs, openPlace, restoreTabs, saveTabs, wentBack, type Tab } from '../src/shell/tabs';
import type { ModuleId } from '../src/shell/modules';
import { itemsOf, sectionFor, toolsFor, type Now } from '../src/shell/screenTools';
import { usualBarOf, cleanPins, togglePin, toolsOf, usualTools } from '../src/shell/toolbar';
import type { MoveJson } from '../src/types';

const board = (id: string, more: Partial<Tab> = {}): Tab => ({ id, kind: 'game', version: 1, line: { startFen: 's', moves: [] }, ...more });

describe('opening a screen', () => {
  test('takes the place of the screen in front, and back returns to it', () => {
    let r = openPlace([homeTab()], 'home', { module: 'manager', section: 'database' }, false);
    assert.equal(r.tabs.length, 2);
    const id = r.active;
    r = openPlace(r.tabs, id, { module: 'browse', section: 'database' }, false);
    r = openPlace(r.tabs, id, { module: 'stats', section: 'database' }, false);
    assert.deepEqual([r.active, r.tabs.length, r.tabs[1].module], [id, 2, 'stats']);
    assert.deepEqual(backFrom(r.tabs, id), { place: { module: 'browse', dbPath: undefined, section: 'database' } });
    const once = wentBack(r.tabs, id);
    const twice = wentBack(once, id);
    assert.deepEqual([once[1].module, twice[1].module, backFrom(twice, id)], ['browse', 'manager', null]);
  });

  test('from Home or a game it uses the last screen tab, never the board', () => {
    const first = openPlace([homeTab(), board('g1')], 'g1', { module: 'stats' }, false);
    assert.deepEqual(first.tabs.map((t) => t.kind), ['home', 'game', 'screen']);
    const next = openPlace(first.tabs, 'g1', { module: 'browse' }, false);
    assert.deepEqual([next.tabs.length, next.active, next.tabs[1].id], [3, first.active, 'g1']);
  });

  test('a screen that a tab shows already is brought to the front', () => {
    const a = openPlace([homeTab()], 'home', { module: 'stats' }, false);
    const b = openPlace(a.tabs, a.active, { module: 'browse' }, true);
    assert.equal(b.tabs.length, 3);
    const c = openPlace(b.tabs, b.active, { module: 'stats' }, true);
    assert.deepEqual([c.active, c.tabs.length], [a.active, 3]);
  });

  test('ids stay unique when a tab has moved on', () => {
    const a = openPlace([homeTab()], 'home', { module: 'stats' }, false);
    const b = openPlace(a.tabs, a.active, { module: 'browse' }, false);
    const c = openPlace(b.tabs, b.active, { module: 'stats' }, true);
    assert.equal(new Set(c.tabs.map((t) => t.id)).size, 3);
  });

  test('each database is another place, and the way back follows a renamed one', () => {
    const a = openPlace([homeTab()], 'home', { module: 'database', dbPath: '/a' }, false);
    const b = openPlace(a.tabs, a.active, { module: 'database', dbPath: '/b' }, false);
    assert.equal(b.tabs[1].dbPath, '/b');
    const moved = movedTabs(b.tabs, '/a', '/z');
    assert.deepEqual(backFrom(moved.tabs, moved.idOf(b.active)), { place: { module: 'database', dbPath: '/z', section: undefined } });
  });
});

describe('opening a game', () => {
  test('the board is used again unless the work on it is only there', () => {
    const tabs = [homeTab(), board('g1'), board('g2', { own: true })];
    assert.equal(boardToReuse(tabs, 'g1')?.id, 'g1');
    assert.equal(boardToReuse(tabs, 'g2')?.id, 'g1');
    assert.equal(boardToReuse([homeTab(), board('g2', { own: true })], 'g2'), null);
  });

  test('back goes to the tab the game was opened from', () => {
    const list = openPlace([homeTab()], 'home', { module: 'database' }, false);
    const tabs = [...list.tabs, board('g1', { from: list.active })];
    assert.deepEqual(backFrom(tabs, 'g1'), { tab: list.active });
    assert.equal(backFrom([homeTab(), board('g1', { from: 'gone' })], 'g1'), null);
  });

  test('what is the user’s own is still so after a restart', () => {
    const tree = fromMoves([{ uci: 'e2e4', san: 'e4', fen: 'x' } as MoveJson]);
    const snap = { startFen: 's', tree, notes: {}, cur: 0, fen: 's', plies: 0, orientation: 'w' } as unknown as Tab['snap'];
    const saved = saveTabs([homeTab(), board('g1', { snap, own: true }), board('g2', { snap })], 'g1');
    const back = restoreTabs(JSON.parse(JSON.stringify(saved)), [], []);
    assert.deepEqual(back?.tabs.slice(1).map((t) => !!t.own), [true, false]);
  });

  test('the key that opens a new tab is that of the system', () => {
    assert.deepEqual([asksForTab({ metaKey: true, ctrlKey: false }, true), asksForTab({ metaKey: false, ctrlKey: true }, true), asksForTab({ metaKey: false, ctrlKey: true }, false)], [true, false, true]);
  });
});

describe('the tools of a screen', () => {
  const all: Now = { games: { play: true, lichess: true, online: true }, moves: true, db: true };
  const none: Now = { games: {}, moves: false, db: false };
  const labels = (m: ModuleId, now = all) => {
    const t = toolsFor(m, sectionOf(m), now, usualBarOf);
    return [...t.bar, ...t.more].map((i) => i.label);
  };

  test('a game has the tools of that game only', () => {
    assert.deepEqual(labels('play'), ['New game', 'Flip board', 'Review', 'Copy', 'Save']);
    assert.deepEqual(labels('play', { ...all, moves: false }), ['New game', 'Flip board', 'Copy']);
    assert.deepEqual(labels('play', none), []);
    assert.deepEqual([labels('lichess'), labels('lichess', none), labels('online'), labels('online', none)], [['Flip board'], ['Lichess games'], ['Flip board'], []]);
  });

  test('a start page offers the rest of its section, not itself', () => {
    const start = (m: ModuleId, now = all) => toolsFor(m, sectionOf(m), now, usualBarOf).start;
    assert.deepEqual((['newgame', 'analysis', 'prepare', 'manager'] as const).map((m) => start(m)?.id), ['play', 'analyse', 'prepare', 'database']);
    assert.equal(start('play'), null);
    for (const s of SECTIONS) {
      const listed = itemsOf(start(s.start)!);
      assert.equal(listed.length, itemsOf(s).length - 1, s.id);
      assert.equal(listed.some((i) => 'module' in i.target && i.target.module === s.start), false, s.id);
    }
  });

  test('what cannot be used now is not shown', () => {
    assert.deepEqual(labels('manager', none), ['Weekly games', 'Games from the internet']);
    assert.deepEqual(labels('review', none), ['Board', 'Review']);
    assert.deepEqual(labels('analysis', none), ['Annotate', 'Paste', 'Copy', 'Play from here']);
    assert.deepEqual(labels('stats', none), []);
  });

  test('every named tool exists', () => {
    // A tool renamed in sections.ts would go missing here without a word.
    const sizes = { match: 1, review: 4, cloud: 5, trainer: 3, eco: 3, opponent: 4, database: 8, weekly: 4, tactics: 0, broadcasts: 0, engines: 0 } as const;
    for (const [m, n] of Object.entries(sizes)) assert.equal(labels(m as ModuleId).length, n, m);
  });

  test('a screen opened from Prepare has the tools for preparing', () => {
    const from = (s: 'prepare' | 'database') => toolsFor('players', s, all, usualBarOf).bar.map((i) => i.label);
    assert.deepEqual(from('prepare'), ['Opponent', 'Players', 'Games from the internet', 'Repertoire']);
    assert.ok(from('database').includes('Clean up'));
  });

  test('a tool stays in the section that lists it', () => {
    const find = (id: string, label: string) => itemsOf(SECTIONS.find((s) => s.id === id)!).find((i) => i.label === label)!;
    assert.equal(sectionFor(find('analyse', 'Engines'), 'analyse'), 'analyse');
    assert.equal(sectionFor(find('play', 'Engines'), 'play'), 'play');
    assert.equal(sectionFor(find('analyse', 'Review'), 'play'), 'analyse');
    assert.equal(sectionFor(find('analyse', 'Save'), 'play'), 'play');
  });
});

describe('the tools on the bar', () => {
  test('every section starts with a few, each tool named once', () => {
    for (const s of SECTIONS) {
      const names = s.groups.flatMap((g) => g.items.map((i) => i.label));
      assert.equal(new Set(names).size, names.length, s.id);
      const usual = usualTools(s.id).length;
      assert.ok(usual >= 3 && usual <= 6, s.id);
    }
  });

  test('pins are added at the end, taken off, and unknown ones dropped', () => {
    const more = togglePin({}, 'database', 'Statistics');
    assert.deepEqual(toolsOf(more, 'database').map((i) => i.label), [...usualTools('database'), 'Statistics']);
    assert.deepEqual(toolsOf(togglePin(more, 'database', 'Statistics'), 'database').map((i) => i.label), usualTools('database'));
    assert.deepEqual(cleanPins({ database: ['Games', 'Games', 'No such', 4], play: 'x', other: [] }), { database: ['Games'] });
    assert.deepEqual(cleanPins({ prepare: ['Books', 'Player dossier', 'constructor'] }), { prepare: ['Opening books', 'Players'] });
    assert.deepEqual(cleanPins('x'), {});
  });
});
