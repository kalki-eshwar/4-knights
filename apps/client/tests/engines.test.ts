import assert from 'node:assert/strict';
import { test } from 'node:test';
import { STOCKFISH, cleanLimit, engineChoices, limitArgs, strongestFirst, withoutTwin } from '../src/engines';
import type { ExternalEngine, Info } from '../src/types';

const info = { engine: 'Built-in engine', stockfish: 'Stockfish 19', external_engines: true } as Info;
const mine = { name: 'Stockfish 19', path: '/engines/stockfish/sf' };
const other = { name: 'Lc0 0.33', path: '/engines/lc0/lc0' };
const names = (added: ExternalEngine[]) => engineChoices(info, added).map((e) => e.name);

test('no limit is the default, and the others give a time or a depth', () => {
  assert.deepEqual(limitArgs(''), { infinite: true });
  assert.deepEqual(limitArgs('t30'), { ms: 30000 });
  assert.deepEqual(limitArgs('t300'), { ms: 300000 });
  assert.deepEqual(limitArgs('d35'), { depth: 35 });
  assert.equal(cleanLimit('d35'), 'd35');
  assert.equal(cleanLimit('t7'), '');
  assert.equal(cleanLimit(1), '');
});

test('Stockfish is listed once when the user has added the same one', () => {
  assert.deepEqual(names([]), ['Stockfish 19', 'Built-in engine']);
  assert.deepEqual(names([mine, other]), ['Stockfish 19', 'Lc0 0.33', 'Built-in engine']);
  assert.equal(engineChoices(info, [mine])[0].path, mine.path, 'theirs is the one used');
  // Another version is another engine.
  assert.deepEqual(names([{ name: 'Stockfish 18', path: '/a/sf18' }]), ['Stockfish 19', 'Stockfish 18', 'Built-in engine']);
  // Where added engines cannot run, the one inside is there.
  assert.equal(engineChoices({ ...info, external_engines: false }, [mine])[0].path, STOCKFISH);
});

test('two added engines of one name are told apart by their folders', () => {
  assert.deepEqual(names([{ name: 'Lc0', path: '/a/new/lc0' }, { name: 'Lc0', path: '/a/old/lc0' }]), ['Stockfish 19', 'Lc0 (new)', 'Lc0 (old)', 'Built-in engine']);
});

test('the engine that was on stays on when their own copy takes its place', () => {
  assert.deepEqual(withoutTwin([STOCKFISH, ''], [mine], 'Stockfish 19'), [mine.path, '']);
  assert.deepEqual(withoutTwin([mine.path, STOCKFISH], [mine], 'Stockfish 19'), [mine.path], 'once, not twice');
  assert.deepEqual(withoutTwin([STOCKFISH], [other], 'Stockfish 19'), [STOCKFISH]);
});

test('the small engine never leads', () => {
  assert.deepEqual(strongestFirst(['', '/sf']), ['/sf', '']);
  assert.deepEqual(strongestFirst(['']), ['']);
});
