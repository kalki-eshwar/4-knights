// Export: save the game on the board, or games found in the open database,
// as a PGN file.

import { useState } from 'react';
import type { Shell } from '../App';
import { call, saveText } from '../api';
import { readNotes } from '../annotations';
import { buildPgn } from '../shell/pgn';
import type { GameJson, SearchReport } from '../types';

export function Export({ shell }: { shell: Shell }) {
  const line = shell.boardLine;
  const [player, setPlayer] = useState('');
  const [result, setResult] = useState('');
  const [limit, setLimit] = useState(100);
  const [busy, setBusy] = useState<string | null>(null);

  async function save(name: string, text: string) {
    try {
      if (await saveText(name, text)) shell.notify(`Saved ${name}`, 'success');
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    }
  }

  const current = line.moves.length ? buildPgn({ header: line.header, startFen: line.startFen, moves: line.moves, notes: readNotes(line.startFen, line.moves.map((m) => m.uci)) }) : '';

  async function exportFound() {
    try {
      setBusy('Searching…');
      const found = await call<SearchReport>('search_games', { player, result, limit });
      const parts: string[] = [];
      for (let i = 0; i < found.games.length; i++) {
        setBusy(`Collecting ${i + 1} of ${found.games.length}…`);
        const g = await call<GameJson>('load_game', { id: found.games[i].id });
        parts.push(g.pgn.trim());
      }
      if (parts.length === 0) shell.notify('No games match.', 'info');
      else await save(`${player.trim() || 'games'}.pgn`, parts.join('\n\n') + '\n');
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="page narrow">
      <h1>Export</h1>

      <section className="setting-block">
        <h2>The game on the analysis board</h2>
        {current ? (
          <>
            <textarea className="pgn-preview" readOnly value={current} rows={8} aria-label="PGN" />
            <p>
              <button className="button primary" onClick={() => save('game.pgn', current)}>
                Save as PGN
              </button>
              <button
                className="button"
                onClick={() => navigator.clipboard.writeText(current).then(() => shell.notify('Copied', 'success'))}
              >
                Copy
              </button>
            </p>
          </>
        ) : (
          <p className="muted">Nothing on the board yet. Open a game on the analysis board.</p>
        )}
      </section>

      <section className="setting-block">
        <h2>Games from the open database</h2>
        {shell.db ? (
          <>
            <div className="form-grid">
              <label>
                Player (any colour)
                <input value={player} onChange={(e) => setPlayer(e.target.value)} placeholder="Carlsen" />
              </label>
              <label>
                Result
                <select value={result} onChange={(e) => setResult(e.target.value)}>
                  <option value="">Any</option>
                  <option value="1-0">1-0</option>
                  <option value="0-1">0-1</option>
                  <option value="1/2-1/2">½-½</option>
                </select>
              </label>
              <label>
                At most
                <select value={limit} onChange={(e) => setLimit(Number(e.target.value))}>
                  {[50, 100, 250, 500, 1000].map((n) => (
                    <option key={n} value={n}>
                      {n} games
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <p>
              <button className="button primary" onClick={exportFound} disabled={busy !== null}>
                {busy ?? 'Export these games'}
              </button>
            </p>
          </>
        ) : (
          <p className="muted">Open a database to export games from it.</p>
        )}
      </section>
    </div>
  );
}
