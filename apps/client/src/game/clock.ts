// Chess clocks for games on this device (Play). Time is charged from
// timestamps (performance.now()), never by counting ticks, so a slow or
// throttled timer only delays the display, and a move charges the mover up
// to the moment it was made, not to the last tick.

import type { Color } from '../types';

export interface Clocks {
  /** Milliseconds left. */
  w: number;
  b: number;
  /** Whose clock is running, or null when both are stopped. */
  running: Color | null;
  /** When the running clock was last charged. */
  since: number;
}

export function newClocks(ms: number, now: number): Clocks {
  return { w: ms, b: ms, running: null, since: now };
}

/** Time left for `side` at `now`. Never negative. */
export function timeLeft(c: Clocks, side: Color, now: number): number {
  const left = c.running === side ? c[side] - Math.max(0, now - c.since) : c[side];
  return Math.max(0, left);
}

/** The clocks with the running one charged up to `now`. */
export function charge(c: Clocks, now: number): Clocks {
  if (!c.running) return { ...c, since: now };
  return { ...c, [c.running]: timeLeft(c, c.running, now), since: now };
}

/** Starts `side`'s clock (or stops both, for null) at `now`, charging the
 *  one that was running until then. */
export function run(c: Clocks, side: Color | null, now: number): Clocks {
  if (c.running === side) return c;
  return { ...charge(c, now), running: side };
}

/** After `mover` moved at `now`: their clock is charged to that moment and
 *  earns the increment; then `next` runs (null: none, e.g. the game is
 *  over or the clocks have not started yet). */
export function afterMove(c: Clocks, mover: Color, incrementMs: number, next: Color | null, now: number): Clocks {
  const charged = charge(c, now);
  return { ...charged, [mover]: charged[mover] + incrementMs, running: next };
}
