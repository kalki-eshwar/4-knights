// Engines: Stockfish and any other UCI engine the user has added. Each
// one has a switch for whether it analyses on the analysis board; with
// several switched on, their answers appear side by side there.

import { useState } from 'react';
import type { Shell } from '../App';
import { RIcon } from '../components/Art';
import { EngineSettings } from '../components/EngineSettings';
import { Switch } from '../components/Switch';
import { STOCKFISH, engineChoices, engineUsable, useEngines } from '../engines';

/** The engines, each with its switch and settings: on their own screen and in Settings. */
export function EngineList({ shell }: { shell: Shell }) {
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

  const cards = engineChoices(shell.info, store.engines);

  return (
    <>
      <div className="engine-cards">
        {cards.map((c) => {
          const on = analysing.has(c.path);
          const last = on && analysing.size === 1;
          return (
            <article key={c.path || 'built-in'} className={`engine-card ${on ? 'on' : ''}`}>
              <div className="engine-card-main">
                <span className="engine-card-icon">
                  <RIcon name={c.kind === 'added' ? 'bolt' : 'computer'} size={22} />
                </span>
                <div className="engine-card-text">
                  <strong>{c.name}</strong>
                  <span className="muted small" title={c.note}>
                    {c.note}
                  </span>
                </div>
                <div className="engine-card-actions">
                  {c.kind !== 'small' && (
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
                  {c.kind === 'added' && (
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
              {open === c.path && c.kind !== 'small' && (
                <div className="engine-card-settings">
                  <EngineSettings path={c.path} cores={shell.info?.cores} />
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
          talks to over the UCI protocol. How long they think and how many lines they show are on the gear in the analysis board&rsquo;s engine pane.
        </p>
      )}
      {canAdd && (
        <button className="button primary" onClick={add}>
          <RIcon name="plus" size={18} /> Add engine
        </button>
      )}
    </>
  );
}

export function Engines({ shell }: { shell: Shell }) {
  return (
    <div className="page engines-page">
      <h1>Engines</h1>
      <p className="lead">Switch on the ones to use on the analysis board. With more than one, they analyse side by side.</p>
      <EngineList shell={shell} />
    </div>
  );
}
