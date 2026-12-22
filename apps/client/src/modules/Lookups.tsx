// Position lookups on free public services: cloud evaluations, endgame
// tablebases and the master games explorer. They answer for the position on
// the analysis board.

import { useEffect, useState } from 'react';
import type { Shell } from '../App';
import { Diagram } from '../components/Diagram';
import { cloudEval, masters, pieceCount, tablebase, type CloudEval, type Explorer, type Tablebase } from '../shell/lichess';
import { numbered, uciToSan } from '../shell/lines';
import { storageGet } from '../chess';

function useLookup<T>(active: boolean, fen: string, run: (fen: string) => Promise<T>) {
  const [state, setState] = useState<{ fen: string; data?: T; error?: string } | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    setState(null);
    run(fen)
      .then((data) => !cancelled && setState({ fen, data }))
      .catch((e) => !cancelled && setState({ fen, error: (e as Error).message }));
    return () => {
      cancelled = true;
    };
  }, [active, fen, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  return { state, retry: () => setTick((t) => t + 1) };
}

function Header({ title, fen, note }: { title: string; fen: string; note: string }) {
  return (
    <div className="lookup-head">
      <Diagram fen={fen} size={150} />
      <div>
        <h1>{title}</h1>
        <p className="muted">{note}</p>
        <p className="muted small">The position on the analysis board. Its FEN is sent to lichess.org to look it up; nothing else is.</p>
      </div>
    </div>
  );
}

export function CloudAnalysis({ shell, active }: { shell: Shell; active: boolean }) {
  const fen = shell.boardFen;
  const { state, retry } = useLookup<{ eval: CloudEval; san: string[][] }>(active, fen, async (f) => {
    const e = await cloudEval(f, 3);
    const san = await Promise.all(e.pvs.map((p) => uciToSan(f, p.moves.split(' '), 10).catch(() => [] as string[])));
    return { eval: e, san };
  });
  return (
    <div className="page narrow">
      <Header title="Cloud analysis" fen={fen} note="Evaluations other people's engines have already worked out for this position." />
      {!state && <p className="muted">Looking up…</p>}
      {state?.error && (
        <p>
          <span className="muted">{state.error}</span> <button className="link" onClick={retry}>Try again</button>
        </p>
      )}
      {state?.data && (
        <>
          <p className="muted">
            Depth {state.data.eval.depth} · {Math.max(1, Math.round(state.data.eval.knodes / 1000)).toLocaleString()} million positions
          </p>
          <ul className="mistakes scores">
            {state.data.eval.pvs.map((p, i) => (
              <li key={i}>
                <strong>{p.mate !== undefined ? `#${p.mate}` : `${p.cp! > 0 ? '+' : ''}${(p.cp! / 100).toFixed(2)}`}</strong>
                <span className="notation">{numbered(fen, state.data!.san[i])}</span>
              </li>
            ))}
          </ul>
          <p className="muted small">Scores are from White's point of view.</p>
        </>
      )}
    </div>
  );
}

const CATEGORY: Record<string, string> = {
  win: 'Win for the side to move',
  loss: 'Loss for the side to move',
  draw: 'Draw',
  'cursed-win': 'Win, but the fifty-move rule makes it a draw',
  'blessed-loss': 'Loss, but the fifty-move rule makes it a draw',
  'maybe-win': 'Probably a win',
  'maybe-loss': 'Probably a loss',
  unknown: 'Unknown',
};

export function Tablebases({ shell, active }: { shell: Shell; active: boolean }) {
  const fen = shell.boardFen;
  const small = pieceCount(fen) <= 7;
  const { state, retry } = useLookup<Tablebase | null>(active, fen, async (f) => (pieceCount(f) <= 7 ? tablebase(f) : null));
  const folder = storageGet<string>('sq.syzygy', '');
  return (
    <div className="page narrow">
      <Header title="Tablebases" fen={fen} note="Exact results for positions with seven pieces or fewer." />
      {!small && <p className="muted">This position has {pieceCount(fen)} pieces. Take it down to seven or fewer on the analysis board.</p>}
      {small && !state && <p className="muted">Looking up…</p>}
      {state?.error && (
        <p>
          <span className="muted">{state.error}</span> <button className="link" onClick={retry}>Try again</button>
        </p>
      )}
      {state?.data && (
        <>
          <p>
            <strong>{state.data.checkmate ? 'Checkmate' : state.data.stalemate ? 'Stalemate' : (CATEGORY[state.data.category] ?? state.data.category)}</strong>
            {state.data.dtm !== null && <span className="muted"> · mate in {Math.abs(state.data.dtm)} half-moves</span>}
          </p>
          {state.data.moves.length > 0 && (
            <table className="report">
              <thead>
                <tr>
                  <th>Move</th>
                  <th>Result after it</th>
                  <th>To mate</th>
                </tr>
              </thead>
              <tbody>
                {state.data.moves.map((m) => (
                  <tr key={m.uci}>
                    <td><strong>{m.san}</strong></td>
                    <td>{flip(m.category)}</td>
                    <td>{m.dtm !== null ? `${Math.abs(m.dtm)}` : '–'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
      <h2>Offline</h2>
      <p className="muted">
        {folder ? `Engines you added use the tablebases in ${folder}.` : 'To have an added engine use tablebases on this computer, download Syzygy files and choose their folder in Settings.'}
      </p>
    </div>
  );
}

/** A move's category is for the opponent, who moves next. */
function flip(c: string): string {
  const map: Record<string, string> = { win: 'Loss for the opponent', loss: 'Win for you', draw: 'Draw', 'cursed-win': 'Draw (fifty-move rule)', 'blessed-loss': 'Draw (fifty-move rule)' };
  return map[c] ?? c;
}

export function Crowd({ shell, active }: { shell: Shell; active: boolean }) {
  const fen = shell.boardFen;
  const { state, retry } = useLookup<Explorer>(active, fen, masters);
  return (
    <div className="page narrow">
      <Header title="Crowd check" fen={fen} note="What strong players have played here, from the master games on lichess.org." />
      {!state && <p className="muted">Looking up…</p>}
      {state?.error && (
        <p>
          <span className="muted">{state.error}</span> <button className="link" onClick={retry}>Try again</button>
        </p>
      )}
      {state?.data && (
        <>
          <p className="muted">
            {(state.data.white + state.data.draws + state.data.black).toLocaleString()} games
            {state.data.opening ? ` · ${state.data.opening.eco} ${state.data.opening.name}` : ''}
          </p>
          {state.data.moves.length === 0 ? (
            <p className="muted">No master game reached this position.</p>
          ) : (
            <table className="report">
              <tbody>
                {state.data.moves.slice(0, 12).map((m) => {
                  const n = m.white + m.draws + m.black || 1;
                  return (
                    <tr key={m.uci}>
                      <td><strong>{m.san}</strong></td>
                      <td>{n.toLocaleString()}</td>
                      <td className="bar-cell">
                        <div className="result-bar" role="img" aria-label="Results">
                          <span style={{ flex: m.white }} className="rb-w">{((m.white / n) * 100).toFixed(0)}%</span>
                          <span style={{ flex: m.draws }} className="rb-d">{((m.draws / n) * 100).toFixed(0)}%</span>
                          <span style={{ flex: m.black }} className="rb-b">{((m.black / n) * 100).toFixed(0)}%</span>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </>
      )}
    </div>
  );
}
