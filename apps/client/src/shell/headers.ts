// Reading many game headers from the open database, a page at a time, and
// summarising them. Everything the player, tournament, statistics and
// opening screens show is worked out from headers.

import { call } from '../api';
import type { GameHeader, SearchReport } from '../types';

/** Up to `cap` headers for a search (the backend gives at most 1000 a page). */
export async function fetchHeaders(
  args: object,
  cap = 3000,
  onPage?: (have: number, total: number) => void,
): Promise<{ games: GameHeader[]; total: number }> {
  const games: GameHeader[] = [];
  let total = 0;
  while (games.length < cap) {
    const page = await call<SearchReport>('search_games', { ...args, offset: games.length, limit: Math.min(1000, cap - games.length) });
    total = page.total;
    games.push(...page.games);
    onPage?.(games.length, total);
    if (page.games.length === 0 || games.length >= total) break;
  }
  return { games, total };
}

/** How many games match, without reading them. */
export async function countGames(args: object): Promise<number> {
  const r = await call<SearchReport>('search_games', { ...args, limit: 1 });
  return r.total;
}

export interface Score {
  games: number;
  wins: number;
  draws: number;
  losses: number;
}

export const emptyScore = (): Score => ({ games: 0, wins: 0, draws: 0, losses: 0 });

/** `result` is a PGN result and `asWhite` says which side the subject played. */
export function addResult(s: Score, result: string, asWhite: boolean): void {
  if (result !== '1-0' && result !== '0-1' && result !== '1/2-1/2') return;
  s.games++;
  if (result === '1/2-1/2') s.draws++;
  else if ((result === '1-0') === asWhite) s.wins++;
  else s.losses++;
}

export const scorePct = (s: Score): number => (s.games ? ((s.wins + s.draws / 2) / s.games) * 100 : 0);

/** The year of a PGN date such as "2019.05.04", or null. */
export function yearOf(date: string): number | null {
  const y = Number(date.slice(0, 4));
  return Number.isFinite(y) && y > 1400 ? y : null;
}
