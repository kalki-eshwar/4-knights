import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeProgress } from '../src/importProgress';
import type { ImportProgress } from '../src/types';

const MB = 1024 * 1024;
const base: ImportProgress = {
  active: true,
  unpacking: false,
  file: 'chessdb.pgn.zst',
  games: 0,
  duplicates: 0,
  bytes_done: 0,
  bytes_total: 0,
  seconds: 0,
};

test('nothing is shown when no import is running', () => {
  assert.equal(describeProgress(null), null);
  assert.equal(describeProgress({ ...base, active: false }), null);
});

test('unpacking shows how much is unpacked, with no percentage', () => {
  const v = describeProgress({ ...base, unpacking: true, bytes_done: 3 * 1024 * MB });
  assert.ok(v?.text.includes('Unpacking chessdb.pgn.zst') && v.text.includes('3.0 GB'), String(v?.text));
  assert.equal(v?.fraction, null);
});

test('importing shows games, percentage, speed and time left', () => {
  const v = describeProgress({
    ...base,
    games: 1_000_000,
    bytes_done: 2_000 * MB,
    bytes_total: 8_000 * MB,
    seconds: 60,
  });
  assert.equal(v?.fraction, 0.25);
  assert.ok(v?.text.includes('1,000,000 games'), String(v?.text));
  assert.ok(v?.text.includes('25%'));
  assert.ok(v?.text.includes('about 3 min left'), String(v?.text));
});

test('an import that has just begun says so instead of guessing', () => {
  assert.ok(describeProgress(base)?.text.startsWith('Starting'));
  const early = describeProgress({ ...base, games: 10, bytes_done: 10, bytes_total: 1000, seconds: 1 });
  assert.ok(!early?.text.includes('left'), String(early?.text));
});

test('a finished read does not claim time left', () => {
  const v = describeProgress({ ...base, games: 5, bytes_done: 100, bytes_total: 100, seconds: 30 });
  assert.equal(v?.fraction, 1);
  assert.ok(!v?.text.includes('left'));
});
