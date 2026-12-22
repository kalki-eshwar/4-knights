// The puzzles kept on this device, so that they need no internet. The
// installed app gets a ready-made set from 4Knights' own releases, or, when
// the user chooses that, as many as they want from the source: the free
// collection of lichess.org. It can also read that collection's file.

import { useSyncExternalStore } from 'react';
import { call, inNativeApp } from '../api';

export const COLLECTION_PAGE = 'https://database.lichess.org/#puzzles';

/** How many to fetch from the source, and about how much that downloads. */
export const SIZES = [
  { puzzles: 100_000, label: '100,000 puzzles', download: 'about 6 MB' },
  { puzzles: 300_000, label: '300,000 puzzles', download: 'about 18 MB' },
  { puzzles: 1_000_000, label: '1 million puzzles', download: 'about 60 MB' },
];

export interface PuzzleStore {
  /** How many there are; null while that is not known, or where none can be kept. */
  puzzles: number | null;
  /** The set being made, if one is. */
  making: { done: number; of: number } | null;
}

let store: PuzzleStore = { puzzles: null, making: null };
let asked: Promise<void> | null = null;
const listeners = new Set<() => void>();
function set(next: Partial<PuzzleStore>) {
  store = { ...store, ...next };
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  void puzzlesHere();
  return () => void listeners.delete(l);
};
export const usePuzzleStore = (): PuzzleStore => useSyncExternalStore(subscribe, () => store);

const read = () => call<{ puzzles: number; making: PuzzleStore['making'] } | null>('puzzle_store');

/** How many puzzles are on this device; asked of the backend once. */
export async function puzzlesHere(): Promise<number> {
  asked ??= read().then(
    (r) => set({ puzzles: r ? r.puzzles : null }),
    () => {
      // The backend was not there yet, say: ask again the next time.
      asked = null;
    },
  );
  await asked;
  return store.puzzles ?? 0;
}

/** Runs `make` (which makes a new set) and follows how far it gets. How many there are now; null when it was stopped. */
async function follow(of: number, make: () => Promise<number | null>): Promise<number | null> {
  if (store.making) return null;
  set({ making: { done: 0, of } });
  const timer = setInterval(() => {
    void read().then(
      (r) => r?.making && store.making && set({ making: r.making }),
      () => undefined,
    );
  }, 500);
  try {
    const n = await make();
    if (n !== null) set({ puzzles: n });
    return n;
  } catch (e) {
    throw e instanceof Error ? e : new Error(String(e));
  } finally {
    clearInterval(timer);
    set({ making: null });
  }
}

/** A ready-made set. `size` is how many bytes it downloads. */
export interface PuzzleSet {
  id: string;
  puzzles: number;
  size: number;
}

const native = async <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
  if (!inNativeApp) throw new Error('Only the installed app can fetch the puzzles.');
  return (await import('@tauri-apps/api/core')).invoke<T>(cmd, args);
};

/** The ready-made sets there are, the smallest first. */
export const puzzleSets = (): Promise<PuzzleSet[]> => native('puzzle_sets');

/** Gets a ready-made set, in the place of the puzzles there are. */
export const installPuzzles = (set: PuzzleSet): Promise<number | null> => follow(set.puzzles, () => native<number | null>('puzzles_install', { id: set.id }));

/** Fetches `most` puzzles from the source, in the place of those there are. */
export const fetchPuzzles = (most: number): Promise<number | null> => follow(most, () => native<number | null>('puzzles_fetch', { most }));

/** The same from the collection's file on this computer. */
export const addPuzzleFile = (path: string, most: number): Promise<number | null> => follow(most, () => call<number | null>('add_puzzles', { path, most }));

export const stopPuzzles = (): Promise<unknown> => call('stop_puzzles');

export async function removePuzzles(): Promise<void> {
  await call('remove_puzzles');
  set({ puzzles: 0 });
}
