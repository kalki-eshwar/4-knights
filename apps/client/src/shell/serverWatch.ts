// What somebody with an account hears from the server while they do something
// else: that people ask to be friends, and that it will restart.

import { useEffect, useSyncExternalStore } from 'react';
import { myServer, useAccount } from './cloud/account';
import { every } from './every';
import { People } from './people';
import { restartHeard } from './restart';

const EVERY = 4 * 60_000;

let asks = 0;
const listeners = new Set<() => void>();
export function setAsks(n: number) {
  if (n === asks) return;
  asks = n;
  for (const l of listeners) l();
}
export const useAsks = (): number =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    () => asks,
  );

export function useServerWatch(tell: (text: string) => void) {
  const { session, ended } = useAccount();
  const who = session && !ended ? `${session.server}|${session.name}` : null;
  useEffect(() => {
    if (!who) return;
    const stop = every(
      EVERY,
      async () => {
        const server = myServer();
        if (!server) return;
        // Older servers know neither.
        const about = (await server.about().catch(() => null)) as { restart_in?: number | null } | null;
        if (about && 'restart_in' in about) restartHeard(about.restart_in);
        const n = await new People(server).asks().catch(() => asks);
        if (n > asks) tell(n === 1 ? 'Somebody asks to be your friend.' : `${n} people ask to be your friends.`);
        setAsks(n);
      },
      0,
    );
    return () => {
      stop();
      setAsks(0);
    };
  }, [who, tell]);
}
