// Going through a whole game with the engine: a score and the best line for
// every position. Used by the review and by the trainer of one's own mistakes.

import { call } from '../api';
import type { Analysis, MoveJson } from '../types';
import { mateScore, scoreCp } from './review';

export interface Checked {
  /** One more than the moves: `evals[i]` is the position before move i. */
  evals: number[];
  best: (string | null)[];
  /** The engine's line from each position, in SAN. */
  lines: string[][];
  /** The same as far as the engine gave it: enough to see what a line wins. */
  full: string[][];
  /** Moves to mate, where the engine saw one (positive: White mates). */
  mates: (number | null)[];
}

/** Half-moves of a line that are looked at for what it wins. */
const FULL = 24;

export interface CheckOptions {
  ms: number;
  /** What chooses the engine (see `externalArgs`). */
  engine: Record<string, unknown>;
  /** Half-moves kept of a line. */
  lineLength: number;
  /** After every position; false ends the check. */
  onStep: (done: number) => boolean;
  /** Runs one search; the default runs it at once. */
  run?: <T>(job: () => Promise<T>) => Promise<T>;
}

/** Null when it was stopped. */
export async function checkGame(game: { startFen: string; moves: MoveJson[] }, o: CheckOptions): Promise<Checked | null> {
  const out: Checked = { evals: [], best: [], lines: [], full: [], mates: [] };
  const run = o.run ?? ((job) => job());
  const ucis = game.moves.map((m) => m.uci);
  for (let i = 0; i <= game.moves.length; i++) {
    const fen = i === 0 ? game.startFen : game.moves[i - 1].fen;
    const mated = mateScore(game.moves[i - 1]?.san, fen);
    if (mated !== null) {
      out.evals.push(mated);
      out.best.push(null);
      out.lines.push([]);
      out.full.push([]);
      out.mates.push(null);
    } else {
      const a = await run(() => call<Analysis>('analyse', { fen, ms: o.ms, start_fen: game.startFen, moves: ucis.slice(0, i), ...o.engine }));
      out.evals.push(scoreCp(a.cp, a.mate, fen));
      out.best.push(a.best_san);
      out.lines.push(a.pv_san.slice(0, o.lineLength));
      out.full.push(a.pv_san.slice(0, FULL));
      out.mates.push(a.mate);
    }
    if (!o.onStep(i + 1)) return null;
  }
  return out;
}
