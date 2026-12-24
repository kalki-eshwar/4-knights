// Why a move was a mistake, in words. What happens on the board is worked out
// by the core (crates/app/src/explain.rs); this asks it, and says how the
// game turned.

import { call } from '../api';
import type { MoveJson } from '../types';
import type { Checked } from './checkGame';
import type { MoveClass, ReviewedMove } from './review';

export interface Explained {
  /** What the move allowed or gave away. */
  why: string | null;
  /** What the better move does. */
  better: string | null;
}

/** By the index of the move in its game. */
export type Explanations = Record<number, Explained>;

const STATES: [number, string][] = [
  [500, 'winning'],
  [150, 'much better'],
  [50, 'a little better'],
  [-50, 'level'],
  [-150, 'a little worse'],
  [-500, 'much worse'],
];

/** "White goes from winning to level"; '' when the move changed nothing that has a name. */
export function turned(m: Pick<ReviewedMove, 'color' | 'before' | 'after'>): string {
  const sign = m.color === 'w' ? 1 : -1;
  const state = (cp: number) => STATES.find(([least]) => cp * sign > least || (cp * sign === least && least > 0))?.[1] ?? 'losing';
  const [from, to] = [state(m.before), state(m.after)];
  return from === to ? '' : `${m.color === 'w' ? 'White' : 'Black'} goes from ${from} to ${to}`;
}

/** The explanation as one text; what is better is named even where nothing more can be said of it. */
export function explanation(e: Explained | undefined, better: string | null | undefined, played: string): string {
  const other = better && better !== played ? better : null;
  return [e?.why, e?.better ? (e.why ? `Better: ${e.better}` : e.better) : other ? `Better was ${other}.` : null].filter(Boolean).join(' ');
}

/** Where nothing on the board explains a mistake, the move that shows it is one can still be named. */
const answered = (reply: string | null | undefined, cls: MoveClass): string | null => (reply && (cls === 'mistake' || cls === 'blunder') ? `The best answer to it is ${reply}.` : null);

/** Explains the moves given. One that cannot be explained is left out: the review is there without it. */
export async function explainMoves(game: { startFen: string; moves: MoveJson[] }, checked: Checked, moves: ReviewedMove[]): Promise<Explanations> {
  const out: Explanations = {};
  const before = (i: number) => (i === 0 ? game.startFen : game.moves[i - 1].fen);
  await Promise.all(
    moves.map(async ({ index: i, before: from, after: to, cls }) => {
      const e = await call<Explained>('explain', {
        fen: before(i),
        played: game.moves[i].uci,
        best: checked.full[i],
        reply: checked.full[i + 1],
        before: from,
        after: to,
        mate_before: checked.mates[i],
        mate_after: checked.mates[i + 1],
        ...(i > 0 ? { last_fen: before(i - 1), last: game.moves[i - 1].uci } : {}),
      }).catch(() => null);
      if (e) out[i] = { ...e, why: e.why ?? answered(checked.best[i + 1], cls) };
    }),
  );
  return out;
}
