// Several engines on one position: each is run in turn for the same time and
// their best lines are shown side by side. (The backend keeps one engine
// process, so the engines take turns rather than run at the same moment.)

import { useRef, useState } from 'react';
import type { Shell } from '../App';
import { call } from '../api';
import { externalArgs, useEngines } from '../engines';
import { numbered } from '../shell/lines';
import type { Analysis } from '../types';

interface Row {
  name: string;
  path: string;
  result?: Analysis;
  error?: string;
}

export function Compare({ shell }: { shell: Shell }) {
  const eng = useEngines();
  const external = shell.info?.external_engines === true;
  const all = [{ name: shell.info?.engine ?? 'Built-in engine', path: '' }, ...(external ? eng.engines : [])];
  const [picked, setPicked] = useState<Set<string>>(new Set(['']));
  const [ms, setMs] = useState(3000);
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [fen, setFen] = useState('');
  const run = useRef(0);

  async function go() {
    const mine = ++run.current;
    const chosen = all.filter((e) => picked.has(e.path));
    const at = shell.boardFen;
    setFen(at);
    setBusy(true);
    setRows(chosen.map((e) => ({ ...e })));
    for (let i = 0; i < chosen.length; i++) {
      const e = chosen[i];
      try {
        const result = await call<Analysis>('analyse', { fen: at, ms, lines: 3, ...externalArgs(e.path) });
        if (run.current !== mine) return;
        setRows((r) => r.map((x, j) => (j === i ? { ...x, result } : x)));
      } catch (err) {
        if (run.current !== mine) return;
        setRows((r) => r.map((x, j) => (j === i ? { ...x, error: (err as Error).message } : x)));
      }
    }
    if (run.current === mine) setBusy(false);
  }

  return (
    <div className="page">
      <h1>Compare engines</h1>
      <p className="lead">Run several engines on the position on the analysis board and see where they agree.</p>
      <div className="chips" role="group" aria-label="Engines">
        {all.map((e) => (
          <button
            key={e.path || 'built-in'}
            className={`chip ${picked.has(e.path) ? 'active' : ''}`}
            aria-pressed={picked.has(e.path)}
            onClick={() => {
              const next = new Set(picked);
              if (next.has(e.path)) next.delete(e.path);
              else next.add(e.path);
              setPicked(next);
            }}
          >
            {e.name}
          </button>
        ))}
      </div>
      {!external && <p className="muted small">Other engines can be added in the desktop app, on the Engines page.</p>}
      <div className="form-grid">
        <label>
          Time for each
          <select value={ms} onChange={(e) => setMs(Number(e.target.value))}>
            {[1000, 3000, 10000, 30000].map((n) => (
              <option key={n} value={n}>{n / 1000} s</option>
            ))}
          </select>
        </label>
      </div>
      <p>
        <button className="button primary" onClick={go} disabled={busy || picked.size === 0}>
          {busy ? 'Running…' : 'Compare'}
        </button>
        {busy && (
          <button className="button" onClick={() => ((run.current += 1), setBusy(false))}>Stop</button>
        )}
      </p>
      <div className="compare-grid">
        {rows.map((r) => (
          <section key={r.path || 'built-in'} className="compare-col">
            <h2>{r.result?.engine ?? r.name}</h2>
            {r.error && <p className="muted">{r.error}</p>}
            {!r.result && !r.error && <p className="muted">Waiting…</p>}
            {r.result && (
              <ul className="mistakes">
                {(r.result.lines ?? []).map((l, i) => (
                  <li key={i}>
                    <strong>{l.text}</strong>
                    <span className="notation">{numbered(fen, l.pv_san.slice(0, 8))}</span>
                    <span className="muted small">depth {l.depth}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}
