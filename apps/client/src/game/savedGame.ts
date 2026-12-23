// The game on the Play screen, kept so that closing the app, a reload or a
// phone that throws the page away does not end it.

import { START_FEN } from '../chess';
import type { Color, MoveJson } from '../types';
import { CLOCKS, MAX_LEVEL, type Mode } from './playSetup';

export interface SavedGame {
  mode: Mode;
  player: Color;
  level: number;
  clockId: string;
  startFen: string;
  moves: MoveJson[];
  /** Milliseconds left after each move (index 0: the start). */
  clockLog: { w: number; b: number }[];
  /** Milliseconds left when it was kept. */
  clocks: { w: number; b: number };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isMs = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const times = (v: unknown): { w: number; b: number } | null => (isObj(v) && isMs(v.w) && isMs(v.b) ? { w: v.w, b: v.b } : null);

/** The game read back from what was kept, or null: nothing kept, or damaged. */
export function readSavedGame(raw: unknown): SavedGame | null {
  if (!isObj(raw) || !Array.isArray(raw.moves) || !raw.moves.length || !Array.isArray(raw.clockLog)) return null;
  const { mode, player, level, clockId } = raw;
  if ((mode !== 'bot' && mode !== 'local') || (player !== 'w' && player !== 'b')) return null;
  if (typeof level !== 'number' || !Number.isInteger(level) || level < 1 || level > MAX_LEVEL) return null;
  if (typeof clockId !== 'string' || !CLOCKS.some((c) => c.id === clockId)) return null;
  const moves: MoveJson[] = [];
  for (const m of raw.moves as unknown[]) {
    if (!isObj(m) || typeof m.uci !== 'string' || typeof m.san !== 'string' || typeof m.fen !== 'string') return null;
    moves.push({ uci: m.uci, san: m.san, fen: m.fen });
  }
  const clockLog = raw.clockLog.map(times);
  const clocks = times(raw.clocks);
  if (!clocks || clockLog.length !== moves.length + 1 || clockLog.some((c) => !c)) return null;
  return { mode, player, level, clockId, startFen: typeof raw.startFen === 'string' ? raw.startFen : START_FEN, moves, clockLog: clockLog as SavedGame['clockLog'], clocks };
}
