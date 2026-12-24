// Doing something again and again while a screen is in front: reading a live
// round, say. One run ends before the next begins, so that slow answers still
// arrive, and a window that comes back into view is brought up to date at once.

export interface Clock {
  now: () => number;
  set: (run: () => void, ms: number) => unknown;
  clear: (timer: unknown) => void;
  /** Calls `run` when the window comes back into view; returns how to stop that. */
  onShown: (run: () => void) => () => void;
}

const browser: Clock = {
  now: () => Date.now(),
  set: (run, ms) => window.setTimeout(run, ms),
  clear: (timer) => window.clearTimeout(timer as number),
  onShown: (run) => {
    const shown = () => {
      if (!document.hidden) run();
    };
    document.addEventListener('visibilitychange', shown);
    window.addEventListener('focus', shown);
    return () => {
      document.removeEventListener('visibilitychange', shown);
      window.removeEventListener('focus', shown);
    };
  },
};

/** Runs `run` every `ms` (or as long as it says each time; `soon` when that got shorter), counted from `last` (when it was last done; 0 for at once). Returns how to stop. */
export function every(ms: number | (() => number), run: () => Promise<unknown>, last = Date.now(), clock: Clock = browser): (() => void) & { soon: () => void } {
  const pause = typeof ms === 'number' ? () => ms : ms;
  let on = true;
  let busy = false;
  let begun = last;
  let timer: unknown;
  const next = () => {
    clock.clear(timer);
    if (on) timer = clock.set(go, Math.max(0, begun + pause() - clock.now()));
  };
  const go = () => {
    if (!on || busy) return;
    if (clock.now() - begun < pause()) {
      next();
      return;
    }
    busy = true;
    begun = clock.now();
    void run()
      .catch(() => undefined)
      .then(() => {
        busy = false;
        next();
      });
  };
  const forget = clock.onShown(go);
  next();
  const stop = () => {
    on = false;
    clock.clear(timer);
    forget();
  };
  return Object.assign(stop, { soon: () => void (busy || next()) });
}
