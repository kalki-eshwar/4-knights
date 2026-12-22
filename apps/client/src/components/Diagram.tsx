// A small, static picture of a position, for reports and printing.

import { parseBoard } from '../chess';
import type { Color } from '../types';

const GLYPH: Record<string, string> = {
  wk: '\u2654', wq: '\u2655', wr: '\u2656', wb: '\u2657', wn: '\u2658', wp: '\u2659',
  bk: '\u265A', bq: '\u265B', br: '\u265C', bb: '\u265D', bn: '\u265E', bp: '\u265F',
};

export function Diagram({ fen, size = 200, orientation = 'w', caption, lastMove }: { fen: string; size?: number; orientation?: Color; caption?: string; lastMove?: string | null }) {
  // The squares of the last move ("e2e4"), shown in another colour.
  const marked = lastMove ? [lastMove.slice(0, 2), lastMove.slice(2, 4)] : [];
  const pieces = parseBoard(fen);
  const cell = size / 8;
  return (
    <figure className="diagram" style={{ width: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={caption ?? 'Position'}>
        {pieces.map((p, i) => {
          const file = i % 8;
          const rank = Math.floor(i / 8);
          const x = orientation === 'w' ? file : 7 - file;
          const y = orientation === 'w' ? rank : 7 - rank;
          const dark = (file + rank) % 2 === 1;
          return (
            <g key={i}>
              <rect x={x * cell} y={y * cell} width={cell} height={cell} fill={marked.includes(`${'abcdefgh'[file]}${8 - rank}`) ? (dark ? '#c9a24f' : '#ecd08a') : dark ? '#b7b2ad' : '#f1eeea'} />
              {p && (
                <text
                  x={x * cell + cell / 2}
                  y={y * cell + cell * 0.8}
                  fontSize={cell * 0.82}
                  textAnchor="middle"
                  fill="#141314"
                  style={{ fontFamily: 'var(--piece-font)' }}
                >
                  {GLYPH[`${p.color}${p.role}`]}
                </text>
              )}
            </g>
          );
        })}
        <rect x={0.5} y={0.5} width={size - 1} height={size - 1} fill="none" stroke="#141314" strokeWidth={1} />
      </svg>
      {caption && <figcaption>{caption}</figcaption>}
    </figure>
  );
}
