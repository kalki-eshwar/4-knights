// When the 4Knights server restarts for an update, as it announces it: over
// the connection for online play, or to an app that asks now and then.

export interface Restart {
  /** By this device's clock, in ms. */
  at: number;
}

let known: Restart | null = null;
const listeners = new Set<() => void>();
function set(next: Restart | null) {
  // The same moment, heard again a little off.
  if (known && next && Math.abs(known.at - next.at) < 3000) return;
  if (known === next) return;
  known = next;
  for (const l of listeners) l();
}
export const restart = (): Restart | null => known;
export function subscribeRestart(l: () => void): () => void {
  listeners.add(l);
  return () => void listeners.delete(l);
}

let fresh: ReturnType<typeof setTimeout> | undefined;
/** What the server said: seconds, or null for not after all. */
export function restartHeard(seconds: number | null | undefined, now = Date.now()) {
  clearTimeout(fresh);
  set(typeof seconds === 'number' ? { at: now + seconds * 1000 } : null);
}
/** Connected anew: a server that will restart says so at once, one that has done it says nothing. */
export function welcomed(wait = 1500) {
  clearTimeout(fresh);
  if (known) fresh = setTimeout(() => set(null), wait);
}
/** Whether it is the restart that ends a game now. */
export const restartNow = (now = Date.now()): boolean => !!known && known.at - now < 15_000;

/** How urgent it is: a notice that was put away comes back with the next step. */
export function stage(left: number): number {
  return left > 10 * 60_000 ? 1 : left > 2 * 60_000 ? 2 : left > 0 ? 3 : 4;
}

export function restartText(left: number): string {
  const min = Math.ceil(left / 60_000);
  if (left <= 0) return 'The 4Knights server is restarting to install an update. It is back in a moment.';
  const when = left <= 60_000 ? `${Math.max(1, Math.ceil(left / 1000))} seconds` : `${min} minutes`;
  return `The 4Knights server will restart in ${when} to install an update.`;
}
