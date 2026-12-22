// Filters and sorting for a list of games: the choices on the Database screen
// and the shorter set on the analysis board's Games pane.

/** How a list can be ordered: the value the app understands, its name, and which way is the first click. */
export const SORTS: { key: string; label: string; first: 'asc' | 'desc' }[] = [
  { key: '', label: 'Order added', first: 'asc' },
  { key: 'elo', label: 'Rating (both players)', first: 'desc' },
  { key: 'white_elo', label: 'White rating', first: 'desc' },
  { key: 'black_elo', label: 'Black rating', first: 'desc' },
  { key: 'date', label: 'Date', first: 'desc' },
  { key: 'moves', label: 'Length', first: 'desc' },
  { key: 'white', label: 'White', first: 'asc' },
  { key: 'black', label: 'Black', first: 'asc' },
  { key: 'event', label: 'Event', first: 'asc' },
  { key: 'result', label: 'Result', first: 'asc' },
  { key: 'eco', label: 'ECO', first: 'asc' },
  { key: 'site', label: 'Place', first: 'asc' },
  { key: 'round', label: 'Round', first: 'asc' },
  { key: 'stars', label: 'Stars', first: 'desc' },
];

export interface PaneFilters {
  player: string;
  result: string;
  min_elo: string;
  year_from: string;
  year_to: string;
  sort: string;
  order: 'asc' | 'desc';
}

export const NO_FILTERS: PaneFilters = { player: '', result: '', min_elo: '', year_from: '', year_to: '', sort: '', order: 'asc' };

/** A whole number of at most 16 bits from a box, or undefined if empty or not one (the box is then ignored). */
function small(text: string): number | undefined {
  const s = text.trim();
  if (!/^\d+$/.test(s)) return undefined;
  const n = Number(s);
  return n <= 65535 ? n : undefined;
}

/** The search arguments the filters stand for (only what is set). */
export function filterQuery(f: PaneFilters): Record<string, unknown> {
  const q: Record<string, unknown> = {};
  if (f.player.trim()) q.player = f.player.trim();
  if (f.result) q.result = f.result;
  const elo = small(f.min_elo);
  if (elo !== undefined) q.min_elo = elo;
  const from = small(f.year_from);
  if (from !== undefined) q.year_from = from;
  const to = small(f.year_to);
  if (to !== undefined) q.year_to = to;
  if (f.sort) {
    q.sort = f.sort;
    q.descending = f.order === 'desc';
  }
  return q;
}

/** Whether any filter (not the order) narrows the list. */
export function filtersActive(f: PaneFilters): boolean {
  const q = filterQuery(f);
  return Object.keys(q).some((k) => k !== 'sort' && k !== 'descending');
}

/** The filters in a few words, for the line beside the button that opens them. */
export function describeFilters(f: PaneFilters): string {
  const parts: string[] = [];
  if (f.player.trim()) parts.push(f.player.trim());
  if (f.result) parts.push(f.result === '1/2-1/2' ? '½-½' : f.result);
  const elo = small(f.min_elo);
  if (elo !== undefined) parts.push(`${elo}+`);
  const from = small(f.year_from);
  const to = small(f.year_to);
  if (from !== undefined || to !== undefined) parts.push(`${from ?? ''}–${to ?? ''}`);
  const sort = SORTS.find((o) => o.key === f.sort);
  if (sort && sort.key) parts.push(`by ${sort.label.toLowerCase()} ${f.order === 'desc' ? '↓' : '↑'}`);
  return parts.join(' · ');
}
