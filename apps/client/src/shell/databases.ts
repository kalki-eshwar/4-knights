// The databases this device knows about. The backend keeps one database
// open at a time (the main database: the one the search, the opening tree
// and the games list read); this list remembers the others so one click
// switches to them. It also keeps what the user chose for each: a name of
// their own and a kind, which sets its icon (a repertoire, a Lichess
// archive, a set of tactics, favourites...).

import { storageGet, storageSet } from '../chess';
import type { RName } from '../components/Art';
import type { DbInfo } from '../types';

export type DbKind = 'general' | 'mine' | 'favourites' | 'repertoire' | 'tactics' | 'lichess' | 'masters' | 'reference' | 'study' | 'engine' | 'endgames' | 'opponents';

export interface KindInfo {
  id: DbKind;
  label: string;
  icon: RName;
  about: string;
}

/** The kinds of database, in the order they are offered. */
export const KINDS: readonly KindInfo[] = [
  { id: 'general', label: 'Games', icon: 'database', about: 'Any collection of games.' },
  { id: 'mine', label: 'My games', icon: 'user', about: 'The games you have played.' },
  { id: 'favourites', label: 'Favourites', icon: 'star', about: 'Games you want to keep close.' },
  { id: 'repertoire', label: 'Repertoire', icon: 'book', about: 'Your opening lines and model games.' },
  { id: 'tactics', label: 'Tactics', icon: 'target', about: 'Positions with a tactic to find, with the solution as the moves.' },
  { id: 'lichess', label: 'Lichess', icon: 'knight', about: 'Your games played on lichess.org.' },
  { id: 'masters', label: 'Masters', icon: 'trophy', about: 'Games of strong players.' },
  { id: 'reference', label: 'Reference', icon: 'globe', about: 'Large collections to look things up in.' },
  { id: 'study', label: 'Study', icon: 'pen', about: 'Games you are working through or annotating.' },
  { id: 'endgames', label: 'Endgames', icon: 'chart', about: 'Endgame studies and practice positions.' },
  { id: 'opponents', label: 'Opponents', icon: 'users', about: 'Games of the players you prepare for.' },
  { id: 'engine', label: 'Engine games', icon: 'computer', about: 'Games played against engines.' },
];

const KIND_IDS = new Set<string>(KINDS.map((k) => k.id));
export const isKind = (x: unknown): x is DbKind => typeof x === 'string' && KIND_IDS.has(x);
export const kindInfo = (k: DbKind | undefined): KindInfo => KINDS.find((x) => x.id === k) ?? KINDS[0];

export interface KnownDb {
  path: string;
  /** The name the folder or the program gives it. */
  name: string;
  /** The name the user gave it, if any. */
  label?: string;
  /** What the user said it is for; sets its icon. */
  kind?: DbKind;
  /** Size when it was last open. */
  games: number;
  years: string;
  /** When it was last open (ms since 1970). */
  seen: number;
}

const KEY = 'sq.databases';

/** The databases that come with the program, which have a kind from the start. */
const BUILT_IN_KINDS: Record<string, DbKind> = {
  'Masters Chess Database': 'masters',
  'Open Chess Database': 'reference',
};

/** The name to show for a database. */
export const nameOf = (d: Pick<KnownDb, 'name' | 'label'>): string => d.label?.trim() || d.name.replace(/\.sqdb$/i, '') || d.name;

/** The kind of a database: the one chosen, or what a built-in one is. */
export const kindOf = (d: Pick<KnownDb, 'name' | 'kind'>): DbKind => d.kind ?? BUILT_IN_KINDS[d.name] ?? 'general';

/** The longest name a database is given. */
export const MAX_NAME = 60;

/** A name as the user typed it, cleaned up; null when nothing is left. */
export function cleanName(text: string): string | null {
  // eslint-disable-next-line no-control-regex
  const t = text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME).trim();
  return t || null;
}

export function loadKnown(): KnownDb[] {
  const raw = storageGet<unknown>(KEY, []);
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((d): d is KnownDb => !!d && typeof d.path === 'string' && typeof d.name === 'string' && typeof d.games === 'number')
    .map((d) => ({ ...d, label: typeof d.label === 'string' && d.label.trim() ? d.label : undefined, kind: isKind(d.kind) ? d.kind : undefined }));
}

/** The list with `db` added or refreshed, newest first. What the user chose for it is kept. */
export function remember(list: KnownDb[], db: DbInfo, now = Date.now()): KnownDb[] {
  const years = db.first_year ? (db.first_year === db.last_year ? `${db.first_year}` : `${db.first_year}–${db.last_year ?? ''}`) : '';
  const before = list.find((d) => d.path === db.path);
  // A name stored in the database itself is the one it has everywhere.
  const entry: KnownDb = { path: db.path, name: db.name, label: db.named ? undefined : before?.label, kind: before?.kind, games: db.games, years, seen: now };
  const next = [entry, ...list.filter((d) => d.path !== db.path)];
  storageSet(KEY, next);
  return next;
}

/** The list with the name and kind of one database changed; an empty name goes back to the default. */
export function edit(list: KnownDb[], path: string, change: { label?: string | null; kind?: DbKind }): KnownDb[] {
  const next = list.map((d) => {
    if (d.path !== path) return d;
    const out = { ...d };
    if (change.label !== undefined) out.label = change.label === null ? undefined : (cleanName(change.label) ?? undefined);
    if (change.kind !== undefined) out.kind = change.kind;
    return out;
  });
  storageSet(KEY, next);
  return next;
}

/** The list after a database was renamed: `db` in the place of the one that was at `from`, with the kind it had. */
export function moved(list: KnownDb[], from: string, db: DbInfo): KnownDb[] {
  const old = list.find((d) => d.path === from);
  const next = list
    .filter((d) => d.path === from || d.path !== db.path)
    .map((d) => (d === old ? { ...d, path: db.path, name: db.name, label: undefined, kind: kindOf(d) } : d));
  storageSet(KEY, next);
  return next;
}

/** The name of the folder at `path`, without the ending the program gives it. */
export const folderOf = (path: string): string => (path.split(/[\\/]/).filter(Boolean).pop() ?? path).replace(/\.sqdb$/i, '');

/** Whether a folder is called what its database is, give or take spaces, dashes and case ("my-games" and "My games"). */
export function folderMatches(path: string, name: string): boolean {
  const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  return plain(folderOf(path)) === plain(name);
}

export function forget(list: KnownDb[], path: string): KnownDb[] {
  const next = list.filter((d) => d.path !== path);
  storageSet(KEY, next);
  return next;
}

/** A database's summary with the name the user gave it. */
export function named(db: DbInfo | null, list: KnownDb[]): DbInfo | null {
  if (!db) return db;
  const k = list.find((d) => d.path === db.path);
  return { ...db, name: nameOf({ name: db.name, label: db.named ? undefined : k?.label }) };
}
