// Comments and evaluation symbols for the moves of a game, kept per game in
// local storage and written into PGN on export.

import { useSyncExternalStore } from 'react';
import { storageGet, storageSet } from './chess';

export interface Note {
  /** Key into SYMBOLS, or ''. */
  symbol: string;
  comment: string;
}

/** Symbols and their PGN numeric annotation glyphs. */
export const SYMBOLS: { id: string; text: string; nag: number; label: string }[] = [
  { id: '!', text: '!', nag: 1, label: 'Good move' },
  { id: '?', text: '?', nag: 2, label: 'Mistake' },
  { id: '!!', text: '!!', nag: 3, label: 'Brilliant move' },
  { id: '??', text: '??', nag: 4, label: 'Blunder' },
  { id: '!?', text: '!?', nag: 5, label: 'Interesting move' },
  { id: '?!', text: '?!', nag: 6, label: 'Dubious move' },
  { id: '=', text: '=', nag: 10, label: 'Equal' },
  { id: '+=', text: '\u2a72', nag: 14, label: 'White is slightly better' },
  { id: '=+', text: '\u2a71', nag: 15, label: 'Black is slightly better' },
  { id: '+/-', text: '\u00b1', nag: 16, label: 'White is better' },
  { id: '-/+', text: '\u2213', nag: 17, label: 'Black is better' },
  { id: '+-', text: '+\u2212', nag: 18, label: 'White is winning' },
  { id: '-+', text: '\u2212+', nag: 19, label: 'Black is winning' },
];

type Store = Record<string, Record<number, Note>>;
let store: Store = storageGet<Store>('sq.annotations', {});
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** A key for a game: where it starts and the moves made. */
export function gameKey(startFen: string, ucis: string[]): string {
  return `${startFen}|${ucis.join(' ')}`;
}

export function useAnnotations(key: string) {
  const all = useSyncExternalStore(subscribe, () => store);
  const notes = all[key] ?? {};
  return {
    notes,
    set(index: number, note: Note) {
      const mine = { ...(store[key] ?? {}) };
      if (!note.symbol && !note.comment.trim()) delete mine[index];
      else mine[index] = note;
      store = { ...store, [key]: mine };
      if (Object.keys(mine).length === 0) {
        const { [key]: _gone, ...rest } = store;
        store = rest;
      }
      storageSet('sq.annotations', store);
      listeners.forEach((l) => l());
    },
  };
}

export function readNotes(startFen: string, ucis: string[]): Record<number, Note> {
  return store[gameKey(startFen, ucis)] ?? {};
}
