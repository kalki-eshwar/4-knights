// Tags and stars the user gives games.

export const MAX_STARS = 5;
/** The longest tag the backend keeps. */
export const MAX_LABEL = 40;

export interface GameMarks {
  id: number;
  stars: number;
  labels: string[];
}
export interface LabelUse {
  label: string;
  games: number;
}
/** A change to the marks of some games; stars left out stay as they are. */
export interface MarkChange {
  add?: string[];
  remove?: string[];
  stars?: number;
}

/** Offered while a database has few tags of its own. */
export const SUGGESTED = ['Favourite', 'To study', 'Model game', 'My mistakes', 'Endgame', 'Attack'];

export const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** A tag as typed, cleaned up as the backend does; null when nothing is left. */
export function cleanLabel(text: string): string | null {
  // eslint-disable-next-line no-control-regex
  const t = text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/;/g, ',').replace(/\s+/g, ' ').trim();
  return [...t].slice(0, MAX_LABEL).join('').trim() || null;
}

/** Whether all of the games, some or none have a tag. */
export function labelState(games: { labels?: string[] }[], label: string): 'all' | 'some' | 'none' {
  const n = games.filter((g) => g.labels?.some((l) => same(l, label))).length;
  return n === 0 ? 'none' : n === games.length ? 'all' : 'some';
}

/** The stars the games have, if they all have the same; null when they differ. */
export function starsOf(games: { stars?: number }[]): number | null {
  const first = games[0]?.stars ?? 0;
  return games.every((g) => (g.stars ?? 0) === first) ? first : null;
}

export const starText = (n: number | undefined): string => (n ? '★'.repeat(Math.min(MAX_STARS, n)) : '');

/** Whether a change does anything. */
export const changes = (c: MarkChange): boolean => !!c.add?.length || !!c.remove?.length || c.stars !== undefined;
