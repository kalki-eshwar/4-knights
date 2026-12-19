import assert from 'node:assert/strict';
import { test } from 'node:test';
import { importLimitBytes, importRefusal } from '../src/importLimit';

const MB = 1024 * 1024;

test('the limit grows with the memory a device reports, within bounds', () => {
  assert.equal(importLimitBytes(0.25), 32 * MB);
  assert.equal(importLimitBytes(2), 64 * MB);
  assert.equal(importLimitBytes(4), 128 * MB);
  assert.equal(importLimitBytes(8), 256 * MB);
  assert.equal(importLimitBytes(64), 256 * MB);
});

test('a device that does not say how much memory it has gets a cautious limit', () => {
  for (const unknown of [undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(importLimitBytes(unknown), 64 * MB);
  }
});

test('files over the limit are refused, with the sizes and what to do', () => {
  const big = importRefusal({ name: 'big.pgn', size: 900 * MB }, 64 * MB);
  assert.ok(big?.includes('900 MB') && big.includes('64 MB') && big.includes('computer'), String(big));
  assert.equal(importRefusal({ name: 'ok.pgn', size: 64 * MB }, 64 * MB), null);
  assert.ok(importRefusal({ name: 'huge.pgn', size: 3 * 1024 * MB }, 64 * MB)?.includes('3.0 GB'));
});

test('compressed files are refused on a device that reads the file as text', () => {
  assert.ok(importRefusal({ name: 'games.PGN.ZST', size: 1 }, 64 * MB)?.includes('compressed'));
  assert.ok(importRefusal({ name: 'games.pgn.gz', size: 1 }, 64 * MB)?.includes('compressed'));
});
