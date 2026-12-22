// Guess the move: play through a game from one side, choosing each move
// before it is shown. A different move is weighed against the game's by the
// engine, so a better or equal one counts too.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { Shell } from '../App';
import { call } from '../api';
import { turnOf } from '../chess';
import { Board } from '../components/Board';
import { activeEngine, externalArgs, useEngines } from '../engines';
import { grade, judge, POINTS, VERDICTS, type Verdict } from '../shell/replay';
import { lineOfGame } from '../shell/storedGame';
import { countGames } from '../shell/headers';
import { countMoves, mateScore, scoreCp } from '../shell/review';
import type { Analysis as AnalysisJson, Color, GameJson, PlayResult, PositionJson, SearchReport } from '../types';

interface Guess {
  index: number;
  san: string;
  game: string;
  verdict: Verdict;
}

export function Replay({ shell, active }: { shell: Shell; active: boolean }) {
  const line = shell.boardLine;
  const store = useEngines();
  const key = `${line.startFen}|${line.moves.map((m) => m.uci).join(' ')}`;
  const winner: Color = line.header?.result === '0-1' ? 'b' : 'w';
  const [side, setSide] = useState<Color>(winner);
  const [skip, setSkip] = useState(8);
  const [playing, setPlaying] = useState(false);
  /** Half-moves of the game shown. */
  const [at, setAt] = useState(0);
  const [guesses, setGuesses] = useState<Guess[]>([]);
  const [checking, setChecking] = useState(false);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [position, setPosition] = useState<PositionJson | null>(null);
  const run = useRef(0);

  // Another game on the board starts over.
  useEffect(() => {
    run.current++;
    setPlaying(false);
    setGuesses([]);
    setChecking(false);
    setSide(winner);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const fen = at === 0 ? line.startFen : line.moves[at - 1].fen;
  const done = playing && at >= line.moves.length;
  const mine = playing && !done && turnOf(fen) === side;

  // The other side's moves play by themselves.
  useEffect(() => {
    if (!playing || done || mine || !active) return;
    const t = window.setTimeout(() => setAt((n) => n + 1), 650);
    return () => window.clearTimeout(t);
  }, [playing, done, mine, at, active]);

  useEffect(() => {
    if (!active) return;
    let stopped = false;
    call<PositionJson>('position', { fen })
      .then((p) => !stopped && setPosition(p))
      .catch(() => undefined);
    return () => void (stopped = true);
  }, [fen, active]);

  const points = useMemo(() => guesses.reduce((s, g) => s + POINTS[g.verdict], 0), [guesses]);

  function begin() {
    run.current++;
    setGuesses([]);
    setError(null);
    setAt(Math.min(skip * 2, Math.max(0, line.moves.length - 2)));
    setPlaying(true);
  }

  /** A decided game of the open database, between strong players if it has them. */
  async function pickGame() {
    setPicking(true);
    try {
      for (const min_elo of [2600, 2400, undefined]) {
        const args = { min_elo, result: Math.random() < 0.5 ? '1-0' : '0-1' };
        const total = await countGames(args);
        for (let i = 0; total > 0 && i < 6; i++) {
          const page = await call<SearchReport>('search_games', { ...args, offset: Math.floor(Math.random() * total), limit: 1 });
          if (!page.games.length) continue;
          const found = lineOfGame(await call<GameJson>('load_game', { id: page.games[0].id }));
          if (found.moves.length < 40) continue;
          shell.loadLine(found);
          return;
        }
      }
      shell.notify('This database has no decided game that is long enough.', 'info');
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    } finally {
      setPicking(false);
    }
  }

  async function guess(uci: string) {
    if (!mine || checking) return;
    const game = line.moves[at];
    const index = at;
    const id = run.current;
    setError(null);
    const add = (san: string, verdict: Verdict) => {
      setGuesses((g) => [...g, { index, san, game: game.san, verdict }]);
      setAt(index + 1);
    };
    if (uci === game.uci) return add(game.san, 'same');
    setChecking(true);
    try {
      const r = await call<PlayResult>('play', { fen, uci });
      const engine = activeEngine(shell.info, store);
      const score = async (after: string, san: string) => {
        const mate = mateScore(san, after);
        if (mate !== null) return mate;
        const a = await call<AnalysisJson>('analyse', { fen: after, ms: 500, ...externalArgs(engine, 1) });
        return scoreCp(a.cp, a.mate, after);
      };
      // One after the other: the engine drops a search when another begins.
      const theirs = await score(r.position.fen, r.san);
      const best = await score(game.fen, game.san);
      if (id === run.current) add(r.san, judge(theirs, best, side));
    } catch (e) {
      if (id === run.current) setError((e as Error).message);
    } finally {
      if (id === run.current) setChecking(false);
    }
  }

  if (line.moves.length < 2) {
    return (
      <div className="page narrow">
        <h1>Guess the move</h1>
        <p className="lead">Play through a master game and find each move yourself.</p>
        <p>
          {shell.db && (
            <button className="button primary" onClick={() => void pickGame()} disabled={picking}>
              {picking ? 'Looking for a game…' : 'Pick a game for me'}
            </button>
          )}
          <button className={`button ${shell.db ? '' : 'primary'}`} onClick={() => shell.go('database', 'database')}>
            Choose one myself
          </button>
        </p>
      </div>
    );
  }

  const last = guesses[guesses.length - 1];
  const lastMove = at > 0 ? line.moves[at - 1].uci : null;
  const name = (n: number) => {
    const black = turnOf(line.startFen) === 'b' ? 1 : 0;
    const first = Number(line.startFen.split(' ')[5]) || 1;
    return `${first + Math.floor((n + black) / 2)}${(n + black) % 2 ? '...' : '.'}`;
  };
  const max = guesses.length * 3;

  return (
    <div className="page trainer">
      <div className="trainer-board">
        <Board
          fen={playing ? fen : line.startFen}
          orientation={side}
          legal={mine && !checking && position?.fen === fen ? position.legal : []}
          onMove={(uci) => void guess(uci)}
          lastMove={playing && lastMove ? { from: lastMove.slice(0, 2), to: lastMove.slice(2, 4) } : null}
          checkSquare={playing && position?.fen === fen ? position.check_square : null}
        />
      </div>
      <div className="trainer-side">
        <h1>Guess the move</h1>
        <p>
          <strong>{line.header ? `${line.header.white} – ${line.header.black}` : (line.title ?? 'The game on the board')}</strong>
          <br />
          <span className="muted small">
            {[line.header?.event, line.header?.date, countMoves(line.moves.length, line.startFen)].filter((x) => x && !/^[?.\s]*$/.test(x)).join(' · ')}
          </span>
        </p>
        {!playing ? (
          <>
            <div className="segmented" role="radiogroup" aria-label="Side to guess for">
              {(['w', 'b'] as const).map((c) => (
                <button key={c} role="radio" aria-checked={side === c} className={side === c ? 'active' : ''} onClick={() => setSide(c)}>
                  {c === 'w' ? 'White' : 'Black'}
                </button>
              ))}
            </div>
            <label className="trainer-field">
              Start after move
              <select value={skip} onChange={(e) => setSkip(Number(e.target.value))}>
                {[0, 5, 8, 10, 15, 20].map((n) => (
                  <option key={n} value={n}>
                    {n === 0 ? 'the beginning' : n}
                  </option>
                ))}
              </select>
            </label>
            <p className="muted small">Three points for the move played or a better one, two for one as good, one for a playable one.</p>
            <button className="button primary" onClick={begin}>
              Start
            </button>
          </>
        ) : (
          <>
            <p className="trainer-status" aria-live="polite">
              {done ? (
                <>
                  <strong>
                    {grade(points, guesses.length) || 'The end of the game'}
                    {max > 0 ? ` — ${points} of ${max} points (${Math.round((points / max) * 100)}%)` : ''}
                  </strong>
                </>
              ) : checking ? (
                'Weighing your move…'
              ) : mine ? (
                `${name(at)} What would you play?`
              ) : (
                '…'
              )}
            </p>
            {error && <p className="banner error">{error}</p>}
            {last && (
              <p>
                <strong>
                  {name(last.index)} {last.san === '–' ? last.game : last.san}
                </strong>{' '}
                {last.san === '–' ? 'was played in the game.' : VERDICTS[last.verdict]}
                {last.san !== '–' && last.verdict !== 'same' && <> The game went {last.game}.</>}
              </p>
            )}
            {max > 0 && !done && (
              <p className="muted">
                {points} of {max} points
              </p>
            )}
            <div className="trainer-buttons">
              {!done && (
                <button
                  className="button"
                  disabled={!mine || checking}
                  onClick={() => {
                    setGuesses((g) => [...g, { index: at, san: '–', game: line.moves[at].san, verdict: 'poor' }]);
                    setAt(at + 1);
                  }}
                >
                  Show the move
                </button>
              )}
              <button className={done ? 'button primary' : 'button ghost'} onClick={done ? begin : () => (run.current++, setChecking(false), setPlaying(false))}>
                {done ? 'Again' : 'Stop'}
              </button>
              {done && (
                <button className="button" onClick={() => shell.showMove(line)}>
                  Open the game on the board
                </button>
              )}
            </div>
            {done && guesses.some((g) => g.verdict === 'poor' || g.verdict === 'playable') && (
              <>
                <h2>Moves to look at</h2>
                <ul className="mistakes">
                  {guesses
                    .filter((g) => g.verdict === 'poor' || g.verdict === 'playable')
                    .map((g) => (
                      <li key={g.index}>
                        <button onClick={() => shell.showMove(line, g.index + 1)} title="Show it on the analysis board">
                          <strong>
                            {name(g.index)} {g.game}
                          </strong>
                          <span className="muted">{g.san === '–' ? 'not guessed' : `you chose ${g.san}`}</span>
                        </button>
                      </li>
                    ))}
                </ul>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
