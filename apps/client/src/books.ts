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
  /** White's share of the points after it, 0 to 100, and the engine's score in centipawns, from White's side. */
  score?: number | null;
  eval?: number;
}

/** A game that shows how a chapter is played. */
export interface ModelGame {
  white: string;
  black: string;
  whiteElo?: number | null;
  blackElo?: number | null;
  event: string;
  date: string;
  result: string;
  /** The moves in SAN. */
  moves: string;
}

export interface Chapter {
  name: string;
  note: string;
  /** From the position after the guide's `root`. */
  moves: { uci: string; san: string }[];
  games: number;
  eval: number | null;
  models: ModelGame[];
}

/** What the books about one opening have besides their moves. */
export interface Guide {
  id: string;
  side: 'w' | 'b';
  about: string;
  root: { uci: string; san: string }[];
  white: string[];
  black: string[];
  chapters: Chapter[];
}

export interface Book {
  format: '4knights-book';
  version: 1;
  name: string;
  /** Positions by the first four fields of their FEN. */
  positions: Record<string, BookMove[]>;
  guide?: Guide;
}

/** The part of a FEN that makes a position (not the move counters). */
export const bookKey = (fen: string): string => fen.split(' ').slice(0, 4).join(' ');

function isBookMove(x: unknown): x is BookMove {
  const m = x as BookMove | null;
  return (
    !!m &&
    typeof m === 'object' &&
    typeof m.uci === 'string' &&
    typeof m.san === 'string' &&
    Number.isFinite(m.games) &&
    Number.isFinite(m.weight)
  );
}

/** Whether `x` is a book, down to every move: a file or stored entry with
 *  a position that is not a list of moves would break the screens that
 *  show the book's moves (Analysis, Books). */
export function isBook(x: unknown): x is Book {
  const b = x as Book | null;
  return (
    !!b &&
    typeof b === 'object' &&
    b.format === '4knights-book' &&
    b.version === 1 &&
    typeof b.name === 'string' &&
    !!b.positions &&
    typeof b.positions === 'object' &&
    !Array.isArray(b.positions) &&
    Object.values(b.positions).every((moves) => Array.isArray(moves) && moves.every(isBookMove))
  );
}

let books: Book[] = storageGet<Book[]>('sq.books', []).filter(isBook);
/** Books that ship with the app: read-only, loaded when first needed. */
let builtin: Book[] = [];
let combined: Book[] = [...builtin, ...books];
const loaders: { name: string; load: () => Promise<unknown>; optional: boolean }[] = [];
const SHOWN = 'sq.books.shown';
/** The optional books the user wants beside the board. */
let shown: string[] = storageGet<string[]>(SHOWN, []);
let loadStarted = false;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
function publish() {
  combined = [...builtin, ...books];
  listeners.forEach((l) => l());
}
function set(next: Book[]) {
  books = next;
  storageSet('sq.books', books);
  publish();
}

/** Registers a book that ships with the app (its data is read the first
 *  time a screen asks for books, not when the app starts). An optional one
 *  is only listed once the user asked for it (`showBook`). */
export function registerBuiltinBook(name: string, load: () => Promise<unknown>, optional = false) {
  loaders.push({ name, load, optional });
}

/** Whether `name` is a book that came with the app, which cannot be removed. */
export const isBuiltinBook = (name: string): boolean => loaders.some((l) => l.name === name);

function loadBuiltin() {
  if (loadStarted) return;
  loadStarted = true;
  for (const l of loaders) if (!l.optional || shown.includes(l.name)) void loadOne(l);
}

const loadOne = (l: (typeof loaders)[number]) =>
  l
    .load()
    .then((b) => {
      if (!isBook(b) || (l.optional && !shown.includes(l.name))) return;
      builtin = [...builtin.filter((x) => x.name !== b.name), b];
      publish();
    })
    .catch(() => undefined);

/** Whether an optional book is listed with the others. */
export const isShown = (name: string): boolean => shown.includes(name);

/** Lists an optional book with the others, or takes it out again. */
export function showBook(name: string, on: boolean) {
  shown = [...shown.filter((n) => n !== name), ...(on ? [name] : [])];
  storageSet(SHOWN, shown);
  const l = loaders.find((x) => x.name === name);
  if (on && l) void loadOne(l);
  else builtin = builtin.filter((b) => b.name !== name || !l?.optional);
  publish();
}

/** Adds a book (replacing one of the same name) without needing a component. */
export const addBook = (b: Book) => set([...books.filter((x) => x.name !== b.name), b]);

export function useBooks() {
  loadBuiltin();
  const all = useSyncExternalStore(subscribe, () => combined);
  return {
    books: all,
    add: (b: Book) => set([...books.filter((x) => x.name !== b.name), b]),
    remove: (name: string) => set(books.filter((x) => x.name !== name)),
  };
}

/** The book's moves for the position, most played first. */
export function bookMoves(book: Book | null | undefined, fen: string): BookMove[] {
  return book?.positions[bookKey(fen)] ?? [];
}

/** One of `moves`, chosen at random with the chance of each in proportion to
 *  how often it was played; null when the book has no move here. `roll` is a
 *  number from 0 up to (not including) 1. */
export function pickBookMove(moves: BookMove[], roll = Math.random()): BookMove | null {
  const total = moves.reduce((s, m) => s + Math.max(0, m.games), 0);
  if (moves.length === 0) return null;
  if (total <= 0) return moves[Math.min(moves.length - 1, Math.floor(roll * moves.length))];
  let left = Math.min(Math.max(roll, 0), 0.999999) * total;
  for (const m of moves) {
    left -= Math.max(0, m.games);
    if (left < 0) return m;
  }
  return moves[moves.length - 1];
}
