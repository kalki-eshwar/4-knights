// A window for building an opening book from the main database: the
// choices, a progress bar while it reads the opening tree, and the result.

import { useEffect, useRef, useState } from 'react';
import type { Shell } from '../App';
import { call } from '../api';
import { bookKey, useBooks, type Book } from '../books';
import type { PlayResult, TreeJson } from '../types';

const LIMIT = 400;

export function BuildBook({ shell, onClose }: { shell: Shell; onClose: () => void }) {
  const lib = useBooks();
  const [name, setName] = useState('My book');
  const [depth, setDepth] = useState(12);
  const [minGames, setMinGames] = useState(10);
  const [breadth, setBreadth] = useState(3);
  const [progress, setProgress] = useState<{ done: number; waiting: number } | null>(null);
  const [built, setBuilt] = useState<Book | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const cancelled = useRef(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !progress && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, progress]);
  useEffect(() => () => void (cancelled.current = true), []);

  async function build() {
    cancelled.current = false;
    setProblem(null);
    const book: Book = { format: '4knights-book', version: 1, name: name.trim() || 'My book', positions: {} };
    const queue: { fen: string; ply: number }[] = [{ fen: shell.info?.start_fen ?? 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', ply: 0 }];
    const seen = new Set<string>();
    let done = 0;
    setProgress({ done: 0, waiting: 1 });
    try {
      while (queue.length && done < LIMIT && !cancelled.current) {
        const { fen, ply } = queue.shift()!;
        const key = bookKey(fen);
        if (seen.has(key) || ply >= depth) continue;
        seen.add(key);
        const tree = await call<TreeJson>('tree', { fen });
        const total = tree.moves.reduce((s, m) => s + m.games, 0) || 1;
        const picked = tree.moves.filter((m) => m.games >= minGames).sort((a, b) => b.games - a.games).slice(0, breadth);
        done++;
        if (picked.length) {
          book.positions[key] = picked.map((m) => ({ uci: m.uci, san: m.san, games: m.games, weight: (m.games / total) * 100 }));
          for (const m of picked) {
            const r = await call<PlayResult>('play', { fen, uci: m.uci });
            queue.push({ fen: r.position.fen, ply: ply + 1 });
          }
        }
        setProgress({ done, waiting: queue.length });
      }
      if (cancelled.current) return;
      if (Object.keys(book.positions).length === 0) setProblem('No position has that many games. Lower “Games at least”.');
      else {
        lib.add(book);
        setBuilt(book);
      }
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setProgress(null);
    }
  }

  const busy = progress !== null;
  const share = progress ? Math.min(100, Math.round((progress.done / Math.min(LIMIT, progress.done + progress.waiting)) * 100)) : 0;
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Build an opening book">
        <div className="modal-head">
          <h2>Build an opening book</h2>
          <button className="button ghost small" onClick={onClose} disabled={busy}>
            Close
          </button>
        </div>
        {!shell.db ? (
          <>
            <p className="lead">A book is built from the opening tree of a database. Open one first.</p>
            <button className="button primary" onClick={() => void shell.openDatabase().then(onClose)}>
              Open a database…
            </button>
          </>
        ) : built ? (
          <>
            <p className="lead">
              <strong>{built.name}</strong> is ready: {Object.keys(built.positions).length.toLocaleString()} positions. It now shows as the Book tab beside the analysis board.
            </p>
            <button
              className="button primary"
              onClick={() => {
                onClose();
                shell.go('books', 'prepare');
              }}
            >
              Open the books
            </button>
            <button className="button" onClick={onClose}>
              Done
            </button>
          </>
        ) : (
          <>
            <p className="muted small">
              Walks the opening tree of <strong>{shell.db.name}</strong> from the start position and keeps the most played moves, up to {LIMIT} positions.
            </p>
            <div className="form-grid">
              <label>
                Name
                <input value={name} onChange={(e) => setName(e.target.value)} disabled={busy} />
              </label>
              <label>
                Depth (moves)
                <select value={depth} onChange={(e) => setDepth(Number(e.target.value))} disabled={busy}>
                  {[6, 8, 10, 12, 16, 20].map((n) => (
                    <option key={n} value={n}>
                      {n / 2}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Games at least
                <select value={minGames} onChange={(e) => setMinGames(Number(e.target.value))} disabled={busy}>
                  {[1, 5, 10, 50, 200].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Moves per position
                <select value={breadth} onChange={(e) => setBreadth(Number(e.target.value))} disabled={busy}>
                  {[1, 2, 3, 4, 5].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {problem && (
              <p className="muted" role="alert">
                {problem}
              </p>
            )}
            {progress ? (
              <div className="progress-block" role="status">
                <progress value={share} max={100} aria-label="Building the book" />
                <span className="muted small">
                  {progress.done.toLocaleString()} positions read, {progress.waiting.toLocaleString()} waiting
                </span>
                <button className="button ghost small" onClick={() => (cancelled.current = true)}>
                  Stop
                </button>
              </div>
            ) : (
              <p>
                <button className="button primary" onClick={build}>
                  Build the book
                </button>
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
