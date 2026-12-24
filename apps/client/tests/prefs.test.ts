// The small choices of Settings: defaults, what a damaged value becomes, and that a change is kept.

import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';
import { DEFAULT_PREFS, PREF_KEYS, cleanPref, getPrefs, resetPrefs, setPref } from '../src/shell/prefs';

const store = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
  },
});
beforeEach(() => {
  store.clear();
  resetPrefs();
});

describe('prefs', () => {
  test('everything is off or plain until chosen', () => {
    assert.deepEqual(getPrefs(), DEFAULT_PREFS);
    assert.equal(DEFAULT_PREFS.annotate, false);
    assert.equal(DEFAULT_PREFS.turnDot, false);
    assert.equal(DEFAULT_PREFS.notationView, 'moves');
  });

  test('a damaged value is the default', () => {
    assert.equal(cleanPref('turnDot', 'yes'), false);
    assert.equal(cleanPref('annotate', 1), false);
    assert.equal(cleanPref('notationView', 'grid'), 'moves');
    assert.equal(cleanPref('notationView', 'sheet'), 'sheet');
    store.set(PREF_KEYS.annotate, '"on"');
    assert.equal(getPrefs().annotate, false);
  });

  test('a choice is kept and read back, and the old notation key still counts', () => {
    store.set(PREF_KEYS.notationView, '"sheet"');
    assert.equal(getPrefs().notationView, 'sheet');
    setPref('annotate', true);
    setPref('turnDot', true);
    assert.equal(store.get(PREF_KEYS.annotate), 'true');
    resetPrefs();
    assert.deepEqual(getPrefs(), { turnDot: true, notationView: 'sheet', annotate: true, trainerMode: 'lines', lichessSync: true, newTabs: false, askToSave: true, feel: 'light', livePuzzles: false, roundPanel: true, sound: 'wood', volume: 70 });
  });
});

test('the trainer mode is lines unless the book is stored', () => {
  assert.equal(cleanPref('trainerMode', 'book'), 'book');
  assert.equal(cleanPref('trainerMode', 'anything'), 'lines');
  assert.equal(cleanPref('trainerMode', null), 'lines');
  assert.equal(DEFAULT_PREFS.trainerMode, 'lines');
});

test('4Knights asks to save unless that was turned off', () => {
  assert.equal(DEFAULT_PREFS.askToSave, true);
  assert.equal(cleanPref('askToSave', 'no'), true);
  assert.equal(cleanPref('askToSave', false), false);
});

test('Lichess sync is on unless it was turned off', () => {
  assert.equal(DEFAULT_PREFS.lichessSync, true);
  assert.equal(cleanPref('lichessSync', null), true);
  assert.equal(cleanPref('lichessSync', 'no'), true);
  assert.equal(cleanPref('lichessSync', false), false);
  assert.equal(cleanPref('lichessSync', true), true);
});
