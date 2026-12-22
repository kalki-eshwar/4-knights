// A player's public games from lichess.org or chess.com, as PGN. Both sites
// give them to anyone; nothing about the user is sent but the name asked for.

import { call, inNativeApp } from '../api';
import type { DbInfo, ImportReport } from '../types';
import type { DbKind } from './databases';
import { userGames } from './lichess';

export type Site = 'lichess' | 'chesscom';
export const SITES: { id: Site; label: string }[] = [
  { id: 'lichess', label: 'Lichess' },
  { id: 'chesscom', label: 'Chess.com' },
];

/** How many games a PGN text has. */
const gamesIn = (pgn: string): number => (pgn.match(/^\[Event /gm) ?? []).length;

/** A page of a player's games: `<user>/games/archives` or `<user>/games/<year>/<month>/pgn`. */
async function chessCom(path: string): Promise<string> {
  let r: { status: number; body: string };
  try {
    if (inNativeApp) {
      // Chess.com turns web views away; the app asks by its own name.
      const { invoke } = await import('@tauri-apps/api/core');
      r = await invoke<{ status: number; body: string }>('chesscom_games', { path });
    } else {
      const answer = await fetch(`https://api.chess.com/pub/player/${path}`, { credentials: 'omit' });
      r = { status: answer.status, body: await answer.text() };
    }
  } catch {
    throw new Error(
      inNativeApp ? 'Could not reach chess.com. Check the internet connection.' : 'Could not reach chess.com. It turns some browsers away; the installed app can fetch these games.',
    );
  }
  if (r.status === 404 && path.endsWith('/archives')) throw new Error('There is no Chess.com player with that name.');
  if (r.status === 429) throw new Error('Chess.com asks for a pause. Try again in a minute.');
  if (r.status !== 200) throw new Error(`Chess.com answered ${r.status}.`);
  return r.body;
}

/** The latest `max` games or a little more: Chess.com gives them a month at a time. */
async function chessComGames(name: string, max: number, onProgress?: (games: number) => void): Promise<string> {
  const user = name.trim();
  if (!/^[A-Za-z0-9_-]{2,30}$/.test(user)) throw new Error('That is not a Chess.com user name.');
  const base = `${user.toLowerCase()}/games`;
  const listed = (JSON.parse(await chessCom(`${base}/archives`)) as { archives?: unknown }).archives;
  // Only the month is taken from the answer, never an address.
  const months = (Array.isArray(listed) ? listed : []).flatMap((u) => /\/games\/(\d{4}\/\d{2})$/.exec(String(u))?.[1] ?? []).reverse();
  let games = 0;
  const parts: string[] = [];
  for (const month of months) {
    const pgn = await chessCom(`${base}/${month}/pgn`);
    if (pgn.trim()) parts.push(pgn.trim());
    games += gamesIn(pgn);
    onProgress?.(games);
    if (games >= max) break;
  }
  return parts.join('\n\n');
}

/** The latest public games of a player, as PGN. */
export async function playerGames(site: Site, name: string, max: number, onProgress?: (games: number) => void): Promise<string> {
  const pgn = site === 'lichess' ? await userGames(name, max, undefined, (text) => onProgress?.(gamesIn(text))) : await chessComGames(name, max, onProgress);
  if (gamesIn(pgn) === 0) throw new Error(`${name.trim()} has no public games there.`);
  return pgn;
}

/** The databases such games can go to, with the folder each has. */
export const DESTINATIONS = {
  mine: { label: 'My games', folder: 'my-games', kind: 'mine' },
  opponents: { label: 'Opponents', folder: 'opponents', kind: 'opponents' },
} as const satisfies Record<string, { label: string; folder: string; kind: DbKind }>;
export type Destination = keyof typeof DESTINATIONS;

interface Shell {
  known: { path: string; kind?: DbKind }[];
  addKnownDatabase: (info: DbInfo, defaults?: { label?: string; kind?: DbKind }) => void;
  databaseChanged: (d: DbInfo) => void;
}

/** Fetches a player's games into one of the user's own databases, which is made if there is none. */
export async function fetchInto(
  shell: Shell,
  to: Destination,
  site: Site,
  name: string,
  max: number,
  onProgress?: (text: string) => void,
): Promise<ImportReport> {
  onProgress?.('Fetching the games…');
  const pgn = await playerGames(site, name, max, (n) => onProgress?.(`Fetching the games… ${n.toLocaleString()} so far`));
  onProgress?.('Saving the games…');
  const d = DESTINATIONS[to];
  const path = shell.known.find((k) => k.kind === d.kind)?.path ?? (await call<string>('own_database_path', { name: d.folder }));
  const r = await call<ImportReport>('import_pgn_text_into', { path, name: `${site}-${name.trim()}.pgn`, text: pgn, sync: true });
  shell.addKnownDatabase(r.database, { label: d.label, kind: d.kind });
  shell.databaseChanged(r.database);
  return r;
}
