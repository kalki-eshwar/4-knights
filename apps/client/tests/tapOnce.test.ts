import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tapOnce } from '../src/shell/tapOnce';

test('a double tap is one message, a later or another one is its own', () => {
  const again = tapOnce();
  const take = { t: 'accept_seek', id: 4 };
  assert.deepEqual([again(take, 0), again(take, 90), again(take, 200), again(take, 1500)], [false, true, true, false]);
  assert.equal(again({ t: 'accept_seek', id: 5 }, 1501), false);
});

test('chat and moves always go out', () => {
  const again = tapOnce();
  const line = { t: 'chat', game: 'g', text: 'hi' };
  assert.deepEqual([again(line, 0), again(line, 10)], [false, false]);
});
