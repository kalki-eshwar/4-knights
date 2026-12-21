// Lichess: bring a player's public games into the open database. Playing on
// lichess.org needs a sign-in the app does not have, so it opens the site.

import { useState } from 'react';
import type { Shell } from '../App';
import { call } from '../api';
import { ExternalLink } from '../components/ExternalLink';
import { userGames } from '../shell/lichess';
import type { ImportReport } from '../types';

export function Lichess({ shell }: { shell: Shell }) {
  const [user, setUser] = useState('');
  const [max, setMax] = useState(100);
  const [busy, setBusy] = useState(false);

  async function bring() {
    setBusy(true);
    try {
      const text = await userGames(user, max);
      if (!text.trim()) throw new Error('That player has no public games.');
      const r = await call<ImportReport>('import_pgn_text', { name: `lichess-${user.trim()}.pgn`, text });
      shell.setDb(r.database);
      shell.notify(`Imported ${r.games} games (${r.duplicates} already there).`, 'success');
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page narrow">
      <h1>Lichess</h1>
      <p className="lead">Bring a player's public Lichess games into your database to study them.</p>
      {shell.db ? (
        <>
          <div className="form-grid">
            <label>
              Lichess user name
              <input value={user} onChange={(e) => setUser(e.target.value)} placeholder="DrNykterstein" />
            </label>
            <label>
              Latest
              <select value={max} onChange={(e) => setMax(Number(e.target.value))}>
                {[20, 100, 300, 1000].map((n) => (
                  <option key={n} value={n}>{n} games</option>
                ))}
              </select>
            </label>
          </div>
          <p>
            <button className="button primary" onClick={bring} disabled={busy || !user.trim()}>
              {busy ? 'Fetching…' : `Import into ${shell.db.name}`}
            </button>
          </p>
        </>
      ) : (
        <p>
          <button className="button primary" onClick={shell.openDatabase}>Open a database first</button>
        </p>
      )}
      <p className="muted small">Games are read from lichess.org, which only receives the user name you type.</p>
      <h2>Play</h2>
      <p>
        <ExternalLink className="button" href="https://lichess.org">Open lichess.org</ExternalLink>
      </p>
      <p className="muted small">Playing Lichess games from inside the app needs a sign-in with a personal token and is not built yet.</p>
    </div>
  );
}
