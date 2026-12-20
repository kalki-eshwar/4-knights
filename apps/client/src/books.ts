// Opening books built from a database's opening tree, kept in local storage
// and as .json files. A book lists, for a position, the moves to play and
// how often they were played.

import { useSyncExternalStore } from 'react';
import { storageGet, storageSet } from './chess';

export interface BookMove {
  uci: string;
  san: string;
  games: number;
  /** Share of the position's book games, 0 to 100. */
  weight: number;
}

export interface Book {
  format: '4knights-book';
  version: 1;
  name: string;
  /** Positions by the first four fields of their FEN. */
  positions: Record<string, BookMove[]>;
}

/** The part of a FEN that makes a position (not the move counters). */
export const bookKey = (fen: string): string => fen.split(' ').slice(0, 4).join(' ');

export function isBook(x: unknown): x is Book {
  const b = x as Book | null;
  return !!b && b.format === '4knights-book' && b.version === 1 && typeof b.name === 'string' && !!b.positions && typeof b.positions === 'object';
}

let books: Book[] = storageGet<Book[]>('sq.books', []).filter(isBook);
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
function set(next: Book[]) {
  books = next;
  storageSet('sq.books', books);
  listeners.forEach((l) => l());
}

/** Adds a book (replacing one of the same name) without needing a component. */
export const addBook = (b: Book) => set([...books.filter((x) => x.name !== b.name), b]);

export function useBooks() {
  const all = useSyncExternalStore(subscribe, () => books);
  return {
    books: all,
    add: (b: Book) => set([...books.filter((x) => x.name !== b.name), b]),
    remove: (name: string) => set(books.filter((x) => x.name !== name)),
  };
}
