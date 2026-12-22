// A game played on lichess.org through its Board API, as the app keeps it:
// built from the events lichess streams (`gameFull`, then a `gameState` after
// every move), with the pure parts (clocks, results, wording) kept apart from
// the network so they can be tested.

import { START_FEN } from '../chess';
import type { Color } from '../types';

export interface LichessPlayer {
  name: string;
  rating: number | null;
  title: string | null;
}

export interface LiveGame {
  id: string;
  white: LichessPlayer;
  black: LichessPlayer;
  startFen: string;
  /** Every move so far, in UCI. */
  moves: string[];
  /** Milliseconds left on each clock when the state was received. */
  wtime: number;
  btime: number;
  winc: number;
  binc: number;
  status: string;
  winner: Color | null;
  rated: boolean;
  speed: string;
  variant: string;
  /** The side you play, or null when you are only watching. */
  you: Color | null;
  /** Who is offering a draw, if anyone. */
  drawOffer: Color | null;
  /** performance.now() when the state was received (the clocks run from then). */
  stamp: number;
}

/** What a streamed event may carry; lichess adds fields over time. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type LichessEvent = Record<string, any>;

const num = (x: unknown, fallback = 0): number => (typeof x === 'number' && Number.isFinite(x) ? x : fallback);

function player(p: LichessEvent | null | undefined): LichessPlayer {
  if (!p) return { name: 'Anonymous', rating: null, title: null };
  if (typeof p.aiLevel === 'number') return { name: `Stockfish level ${p.aiLevel}`, rating: null, title: null };
  return {
    name: typeof p.name === 'string' && p.name ? p.name : typeof p.id === 'string' ? p.id : 'Anonymous',
    rating: typeof p.rating === 'number' ? p.rating : null,
    title: typeof p.title === 'string' && p.title ? p.title : null,
  };
}

const colorOf = (x: unknown): Color | null => (x === 'white' ? 'w' : x === 'black' ? 'b' : null);

function withState(game: LiveGame, s: LichessEvent, now: number): LiveGame {
  return {
    ...game,
    moves: typeof s.moves === 'string' ? s.moves.split(' ').filter(Boolean) : [],
    wtime: num(s.wtime, game.wtime),
    btime: num(s.btime, game.btime),
    winc: num(s.winc, game.winc),
    binc: num(s.binc, game.binc),
    status: typeof s.status === 'string' ? s.status : game.status,
    winner: colorOf(s.winner),
    drawOffer: s.wdraw ? 'w' : s.bdraw ? 'b' : null,
    stamp: now,
  };
}

/** The game after an event from its stream; `me` is your lichess user name. */
export function applyEvent(game: LiveGame | null, ev: LichessEvent, me: string, now: number): LiveGame | null {
  if (ev.type === 'gameFull') {
    const white = player(ev.white);
    const black = player(ev.black);
    const mine = me.toLowerCase();
    const base: LiveGame = {
      id: String(ev.id ?? ''),
      white,
      black,
      startFen: typeof ev.initialFen === 'string' && ev.initialFen !== 'startpos' ? ev.initialFen : START_FEN,
      moves: [],
      wtime: 0,
      btime: 0,
      winc: num(ev.clock?.increment),
      binc: num(ev.clock?.increment),
      status: 'started',
      winner: null,
      rated: !!ev.rated,
      speed: typeof ev.speed === 'string' ? ev.speed : 'unknown',
      variant: typeof ev.variant?.key === 'string' ? ev.variant.key : 'standard',
      you: white.name.toLowerCase() === mine ? 'w' : black.name.toLowerCase() === mine ? 'b' : null,
      drawOffer: null,
      stamp: now,
    };
    return ev.state ? withState(base, ev.state, now) : base;
  }
  if (ev.type === 'gameState' && game) return withState(game, ev, now);
  return game;
}

export const isOver = (status: string): boolean => status !== 'created' && status !== 'started';

/** Whose turn it is (a game set up from a position may begin with Black). */
export const turnOf = (g: LiveGame): Color => ((g.moves.length % 2 === 0) === (g.startFen.split(' ')[1] !== 'b') ? 'w' : 'b');

/**
 * Whether you may move on the board now. `shown` is the moves the board has
 * worked out so far and `sending` is true while a move of yours is on its way:
 * in both cases the board can be a move ahead of or behind Lichess, and the
 * moves it would allow are your opponent's.
 */
export function canMove(g: LiveGame, shown: readonly string[], sending: boolean): boolean {
  if (!g.you || isOver(g.status) || sending || turnOf(g) !== g.you) return false;
  return shown.length === g.moves.length && shown.every((m, i) => m === g.moves[i]);
}

/**
 * Whether a game that Lichess says has started opens by itself. It never
 * takes the place of a game being played; one announced before (Lichess
 * lists every game again when the connection comes back) was already opened
 * or offered; and a correspondence game can wait in the lobby.
 */
export const opensItself = (a: { playing: boolean; announced: boolean; speed: string }): boolean => !a.playing && !a.announced && a.speed !== 'correspondence';

/** Milliseconds left on `side`'s clock at `now`. Lichess starts the clocks
 *  only after both sides have moved. */
export function clockLeft(g: LiveGame, side: Color, now: number): number {
  const base = side === 'w' ? g.wtime : g.btime;
  const running = g.status === 'started' && g.moves.length >= 2 && turnOf(g) === side;
  return running ? Math.max(0, base - Math.max(0, now - g.stamp)) : Math.max(0, base);
}

/** The PGN result word. */
export function resultOf(g: LiveGame): string {
  if (g.winner) return g.winner === 'w' ? '1-0' : '0-1';
  if (!isOver(g.status)) return '*';
  return ['draw', 'stalemate', 'outoftime', 'variantEnd'].includes(g.status) ? '1/2-1/2' : '*';
}

/** How the game ended, in words. */
export function endText(g: LiveGame): string {
  const name = (c: Color) => (c === 'w' ? g.white.name : g.black.name);
  const loser = g.winner ? (g.winner === 'w' ? 'b' : 'w') : null;
  switch (g.status) {
    case 'mate':
      return g.winner ? `${name(g.winner)} won by checkmate` : 'Checkmate';
    case 'resign':
      return loser ? `${name(loser)} resigned` : 'Resignation';
    case 'stalemate':
      return 'Draw by stalemate';
    case 'timeout':
      return loser ? `${name(loser)} left the game` : 'A player left the game';
    case 'outoftime':
      return loser ? `${name(loser)} ran out of time` : 'Draw: time ran out with too little material to win';
    case 'draw':
      return 'Draw by agreement or by the rules';
    case 'aborted':
      return 'The game was aborted';
    case 'noStart':
      return 'The game never started';
    case 'cheat':
      return 'The game ended after a rules violation';
    default:
      return 'Game over';
  }
}

/** "5+3" and its speed class, as lichess names them (from the clock's estimated length). */
export function speedOf(minutes: number, increment: number): 'bullet' | 'blitz' | 'rapid' | 'classical' {
  const total = minutes * 60 + increment * 40;
  return total < 180 ? 'bullet' : total < 480 ? 'blitz' : total < 1500 ? 'rapid' : 'classical';
}
