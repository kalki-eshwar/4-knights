import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as engines from '../src/engines';

const { thinkSteps } = engines;


test('an analysis is a run of searches, each twice as long, ending at the think time', () => {
  assert.deepEqual(thinkSteps(2500), [200, 400, 800, 1600, 2500]);
  assert.deepEqual(thinkSteps(1000), [200, 400, 800, 1000]);
  assert.deepEqual(thinkSteps(200), [200]);
  assert.deepEqual(thinkSteps(100), [100]);
  const long = thinkSteps(30000);
  assert.equal(long[long.length - 1], 30000);
  assert.ok(long.length >= 8, 'a long think shows many updates');
  assert.ok(long.every((ms, i) => i === 0 || ms > long[i - 1]));
});

test('the built-in engine, with no limit, doubles up to the longest search and repeats it', () => {
  const { stepMs } = engines;
  assert.equal(stepMs(0, 0, false), 200);
  assert.equal(stepMs(1, 0, false), 400);
  assert.equal(stepMs(7, 0, false), 25600);
  assert.equal(stepMs(8, 0, false), 30000);
  assert.equal(stepMs(500, 0, false), 30000, 'it never ends by itself');
});

test('the built-in engine, with a think time, ends after the last of its doubling searches', () => {
  const { stepMs } = engines;
  assert.equal(stepMs(4, 2.5, false), 2500);
  assert.equal(stepMs(5, 2.5, false), null);
});

test('an engine that reports as it goes gets one long search, or searches of the longest length', () => {
  const { stepMs } = engines;
  assert.equal(stepMs(0, 2.5, true), 2500);
  assert.equal(stepMs(1, 2.5, true), null);
  assert.equal(stepMs(0, 300, true), 60000, 'one search is at most a minute');
  assert.equal(stepMs(0, 0, true), 30000);
  assert.equal(stepMs(40, 0, true), 30000, 'it never ends by itself');
});
