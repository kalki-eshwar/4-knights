// The UCI engines the user has added (desktop app) and which one is in use.
// One store shared by the Engines page and the analysis board, kept in
// local storage so the choice survives a restart.

import { useSyncExternalStore } from 'react';
import { call, pickFile } from './api';
import { storageGet, storageSet } from './chess';
import type { ExternalEngine, Info } from './types';

interface State {
  engines: ExternalEngine[];
  /** Path of the engine in use (the first one shown); '' is the built-in engine. */
  use: string;
  /** Every engine analysing on the analysis board, side by side. Never empty. */
  shown: string[];
  /** Candidate lines asked of an external engine. */
  lines: number;
  /** Seconds the analysis board thinks per position before it settles. */
  think: number;
  /** Options chosen on the engine settings screen, by engine path ('' is the built-in engine). */
  options: Record<string, Record<string, string>>;
}

/** The path that names the Stockfish compiled into the program (see crates/stockfish). */
export const STOCKFISH = 'builtin:stockfish';

let state: State = {
  engines: storageGet<ExternalEngine[]>('sq.engines', []),
  use: storageGet('sq.engine.use', STOCKFISH),
  shown: [],
  lines: storageGet('sq.engine.lines', 1),
  think: storageGet('sq.engine.think', 2.5),
  options: storageGet('sq.engine.opts', {}),
};
state.shown = storageGet<string[] | null>('sq.engine.shown', null) ?? [state.use];
// Once: whoever was on the program's own engine (the old default) moves to
// Stockfish, which ships with the app now.
if (!storageGet('sq.engine.sf19', false)) {
  if (state.shown.length === 1 && state.shown[0] === '') state.shown = [STOCKFISH];
  storageSet('sq.engine.sf19', true);
}
if (state.shown.length === 0) state.shown = [state.use];
const listeners = new Set<() => void>();

function set(next: Partial<State>) {
  state = { ...state, ...next };
  if (state.shown.length === 0) state.shown = [''];
  state.use = state.shown[0];
  storageSet('sq.engine.shown', state.shown);
  storageSet('sq.engines', state.engines);
  storageSet('sq.engine.use', state.use);
  storageSet('sq.engine.lines', state.lines);
  storageSet('sq.engine.think', state.think);
  storageSet('sq.engine.opts', state.options);
  listeners.forEach((l) => l());
}

/** Whether the engine at `path` can run here: '' is the program's own engine. */
export function engineUsable(info: Info | null, added: ExternalEngine[], path: string): boolean {
  if (path === '') return true;
  // Before the app has answered, take its word that it is there.
  if (path === STOCKFISH) return info ? !!info.stockfish : true;
  return info?.external_engines === true && added.some((e) => e.path === path);
}

/** The engine to send with an analysis for the one in use: '' means the program's own. */
export function activeEngine(info: Info | null, s: { use: string; engines: ExternalEngine[] }): string {
  return engineUsable(info, s.engines, s.use) ? s.use : '';
}

/** Moves off Stockfish when this build has none. Called once the app has said what it can do. */
export function reconcileEngines(info: Info): void {
  if (!info.stockfish && state.shown.includes(STOCKFISH)) {
    const rest = state.shown.filter((p) => p !== STOCKFISH);
    set({ shown: rest.length ? rest : [''] });
  }
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** Checks that the program at `path` speaks UCI, adds it and makes it the engine in use. */
export async function addEngineAt(path: string): Promise<void> {
  const found = await call<{ name: string; path: string }>('engine_probe', { path });
  set({
    engines: [...state.engines.filter((e) => e.path !== found.path), { name: found.name, path: found.path }],
    shown: [...state.shown.filter((p) => p !== found.path), found.path],
  });
}

export function useEngines() {
  const s = useSyncExternalStore(subscribe, () => state);
  return {
    ...s,
    setUse: (use: string) => set({ shown: [use] }),
    /** Adds an engine to the ones analysing, or takes it away (one always stays). */
    toggleShown: (path: string) =>
      set({ shown: state.shown.includes(path) ? state.shown.filter((p) => p !== path) : [...state.shown, path] }),
    setLines: (lines: number) => set({ lines }),
    setThink: (think: number) => set({ think }),
    setOption: (path: string, name: string, value: string) =>
      set({ options: { ...state.options, [path]: { ...(state.options[path] ?? {}), [name]: value } } }),
    resetOptions: (path: string) => {
      const { [path]: _gone, ...rest } = state.options;
      set({ options: rest });
    },
    remove: (path: string) =>
      set({ engines: state.engines.filter((e) => e.path !== path), shown: state.shown.filter((p) => p !== path) }),
    /** Asks for an engine program, checks that it speaks UCI and adds it. Throws on failure. */
    async add(): Promise<void> {
      const path = await pickFile('Choose a UCI engine (for example Stockfish)', 'Engine', []);
      if (!path) return;
      await addEngineAt(path);
    },
  };
}

/** The folder of Syzygy tablebases given to external engines ('' for none). */
export const syzygyPath = (): string => storageGet<string>('sq.syzygy', '');
/** The extra arguments for an analysis by an external engine. */
export const externalArgs = (engine: string, lines?: number): Record<string, unknown> =>
  engine ? { engine, ...(lines ? { lines } : {}), syzygy: syzygyPath(), options: state.options[engine] ?? {} } : {};
