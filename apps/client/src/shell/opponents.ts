// The players the user has prepared for: who they are, in which database
// their games are, and the user's notes about them. Kept on this device.

import { useSyncExternalStore } from 'react';
import { storageGet, storageSet } from '../chess';
import type { Color, NameUse } from '../types';

export interface Opponent {
  id: string;
  /** The spelling with the most games. */
  name: string;
  /** Every spelling, as stored in the database. */
  names: string[];
  /** The folder of the database with their games. */
  dbPath: string;
  games: number;
  /** The side the user will have against them. */
  me: Color;
  notes: string;
  /** When they were last looked at (ms since 1970). */
  seen: number;
}

const KEY = 'sq.opponents';
const MAX = 50;

export function cleanOpponents(raw: unknown): Opponent[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (o): o is Opponent =>
        !!o && typeof o === 'object' && typeof o.id === 'string' && typeof o.name === 'string' && typeof o.dbPath === 'string' &&
        Array.isArray(o.names) && o.names.length > 0 && o.names.every((n: unknown) => typeof n === 'string'),
    )
    .map((o) => ({
      ...o,
      games: typeof o.games === 'number' ? o.games : 0,
      me: o.me === 'b' ? 'b' : 'w',
      notes: typeof o.notes === 'string' ? o.notes : '',
      seen: typeof o.seen === 'number' ? o.seen : 0,
    }));
}

interface State {
  all: Opponent[];
  /** The one shown on the screen. */
  current: string | null;
  /** A name typed on another screen, to search for. */
  asked: { text: string; n: number };
}

let state: State | null = null;
const listeners = new Set<() => void>();
const get = (): State => (state ??= { all: cleanOpponents(storageGet<unknown>(KEY, [])), current: null, asked: { text: '', n: 0 } });
function set(change: Partial<State>) {
  state = { ...get(), ...change };
  if (change.all) storageSet(KEY, change.all);
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export const useOpponents = (): State => useSyncExternalStore(subscribe, get);

/** Shows a player found in a database, keeping the notes and side of an earlier time. */
export function prepareFor(found: NameUse[], dbPath: string, now = Date.now()) {
  const names = found.map((n) => n.name);
  const games = found.reduce((n, f) => n + f.games, 0);
  const all = get().all;
  const had = all.find((o) => o.dbPath === dbPath && o.names.some((n) => names.includes(n)));
  const next: Opponent = { id: had?.id ?? `${now}-${Math.random().toString(36).slice(2, 7)}`, name: names[0], names, dbPath, games, me: had?.me ?? 'w', notes: had?.notes ?? '', seen: now };
  set({ all: [next, ...all.filter((o) => o !== had)].slice(0, MAX), current: next.id });
}

export function showOpponent(id: string | null) {
  set({ current: id, all: get().all.map((o) => (o.id === id ? { ...o, seen: Date.now() } : o)) });
}

export function editOpponent(id: string, change: Partial<Pick<Opponent, 'me' | 'notes'>>) {
  set({ all: get().all.map((o) => (o.id === id ? { ...o, ...change } : o)) });
}

/** Takes a player off the list; the answer puts them back. */
export function forgetOpponent(id: string): () => void {
  const before = get().all;
  const gone = before.find((o) => o.id === id);
  set({ all: before.filter((o) => o.id !== id), current: get().current === id ? null : get().current });
  return () => {
    if (gone && !get().all.some((o) => o.id === id)) set({ all: [gone, ...get().all] });
  };
}

/** Asks the screen to search for a name. */
export function askFor(text: string) {
  set({ current: null, asked: { text, n: get().asked.n + 1 } });
}
