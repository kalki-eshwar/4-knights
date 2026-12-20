// The databases that come with the app (the Masters Chess Database). The
// games ship inside the installer; the database made from them is installed
// into the app's data folder, in the background on first start or from here.

import { useCallback, useEffect, useState } from 'react';
import type { Shell } from '../App';
import { call } from '../api';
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

/** The bundled databases this build has, refreshed while one is still being installed. */
export function useCatalog(): { list: CatalogEntry[]; reload: () => Promise<void> } {
  const [list, setList] = useState<CatalogEntry[]>([]);
  const reload = useCallback(async () => {
    try {
      setList((await call<CatalogEntry[]>('catalog')).filter((e) => e.available));
    } catch {
      setList([]);
    }
  }, []);
  const waiting = list.some((e) => !e.installed);
  useEffect(() => {
    void reload();
  }, [reload]);
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => void reload(), 2500);
    return () => clearInterval(t);
  }, [waiting, reload]);
  return { list, reload };
}

export function BundledDatabases({ shell }: { shell: Shell }) {
  const { list, reload } = useCatalog();
  const [busy, setBusy] = useState<string | null>(null);
  if (list.length === 0) return null;

  async function install(id: string) {
    setBusy(id);
    try {
      await call('catalog_install', { id });
      await reload();
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <h2 className="section-title">Databases that come with 4Knights</h2>
      <div className="card-row">
        {list.map((e) => (
          <button
            key={e.id}
            className="card action"
            disabled={busy === e.id}
            onClick={() => (e.installed && e.path ? void shell.switchDatabase(e.path) : void install(e.id))}
          >
            <Icon name="database" size={22} />
            <strong>{e.name}</strong>
            <span className="muted small">
              {e.installed
                ? `${e.games ? `${e.games.toLocaleString()} games. ` : ''}Open it. Read-only.`
                : busy === e.id
                  ? 'Setting it up…'
                  : 'Set it up from the games that came with the app.'}
            </span>
            <span className="muted small">{e.about}</span>
            <span className="muted small">Licence: {e.license}.</span>
          </button>
        ))}
      </div>
    </>
  );
}
