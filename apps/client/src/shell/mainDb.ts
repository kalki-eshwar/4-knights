// Which database is the main one is kept twice: by the interface, and by the
// core, which searches and imports into the one it has open. The two must never
// disagree, or games would go into a database that is not the one on the screen.

/**
 * Opens databases one at a time, in the order they were asked for, and hands on
 * every one that opened, also when something else was asked for meanwhile:
 * whatever opened last is what the core has open.
 */
export function openInTurn<D>(open: (path: string, create: boolean) => Promise<D>, opened: (d: D) => void) {
  let last: Promise<unknown> = Promise.resolve();
  return (path: string, create = false): Promise<D> => {
    const mine = last.then(async () => {
      const d = await open(path, create);
      opened(d);
      return d;
    });
    last = mine.catch(() => undefined);
    return mine;
  };
}

/** Whether a database could not be opened only because another is still being worked on: worth trying again. */
export const isBusy = (e: unknown): boolean => /\bbusy\b/i.test(e instanceof Error ? e.message : String(e));
