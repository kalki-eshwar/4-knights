// The databases of this device. Click one to open it: it opens in a tab of
// its own and is the main database while that tab is in front (the one the
// search, the opening tree and the games list read). Each has a name and an
// icon of the user's choosing.

import { useEffect, useState } from 'react';
import type { Shell } from '../App';
import { call, onWebsite, pickFolder, pickNewFolder, inDesktopApp, saveText } from '../api';
import { RIcon } from '../components/Art';
import { EditDatabase } from '../components/EditDatabase';
import { ShareDatabase, SharedByYou, useShares } from '../components/ShareDatabase';
import { WhereMark } from '../components/Where';
import { setInCloud } from '../shell/cloud/account';
import { fetchFromCloud, usePlaces, type CloudOnly } from '../shell/cloud/where';
import { importPgnFile, importSummary } from '../shell/importer';
import { kindInfo, kindOf, nameOf, type KnownDb } from '../shell/databases';
import type { ImportProgress, ImportReport } from '../types';

const ago = (ms: number): string => {
  const days = Math.floor((Date.now() - ms) / 86_400_000);
  return days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
};

export function Manager({ shell }: { shell: Shell }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<KnownDb | null>(null);
  const [editing, setEditing] = useState<KnownDb | null>(null);
  const [sharing, setSharing] = useState<KnownDb | null>(null);
  const shares = useShares();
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
    const r = await run('Importing…', () => importPgnFile(db?.path));
    if (r) {
      shell.setDb(r.database);
      shell.notify(importSummary(r), r.games || r.duplicates ? 'success' : 'info');
    }
  }

  async function merge(from: KnownDb) {
    setConfirm(null);
    const r = await run(`Merging ${nameOf(from)}…`, () => call<ImportReport>('merge_database', { path: from.path, into: db?.path }));
    if (r) {
      shell.setDb(r.database);
      shell.notify(
        `Added ${r.games.toLocaleString()} games from ${nameOf(from)}` +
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
    if (onWebsite) {
      const r = await run('Exporting…', () => call<{ games: number; pgn: string | null }>('database_pgn', { path: db!.path }));
      if (r && r.pgn === null) shell.notify('This database is too large to save from the website. The app can do it.', 'error');
      else if (r) await saveText(`${db!.name}.pgn`, r.pgn!);
      return;
    }
    const path = await pickNewFolder('Export every game as PGN', 'games.pgn');
    if (!path) return;
    const r = await run('Exporting…', () => call<{ games: number; path: string }>('export_database', { path }));
    if (r) shell.notify(`Saved ${r.games.toLocaleString()} games to ${r.path}`, 'success');
  }

  const pct =
    progress?.active && progress.bytes_total > 0 ? Math.min(100, Math.round((progress.bytes_done / progress.bytes_total) * 100)) : null;
  // The main database first, then the rest as they were last used.
  const list = [...shell.known].sort((a, b) => (a.path === db?.path ? -1 : b.path === db?.path ? 1 : 0));
  const places = usePlaces(shell.known);
  const local = list.filter((d) => places.of(d) === 'here');
  const synced = list.filter((d) => places.of(d) !== 'here');

  /** Into the cloud, or no longer kept the same with it. */
  const move = (d: KnownDb, on: boolean) => run(on ? `Storing ${nameOf(d)} in the cloud…` : `Keeping ${nameOf(d)} on this device only…`, () => setInCloud(d.path, on));
  async function fetchIt(c: CloudOnly) {
    const path = await run(`Fetching ${c.label} from the cloud…`, () => fetchFromCloud(c.uid));
    if (path) shell.openDatabaseTab(path);
  }


  const card = (d: KnownDb) => {
    const main = d.path === db?.path;
    const kind = kindInfo(kindOf(d));
    return (
      <li key={d.path} className={`db-card ${main ? 'main' : ''}`}>
        <button className="db-open" onClick={() => shell.openDatabaseTab(d.path)} disabled={!!busy} title={`Open ${nameOf(d)}`}>
          <span className="db-kind-icon big">
            <RIcon name={kind.icon} size={30} />
          </span>
          <span className="db-info">
            <strong>{nameOf(d)}</strong>
            {main && <span className="tag">Main</span>}
            {shares.some((s) => s.path === d.path) && <span className="tag">Shared</span>}
            <span className="muted small block">
              {kind.label} · {(main ? db!.games : d.games).toLocaleString()} games
              {(main && db!.first_year ? `${db!.first_year}–${db!.last_year ?? ''}` : d.years) ? ` · ${main && db!.first_year ? `${db!.first_year}–${db!.last_year ?? ''}` : d.years}` : ''}
              {main ? '' : ` · last open ${ago(d.seen)}`}
            </span>
            {!onWebsite && <span className="muted small block path">{d.path}</span>}
          </span>
        </button>
        <span className="db-buttons">
          <button className="button" onClick={() => setEditing(d)} disabled={!!busy} title="Rename it or change its icon">
            Edit
          </button>
          <button className="button" onClick={() => setSharing(d)} disabled={!!busy || !(main ? db!.games : d.games)} title="Give others a link to a copy of it">
            Share…
          </button>
          {!main && (
            <button className="button" onClick={() => setConfirm(d)} disabled={!db || !!busy} title="Add its games to the main database">
              Merge into main
            </button>
          )}
          {places.cloud && (
            <button
              className="button"
              onClick={() => void move(d, places.of(d) === 'here')}
              disabled={!!busy}
              title={places.of(d) === 'here' ? 'Store it in your cloud, encrypted, and keep it the same on all your devices' : 'Stop keeping it the same. The copy in the cloud stays there until you delete it.'}
            >
              {places.of(d) === 'here' ? 'Keep in the cloud' : 'This device only'}
            </button>
          )}
          <button className="button ghost" onClick={() => shell.forgetDatabase(d.path)} disabled={!!busy || main} title={main ? 'It is the main database' : 'Take it off this list; the files stay where they are'}>
            Remove from list
          </button>
        </span>
      </li>
    );
  };

  return (
    <div className="page">
      <h1>Databases</h1>
      <p className="lead">Click a database to open it.</p>

      <div className="db-group">
        {!onWebsite && (
          <button className="button primary" onClick={shell.openDatabase} disabled={!!busy}>
            <RIcon name="folder" size={18} /> Open a database…
          </button>
        )}
        <button className="button" onClick={shell.newDatabase} disabled={!!busy}>
          <RIcon name="plus" size={18} /> New database…
        </button>
        <button className="button" onClick={shell.openShared} disabled={!!busy} title="Open a database that somebody sent you a link to">
          <RIcon name="import" size={18} /> Open a shared database…
        </button>
      </div>
      {db && (
        <div className="db-group" role="group" aria-label={`For ${db.name}`}>
          <span className="muted small">
            For <strong>{db.name}</strong>, the main one:
          </span>
          <button className="button" onClick={addPgn} disabled={!!busy}>
            <RIcon name="import" size={18} /> Add games from PGN…
          </button>
          {!onWebsite && (
            <button className="button" onClick={mergeFolder} disabled={!!busy}>
              <RIcon name="layers" size={18} /> Merge a database folder…
            </button>
          )}
          {/* Games played on Lichess are on Lichess, which exports them itself. */}
          {kindOf(shell.known.find((d) => d.path === db.path) ?? db) !== 'lichess' && (
            <button className="button" onClick={exportAll} disabled={db.games === 0 || !!busy} title="Save all its games as a PGN file">
              <RIcon name="export" size={18} /> Export as PGN…
            </button>
          )}
        </div>
      )}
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
            Add every game of <strong>{nameOf(confirm)}</strong>
            {confirm.games ? ` (${confirm.games.toLocaleString()} games)` : ''} to <strong>{db.name}</strong>? Games that are already
            there are skipped. <strong>{nameOf(confirm)}</strong> stays as it is.
          </p>
          <button className="button primary" onClick={() => void merge(confirm)}>
            Merge
          </button>
          <button className="button" onClick={() => setConfirm(null)}>
            Cancel
          </button>
        </div>
      )}

      {list.length === 0 && !places.only.length ? (
        <p className="muted">
          No database yet. Open or create one above; it is listed here afterwards. {inDesktopApp || onWebsite ? '' : 'Folders are on the machine that runs the chess backend.'}
        </p>
      ) : (
        <>
          <section className="db-place">
            <h2>
              <RIcon name="laptop" size={20} /> On this device only <span className="muted">({local.length})</span>
            </h2>
            <p className="muted small">{places.cloud ? 'Not in the cloud, and not on your other devices.' : 'All your databases are on this device. Nothing is in the cloud.'}</p>
            {local.length > 0 && <ul className="db-list">{local.map(card)}</ul>}
          </section>
          <section className="db-place cloud">
            <h2>
              <RIcon name="cloud" size={20} /> In your cloud {places.cloud && <span className="muted">({synced.length + places.only.length})</span>}
            </h2>
            {places.cloud ? (
              <>
                <p className="muted small">
                  Encrypted before they leave this device, and the same on all your devices. Searches and filters run here, on your own copy: nobody else notices them.
                </p>
                {synced.length + places.only.length === 0 && <p className="muted small">None yet. Choose “Keep in the cloud” on a database above.</p>}
                <ul className="db-list">
                  {synced.map(card)}
                  {places.only.map((c) => (
                    <li key={c.uid} className="db-card">
                      <button className="db-open" onClick={() => void fetchIt(c)} disabled={!!busy} title={`Fetch ${c.label} to this device and open it`}>
                        <span className="db-kind-icon big">
                          <RIcon name={kindInfo(c.kind).icon} size={30} />
                        </span>
                        <span className="db-info">
                          <strong>{c.label}</strong>
                          <WhereMark where="cloud" />
                          <span className="muted small block">{kindInfo(c.kind).label} · fetched to this device when you open it</span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="muted small">
                With an account and an invitation to cloud storage, the databases you choose are kept here too: encrypted, and the same on all your devices.{' '}
                <button className="link" onClick={() => shell.openSettings('account')}>
                  Your account
                </button>
              </p>
            )}
          </section>
        </>
      )}
      <SharedByYou shell={shell} />
      {sharing && <ShareDatabase shell={shell} db={sharing} onClose={() => setSharing(null)} />}
      {editing && <EditDatabase shell={shell} db={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}
