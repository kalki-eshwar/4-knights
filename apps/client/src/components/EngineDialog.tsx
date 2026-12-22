// Everything about how the engine analyses, in a dialog: how many lines it shows, which engines run, and each engine's own options
// (threads, hash, tablebases…).

import { useState } from 'react';
import type { Shell } from '../App';
import { LIMITS, engineChoices, useEngines } from '../engines';
import { EngineSettings } from './EngineSettings';
import { Modal } from './Modal';
import { Switch } from './Switch';

export function EngineDialog({ shell, onClose }: { shell: Shell; onClose: () => void }) {
  const store = useEngines();
  const canAdd = shell.info?.external_engines === true;
  const usable = engineChoices(shell.info, store.engines);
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
            Think for
            <small className="muted">How long to work on each position. With no limit it goes deeper until you move, pause or switch it off.</small>
          </span>
          <select aria-label="Think for" value={store.limit} onChange={(e) => store.setLimit(e.target.value)}>
            {LIMITS.map((g) => (
              <optgroup key={g.group} label={g.group}>
                {g.items.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.label}
                  </option>
                ))}
              </optgroup>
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
        <p className="muted small">Switch on more than one to see their answers side by side. They share the computer&rsquo;s cores evenly, so each gets less deep than it would alone.</p>
        <ul className="engine-pick">
          {usable.map((e) => (
            <li key={e.path || 'built-in'} className={editing === e.path ? 'current' : ''}>
              <Switch on={running.has(e.path)} onChange={() => store.toggleShown(e.path)} label={`Analyse with ${e.name}`} />
              <button className="engine-pick-name" onClick={() => setEditing(e.path)} aria-pressed={editing === e.path}>
                {e.name}
              </button>
              <span className="muted small engine-pick-note" title={e.note}>
                {e.note}
              </span>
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
        <EngineSettings path={editing} cores={shell.info?.cores} />
      </section>
    </Modal>
  );
}
