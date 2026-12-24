// Where things open: in place of what is there, or in a new tab; the way
// back; and the tools on the ribbon.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { fromMoves } from '../src/shell/gametree';
import { PAGES, SECTIONS, sectionOf, type ScreenId, type SectionId } from '../src/shell/sections';
import { asksForTab, backFrom, boardToReuse, homeTab, movedTabs, openPlace, restoreTabs, unsaved, withSnapshot, saveTabs, wentBack, type Tab } from '../src/shell/tabs';
import type { ModuleId } from '../src/shell/modules';
import { ribbonFor, sectionFor, type Now } from '../src/shell/ribbon';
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
    const played = { startFen: 's', moves: [{ uci: 'e2e4', san: 'e4', fen: 'x' } as MoveJson] };
    const tabs = [homeTab(), board('g1'), board('g2', { own: true, line: played })];
    assert.equal(boardToReuse(tabs, 'g1')?.id, 'g1');
    assert.equal(boardToReuse(tabs, 'g2')?.id, 'g1');
    assert.equal(boardToReuse([homeTab(), board('g2', { own: true, line: played })], 'g2'), null);
    // Once it is saved, or when there is nothing on it, another game may have it.
    assert.equal(boardToReuse([homeTab(), board('g2', { own: true, saved: true, line: played })], 'g2')?.id, 'g2');
    assert.equal(boardToReuse([homeTab(), board('g2', { own: true })], 'g2')?.id, 'g2');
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
    const saved = saveTabs([homeTab(), board('g1', { snap, own: true }), board('g2', { snap }), board('g3', { snap, own: true, saved: true })], 'g1');
    const back = restoreTabs(JSON.parse(JSON.stringify(saved)), [], []);
    assert.deepEqual(back?.tabs.slice(1).map((t) => !!t.own), [true, false, true]);
    assert.deepEqual(back?.tabs.slice(1).map((t) => unsaved(t)), ['game', null, null]);
  });

  test('what closing a board would lose', () => {
    const at = (moves: string[]) => fromMoves(moves.map((uci) => ({ uci, san: uci, fen: uci }) as MoveJson));
    const snap = (moves: string[], more: object = {}) => ({ startFen: 's', tree: at(moves), notes: {}, cur: 0, fen: 's', plies: moves.length, orientation: 'w', ...more }) as unknown as NonNullable<Tab['snap']>;
    // A game only looked at, and a new board.
    assert.equal(unsaved(board('g')), null);
    assert.equal(unsaved(withSnapshot(board('g'), snap(['e2e4'], { own: false }))), null);
    assert.equal(unsaved(withSnapshot(board('g'), snap([], { own: true }))), null);
    // Moves played on it, or a note alone.
    const mine = withSnapshot(board('g'), snap(['e2e4'], { own: true }));
    assert.equal(unsaved(mine), 'game');
    assert.equal(unsaved(withSnapshot(board('g'), snap([], { own: true, notes: { '': { symbol: '', comment: 'x', shapes: [] } } }))), 'game');
    // Saved: looking around does not change that, another move does.
    const kept = { ...mine, saved: true };
    assert.equal(unsaved(withSnapshot(kept, snap(['e2e4'], { own: true, cur: 1 }))), null);
    const more = withSnapshot(kept, snap(['e2e4', 'e7e5'], { own: true }));
    assert.equal(unsaved(more), 'game');
    assert.equal(more.saved, undefined);
    // A database game: only while its changes are not in the database.
    assert.equal(unsaved(withSnapshot(board('g'), snap(['e2e4'], { dbPath: '/db', changed: true }))), 'changes');
    assert.equal(unsaved(withSnapshot(board('g'), snap(['e2e4'], { dbPath: '/db', changed: false }))), null);
    assert.equal(unsaved({ id: 's', kind: 'screen', module: 'play', own: true }), null);
  });

  test('the key that opens a new tab is that of the system', () => {
    assert.deepEqual([asksForTab({ metaKey: true, ctrlKey: false }, true), asksForTab({ metaKey: false, ctrlKey: true }, true), asksForTab({ metaKey: false, ctrlKey: true }, false)], [true, false, true]);
  });
});

describe('the ribbon', () => {
  const now = (more: Partial<Now> = {}): Now => ({ games: {}, moves: true, db: true, ...more });
  const names = (m: ModuleId, section: SectionId | null = sectionOf(m), n = now()) => ribbonFor(m, section, n).flatMap((g) => g.items.map((i) => i.label));
  const pages = Object.keys(PAGES) as ScreenId[];

  test('has only what goes with the page', () => {
    const playing = names('play', 'play', now({ games: { play: true } }));
    assert.deepEqual(playing, ['New game', 'Flip board', 'Board style', 'Review', 'Copy', 'Save', 'Share']);
    // Before a game these would take the game of another board.
    assert.deepEqual(names('play'), ['Board style']);
    assert.deepEqual(names('lichess', 'play', now({ games: { lichess: true } })), ['Flip board', 'Board style']);
    assert.ok(names('trainer').includes('Repertoire') && !names('trainer').includes('Puzzles'));
    assert.deepEqual([names('home', null), names('settings', null)], [[], []]);
  });

  test('every page but Settings has one, and it has the page itself if it lists pages like it', () => {
    for (const p of pages.filter((x) => x !== 'settings')) assert.ok(names(p).length > 0, p);
    for (const p of ['trainer', 'eco', 'tactics', 'review', 'crowd', 'stats', 'weekly', 'manager', 'players'] as const) assert.ok(names(p).includes(PAGES[p].label), p);
  });

  test('every page is on the start page of a section, or on its ribbon', () => {
    // Those the start pages have as cards of their own.
    const found = new Set<string>(['newgame', 'play', 'lichess', 'online', 'correspondence', 'prepare', 'analysis', 'settings']);
    for (const s of SECTIONS) for (const g of ribbonFor(s.start, s.id, now())) for (const i of g.items) if ('module' in i.target) found.add(i.target.module);
    assert.deepEqual(pages.filter((p) => !found.has(p)), []);
  });

  test('what cannot be used is greyed, and stays in its place', () => {
    const off = (m: ModuleId, n: Now) => ribbonFor(m, sectionOf(m), n).flatMap((g) => g.items.filter((i) => i.disabled).map((i) => i.label));
    assert.deepEqual(off('analysis', now({ moves: false })), ['Save', 'To repertoire', 'Review', 'Print and PDF']);
    assert.deepEqual(names('analysis', 'analyse', now({ moves: false })), names('analysis'));
    assert.ok(off('manager', now({ db: false })).includes('Games'));
    assert.ok(!off('manager', now({ db: false })).includes('Weekly games'));
    // The page that is open is not.
    assert.ok(!off('stats', now({ db: false })).includes('Statistics'));
    assert.deepEqual(off('analysis', now()), []);
  });

  test('a page of two sections stays in the one it was opened from', () => {
    assert.deepEqual([sectionFor({ module: 'players' }, 'prepare'), sectionFor({ module: 'players' }, 'database')], ['prepare', 'database']);
    assert.deepEqual([sectionFor({ module: 'engines' }, 'play'), sectionFor({ module: 'engines' }, 'analyse')], ['play', 'analyse']);
    // A review of a game just played is analysis.
    assert.equal(sectionFor({ module: 'review' }, 'play'), 'analyse');
    assert.deepEqual([names('players', 'prepare').includes('Clean up'), names('players', 'database').includes('Clean up')], [false, true]);
  });
});
