// The databases of this device. One is the main database: the one the
// search, the opening tree and the games list read. Any other can be made
// the main one in a click, merged into it, or taken off the list.

import { useEffect, useState } from 'react';
import type { Shell } from '../App';
import { call, pickFolder, pickNewFolder, inDesktopApp } from '../api';
import { RIcon } from '../components/Art';
import { importPgnFile, importSummary } from '../shell/importer';
import type { KnownDb } from '../shell/databases';
import type { ImportProgress, ImportReport } from '../types';

const ago = (ms: number): string => {
  const days = Math.floor((Date.now() - ms) / 86_400_000);
  return days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
};

export function Manager({ shell }: { shell: Shell }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<KnownDb | null>(null);
  const [progress, setProgress] = useState<ImportProgress | null>(null);
  const db = shell.db;

  // Merging a big database takes a while: show how far it is.
  useEffect(() => {
    if (!busy) {
      setProgress(null);
      return;
    }
    const timer = setInterval(() => {
      call<ImportProgress>('import_progress').then(setProgress).catch(() => undefined);
    }, 700);
    return () => clearInterval(timer);
  }, [busy]);

  async function run<T>(what: string, job: () => Promise<T>): Promise<T | undefined> {
    setBusy(what);
    try {
      return await job();
    } catch (e) {
      shell.notify((e as Error).message, 'error');
      return undefined;
    } finally {
      setBusy(null);
    }
  }

  async function addPgn() {
    const r = await run('Importing…', importPgnFile);
    if (r) {
      shell.setDb(r.database);
      shell.notify(importSummary(r), 'success');
    }
  }

  async function merge(from: KnownDb) {
    setConfirm(null);
    const r = await run(`Merging ${from.name}…`, () => call<ImportReport>('merge_database', { path: from.path }));
    if (r) {
      shell.setDb(r.database);
      shell.notify(
        `Added ${r.games.toLocaleString()} games from ${from.name}` +
          (r.duplicates ? `; ${r.duplicates.toLocaleString()} were already there` : ''),
        'success',
      );
    }
  }

  async function mergeFolder() {
    const path = await pickFolder('Choose the database folder to merge into the main database');
    if (!path) return;
    const name = path.split(/[\\/]/).filter(Boolean).pop() ?? path;
    setConfirm({ path, name, games: 0, years: '', seen: Date.now() });
  }

  async function exportAll() {
    const path = await pickNewFolder('Export every game as PGN', 'games.pgn');
    if (!path) return;
    const r = await run('Exporting…', () => call<{ games: number; path: string }>('export_database', { path }));
    if (r) shell.notify(`Saved ${r.games.toLocaleString()} games to ${r.path}`, 'success');
  }

  const others = shell.known.filter((d) => d.path !== db?.path);
  const pct =
    progress?.active && progress.bytes_total > 0 ? Math.min(100, Math.round((progress.bytes_done / progress.bytes_total) * 100)) : null;

  return (
    <div className="page">
      <h1>Databases</h1>
      <p className="lead">
        The <strong>main database</strong> is the one the search, the opening tree and the games list read. Switch it here, or from the
        Database tab beside the analysis board.
      </p>

      <div className="db-actions">
        <button className="button primary" onClick={shell.openDatabase} disabled={!!busy}>
          <RIcon name="folder" size={18} /> Open a database…
        </button>
        <button className="button" onClick={shell.newDatabase} disabled={!!busy}>
          <RIcon name="plus" size={18} /> New database…
        </button>
        <button className="button" onClick={addPgn} disabled={!db || !!busy}>
          <RIcon name="import" size={18} /> Add games from PGN…
        </button>
        <button className="button" onClick={mergeFolder} disabled={!db || !!busy}>
          <RIcon name="layers" size={18} /> Merge a database folder…
        </button>
      </div>
      {busy && (
        <p className="muted" role="status">
          {busy}
          {pct !== null ? ` ${pct}%` : ''}
          {progress?.active && progress.games > 0 ? ` · ${progress.games.toLocaleString()} added` : ''}
        </p>
      )}

      {confirm && db && (
        <div className="setting-block" role="alertdialog" aria-label="Confirm the merge">
          <p>
            Add every game of <strong>{confirm.name}</strong>
            {confirm.games ? ` (${confirm.games.toLocaleString()} games)` : ''} to <strong>{db.name}</strong>? Games that are already
            there are skipped. <strong>{confirm.name}</strong> stays as it is.
          </p>
          <button className="button primary" onClick={() => void merge(confirm)}>
            Merge
          </button>
          <button className="button" onClick={() => setConfirm(null)}>
            Cancel
          </button>
        </div>
      )}

      <h2>Main database</h2>
      {db ? (
        <article className="db-row main">
          <RIcon name="database" size={26} />
          <div className="db-info">
            <strong>{db.name}</strong> <span className="tag">Main</span>
            <div className="muted small">{db.path}</div>
            <div className="muted small">
              {db.games.toLocaleString()} games · {db.players.toLocaleString()} players · {db.events.toLocaleString()} events
              {db.first_year ? ` · ${db.first_year}–${db.last_year ?? ''}` : ''}
              {db.annotated ? ` · ${db.annotated.toLocaleString()} annotated` : ''}
            </div>
          </div>
          <div className="db-buttons">
            <button className="button" onClick={() => shell.go('database', 'database')}>
              Search
            </button>
            <button className="button" onClick={exportAll} disabled={!!busy || db.games === 0}>
              Export as PGN
            </button>
          </div>
        </article>
      ) : (
        <p className="muted">No database is open. Open or create one above.</p>
      )}

      <h2>Other databases</h2>
      {others.length === 0 ? (
        <p className="muted">
          Databases you open or create are listed here, so you can switch between them. {inDesktopApp ? '' : 'Folders are on the machine that runs the chess backend.'}
        </p>
      ) : (
        <ul className="db-list">
          {others.map((d) => (
            <li key={d.path} className="db-row">
              <RIcon name="database" size={26} />
              <div className="db-info">
                <strong>{d.name}</strong>
                <div className="muted small">{d.path}</div>
                <div className="muted small">
                  {d.games.toLocaleString()} games{d.years ? ` · ${d.years}` : ''} · last open {ago(d.seen)}
                </div>
              </div>
              <div className="db-buttons">
                <button className="button primary" onClick={() => void run('Opening…', () => shell.switchDatabase(d.path))} disabled={!!busy}>
                  Make main
                </button>
                <button className="button" onClick={() => setConfirm(d)} disabled={!db || !!busy} title="Add its games to the main database">
                  Merge into main
                </button>
                <button className="button ghost" onClick={() => shell.forgetDatabase(d.path)} disabled={!!busy} title="Take it off this list; the files stay where they are">
                  Remove from list
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
