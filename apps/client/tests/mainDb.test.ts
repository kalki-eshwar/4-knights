import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isBusy, openInTurn } from '../src/shell/mainDb';

test('databases open one after the other, and what the interface shows is what is open', async () => {
  // A core that takes a while: the first one asked for is the slowest.
  let core = '';
  const shown: string[] = [];
  const wait: Record<string, number> = { b: 30, c: 10, a: 1 };
  const openMain = openInTurn(async (path: string) => {
    await new Promise((r) => setTimeout(r, wait[path]));
    core = path;
    return path;
  }, (d) => shown.push(d));
  await Promise.all([openMain('b'), openMain('c'), openMain('a')]);
  assert.deepEqual(shown, ['b', 'c', 'a']);
  assert.equal(shown[shown.length - 1], core);
});

test('one that cannot be opened does not hold up the next', async () => {
  const shown: string[] = [];
  const openMain = openInTurn(async (path: string) => {
    if (path === 'gone') throw new Error('no database there');
    return path;
  }, (d) => shown.push(d));
  const gone = openMain('gone');
  const next = openMain('next');
  await assert.rejects(gone, /no database/);
  assert.equal(await next, 'next');
  assert.deepEqual(shown, ['next']);
});

test('a busy database is told apart from one that is missing', () => {
  assert.ok(isBusy(new Error('The database is busy importing games. Try again when that has finished.')));
  assert.ok(!isBusy(new Error('/x is not a 4Knights database folder.')));
});
