import { call } from '../api';
import { START_FEN } from '../chess';
import type { MoveJson, PlayResult, PositionJson } from '../types';

const bare = (san: string) => san.replace(/[+#!?]/g, '');

/** The moves of a line written in SAN ("e4", "Nf3", "O-O"), played from
 *  `startFen`, with the position after each. Throws when a move is not legal. */
export async function movesFromSan(tokens: string[], startFen = START_FEN): Promise<MoveJson[]> {
  let pos = await call<PositionJson>('position', { fen: startFen });
  const out: MoveJson[] = [];
  for (const token of tokens) {
    const m = pos.legal.find((l) => bare(l.san) === bare(token));
    if (!m) throw new Error(`"${token}" is not a legal move after ${out.length} moves.`);
    const r = await call<PlayResult>('play', { fen: pos.fen, uci: m.uci });
    out.push({ uci: r.uci, san: r.san, fen: r.position.fen });
    pos = r.position;
  }
  return out;
}
