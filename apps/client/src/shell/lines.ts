import { call } from '../api';
import type { PlayResult } from '../types';

/** A line of UCI moves from `fen` written in SAN, up to `max` moves. */
export async function uciToSan(fen: string, ucis: string[], max = 8): Promise<string[]> {
  const out: string[] = [];
  let cur = fen;
  for (const uci of ucis.slice(0, max)) {
    const r = await call<PlayResult>('play', { fen: cur, uci });
    out.push(r.san);
    cur = r.position.fen;
  }
  return out;
}

/** "1. e4 e5 2. Nf3", numbered from the side to move in `fen`. */
export function numbered(fen: string, san: string[]): string {
  let n = Number(fen.split(' ')[5]) || 1;
  let white = fen.split(' ')[1] !== 'b';
  return san
    .map((m, i) => {
      const label = white ? `${n}. ` : i === 0 ? `${n}... ` : '';
      if (!white) n++;
      white = !white;
      return label + m;
    })
    .join(' ');
}
