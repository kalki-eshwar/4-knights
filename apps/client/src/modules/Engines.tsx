// Engines: the built-in engine and any UCI engine the user has added. The
// choice made here is the one the analysis board uses.

import { useState } from 'react';
import type { Shell } from '../App';
import { RIcon } from '../components/Art';
import { EngineSettings } from '../components/EngineSettings';
import { useEngines } from '../engines';

export function Engines({ shell }: { shell: Shell }) {
  const store = useEngines();
  const canAdd = shell.info?.external_engines === true;
  const [open, setOpen] = useState<string | null>(null);
  const using = canAdd && store.engines.some((e) => e.path === store.use) ? store.use : '';

  async function add() {
    try {
      await store.add();
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    }
  }

  return (
    <div className="page narrow">
      <h1>Engines</h1>
      <p className="lead">The engine that analyses positions on the analysis board.</p>

      <ul className="engine-list">
        <li className={using === '' ? 'current' : ''}>
          <RIcon name="computer" size={26} />
          <div>
            <strong>{shell.info?.engine ?? 'Built-in engine'}</strong>
            <span className="muted small">Ships with the app. Always available.</span>
          </div>
          {using === '' ? (
            <span className="tag">In use</span>
          ) : (
            <button className="button" onClick={() => store.setUse('')}>
              Use
            </button>
          )}
        </li>
        {store.engines.map((e) => (
          <li key={e.path} className={using === e.path ? 'current' : ''}>
            <RIcon name="bolt" size={26} />
            <div>
              <strong>{e.name}</strong>
              <span className="muted small path">{e.path}</span>
            </div>
            {using === e.path ? (
              <span className="tag">In use</span>
            ) : (
              <button className="button" onClick={() => store.setUse(e.path)}>
                Use
              </button>
            )}
            <button className="button ghost" onClick={() => setOpen(open === e.path ? null : e.path)} aria-expanded={open === e.path}>
              Settings
            </button>
            <button className="button ghost" onClick={() => store.remove(e.path)}>
              Remove
            </button>
          </li>
        ))}
      </ul>

      {open && store.engines.some((e) => e.path === open) && (
        <section className="setting-block">
          <h2>{store.engines.find((e) => e.path === open)!.name}: settings</h2>
          <EngineSettings path={open} />
        </section>
      )}

      {canAdd ? (
        <>
          <p>
            <button className="button primary" onClick={add}>
              Add an engine…
            </button>
          </p>
          <label className="field-row">
            <span>Lines shown for an added engine</span>
            <select value={store.lines} onChange={(e) => store.setLines(Number(e.target.value))}>
              {[1, 2, 3, 4, 5, 6, 8].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <p className="muted small">
            Engines such as Stockfish or Lc0 are run as separate programs; 4Knights talks to them over the UCI
            protocol and never bundles them, so each keeps its own licence.
          </p>
        </>
      ) : (
        <p className="muted">Adding other engines is available in the desktop app.</p>
      )}
    </div>
  );
}
