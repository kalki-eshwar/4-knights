// Guards against taps meant for something else. Buttons that end a game,
// or that appear where the player may be about to tap, ignore taps for a
// moment after they appear, so a double tap (or a tap meant for something
// that just moved away) cannot end a game.

import { useRef, useState } from 'react';

export const GUARD_MS = 500;

/** One answer to a question such as "Resign this game?". */
export interface Choice {
  label: string;
  onPick: () => void;
  danger?: boolean;
}

/** Where and when the latest press (pointerdown) began. */
export interface Press {
  key: string;
  at: number;
}

/**
 * Whether a click on the control `key` is meant, for controls that appeared
 * (or changed) at `shownAt`.
 *
 * - Nothing counts before GUARD_MS have passed.
 * - A click from the keyboard (`detail` 0: Enter or Space) counts after that.
 * - A pointer's click counts only if its press began on this same control
 *   and after the pause: a press begun during the pause and released after
 *   it is still the second half of a double tap, and a press begun on
 *   something else (a button that was replaced, the board) is not a press
 *   on this one.
 * - `needPress` false allows a pointer click with no press seen at all
 *   (some touch web views send only a click for a very short tap); the
 *   answers to a question set it, as they must be pressed on purpose.
 */
export function clickCounts(o: {
  key: string;
  shownAt: number;
  now: number;
  detail: number;
  press: Press | null;
  needPress: boolean;
}): boolean {
  const settled = o.shownAt + GUARD_MS;
  if (o.now < settled) return false;
  if (o.detail === 0) return true;
  if (!o.press) return !o.needPress;
  return o.press.key === o.key && o.press.at >= settled;
}

/** For buttons that pop up (a draw offer): `down(key)` goes on each
 *  button's onPointerDown, and `counts(key, event)` says whether its click
 *  is meant (see `clickCounts`). */
export function usePopupGuard(needPress = true) {
  const [shownAt] = useState(() => performance.now());
  const press = useRef<Press | null>(null);
  return {
    down: (key: string) => {
      press.current = { key, at: performance.now() };
    },
    counts: (key: string, e: { detail: number }) => {
      const ok = clickCounts({ key, shownAt, now: performance.now(), detail: e.detail, press: press.current, needPress });
      if (e.detail > 0) press.current = null;
      return ok;
    },
  };
}
