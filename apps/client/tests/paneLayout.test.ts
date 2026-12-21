// The right-hand panes of a game: ordering, hiding and what a damaged save becomes.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { DEFAULT_LAYOUT, cleanLayout, moveTo, nudge, shownPanes, toggleHidden, toggleIn } from '../src/shell/paneLayout';

describe('pane layout', () => {
  test('moving a pane to a place', () => {
    const o = DEFAULT_LAYOUT.order;
    assert.deepEqual(moveTo(o, 'database', 0), ['database', 'notation', 'engine', 'book']);
    assert.deepEqual(moveTo(o, 'notation', 2), ['engine', 'book', 'notation', 'database']);
    assert.deepEqual(moveTo(o, 'engine', 99), ['notation', 'book', 'database', 'engine']);
    assert.equal(moveTo(o, 'engine', 1), o);
  });

  test('nudging skips the panes that are not shown', () => {
    const l = { ...DEFAULT_LAYOUT, hidden: ['engine' as const] };
    const shown = shownPanes(l);
    assert.deepEqual(shown, ['notation', 'book', 'database']);
    assert.deepEqual(nudge(l, 'book', -1, shown), ['book', 'notation', 'engine', 'database']);
    assert.equal(nudge(l, 'notation', -1, shown), l.order);
    assert.equal(nudge(l, 'database', 1, shown), l.order);
    assert.deepEqual(nudge(l, 'notation', 1, shown), ['engine', 'book', 'notation', 'database']);
  });

  test('the last pane shown cannot be hidden', () => {
    let l = DEFAULT_LAYOUT;
    for (const p of ['engine', 'book', 'database'] as const) l = toggleHidden(l, p, shownPanes(l));
    assert.deepEqual(shownPanes(l), ['notation']);
    assert.equal(toggleHidden(l, 'notation', shownPanes(l)), l);
    assert.deepEqual(toggleHidden(l, 'engine', shownPanes(l)).hidden, ['book', 'database']);
  });

  test('a pane that cannot be used is left out', () => {
    assert.deepEqual(shownPanes(DEFAULT_LAYOUT, (p) => p !== 'book'), ['notation', 'engine', 'database']);
    assert.deepEqual(shownPanes(DEFAULT_LAYOUT, () => false), ['notation']);
  });

  test('folding toggles', () => {
    assert.deepEqual(toggleIn([], 'engine'), ['engine']);
    assert.deepEqual(toggleIn(['engine'], 'engine'), []);
  });

  test('a damaged save becomes a sound layout', () => {
    assert.deepEqual(cleanLayout(null), DEFAULT_LAYOUT);
    assert.deepEqual(cleanLayout('x'), DEFAULT_LAYOUT);
    const l = cleanLayout({ mode: 'stack', order: ['database', 'database', 'nope', 'engine'], hidden: ['book', 7], folded: ['book', 'engine'] });
    assert.deepEqual(l.order, ['database', 'engine', 'notation', 'book']);
    assert.deepEqual(l.hidden, ['book']);
    assert.deepEqual(l.folded, ['engine']);
    assert.equal(l.mode, 'stack');
    assert.deepEqual(cleanLayout({ hidden: ['notation', 'engine', 'book', 'database'] }).hidden, []);
  });
});
