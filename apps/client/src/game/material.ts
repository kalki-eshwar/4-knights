// Material difference for the player bars: the pieces one side has more of
// than the other, and the points it is ahead. Display only; it decides
// nothing about the game.

import { parseBoard } from '../chess';
import type { Color } from '../types';

const VALUE: Record<string, number> = { q: 9, r: 5, b: 3, n: 3, p: 1 };
const ORDER = ['q', 'r', 'b', 'n', 'p'];

export interface MaterialSide {
  /** Roles this side has more of, most valuable first, one entry per piece. */
  extra: string[];
  /** Points ahead (0 when level or behind). */
  lead: number;
}

export function materialDiff(fen: string): Record<Color, MaterialSide> {
  const count: Record<Color, Record<string, number>> = { w: {}, b: {} };
  for (const p of parseBoard(fen)) {
    if (p && p.role !== 'k') count[p.color][p.role] = (count[p.color][p.role] ?? 0) + 1;
  }
  const out: Record<Color, MaterialSide> = { w: { extra: [], lead: 0 }, b: { extra: [], lead: 0 } };
  let score = 0;
  for (const role of ORDER) {
    const d = (count.w[role] ?? 0) - (count.b[role] ?? 0);
    score += d * VALUE[role];
    const side = d > 0 ? out.w : out.b;
    for (let i = 0; i < Math.abs(d); i++) side.extra.push(role);
  }
  if (score > 0) out.w.lead = score;
  if (score < 0) out.b.lead = -score;
  return out;
}
