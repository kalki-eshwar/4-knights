// Builds a repertoire line on a board, with an opening book beside it that
// shows what is played in each position: click a book move (or play it on the
// board) and the line grows; add it to the repertoire when it is long enough.

import { useEffect, useRef, useState } from 'react';
import type { Shell } from '../App';
import { call } from '../api';
import { bookMoves, useBooks } from '../books';
import { START_FEN } from '../chess';
import { MASTERS_BOOK } from '../data/builtinBooks';
import { useRepertoire, writeMoves } from '../repertoire';
import type { Color, MoveJson, PlayResult, PositionJson } from '../types';
import { Board } from './Board';
import { Icon } from './Icon';

/** How far "Follow the book" goes in one press, in half-moves. */
const FOLLOW = 8;

export function LineBuilder({ shell }: { shell: Shell }) {
  const lib = useBooks();
  const rep = useRepertoire();
  const [bookName, setBookName] = useState(MASTERS_BOOK);
  const [color, setColor] = useState<Color>('w');
  const [moves, setMoves] = useState<MoveJson[]>([]);
  const [position, setPosition] = useState<PositionJson | null>(null);
  const [name, setName] = useState('');
  const busy = useRef(false);

  const book = lib.books.find((b) => b.name === bookName) ?? lib.books[0] ?? null;
  const fen = moves.length ? moves[moves.length - 1].fen : START_FEN;
  const options = bookMoves(book, fen);
  const last = moves[moves.length - 1];

  useEffect(() => {
    let cancelled = false;
    call<PositionJson>('position', { fen })
      .then((p) => !cancelled && setPosition(p))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [fen]);

  async function play(uci: string) {
    if (busy.current) return;
    busy.current = true;
    try {
      const r = await call<PlayResult>('play', { fen, uci });
      setMoves((m) => [...m, { uci: r.uci, san: r.san, fen: r.position.fen }]);
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    } finally {
      busy.current = false;
    }
  }

  async function follow() {
    if (busy.current) return;
    busy.current = true;
    try {
      let at = fen;
      const added: MoveJson[] = [];
      for (let i = 0; i < FOLLOW; i++) {
        const top = bookMoves(book, at)[0];
        if (!top) break;
        const r = await call<PlayResult>('play', { fen: at, uci: top.uci });
        added.push({ uci: r.uci, san: r.san, fen: r.position.fen });
        at = r.position.fen;
      }
      if (added.length === 0) shell.notify('The book has no move here.', 'info');
      setMoves((m) => [...m, ...added]);
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    } finally {
      busy.current = false;
    }
  }

  const fromBoard = shell.boardLine.startFen === START_FEN && shell.boardLine.moves.length > 0;

  function add() {
    if (moves.length === 0) return;
    rep.add(name.trim() || writeMoves(moves.slice(0, 4)), color, moves);
    shell.notify('Added to your repertoire', 'success');
    setMoves([]);
    setName('');
  }

  return (
    <div className="builder">
      <div className="builder-board">
        <Board
          fen={fen}
          orientation={color}
          legal={position?.fen === fen ? position.legal : []}
          onMove={play}
          lastMove={last ? { from: last.uci.slice(0, 2), to: last.uci.slice(2, 4) } : null}
          checkSquare={position?.fen === fen ? position.check_square : null}
        />
      </div>
      <div className="builder-side">
        <div className="builder-row">
          <label>
            Opening book
            <select value={book?.name ?? ''} onChange={(e) => setBookName(e.target.value)} disabled={lib.books.length === 0}>
              {lib.books.length === 0 && <option>Loading…</option>}
              {lib.books.map((b) => (
                <option key={b.name} value={b.name}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
          <div className="builder-color">
            <span className="label-text">You play</span>
            <div className="segmented" role="radiogroup" aria-label="You play">
              {(['w', 'b'] as const).map((c) => (
                <button key={c} role="radio" aria-checked={color === c} className={color === c ? 'active' : ''} onClick={() => setColor(c)}>
                  {c === 'w' ? 'White' : 'Black'}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="builder-line" aria-live="polite">
          {moves.length ? writeMoves(moves) : <span className="muted">Pick a book move below, or play it on the board.</span>}
        </div>

        <div className="book-moves">
          <div className="book-moves-head">
            <strong>Book moves</strong>
            <span className="muted small">{position?.turn === 'b' ? 'Black' : 'White'} to move</span>
          </div>
          {options.length === 0 ? (
            <p className="muted small">The book ends here{moves.length ? '. This is a good place to stop.' : '.'}</p>
          ) : (
            options.map((m) => (
              <button key={m.uci} className="book-row" onClick={() => play(m.uci)}>
                <strong>{m.san}</strong>
                <span className="book-bar" aria-hidden="true">
                  <i style={{ width: `${Math.max(3, m.weight)}%` }} />
                </span>
                <span className="book-pct">{m.weight.toFixed(0)}%</span>
                <span className="muted small">{m.games.toLocaleString()} games</span>
              </button>
            ))
          )}
        </div>

        <div className="builder-actions">
          <button className="button" onClick={() => setMoves((m) => m.slice(0, -1))} disabled={moves.length === 0}>
            <Icon name="undo" /> Undo
          </button>
          <button className="button" onClick={() => setMoves([])} disabled={moves.length === 0}>
            Start again
          </button>
          <button className="button" onClick={follow} disabled={options.length === 0}>
            Follow the book
          </button>
          {fromBoard && (
            <button className="button ghost" onClick={() => setMoves(shell.boardLine.moves)}>
              Use the analysis board
            </button>
          )}
        </div>

        <div className="builder-add">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name, e.g. Najdorf with Be3" aria-label="Name of the line" />
          <button className="button primary" onClick={add} disabled={moves.length === 0}>
            Add to repertoire
          </button>
        </div>
      </div>
    </div>
  );
}
