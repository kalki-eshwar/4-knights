// Database manager: what the open database holds, and the ways to add to it.
// Merging is adding the games of another PGN file: games already present
// (the same players, event, date and moves) are skipped, so a merge never
// makes duplicates.

import { useState } from 'react';
import type { Shell } from '../App';
import { importPgnFile, importSummary } from '../shell/importer';

export function Manager({ shell }: { shell: Shell }) {
  const [busy, setBusy] = useState(false);
  const db = shell.db;

  async function add() {
    setBusy(true);
    try {
      const r = await importPgnFile();
      if (r) {
        shell.setDb(r.database);
        shell.notify(importSummary(r), 'success');
      }
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page narrow">
      <h1>Database manager</h1>
      {db ? (
        <>
          <h2>{db.name}</h2>
          <dl className="facts">
            <div><dt>Games</dt><dd>{db.games.toLocaleString()}</dd></div>
            <div><dt>Players</dt><dd>{db.players.toLocaleString()}</dd></div>
            <div><dt>Events</dt><dd>{db.events.toLocaleString()}</dd></div>
            <div><dt>Annotated</dt><dd>{db.annotated.toLocaleString()}</dd></div>
            <div><dt>Years</dt><dd>{db.first_year ?? '–'} to {db.last_year ?? '–'}</dd></div>
            <div><dt>Positions indexed</dt><dd>{db.index_positions.toLocaleString()}</dd></div>
          </dl>
          <p className="muted small">{db.path}</p>
          <h2>Add and merge</h2>
          <p className="muted">Choose a PGN file (plain, .zst or .gz). To merge another database, export it as PGN first, then add the file here. Duplicates are skipped.</p>
          <p>
            <button className="button primary" onClick={add} disabled={busy}>{busy ? 'Importing…' : 'Add games from a PGN file…'}</button>
            <button className="button" onClick={() => shell.go('export', 'database')}>Export games</button>
          </p>
        </>
      ) : (
        <p className="lead">No database is open.</p>
      )}
      <h2>Databases</h2>
      <p>
        <button className="button" onClick={shell.openDatabase}>Open another…</button>
        <button className="button" onClick={shell.newDatabase}>New empty database…</button>
      </p>
    </div>
  );
}
