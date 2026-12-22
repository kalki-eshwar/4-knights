// Guess the move: scoring a guess against the move played in a game.
// Scores are centipawns from White's side.

import type { Color } from '../types';

export type Verdict = 'same' | 'better' | 'good' | 'playable' | 'poor';
export const POINTS: Record<Verdict, number> = { same: 3, better: 3, good: 2, playable: 1, poor: 0 };
export const VERDICTS: Record<Verdict, string> = {
  same: 'That is the move played.',
  better: 'Better than the move played!',
  good: 'As good as the move played.',
  playable: 'Playable, but the game move is stronger.',
  poor: 'That gives too much away.',
};

/** What a guess is worth, from the scores after it and after the move of the game. */
export function judge(guess: number, game: number, side: Color): Verdict {
  const gain = (side === 'w' ? 1 : -1) * (guess - game);
  if (gain >= 30) return 'better';
  if (gain >= -20) return 'good';
  if (gain >= -80) return 'playable';
  return 'poor';
}

export function grade(points: number, guesses: number): string {
  if (!guesses) return '';
  const share = points / (guesses * 3);
  return share >= 0.85 ? 'Outstanding' : share >= 0.7 ? 'Excellent' : share >= 0.5 ? 'Good' : share >= 0.3 ? 'Keep going' : 'A hard game: look at the misses';
}
