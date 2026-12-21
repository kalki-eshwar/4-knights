// Keeping the games played on Lichess in a database of their own, named
// "Lichess". It can be turned off in Settings. Games played in the app are
// saved when they end; the games played elsewhere on the account come with
// "Sync now" and once each time the Lichess screen is opened.

import { call } from '../api';
import { storageGet, storageSet } from '../chess';
import type { Shell } from '../App';
import type { ImportReport } from '../types';
import { userGames } from './lichess';
import { getPrefs } from './prefs';

/** The name the database has. */
export const LICHESS_DB_NAME = 'Lichess';

/** How many games the first sync fetches (later ones fetch what is new). */
export const FIRST_SYNC = 300;
/** The most one sync fetches. */
export const MAX_SYNC = 1000;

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
  const r = await call<ImportReport>('import_pgn_text_into', { path, name, text: pgn });
  shell.addKnownDatabase(r.database, { label: LICHESS_DB_NAME, kind: 'lichess' });
  // Opened right now, it shows the new games at once.
  if (shell.db?.path === r.database.path) shell.setDb(r.database);
  return r;
}

/** Brings in the games of `user` that are not in the Lichess database yet. */
export async function syncGames(shell: Shell, user: string, now = Date.now()): Promise<ImportReport | null> {
  if (!syncEnabled()) return null;
  const since = lastSynced(user);
  const pgn = since ? await userGames(user, MAX_SYNC, since) : await userGames(user, FIRST_SYNC);
  const r = pgn.trim() ? await archive(shell, pgn, `lichess-${user}.pgn`) : null;
  // Only after it worked: a failed sync is tried again from the same point.
  markSynced(user, now);
  return r;
}
