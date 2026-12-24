// Correspondence games: days for each move (`apps/server/src/mail.rs`). Asked
// for with short requests, so nothing stays connected while nobody moves.

import type { MoveJson } from '../types';
import { CloudError, type CloudServer } from './cloud/server';

export type MailSide = 'white' | 'black';

export interface MailGame {
  id: string;
  white: string;
  black: string;
  you: MailSide;
  /** Days for each move. */
  days: number;
  ply: number;
  fen: string;
  last: string | null;
  turn: MailSide;
  /** Seconds the player to move has left when this arrived; null once it is over. */
  left: number | null;
  draw: MailSide | null;
  result: string | null;
  reason: string | null;
  /** Seconds since 1970. */
  ended: number | null;
}
export interface MailGameFull extends MailGame {
  moves: MoveJson[];
}
export interface MailOffer {
  id: string;
  from: string;
  /** Null: anyone may accept. */
  to: string | null;
  days: number;
  color: MailSide | 'random';
  mine: boolean;
}
export interface MailList {
  games: MailGame[];
  offers: MailOffer[];
}
/** How many games and offers wait for the person. */
export interface MailWaiting {
  games: number;
  offers: number;
}

export const MAIL_DAYS = [1, 3, 7, 14];
export const daysLabel = (n: number): string => (n === 1 ? '1 day' : `${n} days`);

/** "2 days 23 hours", "5 hours", "12 minutes": rounded down, so that nobody counts on time that is not there. */
export function timeLeft(seconds: number): string {
  const of = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;
  if (seconds < 60) return 'less than a minute';
  if (seconds < 3600) return of(Math.floor(seconds / 60), 'minute');
  const hours = Math.floor(seconds / 3600) % 24;
  if (seconds < 86400) return of(hours, 'hour');
  return of(Math.floor(seconds / 86400), 'day') + (hours ? ` ${of(hours, 'hour')}` : '');
}

/** The games by what they wait for. The server's order, the most urgent first, is kept. */
export function sorted(games: MailGame[]): { yours: MailGame[]; theirs: MailGame[]; over: MailGame[] } {
  const over = games.filter((g) => g.ended !== null);
  const going = games.filter((g) => g.ended === null);
  return { yours: going.filter((g) => g.turn === g.you), theirs: going.filter((g) => g.turn !== g.you), over };
}

/** What to tell somebody whose games moved on while they did something else; null for nothing new. */
export function news(before: MailWaiting | null, now: MailWaiting): string | null {
  const games = now.games > (before?.games ?? 0);
  const offers = now.offers > (before?.offers ?? 0);
  if (games) return now.games === 1 ? 'It is your move in a correspondence game.' : `It is your move in ${now.games} correspondence games.`;
  if (offers) return 'Somebody asks you for a correspondence game.';
  return null;
}

const json = async <T>(r: Promise<Response>): Promise<T> => (await (await r).json()) as T;

/** Servers from before correspondence games know nothing of these addresses. */
async function known<T>(ask: Promise<T>): Promise<T> {
  try {
    return await ask;
  } catch (e) {
    if (e instanceof CloudError && e.status === 404 && /answered 404/.test(e.message)) throw new CloudError('This server has no correspondence games yet.', 404);
    throw e;
  }
}

export class Mail {
  constructor(private readonly server: CloudServer) {}

  private post<T>(path: string, body: object = {}): Promise<T> {
    return json<T>(this.server.request('POST', `/api/mail/${path}`, JSON.stringify(body)));
  }
  list = () => known(json<MailList>(this.server.request('GET', '/api/mail')));
  waiting = () => json<MailWaiting>(this.server.request('GET', '/api/mail/turn'));
  offer = (days: number, color: MailOffer['color'], to?: string) => this.post<{ id: string }>('offers', { days, color, to });
  accept = async (offer: string): Promise<string> => (await this.post<{ game: string }>(`offers/${offer}`)).game;
  dropOffer = async (offer: string): Promise<void> => void (await this.server.request('DELETE', `/api/mail/offers/${offer}`));
  game = (id: string) => json<MailGameFull>(this.server.request('GET', `/api/mail/games/${id}`));
  /** `ply`: how many moves had been made when the person chose this one. */
  move = (id: string, uci: string, ply: number) => this.post<MailGameFull>(`games/${id}`, { uci, ply });
  draw = (id: string, yes: boolean) => this.post<MailGameFull>(`games/${id}/draw`, { yes });
  resign = (id: string) => this.post<MailGameFull>(`games/${id}/resign`);
}
