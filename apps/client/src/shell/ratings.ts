// Kinds of game by their clock, and the ratings kept for each.

export type Category = 'bullet' | 'blitz' | 'rapid' | 'classical';

export interface TimeControl {
  /** Seconds each side starts with. */
  initial: number;
  /** Seconds added after each move. */
  increment: number;
}

export interface RatingInfo {
  category: Category;
  rating: number;
  provisional: boolean;
  games: number;
}

export const CATEGORY_NAME: Record<Category, string> = {
  bullet: 'Bullet',
  blitz: 'Blitz',
  rapid: 'Rapid',
  classical: 'Classical',
};

export function timeLabel(tc: TimeControl): string {
  // 15 s is "0.25", not "0.3"; the app's own list is whole minutes.
  const base = String(Math.round((tc.initial / 60) * 100) / 100);
  return `${base}+${tc.increment}`;
}
