// Turning a row of evaluations into a game review: how far each move fell
// short of the best, which moves were mistakes, and an accuracy score.
// Evaluations are in centipawns from White's point of view.

import { turnOf } from '../chess';
import type { Color } from '../types';

/** Evaluations are clamped here, so a mate does not dwarf everything else. */
export const CLAMP = 1000;

export type MoveClass = 'ok' | 'inaccuracy' | 'mistake' | 'blunder';

/** A score from the engine's answer. `mate` is moves to mate, positive for White. */
export function scoreCp(cp: number | null, mate: number | null, fen: string): number {
  if (mate === 0) return turnOf(fen) === 'w' ? -CLAMP : CLAMP;
  if (mate !== null) return mate > 0 ? CLAMP : -CLAMP;
  return Math.max(-CLAMP, Math.min(CLAMP, cp ?? 0));
}

/** The score of a position the move `san` led to, if that ended the game by mate: an engine has nothing to say there. */
export function mateScore(san: string | undefined, fen: string): number | null {
  return san?.endsWith('#') ? scoreCp(null, 0, fen) : null;
}

/** The chance of winning, 0 to 100, for a centipawn score (Lichess's curve). */
export function winPercent(cp: number): number {
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
}

export function classifyLoss(loss: number): MoveClass {
  if (loss >= 200) return 'blunder';
  if (loss >= 100) return 'mistake';
  if (loss >= 50) return 'inaccuracy';
  return 'ok';
}

/** How long a game is, as players count: a move is one by each side ("39 moves", not 77). */
export function countMoves(plies: number, startFen: string): string {
  const n = Math.ceil((plies + (turnOf(startFen) === 'b' ? 1 : 0)) / 2);
  return `${n} ${n === 1 ? 'move' : 'moves'}`;
}

export interface ReviewedMove {
  /** 0-based index into the game's moves. */
  index: number;
  san: string;
  color: Color;
  /** Move number as written: 12 for both "12." and "12...". */
  number: number;
  before: number;
  after: number;
  /** Centipawns the mover gave up (never negative). */
  loss: number;
  cls: MoveClass;
  /** 0 to 100 for this move. */
  accuracy: number;
}

export interface Review {
  moves: ReviewedMove[];
  accuracy: Record<Color, number | null>;
  counts: Record<Color, Record<Exclude<MoveClass, 'ok'>, number>>;
  /** The moves that cost the most, worst first. */
  critical: ReviewedMove[];
}

/**
 * `evals[i]` is the evaluation of the position before move i, and the last
 * entry the position after the final move (so one more than the moves).
 */
export function review(evals: number[], moves: { san: string }[], startFen: string): Review {
  const first: Color = turnOf(startFen);
  const startNumber = Number(startFen.split(' ')[5]) || 1;
  const out: ReviewedMove[] = [];
  moves.forEach((m, i) => {
    const color: Color = (i % 2 === 0) === (first === 'w') ? 'w' : 'b';
    const before = evals[i];
    const after = evals[i + 1];
    if (before === undefined || after === undefined) return;
    const sign = color === 'w' ? 1 : -1;
    const loss = Math.max(0, sign * (before - after));
    const drop = winPercent(sign * before) - winPercent(sign * after);
    const accuracy = Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * Math.max(0, drop)) - 3.1669));
    const number = startNumber + Math.floor((i + (first === 'b' ? 1 : 0)) / 2);
    out.push({ index: i, san: m.san, color, number, before, after, loss, cls: classifyLoss(loss), accuracy });
  });
  const mean = (c: Color) => {
    const mine = out.filter((m) => m.color === c);
    return mine.length ? mine.reduce((s, m) => s + m.accuracy, 0) / mine.length : null;
  };
  const tally = (c: Color) => {
    const t = { inaccuracy: 0, mistake: 0, blunder: 0 };
    for (const m of out) if (m.color === c && m.cls !== 'ok') t[m.cls]++;
    return t;
  };
  return {
    moves: out,
    accuracy: { w: mean('w'), b: mean('b') },
    counts: { w: tally('w'), b: tally('b') },
    critical: out
      .filter((m) => m.cls === 'mistake' || m.cls === 'blunder')
      .sort((a, b) => b.loss - a.loss)
      .slice(0, 10),
  };
}
