// Settings: every keyboard shortcut, with the keys it has now. "Change"
// listens for the next key press; a key that another action uses is not
// taken silently: the page says which one has it and offers to swap.

import { useEffect, useMemo, useState } from 'react';
import { ACTIONS, bindings, comboFromEvent, owner, resetKeys, setKeys, showCombo } from '../shortcuts';

function useBindings() {
  const [all, setAll] = useState(bindings);
  useEffect(() => {
    const on = () => setAll(bindings());
    window.addEventListener('sq-shortcuts', on);
    return () => window.removeEventListener('sq-shortcuts', on);
  }, []);
  return all;
}

export function ShortcutSettings() {
  const all = useBindings();
  const [filter, setFilter] = useState('');
  // The action whose key is being chosen, and what happened to the last press.
  const [capture, setCapture] = useState<{ id: string; add: boolean } | null>(null);
  const [clash, setClash] = useState<{ id: string; add: boolean; combo: string; other: string } | null>(null);

  const label = (id: string) => ACTIONS.find((a) => a.id === id)?.label ?? id;
  const groups = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const out: { group: string; items: typeof ACTIONS }[] = [];
    for (const a of ACTIONS) {
      if (q && !`${a.label} ${a.group} ${all[a.id].map((k) => showCombo(k)).join(' ')}`.toLowerCase().includes(q)) continue;
      const g = out.find((x) => x.group === a.group);
      if (g) g.items.push(a);
      else out.push({ group: a.group, items: [a] });
    }
    return out;
  }, [filter, all]);

  function assign(id: string, add: boolean, combo: string) {
    setKeys(id, add ? [...all[id], combo] : [combo]);
    setCapture(null);
    setClash(null);
  }

  useEffect(() => {
    if (!capture) return;
    const onKey = (e: KeyboardEvent) => {
      // This key press is for the setting, not for the app.
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === 'Escape') return setCapture(null);
      const combo = comboFromEvent(e);
      if (!combo) return;
      const other = owner(combo, capture.id, all);
      if (other) setClash({ ...capture, combo, other });
      else assign(capture.id, capture.add, combo);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  function swap() {
    if (!clash) return;
    setKeys(clash.other, all[clash.other].filter((k) => k !== clash.combo));
    setKeys(clash.id, clash.add ? [...all[clash.id], clash.combo] : [clash.combo]);
    setClash(null);
    setCapture(null);
  }

  return (
    <section className="shortcut-settings" id="shortcuts">
      <h2>Keyboard shortcuts</h2>
      <p className="muted small">
        Plain keys work when you are not typing in a box. Choose <em>Change</em>, then press the keys you want; Esc cancels.
      </p>
      <div className="shortcut-tools">
        <input type="search" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Find an action or a key" aria-label="Find a shortcut" />
        <button className="button ghost small" onClick={() => resetKeys()}>
          Reset all
        </button>
      </div>
      {clash && (
        <div className="shortcut-clash" role="alert">
          <strong>{showCombo(clash.combo)}</strong> is already used for “{label(clash.other)}”.
          <button className="button small" onClick={swap}>Use it here instead</button>
          <button className="button ghost small" onClick={() => (setClash(null), setCapture(null))}>Cancel</button>
        </div>
      )}
      {groups.map((g) => (
        <div key={g.group} className="shortcut-group">
          <h3>{g.group}</h3>
          <table className="shortcut-table">
            <tbody>
              {g.items.map((a) => {
                const changed = all[a.id].join('|') !== a.keys.join('|');
                const listening = capture?.id === a.id && !clash;
                return (
                  <tr key={a.id}>
                    <td>{a.label}</td>
                    <td className="shortcut-keys">
                      {all[a.id].map((k) => (
                        <kbd key={k}>
                          {showCombo(k)}
                          <button className="kbd-x" aria-label={`Remove ${showCombo(k)} from ${a.label}`} title="Remove this key" onClick={() => setKeys(a.id, all[a.id].filter((x) => x !== k))}>
                            ×
                          </button>
                        </kbd>
                      ))}
                      {all[a.id].length === 0 && <span className="muted small">none</span>}
                      {listening && <span className="muted small" role="status">Press the keys…</span>}
                    </td>
                    <td className="shortcut-actions">
                      <button className="button ghost small" onClick={() => (setClash(null), setCapture({ id: a.id, add: false }))}>Change</button>
                      <button className="button ghost small" onClick={() => (setClash(null), setCapture({ id: a.id, add: true }))} title="Add a second key">Add</button>
                      {changed && (
                        <button className="button ghost small" onClick={() => resetKeys(a.id)} title="Back to the default">
                          Reset
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ))}
    </section>
  );
}
