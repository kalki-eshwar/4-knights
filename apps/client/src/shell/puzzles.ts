// Puzzles by theme, from the free public collection of lichess.org. They
// come from the set kept on this device if there is one (see puzzleStore),
// or are fetched a batch at a time, for a rating kept on this device. The
// ones missed are kept to try again. Nothing about the user is sent but the
// theme and how hard the puzzles should be.

import { useSyncExternalStore } from 'react';
import { call, inNativeApp } from '../api';
import { storageGet, storageSet } from '../chess';
import type { Color, MoveJson } from '../types';
import { getPrefs } from './prefs';
import { puzzlesHere } from './puzzleStore';

export interface Theme {
  /** Lichess's name for it. */
  id: string;
  label: string;
  about: string;
}

export const THEME_GROUPS: { label: string; themes: Theme[] }[] = [
  {
    label: 'Tactics',
    themes: [
      { id: 'fork', label: 'Fork', about: 'One piece attacks two at once.' },
      { id: 'pin', label: 'Pin', about: 'A piece cannot move without losing the one behind it.' },
      { id: 'skewer', label: 'Skewer', about: 'Attack a valuable piece and win the one behind it.' },
      { id: 'discoveredAttack', label: 'Discovered attack', about: 'Move one piece to open the way for another.' },
      { id: 'doubleCheck', label: 'Double check', about: 'Two pieces give check at once.' },
      { id: 'deflection', label: 'Deflection', about: 'Drag a defender away from its job.' },
      { id: 'attraction', label: 'Attraction', about: 'Lure a piece to a square where it is hit.' },
      { id: 'capturingDefender', label: 'Remove the defender', about: 'Take the piece that holds it all together.' },
      { id: 'hangingPiece', label: 'Hanging piece', about: 'Something is not defended enough.' },
      { id: 'trappedPiece', label: 'Trapped piece', about: 'A piece with nowhere to go.' },
      { id: 'intermezzo', label: 'In-between move', about: 'A strong move before the expected one.' },
      { id: 'xRayAttack', label: 'X-ray', about: 'Attack or defend through another piece.' },
    ],
  },
  {
    label: 'Attack',
    themes: [
      { id: 'sacrifice', label: 'Sacrifice', about: 'Give something up to get more back.' },
      { id: 'kingsideAttack', label: 'Kingside attack', about: 'Attack a king that has castled short.' },
      { id: 'queensideAttack', label: 'Queenside attack', about: 'Attack a king that has castled long.' },
      { id: 'exposedKing', label: 'Exposed king', about: 'A king with too few defenders.' },
      { id: 'attackingF2F7', label: 'Attack on f2 or f7', about: 'The weakest square of the opening.' },
      { id: 'quietMove', label: 'Quiet move', about: 'No check and no capture, but it wins.' },
      { id: 'defensiveMove', label: 'Defence', about: 'Find the move that holds.' },
    ],
  },
  {
    label: 'Checkmate',
    themes: [
      { id: 'mateIn1', label: 'Mate in 1', about: 'Checkmate at once.' },
      { id: 'mateIn2', label: 'Mate in 2', about: 'Checkmate in two moves.' },
      { id: 'mateIn3', label: 'Mate in 3', about: 'Checkmate in three moves.' },
      { id: 'backRankMate', label: 'Back rank', about: 'A king shut in by its own pawns.' },
      { id: 'smotheredMate', label: 'Smothered mate', about: 'A knight mates a king with no room.' },
      { id: 'hookMate', label: 'Hook mate', about: 'Rook, knight and pawn together.' },
    ],
  },
  {
    label: 'Endgame',
    themes: [
      { id: 'pawnEndgame', label: 'Pawn endings', about: 'Kings and pawns only.' },
      { id: 'rookEndgame', label: 'Rook endings', about: 'The most common endings.' },
      { id: 'bishopEndgame', label: 'Bishop endings', about: 'Bishops and pawns.' },
      { id: 'knightEndgame', label: 'Knight endings', about: 'Knights and pawns.' },
      { id: 'queenEndgame', label: 'Queen endings', about: 'Queens and pawns.' },
      { id: 'promotion', label: 'Promotion', about: 'Get a pawn to the last rank.' },
      { id: 'zugzwang', label: 'Zugzwang', about: 'Any move makes it worse.' },
    ],
  },
  {
    label: 'Part of the game',
    themes: [
      { id: 'opening', label: 'Opening', about: 'Tactics in the first moves.' },
      { id: 'middlegame', label: 'Middlegame', about: 'Tactics with the board full.' },
      { id: 'endgame', label: 'Endgame', about: 'Tactics with few pieces left.' },
    ],
  },
];

/** Puzzles of every kind. */
export const MIX: Theme = { id: 'mix', label: 'A bit of everything', about: 'You do not know what to look for, as in a game.' };
const ALL = new Map([MIX, ...THEME_GROUPS.flatMap((g) => g.themes)].map((t) => [t.id, t]));
export const themeOf = (id: string): Theme | null => ALL.get(id) ?? null;

export interface ThemePuzzle {
  id: string;
  /** The position with the solver to move. */
  fen: string;
  side: Color;
  /** The solver's moves and the replies, in UCI. */
  solution: string[];
  rating: number;
  themes: string[];
  /** The players of the game it comes from (empty when not known), and the move that led to it. */
  from: string;
  last: string | null;
}

interface Kept {
  rating: number;
  /** Puzzles that counted for the rating. */
  played: number;
  solved: number;
  /** How it went in each theme. */
  themes: Record<string, { played: number; solved: number }>;
  /** Puzzles missed, to try again; the oldest first. */
  missed: ThemePuzzle[];
  /** Ids of the latest puzzles, so none comes twice. */
  seen: string[];
  /** Puzzles fetched and not shown yet, by theme. */
  waiting: Record<string, ThemePuzzle[]>;
  /** The theme last worked on. */
  theme: string;
}

const KEY = 'sq.puzzles';
export const START_RATING = 1500;
const MAX_MISSED = 100;
const MAX_SEEN = 1000;
const BATCH = 15;

const count = (x: unknown): number => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? Math.floor(x) : 0);
const isPuzzle = (x: unknown): x is ThemePuzzle => {
  const p = x as ThemePuzzle | null;
  return (
    !!p && typeof p === 'object' && typeof p.id === 'string' && typeof p.fen === 'string' && (p.side === 'w' || p.side === 'b') &&
    Array.isArray(p.solution) && p.solution.length > 0 && p.solution.every((m) => typeof m === 'string') &&
    typeof p.rating === 'number' && Array.isArray(p.themes) && typeof p.from === 'string'
  );
};
const dict = (x: unknown): Record<string, unknown> => (typeof x === 'object' && x !== null && !Array.isArray(x) ? (x as Record<string, unknown>) : {});

/** Stored progress made sound: anything unexpected is left out. */
export function cleanKept(raw: unknown): Kept {
  const r = dict(raw);
  const rating = count(r.rating);
  return {
    rating: rating >= 400 && rating <= 3200 ? rating : START_RATING,
    played: count(r.played),
    solved: count(r.solved),
    themes: Object.fromEntries(Object.entries(dict(r.themes)).map(([k, v]) => [k, { played: count(dict(v).played), solved: count(dict(v).solved) }])),
    missed: Array.isArray(r.missed) ? r.missed.filter(isPuzzle) : [],
    seen: Array.isArray(r.seen) ? r.seen.filter((x): x is string => typeof x === 'string') : [],
    waiting: Object.fromEntries(Object.entries(dict(r.waiting)).map(([k, v]) => [k, Array.isArray(v) ? v.filter(isPuzzle) : []])),
    theme: typeof r.theme === 'string' && ALL.has(r.theme) ? r.theme : MIX.id,
  };
}

let kept: Kept | null = null;
const listeners = new Set<() => void>();
export const puzzleState = (): Kept => (kept ??= cleanKept(storageGet<unknown>(KEY, null)));
function set(next: Kept) {
  kept = next;
  storageSet(KEY, next);
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
export const usePuzzles = (): Kept => useSyncExternalStore(subscribe, puzzleState);

/** The rating after a puzzle. It moves fast at first and settles. */
export function rated(rating: number, puzzle: number, solved: boolean, played: number): number {
  const k = played < 20 ? 48 : played < 60 ? 32 : 16;
  const expected = 1 / (1 + 10 ** ((puzzle - rating) / 400));
  return Math.min(3200, Math.max(400, Math.round(rating + k * ((solved ? 1 : 0) - expected))));
}

/** How hard to ask Lichess for: without an account it serves for a rating of 1500. */
export function difficulty(rating: number): string {
  const steps: [number, string][] = [
    [-600, 'easiest'],
    [-300, 'easier'],
    [0, 'normal'],
    [300, 'harder'],
    [600, 'hardest'],
  ];
  const off = rating - 1500;
  return steps.reduce((a, b) => (Math.abs(b[0] - off) < Math.abs(a[0] - off) ? b : a))[1];
}

export function chooseTheme(theme: string) {
  if (ALL.has(theme) && theme !== puzzleState().theme) set({ ...puzzleState(), theme });
}

/** Counts a new puzzle, solved without a mistake or not. */
export function recordPuzzle(p: ThemePuzzle, solved: boolean, theme: string) {
  const s = puzzleState();
  const t = s.themes[theme] ?? { played: 0, solved: 0 };
  set({
    ...s,
    rating: rated(s.rating, p.rating, solved, s.played),
    played: s.played + 1,
    solved: s.solved + (solved ? 1 : 0),
    themes: { ...s.themes, [theme]: { played: t.played + 1, solved: t.solved + (solved ? 1 : 0) } },
    missed: solved ? s.missed : [...s.missed.filter((m) => m.id !== p.id), p].slice(-MAX_MISSED),
  });
}

/** After another try at a missed puzzle: solved, it is done with; if not, it goes to the back. */
export function retried(p: ThemePuzzle, solved: boolean) {
  const s = puzzleState();
  const rest = s.missed.filter((m) => m.id !== p.id);
  set({ ...s, missed: solved ? rest : [...rest, p] });
}

/** Starts again from the first rating; the answer undoes it. */
export function resetPuzzles(): () => void {
  const before = puzzleState();
  set({ ...cleanKept(null), theme: puzzleState().theme, seen: puzzleState().seen });
  return () => set(before);
}

interface LichessPuzzle {
  game: { pgn: string; players?: { name?: string; color?: string; rating?: number }[] };
  puzzle: { id: string; rating: number; solution: string[]; themes: string[] };
}

/** A puzzle as Lichess gives it (a game up to the position), as a position. */
export async function readPuzzle(raw: LichessPuzzle): Promise<ThemePuzzle | null> {
  const { game, puzzle } = raw;
  if (!game?.pgn || !puzzle?.solution?.length) return null;
  const read = await call<{ games: { nodes: MoveJson[]; error?: string | null }[] }>('parse_pgn', { text: `${game.pgn} *` });
  const moves = read.games[0]?.nodes ?? [];
  const end = moves[moves.length - 1];
  if (!end || moves.length !== game.pgn.trim().split(/\s+/).length) return null;
  const name = (c: string) => game.players?.find((p) => p.color === c)?.name ?? '?';
  return {
    id: puzzle.id,
    fen: end.fen,
    side: end.fen.split(' ')[1] === 'b' ? 'b' : 'w',
    solution: puzzle.solution,
    rating: Math.round(puzzle.rating),
    themes: puzzle.themes ?? [],
    from: `${name('white')} – ${name('black')}`,
    last: end.uci,
  };
}

const fetching = new Map<string, Promise<void>>();

/** Gets more puzzles of a theme from Lichess. */
function fetchBatch(theme: string): Promise<void> {
  const under = fetching.get(theme);
  if (under) return under;
  const run = (async () => {
    let r: Response;
    try {
      r = await fetch(`https://lichess.org/api/puzzle/batch/${encodeURIComponent(theme)}?nb=${BATCH}&difficulty=${difficulty(puzzleState().rating)}`, { credentials: 'omit' });
    } catch {
      throw new Error('Could not reach lichess.org, where these puzzles come from. Check the internet connection.');
    }
    if (r.status === 429) throw new Error('Lichess asks for a pause. Try again in a minute.');
    if (!r.ok) throw new Error(`Lichess answered ${r.status}.`);
    const list = ((await r.json()) as { puzzles?: LichessPuzzle[] }).puzzles ?? [];
    const read = (await Promise.all(list.map((p) => readPuzzle(p).catch(() => null)))).filter((p): p is ThemePuzzle => !!p);
    const s = puzzleState();
    const known = new Set([...s.seen, ...(s.waiting[theme] ?? []).map((p) => p.id)]);
    const fresh = read.filter((p) => !known.has(p.id));
    set({ ...s, waiting: { ...s.waiting, [theme]: [...(s.waiting[theme] ?? []), ...fresh] } });
  })().finally(() => fetching.delete(theme));
  fetching.set(theme, run);
  return run;
}

/** Remembers that a puzzle was given, so that it does not come again soon. */
const given = (p: ThemePuzzle): string[] => [...puzzleState().seen.filter((id) => id !== p.id), p.id].slice(-MAX_SEEN);

/** A puzzle from the set on this device, near the user's rating; null when it has none. */
async function storedPuzzle(theme: string, skip: string[]): Promise<ThemePuzzle | null> {
  const [p] = await call<Omit<ThemePuzzle, 'from'>[]>('stored_puzzles', {
    theme: theme === MIX.id ? undefined : theme,
    rating: puzzleState().rating,
    skip,
    limit: 1,
  });
  if (!p) return null;
  const puzzle = { ...p, from: '' };
  set({ ...puzzleState(), seen: given(puzzle) });
  return puzzle;
}

/** There is no puzzle on this device, and Lichess was not to be asked. */
export class NoPuzzlesHere extends Error {}

/** Whether Lichess may be asked for single puzzles: when the user said so, and in a browser, which cannot get a set. */
export const mayAskLichess = (): boolean => !inNativeApp || getPrefs().livePuzzles;

/** The next puzzle of a theme: from this device if it can be, else from Lichess if that may be asked. */
export async function nextPuzzle(theme: string, live = mayAskLichess()): Promise<ThemePuzzle> {
  if (!(await puzzlesHere())) {
    if (!live) throw new NoPuzzlesHere('Get a set of puzzles first. Then they work anywhere, without the internet.');
    return fetchedPuzzle(theme);
  }
  const { seen, missed } = puzzleState();
  const p = await storedPuzzle(theme, [...missed.map((m) => m.id), ...seen]).catch(() => null);
  if (p) return p;
  try {
    if (!live) throw new NoPuzzlesHere('The puzzles on this device have none of this theme. Get a bigger set, or choose another theme.');
    return await fetchedPuzzle(theme);
  } catch (e) {
    // Every one of them was seen and there are no others: the ones seen longest ago again.
    const again = (await storedPuzzle(theme, seen.slice(-20)).catch(() => null)) ?? (await storedPuzzle(theme, seen.slice(-1)).catch(() => null));
    if (again) return again;
    throw e;
  }
}

/** The next one from Lichess. More are fetched before they run out. */
async function fetchedPuzzle(theme: string): Promise<ThemePuzzle> {
  if (!puzzleState().waiting[theme]?.length) await fetchBatch(theme);
  const s = puzzleState();
  const [next, ...rest] = s.waiting[theme] ?? [];
  if (!next) throw new Error('Lichess has no new puzzles for this theme now. Try another one.');
  set({ ...s, waiting: { ...s.waiting, [theme]: rest }, seen: given(next) });
  // Failing here is no matter: it is tried again when they have run out.
  if (rest.length < 4) void fetchBatch(theme).catch(() => undefined);
  return next;
}
