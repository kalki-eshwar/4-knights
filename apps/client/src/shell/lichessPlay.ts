// Playing on lichess.org from the app, through the Board API
// (https://lichess.org/api#tag/Board). It needs an access token with the
// "Play games with the board API" permission. The person gets one by signing
// in with Lichess (shell/lichessAuth.ts), or by pasting a personal token;
// either way it is kept on this device and sent only to lichess.org.

import { storageGet, storageSet } from '../chess';
import type { Color } from '../types';
import { speedOf, type LichessEvent } from './lichessGame';

const BASE = 'https://lichess.org';

/** The page where the user makes a token with the permissions this needs. */
export const TOKEN_URL = `${BASE}/account/oauth/token/create?scopes[]=board:play&scopes[]=challenge:read&scopes[]=challenge:write&description=4Knights`;

const TOKEN_KEY = 'sq.lichess.token';
export const savedToken = (): string => {
  const t = storageGet<unknown>(TOKEN_KEY, '');
  return typeof t === 'string' ? t : '';
};
export const saveToken = (token: string) => storageSet(TOKEN_KEY, token.trim());

/** Lichess did not accept the token (wrong, expired or missing a permission). */
export class AuthError extends Error {}

export interface Account {
  username: string;
  title: string | null;
  ratings: { bullet: number | null; blitz: number | null; rapid: number | null; classical: number | null };
}

async function words(r: Response): Promise<string> {
  if (r.status === 429) return 'Lichess asks for a pause. Try again in a minute.';
  try {
    const j = await r.json();
    if (typeof j?.error === 'string') return j.error;
    if (j?.error && typeof j.error === 'object') return Object.values(j.error).flat().join(' ');
  } catch {
    /* not JSON */
  }
  return `Lichess answered ${r.status}.`;
}

async function request(token: string, path: string, init: RequestInit = {}): Promise<Response> {
  let r: Response;
  try {
    r = await fetch(`${BASE}${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, ...init.headers } });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new Error('Could not reach lichess.org. Check the internet connection.');
  }
  if (r.status === 401) throw new AuthError('Lichess did not accept the sign-in any more. Sign in again.');
  if (r.status === 403) throw new AuthError('That sign-in does not allow playing. Sign in again and allow everything it asks for.');
  if (!r.ok) throw new Error(await words(r));
  return r;
}

const post = (token: string, path: string, body?: URLSearchParams) =>
  request(token, path, { method: 'POST', body });

export async function account(token: string): Promise<Account> {
  const j = await (await request(token, '/api/account')).json();
  const rating = (k: string): number | null => (typeof j?.perfs?.[k]?.rating === 'number' ? j.perfs[k].rating : null);
  return {
    username: String(j?.username ?? j?.id ?? ''),
    title: typeof j?.title === 'string' ? j.title : null,
    ratings: { bullet: rating('bullet'), blitz: rating('blitz'), rapid: rating('rapid'), classical: rating('classical') },
  };
}

/** Splits streamed text into complete lines and what is left over. */
export function splitLines(buffer: string): { lines: string[]; rest: string } {
  const parts = buffer.split('\n');
  const rest = parts.pop() ?? '';
  return { lines: parts.map((l) => l.trim()).filter(Boolean), rest };
}

/** Reads a newline-delimited JSON stream until it ends or is aborted. */
async function readStream(r: Response, onEvent: (e: LichessEvent) => void): Promise<void> {
  if (!r.body) return;
  const reader = r.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const feed = (line: string) => {
    try {
      onEvent(JSON.parse(line));
    } catch {
      /* a line that is not JSON is skipped */
    }
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const { lines, rest } = splitLines(buffer);
    buffer = rest;
    lines.forEach(feed);
  }
  if (buffer.trim()) feed(buffer.trim());
}

/** Your account's events: games starting and finishing, challenges. */
export async function streamEvents(token: string, onEvent: (e: LichessEvent) => void, signal: AbortSignal, onOpen?: () => void) {
  const r = await request(token, '/api/stream/event', { signal });
  onOpen?.();
  await readStream(r, onEvent);
}

/** One game's events: the full game first, then its states. */
export async function streamGame(token: string, id: string, onEvent: (e: LichessEvent) => void, signal: AbortSignal) {
  await readStream(await request(token, `/api/board/game/stream/${encodeURIComponent(id)}`, { signal }), onEvent);
}

export interface Pairing {
  minutes: number;
  increment: number;
  rated: boolean;
  color: Color | 'random';
}

const colorWord = (c: Pairing['color']) => (c === 'w' ? 'white' : c === 'b' ? 'black' : 'random');

/** Lichess lets other programs pair rapid and classical games only (the
 *  Board API's restriction); bullet and blitz are for lichess.org itself,
 *  except that a blitz game can be played by challenging a person. */
export const pairable = (minutes: number, increment: number): boolean => {
  const s = speedOf(minutes, increment);
  return s === 'rapid' || s === 'classical';
};

export const PAIRING_RULE = 'Lichess only lets other programs pair rapid and classical games (8 minutes or more, counting each increment second as 40 seconds). For bullet or blitz, play on lichess.org; a blitz game can also be played by challenging a person.';

/** Asks lichess for an opponent. The request stays open until one is found
 *  (the game then arrives on the event stream) or `signal` is aborted. */
export async function seek(token: string, p: Pairing, signal: AbortSignal): Promise<void> {
  if (!pairable(p.minutes, p.increment)) throw new Error(PAIRING_RULE);
  const body = new URLSearchParams({
    rated: String(p.rated),
    time: String(p.minutes),
    increment: String(p.increment),
    color: colorWord(p.color),
    variant: 'standard',
  });
  const r = await request(token, '/api/board/seek', { method: 'POST', body, signal });
  await r.text();
}

/** Challenges a player; the game starts when they accept. Returns the challenge's id. */
export async function challenge(token: string, user: string, p: Pairing): Promise<string> {
  const name = user.trim();
  if (!/^[A-Za-z0-9_-]{2,30}$/.test(name)) throw new Error('That is not a Lichess user name.');
  if (speedOf(p.minutes, p.increment) === 'bullet') throw new Error('Lichess does not let other programs start bullet games. Choose blitz or slower, or play bullet on lichess.org.');
  const body = new URLSearchParams({
    rated: String(p.rated),
    'clock.limit': String(Math.round(p.minutes * 60)),
    'clock.increment': String(p.increment),
    color: colorWord(p.color),
    variant: 'standard',
  });
  const j = await (await post(token, `/api/challenge/${name}`, body)).json();
  return String(j?.challenge?.id ?? j?.id ?? '');
}

export const acceptChallenge = (token: string, id: string) => post(token, `/api/challenge/${encodeURIComponent(id)}/accept`).then(() => undefined);
export const declineChallenge = (token: string, id: string) => post(token, `/api/challenge/${encodeURIComponent(id)}/decline`).then(() => undefined);
export const cancelChallenge = (token: string, id: string) => post(token, `/api/challenge/${encodeURIComponent(id)}/cancel`).then(() => undefined);

export const playMove = (token: string, game: string, uci: string) => post(token, `/api/board/game/${encodeURIComponent(game)}/move/${uci}`).then(() => undefined);
export const resign = (token: string, game: string) => post(token, `/api/board/game/${encodeURIComponent(game)}/resign`).then(() => undefined);
export const abort = (token: string, game: string) => post(token, `/api/board/game/${encodeURIComponent(game)}/abort`).then(() => undefined);
/** Offers a draw, or accepts the opponent's offer (`yes`), or declines it (`no`). */
export const draw = (token: string, game: string, answer: 'yes' | 'no') => post(token, `/api/board/game/${encodeURIComponent(game)}/draw/${answer}`).then(() => undefined);

/** A game of yours that is still going. */
export interface Ongoing {
  id: string;
  opponent: string;
  rating: number | null;
  color: Color;
  speed: string;
  rated: boolean;
  myTurn: boolean;
  secondsLeft: number | null;
}

/** One game as Lichess describes it in the list of your games and in its
 *  events; null if it is not a game of standard chess. */
export function ongoingRow(x: LichessEvent): Ongoing | null {
  const id = typeof x.gameId === 'string' ? x.gameId : typeof x.fullId === 'string' ? x.fullId.slice(0, 8) : typeof x.id === 'string' ? x.id : '';
  if (!id || (x.variant?.key && x.variant.key !== 'standard')) return null;
  const opp = x.opponent ?? {};
  return {
    id,
    opponent: typeof opp.username === 'string' ? opp.username : typeof opp.id === 'string' ? opp.id : 'Anonymous',
    rating: typeof opp.rating === 'number' ? opp.rating : null,
    color: x.color === 'black' ? 'b' : 'w',
    speed: typeof x.speed === 'string' ? x.speed : typeof x.perf === 'string' ? x.perf : '',
    rated: !!x.rated,
    myTurn: !!x.isMyTurn,
    secondsLeft: typeof x.secondsLeft === 'number' ? x.secondsLeft : null,
  };
}

/** Your games in progress (also how a game that began while the event stream was down is found). */
export async function ongoing(token: string): Promise<Ongoing[]> {
  const j = await (await request(token, '/api/account/playing?nb=20')).json();
  const list: LichessEvent[] = Array.isArray(j?.nowPlaying) ? j.nowPlaying : [];
  return list.map(ongoingRow).filter((g) => g !== null);
}

/** A finished game as PGN, with its clock times and opening. */
export async function exportGame(token: string, id: string): Promise<string> {
  const r = await request(token, `/game/export/${encodeURIComponent(id)}?clocks=true&opening=true`, { headers: { Accept: 'application/x-chess-pgn' } });
  return r.text();
}
