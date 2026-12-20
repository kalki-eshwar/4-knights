// Engines: the built-in engine and any UCI engine the user has added. Each
// one has a switch for whether it analyses on the analysis board; with
// several switched on, their answers appear side by side there.

import { useState } from 'react';
import type { Shell } from '../App';
import { RIcon } from '../components/Art';
import { EngineSettings } from '../components/EngineSettings';
import { Switch } from '../components/Switch';
import { useEngines } from '../engines';

const folderOf = (path: string) => path.replace(/[\\/][^\\/]*$/, '') || path;

export function Engines({ shell }: { shell: Shell }) {
  const store = useEngines();
  const canAdd = shell.info?.external_engines === true;
  const [open, setOpen] = useState<string | null>(null);
  const analysing = new Set(canAdd ? store.shown : ['']);

  async function add() {
    try {
      await store.add();
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    }
  }

  const cards: { path: string; name: string; note: string; builtIn: boolean }[] = [
    { path: '', name: shell.info?.engine ?? 'Built-in engine', note: 'Ships with the app', builtIn: true },
    ...(canAdd ? store.engines.map((e) => ({ path: e.path, name: e.name, note: folderOf(e.path), builtIn: false })) : []),
  ];

  return (
    <div className="page engines-page">
      <div className="page-head">
        <div>
          <h1>Engines</h1>
          <p className="lead">
            {analysing.size === 1 ? '1 engine analyses.' : `${analysing.size} engines analyse side by side.`} Switch engines on to use them on the
            analysis board.
          </p>
        </div>
        {canAdd && (
          <button className="button primary" onClick={add}>
            <RIcon name="plus" size={18} /> Add engine
          </button>
        )}
      </div>

      <div className="engine-cards">
        {cards.map((c) => {
          const on = analysing.has(c.path);
          const last = on && analysing.size === 1;
          return (
            <article key={c.path || 'built-in'} className={`engine-card ${on ? 'on' : ''}`}>
              <div className="engine-card-main">
                <span className="engine-card-icon">
                  <RIcon name={c.builtIn ? 'computer' : 'bolt'} size={22} />
                </span>
                <div className="engine-card-text">
                  <strong>{c.name}</strong>
                  <span className="muted small" title={c.note}>
                    {c.note}
                  </span>
                </div>
                <div className="engine-card-actions">
                  {!c.builtIn && (
                    <>
                      <button
                        className={`icon-button ${open === c.path ? 'active' : ''}`}
                        onClick={() => setOpen(open === c.path ? null : c.path)}
                        aria-expanded={open === c.path}
                        aria-label={`Settings of ${c.name}`}
                        title="Settings"
                      >
                        <RIcon name="cog" size={18} />
                      </button>
                      <button className="button ghost small" onClick={() => store.remove(c.path)} aria-label={`Remove ${c.name}`}>
                        Remove
                      </button>
                    </>
                  )}
                  <Switch
                    on={on}
                    onChange={() => store.toggleShown(c.path)}
                    disabled={last}
                    label={last ? 'At least one engine must analyse' : on ? `Stop analysing with ${c.name}` : `Analyse with ${c.name}`}
                  />
                </div>
              </div>
              {open === c.path && !c.builtIn && (
                <div className="engine-card-settings">
                  <EngineSettings path={c.path} />
                </div>
              )}
            </article>
          );
        })}
        {!canAdd && <p className="muted">Adding other engines is available in the desktop app.</p>}
      </div>

      {canAdd && (
        <p className="muted small">
          Engines such as Stockfish or Lc0 run as separate programs; 4Knights talks to them over the UCI protocol and never bundles them, so each
          keeps its own licence. Think time and lines are on the gear in the analysis board&rsquo;s engine pane.
        </p>
      )}
    </div>
  );
}
