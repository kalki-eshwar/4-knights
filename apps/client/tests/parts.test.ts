import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { partsOf, pick, shouldAsk, type Have } from '../src/shell/parts';

const mcd = { id: 'mcd', name: 'Masters Chess Database', description: '', kind: 'database' as const, database: 'mcd', version: '1', size: 38_000_000 };
const here = (installed: boolean) => [{ id: 'mcd', name: 'Masters Chess Database', about: '', installed }];
const sets = [
  { id: 'p1', puzzles: 100_000, size: 1 },
  { id: 'p2', puzzles: 300_000, size: 2 },
];
const none: Have = { offers: [mcd], versions: {}, databases: here(false), sets, puzzles: 0 };

describe('the parts to install', () => {
  test('a fresh device is asked, with the usual parts suggested', () => {
    const parts = partsOf(none);
    assert.deepEqual(parts.map((p) => p.id), ['mcd', 'p1', 'p2']);
    assert.deepEqual(parts.filter((p) => p.suggested).map((p) => p.id), ['mcd', 'p1']);
    assert.ok(shouldAsk(false, parts));
    assert.ok(!shouldAsk(true, parts));
    assert.ok(!shouldAsk(false, [])); // offline: ask another time
  });

  test('a device that has the database from an older version keeps it and is not asked', () => {
    const parts = partsOf({ ...none, databases: here(true) });
    const db = parts.find((p) => p.id === 'mcd')!;
    assert.ok(db.installed && !db.update && db.removable);
    assert.ok(!shouldAsk(false, parts));
  });

  test('a newer version is offered, and a removed database is on offer again', () => {
    assert.ok(partsOf({ ...none, databases: here(true), versions: { mcd: '0' } })[0].update);
    assert.ok(!partsOf({ ...none, versions: { mcd: '1' } })[0].installed);
  });

  test('offline, what is here can still be removed', () => {
    const parts = partsOf({ offers: [], versions: {}, databases: here(true), sets: [], puzzles: 5000 });
    assert.deepEqual(parts.map((p) => [p.id, p.installed, p.removable]), [['mcd', true, true], ['puzzles', true, true]]);
  });

  test('3D boards are offered, not suggested, and can be taken away again', () => {
    const fresh = partsOf({ ...none, solid: false });
    const d3 = fresh.find((p) => p.id === '3d')!;
    assert.ok(!d3.installed && !d3.suggested && d3.size === 0);
    assert.ok(shouldAsk(false, fresh));
    const added = partsOf({ ...none, solid: true }).find((p) => p.id === '3d')!;
    assert.ok(added.installed && added.removable);
  });

  test('only one set of puzzles can be picked', () => {
    const parts = partsOf(none);
    const both = pick(parts, pick(parts, new Set(['mcd']), 'p1'), 'p2');
    assert.deepEqual([...both].sort(), ['mcd', 'p2']);
    assert.deepEqual([...pick(parts, both, 'p2')], ['mcd']);
  });
});
