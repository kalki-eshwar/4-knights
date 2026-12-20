import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';

const store = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
};
(globalThis as { window?: unknown }).window = { dispatchEvent() {} };
Object.defineProperty(globalThis, 'navigator', { value: { platform: 'MacIntel', userAgent: '' }, configurable: true });

declare const require: (name: string) => unknown;
const { ACTIONS, bindings, comboFromEvent, owner, resetKeys, setKeys, showCombo } = require('../src/shortcuts') as typeof import('../src/shortcuts');

const ev = (o: Partial<KeyboardEvent>) => ({ key: '', code: '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...o }) as KeyboardEvent;

describe('shortcuts', () => {
  beforeEach(() => store.clear());

  test('no two actions share a default key', () => {
    const seen = new Map<string, string>();
    for (const a of ACTIONS)
      for (const k of a.keys) {
        assert.equal(seen.get(k), undefined, `${k} is on ${seen.get(k)} and ${a.id}`);
        seen.set(k, a.id);
      }
  });

  test('a key press becomes a combo', () => {
    assert.equal(comboFromEvent(ev({ key: 'c', code: 'KeyC', metaKey: true, shiftKey: true }), true), 'Mod+Shift+C');
    assert.equal(comboFromEvent(ev({ key: 'c', code: 'KeyC', ctrlKey: true }), false), 'Mod+C');
    assert.equal(comboFromEvent(ev({ key: 'ArrowLeft', code: 'ArrowLeft' }), true), 'ArrowLeft');
    // Option+1 types a symbol on a Mac; the key itself is what counts.
    assert.equal(comboFromEvent(ev({ key: '¡', code: 'Digit1', altKey: true }), true), 'Alt+1');
    assert.equal(comboFromEvent(ev({ key: '?', code: 'Slash', shiftKey: true }), true), '?');
    assert.equal(comboFromEvent(ev({ key: 'Shift', code: 'ShiftLeft', shiftKey: true }), true), null);
  });

  test('a changed key replaces the default, and resetting restores it', () => {
    assert.deepEqual(bindings()['board.flip'], ['F']);
    setKeys('board.flip', ['X']);
    assert.deepEqual(bindings()['board.flip'], ['X']);
    assert.equal(owner('X'), 'board.flip');
    assert.equal(owner('X', 'board.flip'), undefined);
    resetKeys('board.flip');
    assert.deepEqual(bindings()['board.flip'], ['F']);
    setKeys('board.flip', ['X']);
    resetKeys();
    assert.deepEqual(bindings()['board.flip'], ['F']);
  });

  test('keys are shown the way the platform writes them', () => {
    assert.equal(showCombo('Mod+Shift+C', true), '⌘⇧C');
    assert.equal(showCombo('Mod+Shift+C', false), 'Ctrl+Shift+C');
    assert.equal(showCombo('ArrowLeft', false), '←');
  });
});
