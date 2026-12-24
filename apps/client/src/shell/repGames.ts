// Reads games of the main database for the repertoire.

import { call } from '../api';
import type { RepGames } from '../components/AddGames';
import { START_FEN } from '../chess';
import type { Color, GameJson } from '../types';

/** The most games read for one tree. */
export const MOST_GAMES = 500;
/** Openings are cut here unless the user says otherwise. */
export const UP_TO = 10;

const has = (name: string, part: string) => name.toLowerCase().includes(part.replace(/"/g, '').trim().toLowerCase());

/** The side `player` has in most of the games; White when nobody is named. */
export function sideOf(games: { white: string; black: string }[], player: string): Color {
  if (!player.trim()) return 'w';
  return games.filter((g) => has(g.black, player)).length > games.filter((g) => has(g.white, player)).length ? 'b' : 'w';
}

export async function repGames(ids: number[], player = '', upTo = UP_TO): Promise<RepGames> {
  const games: GameJson[] = [];
  for (const id of ids.slice(0, MOST_GAMES)) games.push(await call<GameJson>('load_game', { id }));
  // An opening tree begins at the beginning.
  const whole = games.filter((g) => g.start_fen === START_FEN && g.moves.length > 0);
  if (!whole.length) throw new Error(games.length === 1 ? 'This game does not begin from the usual starting position.' : 'None of these games begin from the usual starting position.');
  const one = whole.length === 1 ? whole[0].header : null;
  return { games: whole, name: one ? `${one.white} – ${one.black}` : player.trim() ? `Games of ${player.trim()}` : 'My games', color: sideOf(whole.map((g) => g.header), player), upTo };
}
