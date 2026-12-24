// Small choices the user makes in Settings (or on the bar), kept on this
// device and shared by every screen: whose turn it is on the board, how the
// notation is laid out, and whether annotation mode is on.

import { useSyncExternalStore } from 'react';
import { storageGet, storageSet } from '../chess';
import { SOUND_SETS, type SoundSet } from '../sound/knocks';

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
  /** Everything opens in a tab of its own, instead of in place of what is there. */
  newTabs: boolean;
  /** Closing a board with something unsaved on it asks whether to save it. */
  askToSave: boolean;
  /** Puzzles may be asked of Lichess one by one, when the set on this device has none (or there is no set). */
  livePuzzles: boolean;
  /** How the app moves: quick and light, or with some weight. */
  feel: 'light' | 'weighty';
  /** The rounds and games of a broadcast stand beside its board. */
  roundPanel: boolean;
  /** What the pieces sound like. */
  sound: SoundSet | 'off';
  /** How loud, 0 to 100. */
  volume: number;
}

export const PREF_KEYS: Record<keyof Prefs, string> = {
  turnDot: 'sq.turndot',
  notationView: 'sq.notation.view',
  annotate: 'sq.annotate',
  trainerMode: 'sq.trainer.mode',
  lichessSync: 'sq.lichess.sync',
  newTabs: 'sq.tabs.new',
  askToSave: 'sq.save.ask',
  feel: 'sq.feel',
  livePuzzles: 'sq.puzzles.live',
  roundPanel: 'sq.round.panel',
  sound: 'sq.sound',
  volume: 'sq.sound.volume',
};

export const DEFAULT_PREFS: Prefs = { turnDot: false, notationView: 'moves', annotate: false, trainerMode: 'lines', lichessSync: true, newTabs: false, askToSave: true, feel: 'light', livePuzzles: false, roundPanel: true, sound: 'wood', volume: 70 };

/** A stored value made sound: anything unexpected is the default. */
export function cleanPref<K extends keyof Prefs>(key: K, raw: unknown): Prefs[K] {
  if (key === 'notationView') return (raw === 'sheet' ? 'sheet' : 'moves') as Prefs[K];
  if (key === 'trainerMode') return (raw === 'book' ? 'book' : 'lines') as Prefs[K];
  if (key === 'feel') return (raw === 'weighty' ? 'weighty' : 'light') as Prefs[K];
  if (key === 'sound') return (raw === 'off' ? raw : (SOUND_SETS.find((s) => s === raw) ?? DEFAULT_PREFS.sound)) as Prefs[K];
  if (key === 'volume') return (typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.min(100, raw)) : DEFAULT_PREFS.volume) as Prefs[K];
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
    newTabs: cleanPref('newTabs', storageGet<unknown>(PREF_KEYS.newTabs, null)),
    askToSave: cleanPref('askToSave', storageGet<unknown>(PREF_KEYS.askToSave, null)),
    livePuzzles: cleanPref('livePuzzles', storageGet<unknown>(PREF_KEYS.livePuzzles, null)),
    feel: cleanPref('feel', storageGet<unknown>(PREF_KEYS.feel, null)),
    roundPanel: cleanPref('roundPanel', storageGet<unknown>(PREF_KEYS.roundPanel, null)),
    sound: cleanPref('sound', storageGet<unknown>(PREF_KEYS.sound, null)),
    volume: cleanPref('volume', storageGet<unknown>(PREF_KEYS.volume, null)),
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
