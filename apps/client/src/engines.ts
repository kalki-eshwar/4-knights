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
  /** Options chosen on the engine settings screen, by engine path ('' is the built-in engine). */
  options: Record<string, Record<string, string>>;
  /** How long the engines think about a position on the analysis board (see LIMITS). */
  limit: string;
}

/** The path that names the Stockfish compiled into the program (see crates/stockfish). */
export const STOCKFISH = 'builtin:stockfish';

/** How long the engines think about a position on the analysis board: '' is without end, 't30' 30 seconds, 'd30' to depth 30. */
export const LIMITS: { group: string; items: { id: string; label: string }[] }[] = [
  { group: 'Until you stop it', items: [{ id: '', label: 'No limit (infinite)' }] },
  { group: 'For a time', items: [5, 10, 30, 60, 300].map((s) => ({ id: `t${s}`, label: s < 60 ? `${s} seconds` : s === 60 ? '1 minute' : `${s / 60} minutes` })) },
  { group: 'To a depth', items: [20, 25, 30, 35, 40].map((d) => ({ id: `d${d}`, label: `Depth ${d}` })) },
];

/** A stored limit made sound: one of LIMITS, or none. */
export const cleanLimit = (x: unknown): string => (typeof x === 'string' && LIMITS.some((g) => g.items.some((i) => i.id === x)) ? x : '');

let state: State = {
  engines: storageGet<ExternalEngine[]>('sq.engines', []),
  use: storageGet('sq.engine.use', STOCKFISH),
  shown: [],
  lines: storageGet('sq.engine.lines', 1),
  options: storageGet('sq.engine.opts', {}),
  limit: cleanLimit(storageGet<unknown>('sq.engine.limit', '')),
};
state.shown = storageGet<string[] | null>('sq.engine.shown', null) ?? [state.use];
// Once: whoever was on the program's own engine (the old default) moves to
// Stockfish, which ships with the app now.
if (!storageGet('sq.engine.sf19', false)) {
  if (state.shown.length === 1 && state.shown[0] === '') state.shown = [STOCKFISH];
  storageSet('sq.engine.sf19', true);
}
if (state.shown.length === 0) state.shown = [state.use];
state.shown = strongestFirst(state.shown);
const listeners = new Set<() => void>();
/** The Stockfish inside the program, once the app has said which one it has. */
let bundled: string | null = null;

/**
 * The engines shown, when the user has added their own copy of the very
 * Stockfish the program has inside: the two are one engine, so theirs stands
 * for both. (Another version has another name, and stays an engine of its own.)
 */
export function withoutTwin(shown: string[], engines: ExternalEngine[], inside: string | null): string[] {
  const twin = twinOf(engines, inside);
  return twin ? [...new Set(shown.map((p) => (p === STOCKFISH ? twin.path : p)))] : shown;
}

/** The user's own copy of the Stockfish inside the program, if they added one. */
const twinOf = (engines: ExternalEngine[], inside: string | null | undefined): ExternalEngine | undefined =>
  inside ? engines.find((e) => e.name.trim().toLowerCase() === inside.trim().toLowerCase()) : undefined;

export interface EngineChoice {
  path: string;
  name: string;
  /** What sets it apart, in a few words. */
  note: string;
  kind: 'stockfish' | 'small' | 'added';
}

/** Every engine that can be used here, each once and each with a name of its own. */
export function engineChoices(info: Info | null, added: ExternalEngine[]): EngineChoice[] {
  const inside = info?.stockfish ?? null;
  const own = info?.external_engines === true ? added : [];
  const twin = twinOf(own, inside);
  const folder = (path: string) => path.replace(/[\\/][^\\/]*$/, '') || path;
  return [
    ...(inside && !twin ? [{ path: STOCKFISH, name: inside, note: 'Comes with 4Knights. Open-source chess engine', kind: 'stockfish' as const }] : []),
    ...own.map((e) => ({
      path: e.path,
      // Two of one name are told apart by the folder they are in.
      name: own.filter((o) => o.name === e.name).length > 1 ? `${e.name} (${folder(e.path).split(/[\\/]/).pop()})` : e.name,
      note: e === twin ? `Your copy, used in place of the same one in 4Knights. ${folder(e.path)}` : folder(e.path),
      kind: 'added' as const,
    })),
    { path: '', name: info?.engine ?? 'Built-in engine', note: 'Small and quick. Plays the practice bots', kind: 'small' as const },
  ];
}

function set(next: Partial<State>) {
  state = { ...state, ...next };
  state.shown = strongestFirst(withoutTwin(state.shown, state.engines, bundled));
  if (state.shown.length === 0) state.shown = [bundled ? STOCKFISH : ''];
  state.use = state.shown[0];
  storageSet('sq.engine.shown', state.shown);
  storageSet('sq.engines', state.engines);
  storageSet('sq.engine.use', state.use);
  storageSet('sq.engine.lines', state.lines);
  storageSet('sq.engine.opts', state.options);
  storageSet('sq.engine.limit', state.limit);
  listeners.forEach((l) => l());
}

/** The first engine shown moves the evaluation bar and reviews games, so the small one comes last. */
export function strongestFirst(shown: string[]): string[] {
  return [...shown.filter((p) => p !== ''), ...shown.filter((p) => p === '')];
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

/** Moves off Stockfish when this build has none, or when the user's own copy takes its place. Called once the app has said what it can do. */
export function reconcileEngines(info: Info): void {
  bundled = info.stockfish ?? null;
  if (info.external_engines && state.shown.includes(STOCKFISH) && twinOf(state.engines, bundled)) set({});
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
    setLimit: (limit: string) => set({ limit: cleanLimit(limit) }),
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

/** The arguments that give an analysis this limit. */
export function limitArgs(limit: string): { infinite: true } | { ms: number } | { depth: number } {
  const n = Number(limit.slice(1));
  if (limit.startsWith('t')) return { ms: n * 1000 };
  if (limit.startsWith('d')) return { depth: n };
  return { infinite: true };
}
