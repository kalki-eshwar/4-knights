// Turning pasted text into something to show: a position (FEN) or a game
// (PGN, with its variations and comments).

import { call } from '../api';
import type { PositionJson } from '../types';
import { fromMoves } from './gametree';
import { importGame, type Imported, type ParsedGame } from './pgnImport';

/** Looks like a FEN: ranks separated by slashes, then the side to move. */
export const looksLikeFen = (text: string): boolean => /^[pnbrqkPNBRQK1-8]+(\/[pnbrqkPNBRQK1-8]+){7}\s+[wb](\s|$)/.test(text.trim());

/** The first game of a text, or an error that says what was wrong. */
export async function readPasted(text: string): Promise<Imported> {
  const t = text.trim();
  if (!t) throw new Error('There is nothing to paste: the clipboard is empty.');
  if (looksLikeFen(t.split('\n')[0])) {
    const p = await call<PositionJson>('position', { fen: t.split('\n')[0].trim() });
    return {
      line: { startFen: p.fen, moves: [], title: 'Position from FEN', orientation: p.turn },
      tree: fromMoves([]),
      notes: {},
    };
  }
  const r = await call<{ games: ParsedGame[] }>('parse_pgn', { text: t });
  const game = r.games[0];
  if (!game || (game.nodes.length === 0 && game.tags.length === 0)) {
    throw new Error('That is neither a position (FEN) nor a game (PGN).');
  }
  const done = importGame(game);
  if (r.games.length > 1) done.line.title = `${done.line.title} (first of ${r.games.length} games)`;
  if (game.errors.length) done.line.title = `${done.line.title ?? ''} (some moves could not be read)`.trim();
  return done;
}
