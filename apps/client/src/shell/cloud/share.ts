// Sharing a database with a link. What is shared is a copy: the games as they
// are now, locked with a key made for it and kept with the account's files.
// The key is in the link, after the #, which is never sent to a server: the
// server hands out a file that it cannot read, to whoever has the link.
//
//   https://4knights.example/#share=<the share's name>.<its key>

import { storageGet, storageSet } from '../../chess';
import { cleanName } from '../databases';
import { random, sealWith, toHex, unsealWith } from './crypto';
import { CloudError, type CloudServer } from './server';

export interface Share {
  /** What the server calls the share, and the file. */
  id: string;
  file: string;
  /** The key, as it is in the link. */
  key: string;
  name: string;
  games: number;
  /** When it was last sent, in ms. */
  made: number;
  /** The database here that it is a copy of. */
  path: string;
  /** The account that shares it: several people may use one computer. */
  by: string;
}

/** What is in the file. */
interface Contents {
  v: 1;
  name: string;
  games: number;
  pgn: string;
}

export type Opened = Pick<Contents, 'name' | 'games' | 'pgn'>;

/** The server takes files up to this size. */
const LARGEST = 32_000_000;
/** The most text a shared file may unpack to; what is exported is at most 100 MB. */
const MOST_TEXT = 220_000_000;
const BOUND = '4knights share v1';
const DAMAGED = 'The link is not complete, or the shared file is damaged.';
const LINK = /[#&?]share=([0-9A-Za-z]{24})\.([\w-]{43})(?![\w-])/;

const toText = (b: Uint8Array): string => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromText = (s: string): Uint8Array => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const keyFrom = (key: string): Promise<CryptoKey> => crypto.subtle.importKey('raw', fromText(key), 'AES-GCM', false, ['encrypt', 'decrypt']);

export const linkOf = (site: string, s: Pick<Share, 'id' | 'key'>): string => `${site}/#share=${s.id}.${s.key}`;

/** The share a link (or a text with one in it) is about; null when there is none. */
export function readLink(text: string): { id: string; key: string; site: string | null } | null {
  const m = LINK.exec(text);
  if (!m) return null;
  const at = /https?:\/\/[^\s/#?]+(?=[/#?]*[#&?]share=)/.exec(text);
  return { id: m[1], key: m[2], site: at ? at[0].toLowerCase() : null };
}

// ---- What this account shares ----

const KEY = 'sq.shares';

const isShare = (x: unknown): x is Share => {
  const s = x as Share | null;
  return !!s && typeof s === 'object' && [s.id, s.file, s.key, s.name, s.path, s.by].every((t) => typeof t === 'string') && Number.isFinite(s.games) && Number.isFinite(s.made);
};
/** By name, not in a list: two devices that share something at once do not lose either. */
const read = (): Record<string, Share> => Object.fromEntries(Object.entries(storageGet<Record<string, unknown>>(KEY, {})).filter(([id, s]) => isShare(s) && s.id === id)) as Record<string, Share>;
const listeners = new Set<() => void>();
let list: Share[] | null = null;
function keep(change: (all: Record<string, Share>) => void) {
  const all = read();
  change(all);
  storageSet(KEY, all);
  list = null;
  listeners.forEach((l) => l());
}
/** The newest first. */
export const myShares = (): Share[] => (list ??= Object.values(read()).sort((a, b) => b.made - a.made));
export function subscribeShares(l: () => void): () => void {
  listeners.add(l);
  return () => void listeners.delete(l);
}

type Server = Pick<CloudServer, 'put' | 'share' | 'shares' | 'shared' | 'remove'>;

/** Sends a copy of a database. One that is shared already keeps its link, which then gives the new copy. */
export async function shareDatabase(
  server: Server,
  db: { path: string; name: string; by: string },
  pgnOf: (path: string) => Promise<{ games: number; pgn: string | null }>,
  now = Date.now(),
): Promise<Share> {
  const { games, pgn } = await pgnOf(db.path);
  if (!games) throw new Error('There are no games in it to share.');
  const tooLarge = () => new Error('This database is too large to share. Copy the games to share into one of their own.');
  if (pgn === null) throw tooLarge();
  const was = myShares().find((s) => s.path === db.path && s.by === db.by);
  // The key goes with the link, so both stay or both are new.
  const there = was ? (await server.shares()).find((s) => s.id === was.id) : undefined;
  const key = was && there ? was.key : toText(random(32));
  const file = was && there ? was.file : toHex(random(16));
  const sealed = await sealWith(await keyFrom(key), BOUND, { v: 1, name: db.name, games, pgn } satisfies Contents);
  if (sealed.length > LARGEST) throw tooLarge();
  await server.put(file, there?.file.version ?? 0, sealed);
  const id = await server.share(file);
  const share: Share = { id, file, key, name: db.name, games, made: now, path: db.path, by: db.by };
  keep((all) => {
    if (was && was.id !== id) delete all[was.id];
    all[id] = share;
  });
  return share;
}

/** Ends a share: the link gives nothing from then on. */
export async function stopSharing(server: Server, id: string): Promise<void> {
  for (let tries = 0; ; tries++) {
    const there = (await server.shares()).find((s) => s.id === id);
    if (!there) break;
    try {
      await server.remove(there.file.id, there.file.version);
      break;
    } catch (e) {
      // Another device sent a new copy just now.
      if (!(e instanceof CloudError) || e.status !== 409 || tries >= 3) throw e;
    }
  }
  keep((all) => delete all[id]);
}

/** The databases moved: a share stays that of its database. */
export function shareMoved(from: string, to: string) {
  if (!myShares().some((s) => s.path === from)) return;
  keep((all) => {
    for (const s of Object.values(all)) if (s.path === from) all[s.id] = { ...s, path: to };
  });
}

/** Fetches and unlocks what somebody shared. It comes from a stranger, so nothing about it is taken for granted. */
export async function openShare(server: Pick<Server, 'shared'>, link: { id: string; key: string }): Promise<Opened> {
  const sealed = await server.shared(link.id);
  const got = await unsealWith<Partial<Contents> | null>(await keyFrom(link.key), BOUND, sealed, DAMAGED, MOST_TEXT);
  if (got?.v !== 1) throw new Error(got && typeof got === 'object' && 'v' in got ? 'This was shared from a newer version of 4Knights. Update the app first.' : DAMAGED);
  if (typeof got.pgn !== 'string' || !got.pgn.trim()) throw new Error(DAMAGED);
  return { name: cleanName(typeof got.name === 'string' ? got.name : '') || 'Shared games', games: Number.isSafeInteger(got.games) && got.games! > 0 ? got.games! : 0, pgn: got.pgn };
}
