// Opening books: see the book's moves for the position on the analysis board,
// and build a book from the open database's opening tree.

import { useState } from 'react';
import type { Shell } from '../App';
import { call, readTextFiles, saveText } from '../api';
import { bookKey, isBook, useBooks, type Book, type BookMove } from '../books';
import type { PlayResult, TreeJson } from '../types';

type Tab = 'browse' | 'build';

export function Books({ shell }: { shell: Shell }) {
  const lib = useBooks();
  const [tab, setTab] = useState<Tab>('browse');
  const [chosen, setChosen] = useState<string | null>(null);
  const book = lib.books.find((b) => b.name === chosen) ?? lib.books[0] ?? null;
  const moves: BookMove[] = book?.positions[bookKey(shell.boardFen)] ?? [];

  async function load() {
    try {
      for (const f of await readTextFiles('.json,application/json', true)) {
        const parsed = JSON.parse(f.text);
        if (!isBook(parsed)) throw new Error(`${f.name} is not a 4Knights opening book.`);
        lib.add(parsed);
        setChosen(parsed.name);
      }
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    }
  }

  return (
    <div className="page narrow">
      <h1>Opening books</h1>
      <div className="segmented review-tabs" role="tablist">
        {(['browse', 'build'] as const).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>
            {t === 'browse' ? 'Browse' : 'Build from a database'}
          </button>
        ))}
      </div>

      {tab === 'browse' ? (
        <>
          <div className="form-grid">
            <label>
              Book
              <select value={book?.name ?? ''} onChange={(e) => setChosen(e.target.value)} disabled={lib.books.length === 0}>
                {lib.books.length === 0 && <option>No books yet</option>}
                {lib.books.map((b) => (
                  <option key={b.name} value={b.name}>
                    {b.name} ({Object.keys(b.positions).length} positions)
                  </option>
                ))}
              </select>
            </label>
          </div>
          <p>
            <button className="button" onClick={load}>
              Load a book file…
            </button>
            {book && (
              <>
                <button className="button" onClick={() => saveText(`${book.name}.json`, JSON.stringify(book)).catch((e) => shell.notify((e as Error).message, 'error'))}>
                  Save as file
                </button>
                <button className="button ghost" onClick={() => lib.remove(book.name)}>
                  Remove
                </button>
              </>
            )}
          </p>
          {book ? (
            <>
              <h2>Book moves here</h2>
              {moves.length === 0 ? (
                <p className="muted">The book has nothing for the position on the analysis board.</p>
              ) : (
                <table className="report">
                  <tbody>
                    {moves.map((m) => (
                      <tr key={m.uci}>
                        <td>
                          <strong>{m.san}</strong>
                        </td>
                        <td>{m.games.toLocaleString()} games</td>
                        <td className="bar-cell">
                          <div className="weight-bar" style={{ width: `${Math.max(3, m.weight)}%` }}>
                            {m.weight.toFixed(0)}%
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </>
          ) : (
            <p className="muted">Build a book from your database, or load one from a file.</p>
          )}
        </>
      ) : (
        <Builder shell={shell} onBuilt={(b) => (lib.add(b), setChosen(b.name), setTab('browse'))} />
      )}
    </div>
  );
}

function Builder({ shell, onBuilt }: { shell: Shell; onBuilt: (b: Book) => void }) {
  const [name, setName] = useState('My book');
  const [depth, setDepth] = useState(12);
  const [minGames, setMinGames] = useState(10);
  const [breadth, setBreadth] = useState(3);
  const [busy, setBusy] = useState<string | null>(null);

  async function build() {
    const book: Book = { format: '4knights-book', version: 1, name: name.trim() || 'My book', positions: {} };
    const queue: { fen: string; ply: number }[] = [{ fen: shell.info?.start_fen ?? 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', ply: 0 }];
    const seen = new Set<string>();
    let nodes = 0;
    try {
      while (queue.length && nodes < 400) {
        const { fen, ply } = queue.shift()!;
        const key = bookKey(fen);
        if (seen.has(key) || ply >= depth) continue;
        seen.add(key);
        setBusy(`Reading position ${++nodes}…`);
        const tree = await call<TreeJson>('tree', { fen });
        const total = tree.moves.reduce((s, m) => s + m.games, 0) || 1;
        const picked = tree.moves.filter((m) => m.games >= minGames).sort((a, b) => b.games - a.games).slice(0, breadth);
        if (!picked.length) continue;
        book.positions[key] = picked.map((m) => ({ uci: m.uci, san: m.san, games: m.games, weight: (m.games / total) * 100 }));
        for (const m of picked) {
          const r = await call<PlayResult>('play', { fen, uci: m.uci });
          queue.push({ fen: r.position.fen, ply: ply + 1 });
        }
      }
      if (Object.keys(book.positions).length === 0) shell.notify('No position has enough games. Lower the minimum.', 'info');
      else {
        shell.notify(`Built ${book.name}: ${Object.keys(book.positions).length} positions`, 'success');
        onBuilt(book);
      }
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    } finally {
      setBusy(null);
    }
  }

  if (!shell.db) {
    return (
      <p className="lead">
        A book is built from a database's opening tree.{' '}
        <button className="button" onClick={shell.openDatabase}>
          Open a database
        </button>
      </p>
    );
  }
  return (
    <>
      <p className="muted">Walks the opening tree of {shell.db.name} from the start and keeps the most played moves. At most 400 positions.</p>
      <div className="form-grid">
        <label>
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          Depth (moves)
          <select value={depth} onChange={(e) => setDepth(Number(e.target.value))}>
            {[6, 8, 10, 12, 16, 20].map((n) => (
              <option key={n} value={n}>{n / 2}</option>
            ))}
          </select>
        </label>
        <label>
          Games at least
          <select value={minGames} onChange={(e) => setMinGames(Number(e.target.value))}>
            {[1, 5, 10, 50, 200].map((n) => (
              <option key={n} value={n}>{n}</option>
            ))}
          </select>
        </label>
        <label>
          Moves per position
          <select value={breadth} onChange={(e) => setBreadth(Number(e.target.value))}>
            {[1, 2, 3, 4, 5].map((n) => (
              <option key={n} value={n}>{n}</option>
            ))}
          </select>
        </label>
      </div>
      <p>
        <button className="button primary" onClick={build} disabled={busy !== null}>
          {busy ?? 'Build the book'}
        </button>
      </p>
    </>
  );
}
