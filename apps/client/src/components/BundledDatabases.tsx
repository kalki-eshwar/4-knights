// The reference databases of 4Knights.
//  - The Masters Chess Database is downloaded whole, when the user wants it.
//  - The Open Chess Database is built from packs the user picks and downloads
//    (they are listed in the signed content manifest, so they can live in any
//    object storage): choose what to get, see the size, download.

import { useCallback, useEffect, useState } from 'react';
import type { Shell } from '../App';
import { call, inNativeApp } from '../api';
import { checkForUpdates, installContent, useUpdates, type Offer } from '../updates';
import { Icon } from './Icon';

export interface CatalogEntry {
  id: string;
  name: string;
  about: string;
  license: string;
  installed: boolean;
  available: boolean;
  games: number | null;
  path: string | null;
}

/** The databases this build knows, read again whenever something was installed or removed. */
export function useCatalog(): { list: CatalogEntry[]; ready: boolean; reload: () => Promise<void> } {
  const [list, setList] = useState<CatalogEntry[]>([]);
  const [ready, setReady] = useState(false);
  const { installed } = useUpdates();
  const reload = useCallback(async () => {
    try {
      setList(await call<CatalogEntry[]>('catalog'));
    } catch {
      setList([]);
    }
    setReady(true);
  }, []);
  useEffect(() => {
    void reload();
  }, [reload, installed]);
  return { list, ready, reload };
}

export const mb = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);

export function BundledDatabases({ shell }: { shell: Shell }) {
  const { list, reload } = useCatalog();
  const u = useUpdates();
  const offer = u.content.find((o) => o.kind === 'database' && o.database === 'mcd');
  const mcd = list.find((e) => e.id === 'mcd' && (e.available || offer));
  const ocd = list.find((e) => e.id === 'ocd');
  const [busy, setBusy] = useState<string | null>(null);

  async function install(id: string) {
    setBusy(id);
    try {
      if (offer && inNativeApp) await installContent(offer);
      else await call('catalog_install', { id });
      await reload();
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    } finally {
      setBusy(null);
    }
  }

  if (!mcd && !(ocd && inNativeApp)) return null;
  return (
    <>
      <h2 className="section-title">Reference databases</h2>
      <div className="card-row">
        {mcd && (
          <button
            className="card action"
            disabled={busy === mcd.id}
            onClick={() => (mcd.installed && mcd.path ? void shell.switchDatabase(mcd.path) : void install(mcd.id))}
          >
            <Icon name="database" size={22} />
            <strong>{mcd.name}</strong>
            <span className="muted small">
              {mcd.installed
                ? `${mcd.games ? `${mcd.games.toLocaleString()} games. ` : ''}Open it.`
                : busy === mcd.id
                  ? 'Setting it up…'
                  : offer
                    ? `Get it: ${mb(offer.size)} to download.`
                    : 'Set it up from the games that came with the app.'}
            </span>
            <span className="muted small">{mcd.about}</span>
            <span className="muted small">Licence: {mcd.license}.</span>
          </button>
        )}
      </div>
      {ocd && inNativeApp && <OpenDatabasePacks shell={shell} entry={ocd} reload={reload} />}
    </>
  );
}

/** The Open Chess Database: pick packs, then download and add them. */
function OpenDatabasePacks({ shell, entry, reload }: { shell: Shell; entry: CatalogEntry; reload: () => Promise<void> }) {
  const u = useUpdates();
  const packs = u.content.filter((o) => o.kind === 'games' && o.database === entry.id);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [working, setWorking] = useState(false);

  useEffect(() => {
    if (!u.checkedAt && !u.checking) void checkForUpdates();
  }, [u.checkedAt, u.checking]);

  const have = (o: Offer) => u.installed[o.id] === o.version;
  const chosen = packs.filter((o) => picked.has(o.id) && !have(o));
  const total = chosen.reduce((n, o) => n + o.size, 0);
  const toggle = (id: string) =>
    setPicked((p) => {
      const next = new Set(p);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  async function download() {
    setWorking(true);
    try {
      for (const o of chosen) {
        await installContent(o);
        setPicked((p) => {
          const next = new Set(p);
          next.delete(o.id);
          return next;
        });
        await reload();
      }
      shell.notify(`${entry.name} is up to date.`, 'success');
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    } finally {
      setWorking(false);
      await reload();
    }
  }

  return (
    <div className="pack-picker">
      <div className="pack-head">
        <div>
          <strong>{entry.name}</strong>
          <p className="muted small">
            {entry.about}
            {entry.installed && entry.games ? ` ${entry.games.toLocaleString()} games installed.` : ''}
          </p>
        </div>
        {entry.installed && entry.path && (
          <button className="button" onClick={() => void shell.switchDatabase(entry.path as string)}>
            <Icon name="database" /> Open
          </button>
        )}
      </div>
      {packs.length === 0 ? (
        <p className="muted small">
          {u.checking ? 'Looking for packs…' : 'No packs are published yet, or the list could not be reached. Check your connection.'}
        </p>
      ) : (
        <ul className="pack-list">
          {packs.map((o) => (
            <li key={o.id}>
              <label>
                <input
                  type="checkbox"
                  checked={have(o) || picked.has(o.id)}
                  disabled={have(o) || working}
                  onChange={() => toggle(o.id)}
                />
                <span>
                  <strong>{o.name}</strong> <span className="muted small">{mb(o.size)}</span>
                  {have(o) && <span className="badge">Installed</span>}
                  {o.description && <span className="muted small block">{o.description}</span>}
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
      {packs.length > 0 && (
        <div className="pack-foot">
          <span className="muted small">
            {chosen.length ? `${chosen.length} selected · ${mb(total)} to download` : 'Choose what you want, then download.'}
          </span>
          <button className="button primary" disabled={!chosen.length || working} onClick={() => void download()}>
            {working
              ? u.busy?.progress != null
                ? `Downloading… ${Math.round(u.busy.progress * 100)}%`
                : 'Downloading…'
              : 'Download and add'}
          </button>
        </div>
      )}
    </div>
  );
}
