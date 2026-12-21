// Small choices the user makes in Settings (or the ribbon), kept on this
// device and shared by every screen: whose turn it is on the board, how the
// notation is laid out, and whether annotation mode is on.

import { useSyncExternalStore } from 'react';
import { storageGet, storageSet } from '../chess';

export interface Prefs {
  /** A white or black circle above the board says whose turn it is. */
  turnDot: boolean;
  /** The moves as running text, or as a scoresheet. */
  notationView: 'moves' | 'sheet';
  /** Annotation mode: the symbols, drawing and comments are shown. */
  annotate: boolean;
  /** What the opening trainer drills: the repertoire's lines, or an opening book. */
  trainerMode: 'lines' | 'book';
  /** Games played on Lichess are kept in a database of their own. */
  lichessSync: boolean;
}

export const PREF_KEYS: Record<keyof Prefs, string> = {
  turnDot: 'sq.turndot',
  notationView: 'sq.notation.view',
  annotate: 'sq.annotate',
  trainerMode: 'sq.trainer.mode',
  lichessSync: 'sq.lichess.sync',
};

export const DEFAULT_PREFS: Prefs = { turnDot: false, notationView: 'moves', annotate: false, trainerMode: 'lines', lichessSync: true };

/** A stored value made sound: anything unexpected is the default. */
export function cleanPref<K extends keyof Prefs>(key: K, raw: unknown): Prefs[K] {
  if (key === 'notationView') return (raw === 'sheet' ? 'sheet' : 'moves') as Prefs[K];
  if (key === 'trainerMode') return (raw === 'book' ? 'book' : 'lines') as Prefs[K];
  return (typeof raw === 'boolean' ? raw : DEFAULT_PREFS[key]) as Prefs[K];
}

const listeners = new Set<() => void>();
let current: Prefs | null = null;

function load(): Prefs {
  return {
    turnDot: cleanPref('turnDot', storageGet<unknown>(PREF_KEYS.turnDot, null)),
    notationView: cleanPref('notationView', storageGet<unknown>(PREF_KEYS.notationView, null)),
    annotate: cleanPref('annotate', storageGet<unknown>(PREF_KEYS.annotate, null)),
    trainerMode: cleanPref('trainerMode', storageGet<unknown>(PREF_KEYS.trainerMode, null)),
    lichessSync: cleanPref('lichessSync', storageGet<unknown>(PREF_KEYS.lichessSync, null)),
  };
}

export function getPrefs(): Prefs {
  return (current ??= load());
}

export function setPref<K extends keyof Prefs>(key: K, value: Prefs[K]) {
  const next = { ...getPrefs(), [key]: cleanPref(key, value) };
  if (next[key] === getPrefs()[key]) return;
  current = next;
  storageSet(PREF_KEYS[key], next[key]);
  listeners.forEach((l) => l());
}

/** Forgets what was read, so the next read asks storage again (for tests). */
export function resetPrefs() {
  current = null;
}

export function usePref<K extends keyof Prefs>(key: K): Prefs[K] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => getPrefs()[key],
  );
}
