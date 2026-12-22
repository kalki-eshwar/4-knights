// Which board is shown in 3D. There is one 3D view for the whole app (each
// takes a good part of the graphics chip), and the board that came into sight
// last has it; the others are flat until it goes. Nothing heavy is imported
// here: the view itself is loaded the first time a board wants it.

import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import type Board3D from './Board3D';

let waiting: symbol[] = [];
let failed: string | null = null;
let noRays = false;
/** The part that draws, once it has been read. */
let drawer: typeof Board3D | null = null;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** Why there is no 3D on this device, if there is none. */
export const useStageProblem = () => useSyncExternalStore(subscribe, () => failed);
export const useNoRays = () => useSyncExternalStore(subscribe, () => noRays);

export function stageFailed(why: string) {
  failed = why;
  tell();
}

/** Another try, when the user asks for 3D again. */
export function stageRetry() {
  if (failed === null) return;
  failed = null;
  tell();
}

export function raysFailed() {
  noRays = true;
  tell();
}

/** What draws this board in 3D, if it is the one: it wants to be, and is in sight. Null while it is flat, also until all is loaded. */
export function useStage(host: RefObject<HTMLElement>, want: boolean): typeof Board3D | null {
  const me = useRef(Symbol('board')).current;
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (!want || !host.current) return setSeen(false);
    const o = new IntersectionObserver((e) => setSeen(e[e.length - 1].isIntersecting));
    o.observe(host.current);
    return () => o.disconnect();
  }, [want, host]);
  useEffect(() => {
    if (!want || !seen) return;
    waiting.push(me);
    tell();
    return () => {
      waiting = waiting.filter((x) => x !== me);
      tell();
    };
  }, [want, seen, me]);
  const first = useSyncExternalStore(subscribe, () => waiting[waiting.length - 1]);
  const problem = useStageProblem();
  const draw = useSyncExternalStore(subscribe, () => drawer);
  const mine = want && seen && first === me && problem === null;
  useEffect(() => {
    if (!mine || drawer) return;
    import('./Board3D').then(
      (m) => {
        drawer = m.default;
        tell();
      },
      () => stageFailed('The 3D board could not be loaded.'),
    );
  }, [mine]);
  return mine ? draw : null;
}
