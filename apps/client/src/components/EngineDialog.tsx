// Everything about how the engine analyses, in a dialog: how long it thinks,
// how many lines it shows, which engines run, and each engine's own options
// (threads, hash, tablebases…).

import { useState } from 'react';
import type { Shell } from '../App';
import { STOCKFISH, THINK_TIMES, engineUsable, thinkLabel, useEngines } from '../engines';
import { EngineSettings } from './EngineSettings';
import { Modal } from './Modal';
import { Switch } from './Switch';

export function EngineDialog({ shell, onClose }: { shell: Shell; onClose: () => void }) {
  const store = useEngines();
  const canAdd = shell.info?.external_engines === true;
  const list: { path: string; name: string }[] = [
    ...(shell.info?.stockfish ? [{ path: STOCKFISH, name: shell.info.stockfish }] : []),
    { path: '', name: shell.info?.engine ?? 'Built-in engine' },
    ...(canAdd ? store.engines.map((e) => ({ path: e.path, name: e.name })) : []),
  ];
  const usable = list.filter((e) => engineUsable(shell.info, store.engines, e.path));
  const running = new Set(store.shown);
  const [editing, setEditing] = useState<string>(() => store.shown.find((p) => usable.some((e) => e.path === p)) ?? usable[0]?.path ?? '');
  const lines = store.lines;

  return (
    <Modal
      title="Engine settings"
      onClose={onClose}
      className="engine-dialog"
      footer={
        <>
          <button
            className="button ghost"
            onClick={() => {
              onClose();
              shell.go('engines', 'analyse');
            }}
          >
            Manage engines…
          </button>
          <span className="spacer" />
          <button className="button primary" onClick={onClose}>
            Done
          </button>
        </>
      }
    >
      <section className="dialog-section">
        <h3>Analysis</h3>
        <label className="field-row">
          <span>
            Think time
            <small className="muted">How long the engine looks at each position. With no limit it keeps going deeper until you move.</small>
          </span>
          <select aria-label="Think time" value={store.think} onChange={(e) => store.setThink(Number(e.target.value))}>
            {THINK_TIMES.map((n) => (
              <option key={n} value={n}>
                {thinkLabel(n)}
              </option>
            ))}
          </select>
        </label>
        <label className="field-row">
          <span>
            Lines
            <small className="muted">How many best moves to show, for an engine that can (not the built-in one).</small>
          </span>
          <select aria-label="Lines" value={lines} onChange={(e) => store.setLines(Number(e.target.value))}>
            {[1, 2, 3, 4, 5, 6, 8].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
      </section>

      <section className="dialog-section">
        <h3>Engines</h3>
        <p className="muted small">Switch on more than one to see their answers side by side.</p>
        <ul className="engine-pick">
          {usable.map((e) => (
            <li key={e.path || 'built-in'} className={editing === e.path ? 'current' : ''}>
              <Switch on={running.has(e.path)} onChange={() => store.toggleShown(e.path)} label={`Analyse with ${e.name}`} />
              <button className="engine-pick-name" onClick={() => setEditing(e.path)} aria-pressed={editing === e.path}>
                {e.name}
              </button>
            </li>
          ))}
        </ul>
        {canAdd && (
          <button
            className="button ghost small"
            onClick={() => {
              store.add().catch((err: Error) => shell.notify(err.message, 'error'));
            }}
          >
            Add an engine…
          </button>
        )}
      </section>

      <section className="dialog-section">
        <h3>
          Options of {usable.find((e) => e.path === editing)?.name ?? 'the engine'}
          {store.options[editing] && Object.keys(store.options[editing]).length > 0 && (
            <button className="button ghost small" onClick={() => store.resetOptions(editing)} style={{ marginLeft: 12 }}>
              Reset to defaults
            </button>
          )}
        </h3>
        <EngineSettings path={editing} />
      </section>
    </Modal>
  );
}
