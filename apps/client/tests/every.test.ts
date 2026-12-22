import assert from 'node:assert/strict';
import { test } from 'node:test';
import { every, type Clock } from '../src/shell/every';

/** A clock the test moves by hand. */
function handClock() {
  let now = 1000;
  let due: { at: number; run: () => void } | null = null;
  let shown = () => {};
  const clock: Clock = {
    now: () => now,
    set: (run, ms) => (due = { at: now + ms, run }),
    clear: () => (due = null),
    onShown: (run) => {
      shown = run;
      return () => (shown = () => {});
    },
  };
  const settle = () => new Promise<void>((r) => setTimeout(r, 0));
  return {
    clock,
    show: async () => (shown(), await settle()),
    /** Time passes without the timer firing, as in a window out of sight. */
    sleep: (ms: number) => (now += ms),
    pass: async (ms: number) => {
      const end = now + ms;
      await settle();
      while (due && due.at <= end) {
        const d = due;
        due = null;
        now = Math.max(now, d.at);
        d.run();
        await settle();
      }
      now = end;
    },
  };
}

test('runs at every interval until stopped', async () => {
  const c = handClock();
  let n = 0;
  const stop = every(15, async () => void n++, 1000, c.clock);
  await c.pass(14);
  assert.equal(n, 0);
  await c.pass(31);
  assert.equal(n, 3);
  stop();
  await c.pass(100);
  await c.show();
  assert.equal(n, 3);
});

test('a slow run is waited for, not started again', async () => {
  const c = handClock();
  let n = 0;
  let finish = () => {};
  every(15, () => (n++, new Promise<void>((r) => (finish = r))), 1000, c.clock);
  await c.pass(100);
  await c.show();
  assert.equal(n, 1);
  finish();
  await c.pass(0);
  await c.pass(1);
  assert.equal(n, 2);
});

test('a failed run does not end it, and coming back into view catches up at once', async () => {
  const c = handClock();
  let n = 0;
  every(15, () => (n++, Promise.reject(new Error('offline'))), 1000, c.clock);
  await c.pass(15);
  await c.pass(15);
  assert.equal(n, 2);
  c.sleep(500);
  await c.show();
  assert.equal(n, 3);
  await c.show();
  assert.equal(n, 3);
});
