// Clocks for games on this device: charged from timestamps, so a move
// costs exactly the time it took, whatever the timer does.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { afterMove, charge, newClocks, run, timeLeft } from '../src/game/clock';

describe('clock', () => {
  test('new clocks are stopped', () => {
    const c = newClocks(60000, 1000);
    assert.equal(c.running, null);
    assert.equal(timeLeft(c, 'w', 99999), 60000);
  });
  test('only the running side loses time, never below zero', () => {
    const c = run(newClocks(60000, 0), 'w', 1000);
    assert.equal(timeLeft(c, 'w', 1500), 59500);
    assert.equal(timeLeft(c, 'b', 1500), 60000);
    assert.equal(timeLeft(c, 'w', 1000 + 70000), 0);
  });
  test('charging at ticks adds up to the elapsed time', () => {
    let c = run(newClocks(10000, 0), 'b', 0);
    for (let t = 100; t <= 3000; t += 100) c = charge(c, t);
    assert.equal(c.b, 7000);
    assert.equal(c.w, 10000);
  });
  test('a move between ticks charges the mover up to the move', () => {
    // Before: the time from the last tick to the move was never charged.
    let c = run(newClocks(10000, 0), 'w', 0);
    c = charge(c, 900); // last tick
    c = afterMove(c, 'w', 2000, 'b', 950); // move 50 ms later
    assert.equal(c.w, 10000 - 950 + 2000);
    assert.equal(c.running, 'b');
    assert.equal(timeLeft(c, 'b', 1250), 9700);
  });
  test('increment on moves before the clocks start', () => {
    const c = afterMove(newClocks(180000, 0), 'w', 2000, null, 5000);
    assert.equal(c.w, 182000);
    assert.equal(c.running, null);
    assert.equal(timeLeft(c, 'w', 60000), 182000);
  });
  test('stopping (another screen, the app hidden) keeps the time used so far', () => {
    let c = run(newClocks(60000, 0), 'w', 0);
    c = run(c, null, 4000);
    assert.equal(c.w, 56000);
    assert.equal(timeLeft(c, 'w', 100000), 56000);
    c = run(c, 'w', 100000);
    assert.equal(timeLeft(c, 'w', 101000), 55000);
  });
  test('run for the side already running changes nothing', () => {
    const c = run(newClocks(1000, 0), 'w', 0);
    assert.equal(run(c, 'w', 500), c);
  });
  test('a clock moved backwards in time is not credited', () => {
    const c = run(newClocks(1000, 0), 'w', 500);
    assert.equal(timeLeft(c, 'w', 400), 1000);
  });
});
