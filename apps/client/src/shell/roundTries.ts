// What the user tried and wrote in broadcast games, by game: going from one
// game of a round to the next and back loses none of it.

import type { Notes } from '../annotations';
import { storageGet, storageKeep } from '../chess';
import type { GTree } from './gametree';
import { validTree } from './tabs';

const KEY = 'sq.broadcast.tries';
/** Games kept; the ones left longest ago go first. */
const MAX = 100;

export interface Tries {
  tree: GTree;
  notes: Notes;
}

const all = () => storageGet<Record<string, Tries & { at: number }>>(KEY, {});

export function triesOf(game: string): Tries | null {
  const t = all()[game];
  return t && validTree(t.tree) ? { tree: t.tree, notes: t.notes ?? {} } : null;
}

/** Keeps what was tried in `game`, or forgets it (null). */
export function keepTries(game: string, tries: Tries | null, now = Date.now()): boolean {
  if (!game) return false;
  const { [game]: had, ...rest } = all();
  if (!tries) return !had || storageKeep(KEY, rest);
  const old = Object.entries(rest).sort((a, b) => b[1].at - a[1].at).slice(0, MAX - 1);
  return storageKeep(KEY, { [game]: { tree: tries.tree, notes: tries.notes, at: now }, ...Object.fromEntries(old) });
}
