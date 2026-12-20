// The databases this device knows about. The backend keeps one database
// open at a time (the main database: the one the search, the opening tree
// and the games list read); this list remembers the others so one click
// switches to them.

import { storageGet, storageSet } from '../chess';
import type { DbInfo } from '../types';

export interface KnownDb {
  path: string;
  name: string;
  /** Size when it was last open. */
  games: number;
  years: string;
  /** When it was last open (ms since 1970). */
  seen: number;
}

const KEY = 'sq.databases';

export function loadKnown(): KnownDb[] {
  const raw = storageGet<unknown>(KEY, []);
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (d): d is KnownDb => !!d && typeof d.path === 'string' && typeof d.name === 'string' && typeof d.games === 'number',
  );
}

/** The list with `db` added or refreshed, newest first. */
export function remember(list: KnownDb[], db: DbInfo, now = Date.now()): KnownDb[] {
  const years = db.first_year ? (db.first_year === db.last_year ? `${db.first_year}` : `${db.first_year}–${db.last_year ?? ''}`) : '';
  const entry: KnownDb = { path: db.path, name: db.name, games: db.games, years, seen: now };
  const next = [entry, ...list.filter((d) => d.path !== db.path)];
  storageSet(KEY, next);
  return next;
}

export function forget(list: KnownDb[], path: string): KnownDb[] {
  const next = list.filter((d) => d.path !== path);
  storageSet(KEY, next);
  return next;
}
