// Notices when it is the person's move in a correspondence game, while they
// do something else in the app.

import { useEffect, useSyncExternalStore } from 'react';
import { myServer, useAccount } from './cloud/account';
import { every } from './every';
import { Mail, news, type MailWaiting } from './mail';

const EVERY = 5 * 60_000;

let waiting: MailWaiting | null = null;
const listeners = new Set<() => void>();
export function setMailWaiting(now: MailWaiting | null) {
  if (now?.games === waiting?.games && now?.offers === waiting?.offers) return;
  waiting = now;
  for (const l of listeners) l();
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
export const useMailWaiting = (): MailWaiting | null => useSyncExternalStore(subscribe, () => waiting);

/** Asks the server now and then; `tell` gets what is new. */
export function useMailWatch(tell: (text: string) => void) {
  const { session, ended } = useAccount();
  const who = session && !ended ? `${session.server}|${session.name}` : null;
  useEffect(() => {
    if (!who) return;
    const stop = every(
      EVERY,
      async () => {
        const server = myServer();
        if (!server) return;
        const now = await new Mail(server).waiting();
        const text = news(waiting, now);
        setMailWaiting(now);
        if (text) tell(text);
      },
      0,
    );
    return () => {
      stop();
      setMailWaiting(null);
    };
  }, [who, tell]);
}
