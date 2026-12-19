// Move list in two columns with move numbers; click a move to jump to it.

import { useEffect, useRef } from 'react';
import { fullmoveOf, turnOf } from '../chess';
import type { MoveJson } from '../types';

interface Props {
  startFen: string;
  moves: MoveJson[];
  /** Number of moves played on the board (0 = start position). */
  current: number;
  onSelect?: (ply: number) => void;
  result?: string | null;
  empty?: string;
}

export function MoveList({ startFen, moves, current, onSelect, result, empty = 'No moves yet.' }: Props) {
  const ref = useRef<HTMLDivElement>(null);

  // Keep the current move visible by scrolling the list itself. Never use
  // scrollIntoView here: it also scrolls the page, which on phones moves
  // the buttons under the player's finger after every move. In games on
  // phones the list is one horizontal strip, so both directions are kept.
  // At the last move of a finished game the result after it is kept in
  // view too (it comes after the moves, off the end of the phone strip).
  useEffect(() => {
    const list = ref.current;
    if (!list) return;
    const atEnd = current === moves.length ? list.querySelector<HTMLElement>('.move-result') : null;
    // A hidden result (wide game panels show it elsewhere) has no box.
    const shown = (e: HTMLElement | null) => (e && e.getClientRects().length > 0 ? e : null);
    const el = shown(atEnd) ?? list.querySelector<HTMLElement>('.move.current');
    if (!el) {
      if (current === 0) {
        list.scrollTop = 0;
        list.scrollLeft = 0;
      }
      return;
    }
    const box = list.getBoundingClientRect();
    const item = el.getBoundingClientRect();
    if (item.top < box.top) list.scrollTop -= box.top - item.top;
    else if (item.bottom > box.bottom) list.scrollTop += item.bottom - box.bottom;
    if (item.left < box.left) list.scrollLeft -= box.left - item.left + 8;
    else if (item.right > box.right) list.scrollLeft += item.right - box.right + 8;
  }, [current, moves.length, result]);

  const startBlack = turnOf(startFen) === 'b';
  const first = fullmoveOf(startFen);
  const rows: { number: number; white?: number; black?: number }[] = [];
  moves.forEach((_, i) => {
    const n = i + (startBlack ? 1 : 0);
    const number = first + Math.floor(n / 2);
    if (n % 2 === 0 || rows.length === 0) rows.push({ number });
    const row = rows[rows.length - 1];
    if (n % 2 === 0) row.white = i;
    else row.black = i;
  });

  const cell = (i: number | undefined) =>
    i === undefined ? (
      <span className="move placeholder">…</span>
    ) : (
      <button
        className={`move ${current === i + 1 ? 'current' : ''}`}
        onClick={() => onSelect?.(i + 1)}
        disabled={!onSelect}
      >
        {moves[i].san}
      </button>
    );

  return (
    <div className="movelist" ref={ref}>
      {moves.length === 0 && <p className="muted small">{empty}</p>}
      {rows.map((r) => (
        <div className="move-row" key={r.number}>
          <span className="move-number">{r.number}.</span>
          {cell(r.white)}
          {r.black !== undefined || r.white === undefined ? cell(r.black) : <span />}
        </div>
      ))}
      {result && <div className="move-result">{result}</div>}
    </div>
  );
}
