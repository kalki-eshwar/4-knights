// How a game ended, and the words the player sees for it. Every ending the
// interface shows goes through here:
//
// - local games get an EndingJson from Rust: `PositionJson.ending` for an
//   ending on the board (checkmate, stalemate, insufficient material,
//   repetition, fifty moves), and the `end_game` command (`endGame` below)
//   for one off the board (resignation, a flag, an agreed draw, an abort);
// - online games get a result and a reason from the server
//   (`endingFromServer`), in the same codes or in the older wording.
//
// The interface never decides a result itself; it only turns one into text.

import { call } from '../api';
import type { Color } from '../types';

/** PGN result. An aborted game has none: '*'. */
export type GameResult = '1-0' | '0-1' | '1/2-1/2' | '*';

/** How a game ended, as Rust and the online server name it. */
export type Termination =
  | 'checkmate'
  | 'stalemate'
  | 'insufficient_material'
  | 'threefold_repetition'
  | 'fifty_moves'
  | 'resignation'
  | 'timeout'
  | 'timeout_vs_insufficient_material'
  | 'agreement'
  | 'aborted';

/** A finished game, as the Rust API returns it (`PositionJson.ending`,
 *  `end_game`). */
export interface EndingJson {
  result: GameResult;
  termination: Termination;
  winner: Color | null;
}

/** A finished game as the interface keeps it. */
export interface Ending {
  result: GameResult;
  /** 'unknown' only for a reason from a newer server that this version
   *  does not know; the text then says just who won. */
  termination: Termination | 'unknown';
  winner: Color | null;
  /** The side that ran out of time, when known. A draw on time needs it
   *  for its text, as the result does not say who flagged. */
  flagged?: Color;
}

/** What ends a game off the board (the `end_game` command). */
export type EndEvent = 'resign' | 'flag' | 'agree' | 'abort';

/** Names to use instead of "White" and "Black". */
export type EndingNames = Record<Color, string>;

const COLOR_NAME: Record<Color, string> = { w: 'White', b: 'Black' };

const other = (c: Color): Color => (c === 'w' ? 'b' : 'w');

/** Side to move in a FEN (kept here so this module needs nothing else). */
const turnOf = (fen: string): Color => (fen.split(' ')[1] === 'b' ? 'b' : 'w');

/**
 * Asks Rust how a game ends off the board. `side` is who resigns ('resign')
 * or whose flag fell ('flag'); for 'agree' and 'abort' pass either side.
 * For a flag the answer is a win on time, or a draw when the other side
 * cannot checkmate.
 */
export async function endGame(fen: string, event: EndEvent, side: Color): Promise<Ending> {
  const ending = await call<EndingJson>('end_game', { fen, event, side });
  return event === 'flag' ? { ...ending, flagged: side } : ending;
}

const TERMINATIONS: Record<string, Termination> = {
  checkmate: 'checkmate',
  stalemate: 'stalemate',
  insufficient_material: 'insufficient_material',
  threefold_repetition: 'threefold_repetition',
  fifty_moves: 'fifty_moves',
  resignation: 'resignation',
  timeout: 'timeout',
  timeout_vs_insufficient_material: 'timeout_vs_insufficient_material',
  agreement: 'agreement',
  aborted: 'aborted',
  // Older server wording ("fifty-move rule"; the others differ from the
  // codes only in spaces) and the PositionJson status codes.
  fifty_move_rule: 'fifty_moves',
  insufficient: 'insufficient_material',
  repetition: 'threefold_repetition',
  fifty: 'fifty_moves',
};

const DRAWS: ReadonlySet<Termination> = new Set<Termination>([
  'stalemate',
  'insufficient_material',
  'threefold_repetition',
  'fifty_moves',
  'agreement',
  'timeout_vs_insufficient_material',
]);

/** A termination code from any spelling the server has used, or null. */
export function terminationOf(reason: string | null | undefined): Termination | null {
  if (!reason) return null;
  const key = reason.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return Object.prototype.hasOwnProperty.call(TERMINATIONS, key) ? TERMINATIONS[key] : null;
}

function resultOf(result: string | null | undefined): GameResult | null {
  switch (result?.trim()) {
    case '1-0':
      return '1-0';
    case '0-1':
      return '0-1';
    case '1/2-1/2':
    case '½-½':
      return '1/2-1/2';
    case '*':
      return '*';
    default:
      return null;
  }
}

/** The winner a result names; for '*' (or no result) the stored winner. */
export function winnerOf(ending: Pick<Ending, 'result' | 'winner'>): Color | null {
  if (ending.result === '1-0') return 'w';
  if (ending.result === '0-1') return 'b';
  if (ending.result === '1/2-1/2') return null;
  return ending.winner ?? null;
}

/**
 * An online game's ending from the server's `result` and `reason`, in the
 * current codes or the older wording. Null while the game is still going.
 * `finalFen` (the last position) tells who ran out of time in a draw on
 * time: a flag only falls for the side to move.
 */
export function endingFromServer(
  result: string | null | undefined,
  reason: string | null | undefined,
  finalFen?: string | null,
): Ending | null {
  const termination = terminationOf(reason);
  if (termination === 'aborted') return { result: '*', termination, winner: null };
  const r = resultOf(result);
  if (r === null || r === '*') return null;
  const winner = winnerOf({ result: r, winner: null });
  const ending: Ending = { result: r, termination: termination ?? 'unknown', winner };
  if (termination === 'timeout' && winner) ending.flagged = other(winner);
  if (termination === 'timeout_vs_insufficient_material' && finalFen) ending.flagged = turnOf(finalFen);
  return ending;
}

const STATUS: Record<string, Termination> = {
  checkmate: 'checkmate',
  stalemate: 'stalemate',
  insufficient: 'insufficient_material',
  repetition: 'threefold_repetition',
  fifty: 'fifty_moves',
};

/** The ending a PositionJson `status` and `winner` describe (null while
 *  the game is on). For a backend that does not send `ending` yet. */
export function endingFromStatus(status: string, winner: Color | null): Ending | null {
  const termination = Object.prototype.hasOwnProperty.call(STATUS, status) ? STATUS[status] : null;
  if (!termination) return null;
  if (termination === 'checkmate') {
    return winner ? { result: winner === 'w' ? '1-0' : '0-1', termination, winner } : null;
  }
  return { result: '1/2-1/2', termination, winner: null };
}

/** The ending on the board in a position, or null while the game is on.
 *  Uses `ending` when the backend sends it, else `status`. */
export function positionEnding(p: { ending?: EndingJson | null; status: string; winner: Color | null }): Ending | null {
  return p.ending ?? endingFromStatus(p.status, p.winner);
}

interface Words {
  /** "White wins", "Draw", "Game aborted". */
  title: string;
  /** "by resignation", "on time", "" for an abort. */
  detail: string;
  /** The one line: "Black resigned · White wins". */
  text: string;
}

function words(ending: Ending, names?: EndingNames): Words {
  const name = (c: Color) => names?.[c] || COLOR_NAME[c];
  const winner = winnerOf(ending);
  const won = (detail: string, text: string): Words | null =>
    winner ? { title: `${name(winner)} wins`, detail, text } : null;
  const draw = (detail: string, text: string): Words => ({ title: 'Draw', detail, text });
  const W = winner ? name(winner) : '';
  const L = winner ? name(other(winner)) : '';

  let w: Words | null = null;
  switch (ending.termination) {
    case 'checkmate':
      w = won('by checkmate', `${W} wins by checkmate`);
      break;
    case 'resignation':
      w = won('by resignation', `${L} resigned · ${W} wins`);
      break;
    case 'timeout':
      w = won('on time', `${W} wins on time`);
      break;
    case 'timeout_vs_insufficient_material': {
      const f = ending.flagged;
      const detail = f
        ? `${name(f)} ran out of time, but ${name(other(f))} cannot checkmate`
        : 'out of time, but the other side cannot checkmate';
      w = draw(detail, `Draw: ${detail}`);
      break;
    }
    case 'stalemate':
      w = draw('by stalemate', 'Draw by stalemate');
      break;
    case 'insufficient_material':
      w = draw('insufficient material', 'Draw: insufficient material');
      break;
    case 'threefold_repetition':
      w = draw('by threefold repetition', 'Draw by threefold repetition');
      break;
    case 'fifty_moves':
      w = draw('by the fifty-move rule', 'Draw by the fifty-move rule');
      break;
    case 'agreement':
      w = draw('by agreement', 'Draw by agreement');
      break;
    case 'aborted':
      w = { title: 'Game aborted', detail: '', text: 'Game aborted' };
      break;
    default:
      break;
  }
  if (w) return w;
  // An unknown reason, or a win without a winner: say only what the
  // result says.
  if (winner) return { title: `${name(winner)} wins`, detail: '', text: `${name(winner)} wins` };
  if (ending.result === '1/2-1/2') return { title: 'Draw', detail: '', text: 'Draw' };
  return { title: 'Game over', detail: '', text: 'Game over' };
}

/** The one line shown for a finished game, e.g. "Black resigned · White
 *  wins" or "Draw by threefold repetition". `names` replace White/Black. */
export function endingText(ending: Ending, names?: EndingNames): string {
  return words(ending, names).text;
}

/** The headline of a result panel: "White wins", "Draw", "Game aborted". */
export function endingTitle(ending: Ending, names?: EndingNames): string {
  return words(ending, names).title;
}

/** The line under `endingTitle`: "by resignation", "on time", "by
 *  threefold repetition", "Black ran out of time, but White cannot
 *  checkmate"; empty for an abort. */
export function endingDetail(ending: Ending, names?: EndingNames): string {
  return words(ending, names).detail;
}

/** Whether the ending is a draw (an abort is not). */
export function isDraw(ending: Ending): boolean {
  return ending.result === '1/2-1/2' || (ending.termination !== 'unknown' && DRAWS.has(ending.termination));
}
