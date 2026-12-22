// Opening books: see the book's moves for the position on the analysis board,
// and build a book from the open database's opening tree.

import { useState } from 'react';
import type { Shell } from '../App';
import { Diagram } from '../components/Diagram';
import { readTextFiles, saveText } from '../api';
import { bookKey, isBook, isBuiltinBook, useBooks, type BookMove } from '../books';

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
                {isBuiltinBook(book.name) ? (
                  <span className="tag">Comes with 4Knights</span>
                ) : (
                  <button className="button ghost" onClick={() => lib.remove(book.name)}>
                    Remove
                  </button>
                )}
              </>
            )}
          </p>
          {book ? (
            <>
              <h2>Book moves for the position on the analysis board</h2>
              <Diagram fen={shell.boardFen} size={150} />
              {moves.length === 0 ? (
                <p className="muted">The book has nothing for this position.</p>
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
                          <div className="share">
                            <div>
                              <div className="weight-bar" style={{ width: `${Math.max(3, m.weight)}%` }} />
                            </div>
                            <span>{m.weight.toFixed(0)}%</span>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </>
          ) : (
            <p className="muted">Loading the books…</p>
          )}
        </>
      ) : (
        <Builder shell={shell} />
      )}
    </div>
  );
}

function Builder({ shell }: { shell: Shell }) {
  return (
    <>
      <p className="lead">Make a book from the opening tree of {shell.db ? shell.db.name : 'a database'}: the most played moves of each position, as deep as you choose.</p>
      <button className="button primary" onClick={shell.openBuildBook}>
        Build a book…
      </button>
    </>
  );
}
