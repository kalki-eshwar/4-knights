// Links to a game, a position, a game played online or one of a broadcast.
//
//   https://4knights.example/#game=1<the PGN, packed>&at=<half-moves>
//                            #position=<FEN, with _ for spaces>
//                            #online=<the game's id on that server>
//                            #broadcast=<tournament>.<round>.<game>, as Lichess calls them
//
// A game or position is in the link itself. What comes after the # is never
// sent to a server, and nothing has to be kept for the link to go on working.

import { through } from './cloud/crypto';

export type Linked =
  | { kind: 'game'; packed: string; at: number | null }
  | { kind: 'position'; fen: string }
  | { kind: 'online'; id: string; site: string | null }
  | { kind: 'broadcast'; tour: string; round: string; game: string };

/** Longer links are cut off by too many programs. */
const LONGEST = 12_000;
/** The most text a link may unpack to. */
const MOST_TEXT = 400_000;
const DAMAGED = 'The link is not complete.';

function toText(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 4096) s += String.fromCharCode(...b.subarray(i, i + 4096));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const fromText = (s: string): Uint8Array => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

async function pack(pgn: string): Promise<string> {
  const plain = new TextEncoder().encode(pgn);
  return typeof CompressionStream === 'undefined' ? `0${toText(plain)}` : `1${toText(await through(plain, new CompressionStream('gzip')))}`;
}

/** The PGN in the link of a game. */
export async function unpack(packed: string): Promise<string> {
  let bytes: Uint8Array;
  try {
    bytes = fromText(packed.slice(1));
    if (packed[0] === '1') {
      if (typeof DecompressionStream === 'undefined') throw new Error('old');
      bytes = await through(bytes, new DecompressionStream('gzip'), MOST_TEXT);
    } else if (packed[0] !== '0') throw new Error('unknown');
  } catch (e) {
    throw new Error((e as Error).message === 'old' ? 'This browser is too old to open the link.' : DAMAGED);
  }
  const text = new TextDecoder().decode(bytes);
  if (!text.trim()) throw new Error(DAMAGED);
  return text;
}

/**
 * The link of a game, opening after `at` half-moves. `plain` is the game
 * without comments and variations, for when it is too long with them.
 */
export async function gameLink(site: string, pgn: string, plain: string, at: number | null): Promise<{ link: string; whole: boolean }> {
  const end = at === null ? '' : `&at=${at}`;
  const link = async (text: string) => `${site}/#game=${await pack(text)}${end}`;
  const whole = await link(pgn);
  if (whole.length <= LONGEST) return { link: whole, whole: true };
  const short = await link(plain);
  if (short.length > LONGEST) throw new Error('This game is too long for a link. Save it as a PGN file and send that.');
  return { link: short, whole: false };
}
export const positionLink = (site: string, fen: string): string => `${site}/#position=${fen.trim().replace(/\s+/g, '_')}`;
export const onlineLink = (site: string, id: string): string => `${site}/#online=${id}`;
/** Null for a game that Lichess has no address for. `key` is where the game is on Lichess. */
export function broadcastLink(site: string, tour: string, round: string, key: string): string | null {
  const game = /^https?:\/\/.*\/(\w{8})\/?$/.exec(key)?.[1];
  return game && ID.test(tour) && ID.test(round) ? `${site}/#broadcast=${tour}.${round}.${game}` : null;
}
const ID = /^\w{8}$/;

/** What a link is about; null when it is none of these. The text must be the link and nothing else. */
export function readLinked(text: string): Linked | null {
  const t = text.trim();
  const m = /^(https?:\/\/[^\s/#?]+)?[/?]*#(game|position|online|broadcast)=([^\s&#]+)(?:&at=(\d{1,4}))?$/i.exec(t);
  if (!m) return null;
  const [, site, kind, value, at] = m;
  switch (kind.toLowerCase()) {
    case 'game':
      return /^[\w-]{2,}$/.test(value) ? { kind: 'game', packed: value, at: at === undefined ? null : Number(at) } : null;
    case 'position': {
      let fen = value;
      try {
        // Some programs write the slashes as %2F.
        fen = decodeURIComponent(value);
      } catch {
        // It is as it was.
      }
      return { kind: 'position', fen: fen.replace(/_/g, ' ') };
    }
    case 'online':
      return /^\w{4,24}$/.test(value) ? { kind: 'online', id: value, site: site?.toLowerCase() ?? null } : null;
    default: {
      const [tour, round, game, more] = value.split('.');
      return more === undefined && [tour, round, game].every((x) => x && ID.test(x)) ? { kind: 'broadcast', tour, round, game } : null;
    }
  }
}

export interface MainLine {
  tags: Record<string, string>;
  /** The moves played, as written, without comments and variations. */
  sans: string[];
  /** Whether there was more than that. */
  more: boolean;
}

/** The moves of a PGN's first game, for pages that have no chess rules: whoever uses them checks them. */
export function mainLine(pgn: string): MainLine {
  const tags: Record<string, string> = {};
  const text = pgn.replace(/\r\n?/g, '\n').trimStart();
  let i = 0;
  const tag = /\s*\[(\w+)\s+"((?:[^"\\\n]|\\.)*)"\][^\n]*(?:\n|$)/y;
  for (let m = tag.exec(text); m; m = tag.exec(text)) {
    if (!(m[1] in tags)) tags[m[1]] = m[2].replace(/\\(["\\])/g, '$1');
    i = tag.lastIndex;
  }
  const sans: string[] = [];
  let depth = 0;
  let more = false;
  while (i < text.length) {
    const c = text[i];
    if (c === '{') {
      const end = text.indexOf('}', i);
      const inside = text.slice(i + 1, end < 0 ? undefined : end);
      more ||= !!inside.replace(/\[%\w+[^\]]*\]/g, '').trim();
      i = end < 0 ? text.length : end + 1;
    } else if (c === ';') {
      const end = text.indexOf('\n', i);
      i = end < 0 ? text.length : end + 1;
    } else if (c === '(' || c === ')') {
      depth = Math.max(0, depth + (c === '(' ? 1 : -1));
      more = true;
      i++;
    } else if (/\s/.test(c)) i++;
    else {
      const word = /[^\s{}();]+/y;
      word.lastIndex = i;
      const w = word.exec(text)?.[0] ?? c;
      i += w.length;
      if (depth) continue;
      // The next game begins, or this one ends.
      if (w.startsWith('[') || /^(?:1-0|0-1|1\/2-1\/2|\*)$/.test(w)) break;
      const san = w.replace(/^\d+\.*/, '').replace(/^\.+/, '').replace(/[!?]+$/, '');
      if (san && !san.startsWith('$')) sans.push(san);
    }
  }
  return { tags, sans, more };
}
