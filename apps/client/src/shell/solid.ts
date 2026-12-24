// 3D boards are a part of the app that is chosen, like the databases and the
// puzzles. Until it is added its code is never loaded and it is not offered.
// The choice belongs to this device and does not travel to the others.

import { useSyncExternalStore } from 'react';
import { storageGet, storageSet } from '../chess';

const KEY = 'sq.parts.3d';
const listeners = new Set<() => void>();
let has: boolean | null = null;

/** Whether 3D boards were added. Somebody who had one before this was a choice keeps it. */
export function has3D(): boolean {
  if (has === null) {
    const stored = storageGet<unknown>(KEY, null);
    has = typeof stored === 'boolean' ? stored : storageGet<{ view?: unknown } | null>('sq.board', null)?.view === '3d';
    if (stored !== has) storageSet(KEY, has);
  }
  return has;
}

export function set3D(on: boolean): void {
  has = on;
  storageSet(KEY, on);
  listeners.forEach((l) => l());
}

export const useHas3D = (): boolean =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    has3D,
  );
