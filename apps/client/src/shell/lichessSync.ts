// Keeping the games played on Lichess in a database of their own, named
// "Lichess". It can be turned off in Settings. Games played in the app are
// saved when they end; the games played elsewhere on the account come with
// "Sync now" and once each time the Lichess screen is opened.

import { call } from '../api';
import { storageGet, storageSet } from '../chess';
import type { DbInfo, ImportReport } from '../types';
import type { DbKind, KnownDb } from './databases';
import { publicGame, unfinishedGames, userGames } from './lichess';
import { getPrefs } from './prefs';

/** What this needs of the app around it. */
interface Shell {
  known: KnownDb[];
  db: DbInfo | null;
  setDb: (db: DbInfo) => void;
  addKnownDatabase: (info: DbInfo, defaults?: { label?: string; kind?: DbKind }) => void;
}

/** The name the database has. */
export const LICHESS_DB_NAME = 'Lichess';

/** How many games the first sync fetches (later ones fetch what is new). */
export const FIRST_SYNC = 300;
/** The most asked for at a time; a sync asks again until it has everything. */
export const MAX_SYNC = 1000;
/** How far back the first sync goes that finds only the time of an earlier one. */
const LOOK_BACK = 30 * 24 * 3600 * 1000;

const SYNCED = 'sq.lichess.synced';

/** When each account was last synced (ms since 1970). */
function loadSynced(): Record<string, number> {
  const raw = storageGet<unknown>(SYNCED, {});
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw).filter(([, v]) => typeof v === 'number' && Number.isFinite(v))) as Record<string, number>;
}
export const lastSynced = (user: string): number | null => loadSynced()[user.toLowerCase()] ?? null;
export function markSynced(user: string, at: number) {
  storageSet(SYNCED, { ...loadSynced(), [user.toLowerCase()]: at });
}

/** How far the sync of an account has come. */
interface Reached {
  /** The start of the newest game brought in (ms since 1970). */
  from?: number;
  /** The ids of the games that were still being played. */
  unfinished: string[];
}
const REACHED = 'sq.lichess.reached';

function allReached(): Record<string, unknown> {
  const raw = storageGet<unknown>(REACHED, {});
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}
function loadReached(user: string): Reached {
  const r = (allReached()[user.toLowerCase()] ?? {}) as Partial<Reached>;
  return {
    from: typeof r.from === 'number' && Number.isFinite(r.from) ? r.from : undefined,
    unfinished: Array.isArray(r.unfinished) ? r.unfinished.filter((x) => typeof x === 'string') : [],
  };
}
const saveReached = (user: string, r: Reached) => storageSet(REACHED, { ...allReached(), [user.toLowerCase()]: r });

export const syncEnabled = (): boolean => getPrefs().lichessSync;

/** How many games a PGN text has. */
export const countGames = (pgn: string): number => (pgn.match(/^\[Event /gm) ?? []).length;

/** The folder of the Lichess database: the one marked as such, or the program's own folder for it. */
export async function lichessDatabasePath(shell: Pick<Shell, 'known'>): Promise<string> {
  const marked = shell.known.find((d) => d.kind === 'lichess');
  return marked ? marked.path : call<string>('own_database_path', { name: 'lichess' });
}

/** Adds games (PGN text) to the Lichess database, which is made if there is none. Does nothing when sync is off. */
export async function archive(shell: Shell, pgn: string, name: string): Promise<ImportReport | null> {
  if (!syncEnabled() || !pgn.trim()) return null;
  const path = await lichessDatabasePath(shell);
  const r = await call<ImportReport>('import_pgn_text_into', { path, name, text: pgn, sync: true });
  shell.addKnownDatabase(r.database, { label: LICHESS_DB_NAME, kind: 'lichess' });
  // Opened right now, it shows the new games at once.
  if (shell.db?.path === r.database.path) shell.setDb(r.database);
  return r;
}

/** When each game in a PGN text from Lichess started (ms since 1970, to the second). */
export function startTimes(pgn: string): number[] {
  return [...pgn.matchAll(/^\[UTCDate "(\d{4})\.(\d\d)\.(\d\d)"\]\s*^\[UTCTime "(\d\d):(\d\d):(\d\d)"\]/gm)].map(([, y, mo, d, h, mi, s]) => Date.UTC(+y, +mo - 1, +d, +h, +mi, +s));
}

/** The ids of the games in a PGN text from Lichess. */
export const gameIds = (pgn: string): string[] => [...pgn.matchAll(/^\[Site "https:\/\/lichess\.org\/(\w{8})/gm)].map((m) => m[1]);

/** Adds up what several imports did. */
const together = (a: ImportReport | null, b: ImportReport): ImportReport =>
  a ? { ...b, games: a.games + b.games, duplicates: a.duplicates + b.duplicates, errors: a.errors + b.errors, seconds: a.seconds + b.seconds } : b;

/**
 * Brings in the games of `user` that are not in the Lichess database yet.
 *
 * Lichess lists games by when they started, so two kinds would be missed by
 * asking only for what is newer than the last sync: games that were still
 * being played then, which are remembered and fetched by their id once they
 * end, and those past the first page, so pages are read until none is left.
 * What was reached is kept after every page: a sync that fails part of the
 * way goes on from there. Games fetched twice are skipped by the import.
 */
export async function syncGames(shell: Shell, user: string, now = Date.now()): Promise<ImportReport | null> {
  if (!syncEnabled()) return null;
  let total: ImportReport | null = null;
  /** Adds games to the database; false if sync was turned off meanwhile. */
  const add = async (pgn: string): Promise<boolean> => {
    if (!pgn.trim()) return true;
    const r = await archive(shell, pgn, `lichess-${user}.pgn`);
    if (r) total = together(total, r);
    return r !== null;
  };

  const reached = loadReached(user);
  const unfinished = gameIds(await unfinishedGames(user));
  for (const id of reached.unfinished.filter((g) => !unfinished.includes(g))) {
    const pgn = await publicGame(id);
    // Without a result it was aborted.
    if (pgn && !/^\[Result "\*"\]/m.test(pgn) && !(await add(pgn))) return total;
  }

  // A sync made before this was remembered may have missed games: look back a while.
  const last = lastSynced(user);
  let from = reached.from ?? (last === null ? undefined : last - LOOK_BACK);
  saveReached(user, { from: reached.from, unfinished });
  for (;;) {
    const pgn = await userGames(user, from === undefined ? FIRST_SYNC : MAX_SYNC, from);
    if (!(await add(pgn))) return total;
    const newest = startTimes(pgn).reduce((a, b) => Math.max(a, b), from ?? 0);
    if (newest > 0) saveReached(user, { from: newest, unfinished });
    // The first sync brings the latest games only; later ones, everything since.
    if (from === undefined || countGames(pgn) < MAX_SYNC || newest <= from) break;
    from = newest;
  }
  markSynced(user, now);
  return total;
}
