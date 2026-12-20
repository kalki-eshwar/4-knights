// The material each side has taken, and who is ahead, as under the board on
// Lichess: the captured pieces in a row and "+3" for the side that is ahead.

import { GLYPH } from '../chess';

const VALUE: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9 };
const START: Record<string, number> = { p: 8, n: 2, b: 2, r: 2, q: 1 };
const ORDER = ['q', 'r', 'b', 'n', 'p'];

export interface MaterialCount {
  /** Pieces White has taken, by black piece letter (p, n, b, r, q), and likewise Black. */
  whiteTook: string[];
  blackTook: string[];
  /** Points White is ahead (negative: Black is ahead). */
  diff: number;
}

/** Counts what each side has lost from the piece placement of a FEN. Promotions are
 *  accounted for as on Lichess: an extra queen makes the other side's loss smaller. */
export function material(fen: string): MaterialCount {
  const placement = fen.split(' ')[0] ?? '';
  const on: Record<string, number> = {};
  for (const ch of placement) if (/[pnbrqPNBRQ]/.test(ch)) on[ch] = (on[ch] ?? 0) + 1;
  const missing = (color: 'w' | 'b'): string[] => {
    const out: string[] = [];
    for (const p of ORDER) {
      const have = on[color === 'w' ? p.toUpperCase() : p] ?? 0;
      for (let i = 0; i < Math.max(0, START[p] - have); i++) out.push(p);
    }
    return out;
  };
  const points = (color: 'w' | 'b') =>
    ORDER.reduce((sum, p) => sum + VALUE[p] * (on[color === 'w' ? p.toUpperCase() : p] ?? 0), 0);
  return { whiteTook: missing('b'), blackTook: missing('w'), diff: points('w') - points('b') };
}

export function MaterialRow({ fen, side }: { fen: string; side: 'w' | 'b' }) {
  const m = material(fen);
  const took = side === 'w' ? m.whiteTook : m.blackTook;
  const ahead = side === 'w' ? m.diff : -m.diff;
  return (
    <div className="material" aria-label={`${side === 'w' ? 'White' : 'Black'} has taken ${took.length} pieces`}>
      <span className="material-pieces" aria-hidden>
        {took.map((p, i) => (
          <span key={i} className={`mpiece ${side === 'w' ? 'of-black' : 'of-white'} ${i > 0 && took[i - 1] !== p ? 'gap' : ''}`}>
            {GLYPH[p]}
            {'\ufe0e'}
          </span>
        ))}
      </span>
      {ahead > 0 && <span className="material-diff">+{ahead}</span>}
    </div>
  );
}
