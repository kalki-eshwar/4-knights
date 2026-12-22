// Stored preferences: a damaged or older entry must never reach code that
// trusts its type (a `null` board choice stopped the whole app starting).

import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';
import { loadBoardPrefs } from '../src/boardTheme';
import { sameKind, storageGet } from '../src/chess';

const store = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
  },
});

beforeEach(() => store.clear());

describe('sameKind', () => {
  test('matches JSON kinds', () => {
    assert.equal(sameKind('a', 'b'), true);
    assert.equal(sameKind(1, 2), true);
    assert.equal(sameKind(false, true), true);
    assert.equal(sameKind({}, { a: 1 }), true);
    assert.equal(sameKind([], [1]), true);
  });
  test('rejects other kinds, null and arrays for objects', () => {
    assert.equal(sameKind(null, { a: 1 }), false);
    assert.equal(sameKind([], { a: 1 }), false);
    assert.equal(sameKind({}, []), false);
    assert.equal(sameKind(1, 'x'), false);
    assert.equal(sameKind('true', true), false);
    assert.equal(sameKind(undefined, 'x'), false);
  });
  test('anything is like null', () => {
    assert.equal(sameKind(5, null), true);
    assert.equal(sameKind(null, null), true);
    assert.equal(sameKind({ a: 1 }, undefined), true);
  });
});

describe('storageGet', () => {
  test('missing, unreadable or junk entries give the fallback', () => {
    assert.deepEqual(storageGet('k', { a: 1 }), { a: 1 });
    store.set('k', '{not json');
    assert.deepEqual(storageGet('k', { a: 1 }), { a: 1 });
    store.set('k', 'null');
    assert.deepEqual(storageGet('k', { a: 1 }), { a: 1 });
    store.set('k', '[1,2]');
    assert.deepEqual(storageGet('k', { a: 1 }), { a: 1 });
    store.set('k', '42');
    assert.equal(storageGet('k', 'home'), 'home');
    store.set('k', '"yes"');
    assert.equal(storageGet('k', false), false);
  });
  test('a stored value of the right kind is returned', () => {
    store.set('k', '{"b":2}');
    assert.deepEqual(storageGet('k', { a: 1 }), { b: 2 });
    store.set('k', '"play"');
    assert.equal(storageGet('k', 'home'), 'play');
    store.set('k', 'true');
    assert.equal(storageGet('k', false), true);
  });
  test('a null fallback accepts anything stored', () => {
    store.set('k', '7');
    assert.equal(storageGet<unknown>('k', null), 7);
  });
  test('storage that throws gives the fallback', () => {
    const saved = (globalThis as { localStorage: unknown }).localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: () => {
          throw new Error('denied');
        },
      },
    });
    try {
      assert.equal(storageGet('k', 'x'), 'x');
    } finally {
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: saved });
    }
  });
});

/** The 3D choices, as they are until somebody makes them. */
const FLAT = { view: '2d', place: 'park', men: 'wood', rays: true, rival: 'turk' };

describe('loadBoardPrefs', () => {
  test('defaults with nothing stored', () => {
    assert.deepEqual(loadBoardPrefs(), { theme: 'slate', coords: true, pieces: 'classic', blindfold: false, ...FLAT });
  });
  test('a stored null does not throw (it stopped the app starting)', () => {
    store.set('sq.board', 'null');
    assert.deepEqual(loadBoardPrefs(), { theme: 'slate', coords: true, pieces: 'classic', blindfold: false, ...FLAT });
  });
  test('unknown theme and non-boolean coords fall back field by field', () => {
    store.set('sq.board', '{"theme":"neon","coords":"no"}');
    assert.deepEqual(loadBoardPrefs(), { theme: 'slate', coords: true, pieces: 'classic', blindfold: false, ...FLAT });
    store.set('sq.board', '{"theme":"midnight","coords":false}');
    assert.deepEqual(loadBoardPrefs(), { theme: 'midnight', coords: false, pieces: 'classic', blindfold: false, ...FLAT });
    store.set('sq.board', '"ocean"');
    assert.deepEqual(loadBoardPrefs(), { theme: 'slate', coords: true, pieces: 'classic', blindfold: false, ...FLAT });
  });
  test('a piece style is kept, an unknown one falls back, older choices have none', () => {
    store.set('sq.board', '{"theme":"wood","coords":true,"pieces":"geometric"}');
    assert.equal(loadBoardPrefs().pieces, 'geometric');
    store.set('sq.board', '{"theme":"wood","coords":true,"pieces":"fancy"}');
    assert.equal(loadBoardPrefs().pieces, 'classic');
    store.set('sq.board', '{"theme":"wood","coords":true}');
    assert.deepEqual(loadBoardPrefs(), { theme: 'wood', coords: true, pieces: 'classic', blindfold: false, ...FLAT });
  });
  test('the 3D choices are kept, and unknown ones fall back', () => {
    store.set('sq.board', '{"view":"3d","place":"lake","men":"metal","rays":false}');
    const p = loadBoardPrefs();
    assert.deepEqual([p.view, p.place, p.men, p.rays], ['3d', 'lake', 'metal', false]);
    store.set('sq.board', '{"view":"4d","place":"moon","men":7,"rays":"yes"}');
    const q = loadBoardPrefs();
    assert.deepEqual([q.view, q.place, q.men, q.rays], ['2d', 'park', 'wood', true]);
  });

  test('blindfold is kept, and the old switch on the analysis board still counts once', () => {
    store.set('sq.board', '{"theme":"wood","coords":true,"pieces":"classic","blindfold":true}');
    assert.equal(loadBoardPrefs().blindfold, true);
    store.set('sq.board', '{"theme":"wood","coords":true,"pieces":"classic","blindfold":"yes"}');
    assert.equal(loadBoardPrefs().blindfold, false);
    store.set('sq.board', '{"theme":"wood","coords":true}');
    store.set('sq.blindfold', 'true');
    assert.equal(loadBoardPrefs().blindfold, true);
  });
});
