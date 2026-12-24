// A game played on the 4Knights server, as `GET /api/games/{id}` tells it
// (`apps/server/src/show.rs`): being played, or over.

import { START_FEN } from '../chess';
import type { ClockState } from '../online';
import { timeLabel, type Category, type TimeControl } from './ratings';
import type { GameHeader, Line, MoveJson } from '../types';
import type { CloudServer } from './cloud/server';

interface Player {
  name: string;
  rating?: number | null;
}
export interface OnlineGame {
  white: Player;
  black: Player;
  /** Null while it is played. */
  result: string | null;
  reason: string | null;
  time: TimeControl;
  category: Category;
  rated: boolean;
  /** Seconds since 1970; null when it was only just played. */
  ended: number | null;
  moves: MoveJson[];
  clock: ClockState | null;
}

export const fetchOnlineGame = async (server: Pick<CloudServer, 'request'>, id: string): Promise<OnlineGame> => (await server.request('GET', `/api/games/${id}`)).json();

const two = (n: number) => String(n).padStart(2, '0');
export function dateOf(seconds: number | null): string {
  const d = seconds === null ? new Date() : new Date(seconds * 1000);
  return `${d.getFullYear()}.${two(d.getMonth() + 1)}.${two(d.getDate())}`;
}

/** The game for the analysis board. */
export function lineOfOnlineGame(g: Pick<OnlineGame, 'white' | 'black' | 'result' | 'time' | 'rated' | 'ended' | 'moves'>): Line {
  const header: GameHeader = {
    white: g.white.name,
    black: g.black.name,
    white_elo: g.white.rating ?? null,
    black_elo: g.black.rating ?? null,
    result: g.result ?? '*',
    event: `${g.rated ? 'Rated' : 'Casual'} game, ${timeLabel(g.time)}`,
    site: '4Knights',
    date: dateOf(g.ended),
    round: null,
    eco: null,
    id: 0,
    plies: g.moves.length,
  };
  return { startFen: START_FEN, moves: g.moves, header, title: `${g.white.name} – ${g.black.name} (${g.result ?? '*'})` };
}
