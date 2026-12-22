// Small board helpers for drawing. All chess rules live in Rust.

import { endingFromStatus, endingText } from './game/ending';
import type { Color } from './types';

export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export const FILES = 'abcdefgh';

export interface Piece {
  color: Color;
  /** k q r b n p */
  role: string;
}

/** Board from a FEN: index 0 is a8, 63 is h1 (reading order). */
export function parseBoard(fen: string): (Piece | null)[] {
  const board: (Piece | null)[] = [];
  for (const ch of fen.split(' ')[0]) {
    if (ch === '/') continue;
    if (ch >= '1' && ch <= '8') {
      for (let i = 0; i < Number(ch); i++) board.push(null);
    } else {
      const lower = ch.toLowerCase();
      board.push({ color: ch === lower ? 'b' : 'w', role: lower });
    }
  }
  while (board.length < 64) board.push(null);
  return board.slice(0, 64);
}

export function squareName(index: number): string {
  return FILES[index % 8] + String(8 - Math.floor(index / 8));
}

export function squareIndex(name: string): number {
  return (8 - Number(name[1])) * 8 + FILES.indexOf(name[0]);
}

export function turnOf(fen: string): Color {
  return fen.split(' ')[1] === 'b' ? 'b' : 'w';
}

export function fullmoveOf(fen: string): number {
  return Number(fen.split(' ')[5]) || 1;
}

/** Glyphs from the Unicode chess block (solid set, shaded by CSS). */
export const GLYPH: Record<string, string> = {
  k: '♚',
  q: '♛',
  r: '♜',
  b: '♝',
  n: '♞',
  p: '♟',
};

/** Whether two FENs are the same position: placement, side to move,
 *  castling and en passant, whatever the move counters say. */
export function samePosition(a: string, b: string): boolean {
  const key = (fen: string) => fen.trim().split(/\s+/).slice(0, 4).join(' ');
  return key(a) === key(b);
}

/** Move-number label for the move at `ply` (0-based) of a line. */
export function moveLabel(startFen: string, ply: number): string {
  const startBlack = turnOf(startFen) === 'b';
  const n = ply + (startBlack ? 1 : 0);
  const number = fullmoveOf(startFen) + Math.floor(n / 2);
  return n % 2 === 0 ? `${number}.` : `${number}…`;
}

/**
 * Share of the bar for White, 0-100, from a White-relative evaluation of the
 * position `fen`. Mate 0 has no sign: the side to move is already mated.
 */
export function whiteShare(cp: number | null, mate: number | null, fen: string): number {
  if (mate === 0) return turnOf(fen) === 'w' ? 0 : 100;
  if (mate !== null) return mate > 0 ? 100 : 0;
  if (cp === null) return 50;
  return 50 + 50 * (2 / (1 + Math.exp(-0.004 * cp)) - 1);
}

/**
 * Evaluation text for display. The engine reports a mated side to move as
 * "#0" whoever is mated, so that case is shown as the result instead.
 */
export function evalText(text: string, mate: number | null, fen: string): string {
  if (mate === 0) return turnOf(fen) === 'w' ? '0-1' : '1-0';
  return text;
}

/** Text for a finished position from its PositionJson `status` and
 *  `winner` (Analysis, Tactics); '' while the game is on. Games use
 *  `endingText` from game/ending.ts. */
export function resultText(status: string, winner: Color | null): string {
  const ending = endingFromStatus(status, winner);
  return ending ? endingText(ending) : '';
}

/**
 * A stored preference, or `fallback` when there is none, it cannot be read,
 * or it is not even the same kind of value as `fallback`: a damaged or
 * older entry (`null` where an object belongs, a number where a string
 * does) would otherwise reach code that trusts its type, and one bad entry
 * could stop the app starting. Callers still check an object's fields. A
 * `null` fallback accepts any stored value.
 */
export function storageGet<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    const value: unknown = JSON.parse(raw);
    return sameKind(value, fallback) ? (value as T) : fallback;
  } catch {
    return fallback;
  }
}

/** Whether `value` is the same kind of JSON value as `like`: both strings,
 *  both numbers, both booleans, both arrays or both (non-null) objects.
 *  Anything is like `null` or `undefined`. */
export function sameKind(value: unknown, like: unknown): boolean {
  if (like === null || like === undefined) return true;
  if (value === null || value === undefined) return false;
  if (Array.isArray(like) || Array.isArray(value)) return Array.isArray(like) && Array.isArray(value);
  return typeof value === typeof like;
}

/** Keeps `value`; false when storage is full or unavailable, for what the user would miss. */
export function storageKeep(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/** Keeps a preference: storage can be unavailable, and preferences are a convenience. */
export function storageSet(key: string, value: unknown) {
  storageKeep(key, value);
}
