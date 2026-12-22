// Puzzles: by theme (see ThemePuzzles), or mate puzzles from the built-in
// set or mined from the open database. Every puzzle is proved by the exact mate solver, and any
// move that still forces mate in time counts as correct.

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Shell } from '../App';
import { call } from '../api';
import { storageGet, storageSet } from '../chess';
import { Board } from '../components/Board';
import { Icon } from '../components/Icon';
import { GUARD_MS } from '../components/tapGuard';
import { usePuzzles } from '../shell/puzzles';
import { lineOfGame } from '../shell/storedGame';
import { ThemePuzzles } from './ThemePuzzles';
import type { GameJson, MoveJson, PlayResult, PositionJson, Puzzle, PuzzleMoveResult } from '../types';

type Source = 'starter' | 'database';
type State = 'solving' | 'wrong' | 'solved' | 'revealed';

interface Progress {
  solved: number;
  attempted: number;
  streak: number;
  best: number;
  done: string[];
}

const NO_PROGRESS: Progress = { solved: 0, attempted: 0, streak: 0, best: 0, done: [] };

/** Stored progress, with anything missing or malformed (an older version,
 *  a hand edit) replaced by zeros rather than breaking the screen. */
function loadProgress(): Progress {
  const raw = storageGet<unknown>('sq.tactics', null);
  if (!raw || typeof raw !== 'object') return NO_PROGRESS;
  const p = raw as Record<string, unknown>;
  const count = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? Math.floor(x) : 0);
  return {
    solved: count(p.solved),
    attempted: count(p.attempted),
    streak: count(p.streak),
    best: count(p.best),
    done: Array.isArray(p.done) ? p.done.filter((id): id is string => typeof id === 'string') : [],
  };
}

/** The puzzles: by theme from Lichess, or checkmates that need no internet. */
export function Tactics({ shell, active }: { shell: Shell; active: boolean }) {
  const [source, setSource] = useState<'themes' | Source>('themes');
  const sources: ['themes' | Source, string, string][] = [
    ['themes', 'By theme', 'Puzzles from Lichess, at your level; without the internet once you keep a set on this device'],
    ['starter', 'Classic mates', 'Mating patterns; works without internet'],
    ['database', 'My database', shell.db ? `Checkmates from ${shell.db.name}` : 'Open a database first'],
  ];
  const sourceSwitch = (
    <div className="segmented small" role="radiogroup" aria-label="Which puzzles">
      {sources.map(([id, label, about]) => (
        <button key={id} role="radio" aria-checked={source === id} className={source === id ? 'active' : ''} disabled={id === 'database' && !shell.db} title={about} onClick={() => setSource(id)}>
          {label}
        </button>
      ))}
    </div>
  );
  // A theme picked on another screen brings its puzzles to the front.
  const theme = usePuzzles().theme;
  const known = useRef(theme);
  useEffect(() => {
    if (known.current !== theme) setSource('themes');
    known.current = theme;
  }, [theme]);
  return source === 'themes' ? (
    <ThemePuzzles shell={shell} active={active} sourceSwitch={sourceSwitch} />
  ) : (
    <Mates key={source} shell={shell} active={active} source={source} onNoDatabase={() => setSource('starter')} sourceSwitch={sourceSwitch} />
  );
}

function Mates({ shell, active, source, onNoDatabase, sourceSwitch }: { shell: Shell; active: boolean; source: Source; onNoDatabase: () => void; sourceSwitch: ReactNode }) {
  const [puzzles, setPuzzles] = useState<Puzzle[]>([]);
  const [index, setIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const [fen, setFen] = useState<string | null>(null);
  const [position, setPosition] = useState<PositionJson | null>(null);
  const [step, setStep] = useState(0);
  const [onLine, setOnLine] = useState(true);
  const [remaining, setRemaining] = useState(1);
  const [state, setState] = useState<State>('solving');
  const [played, setPlayed] = useState<MoveJson[]>([]);
  const [flash, setFlash] = useState<{ square: string; kind: 'good' | 'bad' } | null>(null);
  const [hint, setHint] = useState(false);
  const [progress, setProgress] = useState<Progress>(loadProgress);
  const [failedThis, setFailedThis] = useState(false);
  // Bumped on every puzzle change, so the board resets even when the same
  // puzzle comes round again (a list of one, or a reload).
  const [round, setRound] = useState(0);
  // Bumped whenever the board is reset or the solution is shown. Answers,
  // replies and solution replays started for an older board check it and
  // stop, so they never land on the next puzzle.
  const generation = useRef(0);
  const replyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadSeq = useRef(0);
  // A move is being checked, or the defence is about to be shown: further
  // moves (a double tap, a second drag) wait until the board has caught up.
  const busy = useRef(false);
  // When the buttons under the board last changed (a new puzzle, solved,
  // solution shown). Taps in the moment after are ignored, so a double tap
  // on Skip or Show solution cannot also press the button that appears in
  // its place.
  const buttonsShownAt = useRef(0);

  const puzzle = puzzles[index] ?? null;

  /** Drops pending work for the current board; returns the new generation. */
  function cancelPending(): number {
    if (replyTimer.current !== null) {
      clearTimeout(replyTimer.current);
      replyTimer.current = null;
    }
    busy.current = false;
    return ++generation.current;
  }

  const load = useCallback(
    async (src: Source) => {
      const seq = ++loadSeq.current;
      setLoading(true);
      try {
        const list = await call<Puzzle[]>('puzzles', { source: src, limit: 100 });
        if (seq !== loadSeq.current) return;
        setPuzzles(list);
        const done = new Set(loadProgress().done);
        const firstNew = list.findIndex((p) => !done.has(p.id));
        setIndex(firstNew === -1 ? 0 : firstNew);
        setRound((r) => r + 1);
        if (list.length === 0) shell.notify('No checkmate finishes found in this database.', 'info');
      } catch (e) {
        if (seq !== loadSeq.current) return;
        shell.notify((e as Error).message, 'error');
        setPuzzles([]);
      } finally {
        if (seq === loadSeq.current) setLoading(false);
      }
    },
    [shell],
  );

  useEffect(() => {
    if (active && puzzles.length === 0 && !loading) load(source);
  }, [active]); // eslint-disable-line react-hooks/exhaustive-deps

  // Puzzles mined from a database belong to it (their game ids refer to its
  // games), so a different database means a fresh set.
  const dbPath = shell.db?.path ?? null;
  const minedFrom = useRef(dbPath);
  useEffect(() => {
    if (minedFrom.current === dbPath) return;
    minedFrom.current = dbPath;
    if (source !== 'database') return;
    loadSeq.current++; // drop a load still running for the old database
    setLoading(false);
    setPuzzles([]);
    if (!dbPath) onNoDatabase();
    else if (active) load(source);
  }, [dbPath]); // eslint-disable-line react-hooks/exhaustive-deps

  // Reset the board for a new puzzle.
  useEffect(() => {
    cancelPending();
    if (!puzzle) {
      setFen(null);
      return;
    }
    setFen(puzzle.fen);
    setStep(0);
    setOnLine(true);
    setRemaining(puzzle.mate_in);
    setState('solving');
    setPlayed([]);
    setFlash(null);
    setHint(false);
    setFailedThis(false);
  }, [puzzle?.id, round]); // eslint-disable-line react-hooks/exhaustive-deps

  // Stop timers when the screen goes away.
  useEffect(() => () => void cancelPending(), []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!fen) return;
    let stale = false;
    call<PositionJson>('position', { fen })
      .then((p) => {
        if (!stale) setPosition(p);
      })
      .catch((e: Error) => {
        if (!stale) shell.notify(e.message, 'error');
      });
    return () => {
      stale = true;
    };
  }, [fen]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => storageSet('sq.tactics', progress), [progress]);

  function record(solved: boolean) {
    if (!puzzle) return;
    setProgress((p) => {
      const first = !p.done.includes(puzzle.id);
      const streak = solved ? p.streak + 1 : 0;
      return {
        solved: p.solved + (solved && first ? 1 : 0),
        attempted: p.attempted + (first ? 1 : 0),
        streak,
        best: Math.max(p.best, streak),
        done: first ? [...p.done, puzzle.id].slice(-2000) : p.done,
      };
    });
  }

  async function move(uci: string) {
    if (!puzzle || !fen || (state !== 'solving' && state !== 'wrong') || busy.current) return;
    busy.current = true;
    const gen = generation.current;
    try {
      const r = await call<PuzzleMoveResult>('puzzle_move', {
        fen,
        uci,
        expected: onLine ? puzzle.solution[step] : null,
        reply_hint: onLine ? (puzzle.solution[step + 1] ?? null) : null,
        remaining,
      });
      // The user moved on (next puzzle, skip, solution shown) meanwhile.
      if (gen !== generation.current) return;
      const to = uci.slice(2, 4);
      if (!r.correct) {
        busy.current = false;
        setState('wrong');
        setFlash({ square: to, kind: 'bad' });
        if (!failedThis) {
          setFailedThis(true);
          record(false);
        }
        return;
      }
      setFlash({ square: to, kind: 'good' });
      setHint(false);
      const mine: MoveJson = { uci, san: r.san, fen: r.fen_after };
      if (r.solved) {
        busy.current = false;
        setPlayed((p) => [...p, mine]);
        setFen(r.fen_after);
        setState('solved');
        if (!failedThis) record(true);
        return;
      }
      setState('solving');
      setPlayed((p) => [...p, mine]);
      setFen(r.fen_after);
      const stillOnLine = onLine && uci === puzzle.solution[step];
      // Show the defence after a short pause so the move can be seen.
      if (replyTimer.current !== null) clearTimeout(replyTimer.current);
      replyTimer.current = setTimeout(() => {
        replyTimer.current = null;
        if (gen !== generation.current) return;
        busy.current = false;
        if (!r.reply) return;
        setPlayed((p) => [...p, r.reply!]);
        setFen(r.reply.fen);
        setStep(step + 2);
        setOnLine(stillOnLine && r.reply.uci === puzzle.solution[step + 1]);
        setRemaining(r.remaining);
      }, 350);
    } catch (e) {
      if (gen === generation.current) {
        busy.current = false;
        shell.notify((e as Error).message, 'error');
      }
    }
  }

  async function reveal() {
    if (!puzzle) return;
    // A pending answer or defence must not land on top of the replay.
    const gen = cancelPending();
    if (!failedThis && state !== 'solved') record(false);
    setFailedThis(true);
    setState('revealed');
    setHint(false);
    setFlash(null);
    // Replay the stored solution from the start.
    setFen(puzzle.fen);
    setPlayed([]);
    let current = puzzle.fen;
    const shown: MoveJson[] = [];
    try {
      for (let i = 0; i < puzzle.solution.length; i++) {
        await new Promise((r) => setTimeout(r, i === 0 ? 250 : 650));
        if (gen !== generation.current) return;
        const r = await call<PlayResult>('play', {
          fen: current,
          uci: puzzle.solution[i],
        });
        if (gen !== generation.current) return;
        current = r.position.fen;
        shown.push({ uci: r.uci, san: r.san, fen: current });
        setPlayed([...shown]);
        setFen(current);
      }
    } catch (e) {
      if (gen === generation.current) shell.notify(`Could not show the solution: ${(e as Error).message}`, 'error');
    }
  }

  function next() {
    if (puzzles.length === 0) return;
    setIndex((i) => (i + 1) % puzzles.length);
    setRound((r) => r + 1);
  }

  const finished = state === 'solved' || state === 'revealed';
  useEffect(() => {
    buttonsShownAt.current = performance.now();
  }, [finished, puzzle?.id, round]);
  /** Runs a button's action unless the buttons have only just changed. */
  const settled =
    (action: () => void) =>
    () => {
      if (performance.now() - buttonsShownAt.current >= GUARD_MS) action();
    };

  const side = puzzle?.side ?? 'w';
  const last = played[played.length - 1];
  const interactive = state === 'solving' || state === 'wrong';
  const hintSquare = hint && puzzle && onLine && puzzle.solution[step] ? puzzle.solution[step].slice(0, 2) : null;

  return (
    <div className="workspace tactics-workspace">
      <div className="board-column">
        <div className="board-row">
          {fen ? (
            <Board
              fen={fen}
              orientation={side}
              legal={interactive && position?.fen === fen && position.turn === side ? position.legal : []}
              onMove={move}
              lastMove={last ? { from: last.uci.slice(0, 2), to: last.uci.slice(2, 4) } : null}
              checkSquare={position?.fen === fen ? position.check_square : null}
              flash={hintSquare ? { square: hintSquare, kind: 'good' } : flash}
            />
          ) : (
            <div className="board placeholder-board" />
          )}
        </div>
      </div>

      <div className="side-column">
        <div className="panel">
          {sourceSwitch}

          {loading && <p className="muted small">Finding puzzles…</p>}
          {!loading && puzzle && (
            <>
              <div className={`prompt ${state}`}>
                {state === 'solved' ? (
                  <>
                    <Icon name="check" /> Solved{failedThis ? '' : ' first try'}.
                  </>
                ) : state === 'wrong' ? (
                  <>
                    <Icon name="x" /> That move does not force mate. Try again.
                  </>
                ) : state === 'revealed' ? (
                  <>Solution: {puzzle.solution_san.join(' ')}</>
                ) : (
                  <>
                    <span className={`dot ${side}`} /> {side === 'w' ? 'White' : 'Black'} to play and mate in{' '}
                    {remaining}.
                  </>
                )}
              </div>
              <div className="puzzle-meta">
                <span>
                  <strong>{puzzle.title}</strong> · mate in {puzzle.mate_in}
                </span>
                <span className="muted small">
                  {index + 1} of {puzzles.length}
                </span>
              </div>
              <div className="puzzle-bar" aria-hidden="true">
                <i style={{ width: `${((index + 1) / Math.max(1, puzzles.length)) * 100}%` }} />
              </div>
              {played.length > 0 && (
                <p className="pv">
                  {played.map((m, i) => (
                    <span key={i} className={i % 2 === 0 ? 'mine' : ''}>
                      {m.san}{' '}
                    </span>
                  ))}
                </p>
              )}
              <div className="panel-actions">
                {finished ? (
                  <button className="button primary" onClick={settled(next)}>
                    Next puzzle
                  </button>
                ) : (
                  <>
                    <button className="button" onClick={settled(() => setHint(true))} disabled={!onLine || hint}>
                      <Icon name="bulb" /> Hint
                    </button>
                    <button className="button ghost" onClick={settled(reveal)}>
                      Show solution
                    </button>
                    <button className="button ghost" onClick={settled(next)}>
                      Skip
                    </button>
                  </>
                )}
                {puzzle.game_id !== null && finished && (
                  <button
                    className="button"
                    onClick={settled(async () => {
                      try {
                        const g = await call<GameJson>('load_game', { id: puzzle.game_id });
                        shell.openInAnalysis(lineOfGame(g));
                      } catch (e) {
                        shell.notify((e as Error).message, 'error');
                      }
                    })}
                  >
                    <Icon name="board" /> Open the game
                  </button>
                )}
              </div>
              {hint && <p className="muted small">The piece to move is highlighted.</p>}
            </>
          )}
          {!loading && !puzzle && <p className="muted small">No puzzles loaded.</p>}
        </div>

        <div className="panel">
          <div className="panel-head">
            <strong>Your progress</strong>
            <button
              className="button ghost small"
              onClick={() => setProgress(NO_PROGRESS)}
              disabled={progress.attempted === 0}
            >
              Reset
            </button>
          </div>
          <div className="stats">
            <div>
              <span className="stat">{progress.solved}</span>
              <span className="muted small">solved first try</span>
            </div>
            <div>
              <span className="stat">
                {progress.attempted ? Math.round((progress.solved / progress.attempted) * 100) : 0}%
              </span>
              <span className="muted small">accuracy</span>
            </div>
            <div>
              <span className="stat">{progress.streak}</span>
              <span className="muted small">streak</span>
            </div>
            <div>
              <span className="stat">{progress.best}</span>
              <span className="muted small">best streak</span>
            </div>
          </div>
          <p className="muted small">Kept on this computer.</p>
        </div>
      </div>
    </div>
  );
}
