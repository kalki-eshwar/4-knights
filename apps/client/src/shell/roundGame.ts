// A game of a broadcast round as a game for the board. Lichess gives the
// moves and the position on the board separately, and the position is often a
// move ahead: that move is added, so that a live game opens where it is.

import { call } from '../api';
import { addMove, endHere, mainline, movesOf } from './gametree';
import { readPasted } from './paste';
import type { Imported } from './pgnImport';
import type { RoundGame } from './broadcasts';
import type { MoveJson } from '../types';

const placement = (fen: string) => fen.split(' ')[0];

/** Plays `uci` in `fen`; rejects when it is not legal there. */
export type PlayMove = (fen: string, uci: string) => Promise<MoveJson>;

const play: PlayMove = async (fen, uci) => {
  const r = await call<{ uci: string; san: string; position: { fen: string } }>('play', { fen, uci });
  return { uci: r.uci, san: r.san, fen: r.position.fen };
};

export async function withLastMove(got: Imported, g: RoundGame, playMove: PlayMove = play): Promise<Imported> {
  const line = mainline(got.tree);
  const at = line[line.length - 1] ?? 0;
  const fen = at === 0 ? got.line.startFen : got.tree.nodes[at].move!.fen;
  if (!g.live || !g.fen || !g.lastMove || placement(fen) === placement(g.fen)) return got;
  const move = await playMove(fen, g.lastMove).catch(() => null);
  // Only when it leads to the very position: otherwise more than one move is missing, or the moves are the newer ones.
  if (!move || placement(move.fen) !== placement(g.fen)) return got;
  const added = addMove(got.tree, at, move);
  const clock = g.clock[fen.split(' ')[1] === 'b' ? 'b' : 'w'];
  const nodes = added.tree.nodes.slice();
  if (clock !== null) {
    const s = Math.round(clock / 1000);
    const two = (n: number) => String(n).padStart(2, '0');
    nodes[added.id] = { ...nodes[added.id], extra: { commands: `[%clk ${Math.floor(s / 3600)}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}]` } };
  }
  const tree = { nodes };
  return { ...got, tree, line: { ...got.line, moves: movesOf(tree, mainline(tree)) } };
}

/** What the players have played is the game; what anyone tries after it is a variation. */
export const readRoundGame = async (g: RoundGame): Promise<Imported> => {
  const got = await withLastMove(await readPasted(g.pgn), g);
  return { ...got, tree: endHere(got.tree) };
};
