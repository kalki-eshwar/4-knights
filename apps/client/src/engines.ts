// The UCI engines the user has added (desktop app) and which one is in use.
// One store shared by the Engines page and the analysis board, kept in
// local storage so the choice survives a restart.

import { useSyncExternalStore } from 'react';
import { call, pickFile } from './api';
import { storageGet, storageSet } from './chess';
import type { ExternalEngine } from './types';

interface State {
  engines: ExternalEngine[];
  /** Path of the engine in use; '' is the built-in engine. */
  use: string;
  /** Candidate lines asked of an external engine. */
  lines: number;
}

let state: State = {
  engines: storageGet<ExternalEngine[]>('sq.engines', []),
  use: storageGet('sq.engine.use', ''),
  lines: storageGet('sq.engine.lines', 1),
};
const listeners = new Set<() => void>();

function set(next: Partial<State>) {
  state = { ...state, ...next };
  storageSet('sq.engines', state.engines);
  storageSet('sq.engine.use', state.use);
  storageSet('sq.engine.lines', state.lines);
  listeners.forEach((l) => l());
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
    use: found.path,
  });
}

export function useEngines() {
  const s = useSyncExternalStore(subscribe, () => state);
  return {
    ...s,
    setUse: (use: string) => set({ use }),
    setLines: (lines: number) => set({ lines }),
    remove: (path: string) =>
      set({ engines: state.engines.filter((e) => e.path !== path), use: state.use === path ? '' : state.use }),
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
  engine ? { engine, ...(lines ? { lines } : {}), syzygy: syzygyPath() } : {};
