// What one screen asks of another that may not be open yet: to watch a game,
// to challenge somebody, to show a profile. It is kept until that screen is
// there and takes it.

import { useSyncExternalStore } from 'react';

export interface Asked<T> {
  ask: (what: T) => void;
  now: () => T | null;
  /** It is being done. */
  take: () => void;
  subscribe: (l: () => void) => () => void;
}

export function asked<T>(): Asked<T> {
  let wanted: T | null = null;
  const listeners = new Set<() => void>();
  const set = (next: T | null) => {
    wanted = next;
    for (const l of listeners) l();
  };
  return {
    ask: set,
    now: () => wanted,
    take: () => set(null),
    subscribe: (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
  };
}
export const useAsked = <T,>(a: Asked<T>): T | null => useSyncExternalStore(a.subscribe, a.now);

/** For the online play screen: a game to watch by its id, or somebody to challenge. */
export const onlineAsk = asked<{ watch: string } | { challenge: string }>();
/** Whom to ask for a correspondence game. */
export const mailAsk = asked<string>();
/** Whose profile to show. */
export const profileAsk = asked<string>();
