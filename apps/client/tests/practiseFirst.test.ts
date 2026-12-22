import assert from 'node:assert/strict';
import { test } from 'node:test';

const store = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) } });

test('the line asked for comes first, for one opening of the screen, and only while it is there', async () => {
  const line = (id: string) => ({ id, name: id, color: 'w', moves: [{ uci: 'e2e4', san: 'e4', fen: '' }], tries: 0, correct: 0 });
  store.set('sq.repertoire', JSON.stringify([line('a'), line('b')]));
  const { practiseFirst, takeWanted } = await import('../src/repertoire');
  assert.equal(takeWanted(), null);
  practiseFirst('b');
  assert.equal(takeWanted()?.id, 'b');
  // React asks twice while the screen opens.
  assert.equal(takeWanted()?.id, 'b');
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(takeWanted(), null);
  practiseFirst('gone');
  assert.equal(takeWanted(), null);
});
