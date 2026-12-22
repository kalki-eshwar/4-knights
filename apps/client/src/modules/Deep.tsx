// Deep analysis: the engine works on a position for longer and longer, and
// the deepest result is kept for the position. It carries on while you look
// at other screens.

import { useEffect, useRef, useState } from 'react';
import type { Shell } from '../App';
import { call } from '../api';
import { Diagram } from '../components/Diagram';
import { storageGet, storageSet } from '../chess';
import { activeEngine, externalArgs, useEngines } from '../engines';
import { numbered } from '../shell/lines';
import type { Analysis } from '../types';

interface Saved {
  fen: string;
  secs: number;
  result: Analysis;
}

const STAGES = [5, 15, 45, 120, 300];

export function Deep({ shell }: { shell: Shell }) {
  const eng = useEngines();
  const external = activeEngine(shell.info, eng);
  const [saved, setSaved] = useState<Saved[]>(() => storageGet<Saved[]>('sq.deep', []));
  const [running, setRunning] = useState<{ fen: string; secs: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const token = useRef(0);
  const shown = saved.find((s) => s.fen === shell.boardFen) ?? null;

  useEffect(() => storageSet('sq.deep', saved.slice(0, 30)), [saved]);

  async function start() {
    const mine = ++token.current;
    const fen = shell.boardFen;
    setError(null);
    try {
      for (const secs of STAGES) {
        if (token.current !== mine) return;
        setRunning({ fen, secs });
        const result = await call<Analysis>('analyse', { fen, ms: secs * 1000, lines: 3, ...externalArgs(external) });
        if (token.current !== mine) return;
        setSaved((list) => [{ fen, secs, result }, ...list.filter((s) => s.fen !== fen)]);
      }
    } catch (e) {
      if (token.current === mine) setError((e as Error).message);
    } finally {
      if (token.current === mine) setRunning(null);
    }
  }

  function stop() {
    token.current++;
    setRunning(null);
    // A newer analysis makes the running one stop; a very short one does it.
    call('analyse', { fen: shell.boardFen, ms: 50 }).catch(() => undefined);
  }

  const here = running?.fen === shell.boardFen;
  return (
    <div className="page narrow">
      <div className="lookup-head">
        <Diagram fen={shell.boardFen} size={150} />
        <div>
          <h1>Deep analysis</h1>
          <p className="muted">Lets the engine think about this position, the one on the analysis board, for up to five minutes, and keeps the deepest result.</p>
        </div>
      </div>
      <p>
        <button className="button primary" onClick={start} disabled={!!running}>
          {running ? `Thinking, ${running.secs} s step…` : 'Start'}
        </button>
        {running && <button className="button" onClick={stop}>Stop</button>}
      </p>
      {here && <p className="muted small">The analysis keeps running if you leave this screen.</p>}
      {error && <p className="muted">{error}</p>}
      {shown ? (
        <>
          <h2>Deepest result · {shown.secs} s</h2>
          <ul className="mistakes scores">
            {(shown.result.lines ?? []).map((l, i) => (
              <li key={i}>
                <strong>{l.text}</strong>
                <span className="notation">{numbered(shown.fen, l.pv_san.slice(0, 12))}</span>
                <span className="muted small">depth {l.depth}</span>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="muted">Nothing saved for this position yet.</p>
      )}
    </div>
  );
}
