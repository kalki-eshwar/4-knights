// The Play screen's choices (opponent, colour, strength, clock) and which
// moves Take back removes. No React here, so it can be tested on its own.

import type { Color } from '../types';

export type Mode = 'bot' | 'local';

export interface Setup {
  mode: Mode;
  color: Color | 'random';
  level: number;
  clock: string;
  /** A piece the computer starts without ('none' for an even game). */
  odds: Odds;
  /** Raise the level after a win and lower it after a loss. */
  adapt: boolean;
}

export type Odds = 'none' | 'pawn' | 'knight' | 'rook' | 'queen';
export const ODDS: { id: Odds; label: string }[] = [
  { id: 'none', label: 'Even game' },
  { id: 'pawn', label: 'Pawn odds' },
  { id: 'knight', label: 'Knight odds' },
  { id: 'rook', label: 'Rook odds' },
  { id: 'queen', label: 'Queen odds' },
];

/** The starting position when the computer, playing the other colour than
 *  `player`, gives the odds. */
export function oddsFen(odds: Odds, player: Color): string {
  const black = player === 'w'; // the computer's pieces are the ones removed
  let ranks = ['rnbqkbnr', 'pppppppp', '8', '8', '8', '8', 'PPPPPPPP', 'RNBQKBNR'];
  let castling = 'KQkq';
  const cut = (rank: number, file: number, piece: string) => {
    const cells = ranks[rank].replace(/\d/g, (d) => '.'.repeat(Number(d))).split('');
    cells[file] = '.';
    ranks[rank] = cells.join('').replace(/\.+/g, (m) => String(m.length));
    void piece;
  };
  const row = black ? 0 : 7;
  const file = { pawn: 5, knight: 1, rook: 0, queen: 3 } as const;
  if (odds === 'pawn') cut(black ? 1 : 6, file.pawn, '');
  else if (odds !== 'none') {
    cut(row, file[odds], '');
    if (odds === 'rook') castling = castling.replace(black ? 'q' : 'Q', '');
  }
  return `${ranks.join('/')} w ${castling || '-'} - 0 1`;
}

export const CLOCKS: { id: string; label: string; base: number; inc: number }[] = [
  { id: 'none', label: 'No clock', base: 0, inc: 0 },
  { id: '1+0', label: '1 min', base: 60, inc: 0 },
  { id: '3+2', label: '3 + 2', base: 180, inc: 2 },
  { id: '5+0', label: '5 min', base: 300, inc: 0 },
  { id: '10+0', label: '10 min', base: 600, inc: 0 },
  { id: '15+10', label: '15 + 10', base: 900, inc: 10 },
];

export const DEFAULT_SETUP: Setup = { mode: 'bot', color: 'w', level: 3, clock: 'none', odds: 'none', adapt: false };

/** The engine's levels (as `info.bot_levels` lists them). */
export const MAX_LEVEL = 8;

/**
 * The setup as stored, with anything missing or not understood (an older
 * version's entry, a damaged one, `null`) replaced by the default. A game
 * started from a bad entry would otherwise give the player a colour that
 * does not exist and never let anyone move.
 */
export function readSetup(raw: unknown): Setup {
  const s = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const mode: Mode = s.mode === 'bot' || s.mode === 'local' ? s.mode : DEFAULT_SETUP.mode;
  const color: Setup['color'] =
    s.color === 'w' || s.color === 'b' || s.color === 'random' ? s.color : DEFAULT_SETUP.color;
  const level =
    typeof s.level === 'number' && Number.isInteger(s.level) && s.level >= 1 && s.level <= MAX_LEVEL
      ? s.level
      : DEFAULT_SETUP.level;
  const clock = typeof s.clock === 'string' && CLOCKS.some((c) => c.id === s.clock) ? s.clock : DEFAULT_SETUP.clock;
  const odds: Odds = ODDS.some((o) => o.id === s.odds) ? (s.odds as Odds) : 'none';
  return { mode, color, level, clock, odds, adapt: s.adapt === true };
}

/**
 * How many moves Take back keeps. Two players: one move goes. Against the
 * engine, the player's last move goes together with the engine's reply to
 * it, and the engine's opening move stays when the player has Black (taking
 * it back would only have the engine play again). Equal to `plies` when
 * there is nothing to take back.
 */
export function takebackKeep(g: { mode: Mode; player: Color; turn: Color; plies: number }): number {
  if (g.plies <= 0) return 0;
  let keep = g.plies - 1;
  if (g.mode === 'bot' && g.turn === g.player) keep = Math.max(0, g.plies - 2);
  if (g.mode === 'bot' && keep === 0 && g.player === 'b') keep = 1;
  return keep;
}
