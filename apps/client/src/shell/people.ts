// Friends, people one follows, and anybody's results (`apps/server/src/people.rs`).

import type { Category, RatingInfo, TimeControl } from './ratings';
import { CloudError, type CloudServer } from './cloud/server';

export interface Person {
  name: string;
  /** The app is open. */
  here: boolean;
  /** Connected for online play: can be challenged. */
  ready: boolean;
  /** The game they are playing. */
  game: string | null;
}
export interface PeopleList {
  friends: Person[];
  following: Person[];
  /** Who asks to be friends, and whom one has asked. */
  asks: string[];
  asked: string[];
  blocked: string[];
  /** Others do not see when one is here. */
  hidden: boolean;
}
export type Went = 'won' | 'lost' | 'drawn';
export interface Count {
  side: 'white' | 'black';
  category: Category;
  went: Went;
  reason: string;
  games: number;
}
export interface PlayedGame {
  id: string;
  white: string;
  black: string;
  result: string;
  reason: string;
  time: TimeControl;
  rated: boolean;
  /** Seconds since 1970. */
  ended: number;
}
export interface Profile extends Person {
  you: boolean;
  /** Since when they have the account, in seconds since 1970. */
  since: number | null;
  ratings: RatingInfo[];
  /** The rating after each rated game: when (in seconds), and what it was. */
  history: Partial<Record<Category, [number, number][]>>;
  record: Count[];
  games: PlayedGame[];
  relation: { friend: boolean; asked: boolean; asks: boolean; following: boolean; blocked: boolean };
  /** How your games against them went, for you. */
  with_you?: Record<Went, number>;
}

export type Score = Record<Went, number> & { games: number };

/** Adds up the games that `which` picks. */
export function scoreOf(record: Count[], which: (c: Count) => boolean = () => true): Score {
  const s: Score = { won: 0, drawn: 0, lost: 0, games: 0 };
  for (const c of record) {
    if (!which(c)) continue;
    s[c.went] += c.games;
    s.games += c.games;
  }
  return s;
}
/** Points out of a hundred. */
export const percent = (s: Score): number => (s.games ? Math.round(((s.won + s.drawn / 2) / s.games) * 100) : 0);

/** How the won or lost games ended, the most frequent first. */
export function endings(record: Count[], went: Went): { reason: string; games: number }[] {
  const by = new Map<string, number>();
  for (const c of record) if (c.went === went) by.set(c.reason, (by.get(c.reason) ?? 0) + c.games);
  return [...by].map(([reason, games]) => ({ reason, games })).sort((a, b) => b.games - a.games);
}

const REASONS: Record<string, string> = {
  checkmate: 'Checkmate',
  resignation: 'Resignation',
  timeout: 'Out of time',
  timeout_vs_insufficient_material: 'Out of time against a side that could not win',
  stalemate: 'Stalemate',
  insufficient_material: 'Too few pieces',
  threefold_repetition: 'Repetition',
  fifty_moves: 'Fifty-move rule',
  agreement: 'Agreed',
  abandoned: 'Left the game',
};
export const reasonText = (reason: string): string => REASONS[reason] ?? (reason ? reason[0].toUpperCase() + reason.slice(1).replace(/_/g, ' ') : 'Other');

/** How a game went for `name`. */
export function wentFor(g: PlayedGame, name: string): Went {
  if (g.result === '1/2-1/2') return 'drawn';
  return (g.white === name) === (g.result === '1-0') ? 'won' : 'lost';
}

const json = async <T>(r: Promise<Response>): Promise<T> => (await (await r).json()) as T;

async function known<T>(ask: Promise<T>): Promise<T> {
  try {
    return await ask;
  } catch (e) {
    // From before there were friends.
    if (e instanceof CloudError && e.status === 404 && /answered 404/.test(e.message)) throw new CloudError('This server has no friends and profiles yet.', 404);
    throw e;
  }
}

export class People {
  constructor(private readonly server: CloudServer) {}

  private async post(path: string, body: object): Promise<void> {
    await this.server.request('POST', `/api/people/${path}`, JSON.stringify(body));
  }
  list = () => known(json<PeopleList>(this.server.request('GET', '/api/people')));
  asks = async (): Promise<number> => (await json<{ asks: number }>(this.server.request('GET', '/api/people/asks'))).asks;
  profile = (name: string) => known(json<Profile>(this.server.request('POST', '/api/people/profile', JSON.stringify({ name }))));
  /** Asks to be friends, or says yes; `yes` false says no, takes it back, or ends it. */
  friend = (name: string, yes: boolean) => this.post('friend', { name, yes });
  follow = (name: string, yes: boolean) => this.post('follow', { name, yes });
  block = (name: string, yes: boolean) => this.post('block', { name, yes });
  hide = (yes: boolean) => this.post('hide', { yes });
}
