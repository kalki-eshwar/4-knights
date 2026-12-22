// The columns of the game list: which are shown and in what order. The
// choice is kept on this device; until one is made, the usual ones are shown
// and the stars and tags appear with the first game that has any.

import { storageGet, storageSet } from '../chess';

export const COLUMNS = [
  { id: 'id', label: 'Number', head: '#', sort: '', num: true },
  { id: 'white', label: 'White', head: 'White', sort: 'white' },
  { id: 'white_elo', label: 'White’s rating', head: 'Elo', sort: 'white_elo', num: true },
  { id: 'black', label: 'Black', head: 'Black', sort: 'black' },
  { id: 'black_elo', label: 'Black’s rating', head: 'Elo', sort: 'black_elo', num: true },
  { id: 'result', label: 'Result', head: 'Result', sort: 'result' },
  { id: 'date', label: 'Date', head: 'Date', sort: 'date' },
  { id: 'event', label: 'Event', head: 'Event', sort: 'event' },
  { id: 'site', label: 'Place', head: 'Place', sort: 'site' },
  { id: 'round', label: 'Round', head: 'Round', sort: 'round' },
  { id: 'eco', label: 'ECO code', head: 'ECO', sort: 'eco' },
  { id: 'moves', label: 'Number of moves', head: 'Moves', sort: 'moves', num: true },
  { id: 'stars', label: 'Stars', head: 'Stars', sort: 'stars' },
  { id: 'labels', label: 'Tags', head: 'Tags', sort: null },
] as const satisfies readonly { id: string; label: string; head: string; sort: string | null; num?: boolean }[];

export type ColumnId = (typeof COLUMNS)[number]['id'];
export const columnInfo = (id: ColumnId): { id: ColumnId; label: string; head: string; sort: string | null; num?: boolean } => COLUMNS.find((c) => c.id === id)!;

export const USUAL: readonly ColumnId[] = ['id', 'white', 'white_elo', 'black', 'black_elo', 'result', 'date', 'event', 'eco', 'moves'];

const KEY = 'sq.columns';
const KNOWN = new Set<string>(COLUMNS.map((c) => c.id));

/** What was kept, without columns this version does not have; null when no choice was made. */
export function cleanColumns(raw: unknown): ColumnId[] | null {
  if (!Array.isArray(raw)) return null;
  const ids = [...new Set(raw)].filter((x): x is ColumnId => typeof x === 'string' && KNOWN.has(x));
  return ids.length ? ids : null;
}

export const loadColumns = (): ColumnId[] | null => cleanColumns(storageGet<unknown>(KEY, null));

/** Keeps the choice; null goes back to the usual columns. */
export const saveColumns = (ids: ColumnId[] | null): void => storageSet(KEY, ids);

/** The columns to show for these games. */
export function shownColumns(chosen: ColumnId[] | null, games: { eco?: string | null; stars?: number; labels?: string[] }[]): ColumnId[] {
  if (chosen) return chosen;
  // A column that would be empty all the way down only takes room.
  const out = USUAL.filter((id) => id !== 'eco' || !games.length || games.some((g) => g.eco));
  if (games.some((g) => g.stars)) out.push('stars');
  if (games.some((g) => g.labels?.length)) out.push('labels');
  return out;
}

/** The list with a column shown or not; one always stays. A new one goes where it usually stands. */
export function toggled(ids: ColumnId[], id: ColumnId): ColumnId[] {
  if (ids.includes(id)) return ids.length > 1 ? ids.filter((x) => x !== id) : ids;
  const order = COLUMNS.map((c) => c.id) as ColumnId[];
  const at = ids.findIndex((x) => order.indexOf(x) > order.indexOf(id));
  return at < 0 ? [...ids, id] : [...ids.slice(0, at), id, ...ids.slice(at)];
}

/** The list with a column one place further left (-1) or right (1). */
export function moved(ids: ColumnId[], id: ColumnId, by: -1 | 1): ColumnId[] {
  const from = ids.indexOf(id);
  const to = from + by;
  if (from < 0 || to < 0 || to >= ids.length) return ids;
  const out = [...ids];
  [out[from], out[to]] = [out[to], out[from]];
  return out;
}
