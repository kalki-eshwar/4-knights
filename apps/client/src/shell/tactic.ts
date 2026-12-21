// A tactic as a database holds it: a position and the moves that win, not a
// whole game. It is written as a game that starts from that position (a PGN
// with a FEN tag), so any database can hold it and the board opens it as is.

import { buildPgn } from './pgn';
import type { Line } from '../types';

/** The position `fen` of `line` with the moves played after it as the solution. Throws when there is nothing to show. */
export function tacticPgn(line: Line, fen: string): string {
  const at = fen === line.startFen ? -1 : line.moves.findIndex((m) => m.fen === fen);
  if (at === -1 && fen !== line.startFen) {
    throw new Error('Go to a position on the main line of the game to save it as a tactic.');
  }
  const solution = line.moves.slice(at + 1);
  if (solution.length === 0) {
    throw new Error('Play the solution on the board first: a tactic is a position and the moves that win.');
  }
  return buildPgn({ header: { event: 'Tactic', white: 'Tactic', black: '?', result: '*' }, startFen: fen, moves: solution });
}
