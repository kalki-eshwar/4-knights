// Game review: the engine looks at every position of the game on the
// analysis board, and the results are shown as a graph, a list of mistakes,
// a report for each side and the moments that cost the most.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { Shell } from '../App';
import { call } from '../api';
import { STOCKFISH, activeEngine, externalArgs, useEngines } from '../engines';
import { CLAMP, review, scoreCp, winPercent, type MoveClass, type ReviewedMove } from '../shell/review';
import type { Analysis as AnalysisJson } from '../types';

type Tab = 'graph' | 'mistakes' | 'report' | 'critical';
const TABS: { id: Tab; label: string }[] = [
  { id: 'graph', label: 'Evaluation graph' },
  { id: 'mistakes', label: 'Mistakes' },
  { id: 'report', label: 'Report' },
  { id: 'critical', label: 'Critical moments' },
];
const LABEL: Record<MoveClass, string> = { ok: '', inaccuracy: 'Inaccuracy', mistake: 'Mistake', blunder: 'Blunder' };

interface Result {
  key: string;
  evals: number[];
  best: (string | null)[];
}

export function Review({ shell, active }: { shell: Shell; active: boolean }) {
  const line = shell.boardLine;
  const store = useEngines();
  const key = `${line.startFen}|${line.moves.map((m) => m.uci).join(' ')}`;
  const [result, setResult] = useState<Result | null>(null);
  const [done, setDone] = useState(0);
  const [running, setRunning] = useState(false);
  const [tab, setTab] = useState<Tab>('graph');
  const [ms, setMs] = useState(300);
  const run = useRef(0);

  // Opening the review starts it: nobody opens it to press another button.
  const started = useRef('');
  useEffect(() => {
    if (!active || running || result?.key === key || line.moves.length === 0 || started.current === key) return;
    started.current = key;
    void start();
  }, [active, key]); // eslint-disable-line react-hooks/exhaustive-deps

  // A different game on the board makes an old review meaningless.
  useEffect(() => {
    run.current++;
    setRunning(false);
    setDone(0);
    setResult((r) => (r && r.key === key ? r : null));
  }, [key]);
  useEffect(() => () => void run.current++, []);

  const external = activeEngine(shell.info, store);

  async function start() {
    const mine = ++run.current;
    setRunning(true);
    setDone(0);
    const total = line.moves.length + 1;
    const evals: number[] = [];
    const best: (string | null)[] = [];
    try {
      for (let i = 0; i < total; i++) {
        const fen = i === 0 ? line.startFen : line.moves[i - 1].fen;
        const a = await call<AnalysisJson>('analyse', {
          fen,
          ms,
          start_fen: line.startFen,
          moves: line.moves.slice(0, i).map((m) => m.uci),
          ...externalArgs(external, 1),
        });
        if (run.current !== mine) return;
        evals.push(scoreCp(a.cp, a.mate, fen));
        best.push(a.best_san);
        setDone(i + 1);
      }
      setResult({ key, evals, best });
    } catch (e) {
      if (run.current === mine) shell.notify((e as Error).message, 'error');
    } finally {
      if (run.current === mine) setRunning(false);
    }
  }

  const rev = useMemo(
    () => (result && result.key === key ? review(result.evals, line.moves, line.startFen) : null),
    [result, key, line],
  );

  const players = {
    w: line.header?.white || 'White',
    b: line.header?.black || 'Black',
  };

  if (line.moves.length === 0) {
    return <ReviewStart shell={shell} />;
  }

  return (
    <div className="page">
      <h1>Game review</h1>
      <p className="lead">
        {players.w} – {players.b}
        {line.header?.result ? ` · ${line.header.result}` : ''} · {line.moves.length} moves
      </p>

      <div className="review-controls">
        {!running ? (
          <button className="button primary" onClick={start} disabled={!active}>
            {rev ? 'Analyse again' : 'Analyse the game'}
          </button>
        ) : (
          <button className="button" onClick={() => ((run.current += 1), setRunning(false))}>
            Stop
          </button>
        )}
        <label className="field-row">
          <span>Time per position</span>
          <select value={ms} onChange={(e) => setMs(Number(e.target.value))} disabled={running}>
            <option value={150}>0.15 s</option>
            <option value={300}>0.3 s</option>
            <option value={1000}>1 s</option>
            <option value={3000}>3 s</option>
          </select>
        </label>
        <span className="muted small">{external === STOCKFISH ? `Engine: ${shell.info?.stockfish ?? 'Stockfish'}.` : external ? 'Engine: the one chosen under Engines.' : `Engine: ${shell.info?.engine ?? 'Engine'}.`}</span>
        {running && (
          <progress value={done} max={line.moves.length + 1} aria-label="Analysis progress">
            {done}
          </progress>
        )}
      </div>

      {rev && result ? (
        <>
          <div className="segmented review-tabs" role="tablist">
            {TABS.map((t) => (
              <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'active' : ''} onClick={() => setTab(t.id)}>
                {t.label}
              </button>
            ))}
          </div>
          {tab === 'graph' && <Graph evals={result.evals} moves={rev.moves} />}
          {tab === 'mistakes' && <MistakeList moves={rev.moves.filter((m) => m.cls !== 'ok')} best={result.best} />}
          {tab === 'report' && (
            <table className="report">
              <thead>
                <tr>
                  <th />
                  <th>{players.w}</th>
                  <th>{players.b}</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Accuracy</td>
                  <td>{pct(rev.accuracy.w)}</td>
                  <td>{pct(rev.accuracy.b)}</td>
                </tr>
                {(['inaccuracy', 'mistake', 'blunder'] as const).map((c) => (
                  <tr key={c}>
                    <td>{LABEL[c]}s</td>
                    <td>{rev.counts.w[c]}</td>
                    <td>{rev.counts.b[c]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {tab === 'critical' && <MistakeList moves={rev.critical} best={result.best} empty="No mistake cost more than a pawn or two." />}
          <p>
            <button className="button" onClick={() => shell.openInAnalysis(line)}>
              Open the game on the analysis board
            </button>
          </p>
        </>
      ) : (
        !running && <p className="muted">Press Analyse to review every move. A game of 40 moves takes about half a minute at 0.3 s.</p>
      )}
    </div>
  );
}

const pct = (v: number | null) => (v === null ? '–' : `${v.toFixed(1)}%`);

function moveName(m: ReviewedMove): string {
  return `${m.number}${m.color === 'w' ? '.' : '...'} ${m.san}`;
}

function MistakeList({ moves, best, empty = 'No inaccuracies, mistakes or blunders found.' }: { moves: ReviewedMove[]; best: (string | null)[]; empty?: string }) {
  if (moves.length === 0) return <p className="muted">{empty}</p>;
  return (
    <ul className="mistakes">
      {moves.map((m) => {
        const better = best[m.index];
        return (
          <li key={m.index} className={`cls-${m.cls}`}>
            <strong>{moveName(m)}</strong>
            <span className="tag">{LABEL[m.cls]}</span>
            <span className="muted">
              {m.color === 'w' ? 'White' : 'Black'} lost {(m.loss / 100).toFixed(1)} pawns
              {better && better !== m.san ? ` · better was ${better}` : ''}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function Graph({ evals, moves }: { evals: number[]; moves: ReviewedMove[] }) {
  const W = 720;
  const H = 220;
  const n = evals.length;
  const x = (i: number) => (n <= 1 ? 0 : (i / (n - 1)) * W);
  const y = (cp: number) => H - (winPercent(cp) / 100) * H;
  const pts = evals.map((cp, i) => `${x(i).toFixed(1)},${y(cp).toFixed(1)}`);
  const area = `M0,${H / 2} L${pts.join(' L')} L${x(n - 1)},${H / 2} Z`;
  return (
    <div className="graph">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Evaluation after every move">
        <rect width={W} height={H} className="graph-bg" />
        <path d={area} className="graph-area" />
        <line x1={0} x2={W} y1={H / 2} y2={H / 2} className="graph-mid" />
        <polyline points={pts.join(' ')} className="graph-line" fill="none" />
        {moves
          .filter((m) => m.cls === 'mistake' || m.cls === 'blunder')
          .map((m) => (
            <circle key={m.index} cx={x(m.index + 1)} cy={y(m.after)} r={m.cls === 'blunder' ? 5 : 3.5} className="graph-dot">
              <title>{`${moveName(m)} — ${LABEL[m.cls]}`}</title>
            </circle>
          ))}
      </svg>
      <p className="muted small">
        Above the middle line is better for White (clamped at ±{CLAMP / 100} pawns). Dots mark mistakes and blunders.
      </p>
    </div>
  );
}

/** Nothing to review yet: bring a game in, and the review starts by itself. */
function ReviewStart({ shell }: { shell: Shell }) {
  const [text, setText] = useState('');
  return (
    <div className="page narrow">
      <h1>Game review</h1>
      <p className="lead">Give it a game and it checks every move, then shows where the game was decided.</p>
      <section className="setting-block">
        <h2>Paste a game</h2>
        <textarea className="pgn-preview" rows={7} value={text} onChange={(e) => setText(e.target.value)} placeholder="Paste a PGN here" aria-label="PGN" />
        <p>
          <button className="button primary" disabled={!text.trim()} onClick={() => void shell.loadText(text)}>
            Review this game
          </button>
          <button
            className="button"
            onClick={() =>
              navigator.clipboard
                .readText()
                .then((t) => shell.loadText(t))
                .catch(() => shell.notify('The system did not hand over the clipboard: paste into the box with Cmd/Ctrl+V.', 'info'))
            }
          >
            Paste from the clipboard
          </button>
        </p>
      </section>
      <section className="setting-block">
        <h2>Or take one from a database</h2>
        <p className="muted small">Open any game from the database; the review picks it up from the analysis board.</p>
        <button className="button" onClick={() => shell.go('database', 'database')}>
          Find a game
        </button>
      </section>
    </div>
  );
}
