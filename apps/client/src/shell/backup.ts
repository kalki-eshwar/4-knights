// One file with everything of the user's: the repertoire, training progress,
// opponents, notes, books and settings on this device, and the games they
// choose: whole databases, or only those with stars or a tag. Sign-ins are
// never in it, nor what only makes sense on this computer.

import { call } from '../api';
import type { DbInfo, ImportReport } from '../types';
import { DESTINATIONS } from './onlineGames';
import { isKind, kindOf, nameOf, type DbKind, type KnownDb } from './databases';

export interface Backup {
  format: '4knights-backup';
  /** 2 when it has databases that versions before 0.22 do not know what to do with. */
  version: 1 | 2;
  /** When it was made, as an ISO date. */
  made: string;
  /** What local storage has, by key. */
  data: Record<string, string>;
  /** The user's own databases; `path` is where each was, as opponents and notes refer to it. */
  games: { kind: DbKind; label: string; path: string; games: number; pgn: string }[];
}

/** Sign-ins, folders and programs of this computer, and passing state. */
const LEFT_OUT = [/^sq\.play\.game$/, /token/i, /^sq\.databases$/, /^sq\.lastdb$/, /^sq\.syzygy$/, /^sq\.engines$/, /^sq\.engine\.(use|shown)$/, /^sq\.engine\.opts$/, /^sq\.updates\./, /^sq\.content\./, /^sq\.weekly$/, /^sq\.backup\./, /^sq\.tabs/, /^sq\.lichess\.(reached|synced)$/, /^sq\.online\./, /^sq\.account/, /^sq\.shares$/];

/** Whether what is stored under `key` belongs in a backup. */
export const inBackup = (key: string): boolean => key.startsWith('sq.') && !LEFT_OUT.some((r) => r.test(key));

const OWN: { kind: DbKind; label: string; folder: string }[] = [DESTINATIONS.mine, { label: 'Lichess', folder: 'lichess', kind: 'lichess' }, DESTINATIONS.opponents];

/** Which games of a database go into a backup. */
export interface Choice {
  on: boolean;
  /** Only games with a star or more. */
  starred?: boolean;
  /** Only games with this tag. */
  label?: string;
}
/** The user's choices, by database folder. */
export type Choices = Record<string, Choice>;
const CHOICES = 'sq.backup.choices';

export function loadChoices(storage: Pick<Storage, 'getItem'> = localStorage): Choices {
  try {
    const raw = JSON.parse(storage.getItem(CHOICES) ?? '{}') as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    return Object.fromEntries(Object.entries(raw as Choices).filter(([, c]) => !!c && typeof c.on === 'boolean'));
  } catch {
    return {};
  }
}
export const saveChoices = (c: Choices, storage: Pick<Storage, 'setItem'> = localStorage) => storage.setItem(CHOICES, JSON.stringify(c));

/** Collections anybody can get again, and games that Lichess keeps, are left out until the user says otherwise. */
const ELSEWHERE: DbKind[] = ['masters', 'reference', 'lichess'];
export const choiceOf = (d: KnownDb, c: Choices): Choice => c[d.path] ?? { on: !ELSEWHERE.includes(kindOf(d)) && !(d.games > 50_000) };

/** Makes the backup; `skipped` names the databases too large for it. */
export async function makeBackup(known: KnownDb[], choices: Choices = {}, storage: Storage = localStorage, now = new Date()): Promise<{ backup: Backup; skipped: string[] }> {
  const data: Record<string, string> = {};
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)!;
    if (inBackup(key)) data[key] = storage.getItem(key)!;
  }
  const games: Backup['games'] = [];
  const skipped: string[] = [];
  for (const db of known) {
    const c = choiceOf(db, choices);
    if (!c.on) continue;
    const kind = kindOf(db);
    const r = await call<{ games: number; pgn: string | null }>('database_pgn', { path: db.path, ...(c.starred ? { min_stars: 1 } : {}), ...(c.label ? { label: c.label } : {}) });
    if (r.pgn === null) skipped.push(nameOf(db));
    else if (r.games > 0) games.push({ kind, label: nameOf(db), path: db.path, games: r.games, pgn: r.pgn });
  }
  const plain = games.every((g, i) => OWN.some((o) => o.kind === g.kind) && games.findIndex((x) => x.kind === g.kind) === i);
  return { backup: { format: '4knights-backup', version: plain ? 1 : 2, made: now.toISOString(), data, games }, skipped };
}

/** The backup in a file's text; throws, in words for the user, when it is not one. */
export function readBackup(text: string): Backup {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('This file is not a 4Knights backup.');
  }
  const b = raw as Partial<Backup> | null;
  if (!b || typeof b !== 'object' || b.format !== '4knights-backup' || typeof b.data !== 'object' || b.data === null || !Array.isArray(b.games)) {
    throw new Error('This file is not a 4Knights backup.');
  }
  if (b.version !== 1 && b.version !== 2) throw new Error('This backup was made by a newer version of 4Knights. Update the app first.');
  return {
    format: '4knights-backup',
    version: b.version,
    made: typeof b.made === 'string' ? b.made : '',
    // A file from elsewhere cannot put a sign-in or a program's path in place.
    data: Object.fromEntries(Object.entries(b.data).filter(([k, v]) => inBackup(k) && typeof v === 'string')),
    games: b.games.filter((g) => !!g && isKind(g.kind) && typeof g.label === 'string' && typeof g.pgn === 'string' && typeof g.games === 'number' && typeof g.path === 'string'),
  };
}

const lengthOf = (json: string | undefined | null): number => {
  try {
    const v: unknown = JSON.parse(json ?? '[]');
    return Array.isArray(v) ? v.length : 0;
  } catch {
    return 0;
  }
};

/** What a backup holds, for the user to see before it is put in place. */
export const summary = (b: Backup) => ({
  lines: lengthOf(b.data['sq.repertoire']),
  opponents: lengthOf(b.data['sq.opponents']),
  games: b.games.reduce((n, g) => n + g.games, 0),
});

interface Shell {
  known: KnownDb[];
  addKnownDatabase: (info: DbInfo, defaults?: { label?: string; kind?: DbKind }) => void;
}

/** A folder of its own for a database called `label`. */
async function freeFolder(label: string, known: KnownDb[]): Promise<string> {
  const plain = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'games';
  for (let n = 1; ; n++) {
    const path = await call<string>('own_database_path', { name: n === 1 ? plain : `${plain}-${n}` });
    if (!known.some((k) => k.path === path)) return path;
  }
}

/**
 * Puts a backup in place. Games are added to the databases there are (those
 * already in them are skipped) and nothing is deleted from them; settings,
 * repertoire and progress in the backup take the place of those here. The
 * page has to be loaded again after it.
 */
export async function restoreBackup(b: Backup, shell: Shell, storage: Storage = localStorage): Promise<void> {
  const data = { ...b.data };
  for (const g of b.games) {
    const own = OWN.find((o) => o.kind === g.kind) ?? { kind: g.kind, label: g.label.slice(0, 60) || 'Games', folder: null };
    const path = own.folder
      ? (shell.known.find((k) => k.kind === g.kind)?.path ?? (await call<string>('own_database_path', { name: own.folder })))
      : (shell.known.find((k) => kindOf(k) === g.kind && nameOf(k) === g.label)?.path ?? (await freeFolder(own.label, shell.known)));
    const r = await call<ImportReport>('import_pgn_text_into', { path, name: 'backup.pgn', text: g.pgn, sync: true });
    shell.addKnownDatabase(r.database, { label: own.label, kind: own.kind });
    // What refers to the database by its folder on the other computer now means this one.
    if (g.path && g.path !== r.database.path) {
      for (const [k, v] of Object.entries(data)) data[k] = v.replaceAll(JSON.stringify(g.path), JSON.stringify(r.database.path));
    }
  }
  const before = new Map(Object.keys(data).map((k) => [k, storage.getItem(k)]));
  try {
    for (const [k, v] of Object.entries(data)) storage.setItem(k, v);
  } catch {
    // Too much for this device: back to how it was, rather than half of each.
    for (const [k, v] of before) v === null ? storage.removeItem(k) : storage.setItem(k, v);
    throw new Error('There is not enough room on this device for the settings in this backup. The games were added; the rest is as it was.');
  }
}
