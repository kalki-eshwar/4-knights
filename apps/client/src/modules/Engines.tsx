// Engines: Stockfish and any other UCI engine the user has added. Each
// one has a switch for whether it analyses on the analysis board; with
// several switched on, their answers appear side by side there.

import { useState } from 'react';
import type { Shell } from '../App';
import { RIcon } from '../components/Art';
import { EngineSettings } from '../components/EngineSettings';
import { Switch } from '../components/Switch';
import { STOCKFISH, engineUsable, useEngines } from '../engines';

const folderOf = (path: string) => path.replace(/[\\/][^\\/]*$/, '') || path;

export function Engines({ shell }: { shell: Shell }) {
  const store = useEngines();
  const canAdd = shell.info?.external_engines === true;
  const [open, setOpen] = useState<string | null>(null);
  const analysing = new Set(store.shown.filter((p) => engineUsable(shell.info, store.engines, p)));
  if (analysing.size === 0) analysing.add(shell.info?.stockfish ? STOCKFISH : '');

  async function add() {
    try {
      await store.add();
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    }
  }

  // `added` ones can be removed; every engine but the program's own has settings.
  const cards: { path: string; name: string; note: string; builtIn: boolean; added: boolean; settings: boolean }[] = [
    ...(shell.info?.stockfish
      ? [{ path: STOCKFISH, name: shell.info.stockfish, note: 'Open-source chess engine', builtIn: true, added: false, settings: true }]
      : []),
    // The program's own small engine is only listed where there is no Stockfish.
    ...(shell.info?.stockfish
      ? []
      : [{ path: '', name: shell.info?.engine ?? 'Engine', note: 'Basic engine', builtIn: true, added: false, settings: false }]),
    ...(canAdd
      ? store.engines.map((e) => ({ path: e.path, name: e.name, note: folderOf(e.path), builtIn: false, added: true, settings: true }))
      : []),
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
                  {c.settings && (
                    <button
                      className={`icon-button ${open === c.path ? 'active' : ''}`}
                      onClick={() => setOpen(open === c.path ? null : c.path)}
                      aria-expanded={open === c.path}
                      aria-label={`Settings of ${c.name}`}
                      title="Settings"
                    >
                      <RIcon name="cog" size={18} />
                    </button>
                  )}
                  {c.added && (
                    <button className="button ghost small" onClick={() => store.remove(c.path)} aria-label={`Remove ${c.name}`}>
                      Remove
                    </button>
                  )}
                  <Switch
                    on={on}
                    onChange={() => store.toggleShown(c.path)}
                    disabled={last}
                    label={last ? 'At least one engine must analyse' : on ? `Stop analysing with ${c.name}` : `Analyse with ${c.name}`}
                  />
                </div>
              </div>
              {open === c.path && c.settings && (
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
          Stockfish is part of 4Knights (both are free software). Other engines you add, such as Lc0, run as separate programs that 4Knights
          talks to over the UCI protocol. Think time and lines are on the gear in the analysis board&rsquo;s engine pane.
        </p>
      )}
    </div>
  );
}
