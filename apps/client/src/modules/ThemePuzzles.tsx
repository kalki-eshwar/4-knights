// Puzzles by theme, at the user's level. Choose a theme, find the moves; the
// next one follows. The ones missed wait to be tried again.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Shell } from '../App';
import { call } from '../api';
import { START_FEN } from '../chess';
import { Board } from '../components/Board';
import { ExternalLink } from '../components/ExternalLink';
import { Icon } from '../components/Icon';
import { PuzzleStorePanel } from '../components/PuzzleStorePanel';
import { setPref } from '../shell/prefs';
import { chooseTheme, MIX, nextPuzzle, NoPuzzlesHere, puzzleState, recordPuzzle, resetPuzzles, retried, THEME_GROUPS, themeOf, usePuzzles, type Theme, type ThemePuzzle } from '../shell/puzzles';
import { usePuzzleStore } from '../shell/puzzleStore';
import type { MoveJson, PlayResult, PositionJson } from '../types';

type State = 'solving' | 'wrong' | 'solved' | 'shown';
const REPLY_MS = 350;

export function ThemePuzzles({ shell, active, sourceSwitch }: { shell: Shell; active: boolean; sourceSwitch: ReactNode }) {
  const kept = usePuzzles();
  const stored = usePuzzleStore().puzzles;
  const [choosing, setChoosing] = useState(false);
  /** Working through the missed ones instead of a theme. */
  const [again, setAgain] = useState(false);
  const [puzzle, setPuzzle] = useState<ThemePuzzle | null>(null);
  const [state, setState] = useState<State>('solving');
  const [played, setPlayed] = useState<MoveJson[]>([]);
  const [position, setPosition] = useState<PositionJson | null>(null);
  const [failed, setFailed] = useState(false);
  const [hint, setHint] = useState(false);
  const [gain, setGain] = useState<number | null>(null);
  const [flash, setFlash] = useState<{ square: string; kind: 'good' | 'bad' } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The error is that there are none on this device. */
  const [none, setNone] = useState(false);
  // Bumped with every puzzle: answers for an older one are dropped.
  const turn = useRef(0);
  const busy = useRef(false);
  /** The theme a puzzle was last asked for. */
  const shownTheme = useRef<string | null>(null);

  const theme = themeOf(kept.theme) ?? MIX;
  const fen = played.length ? played[played.length - 1].fen : (puzzle?.fen ?? START_FEN);
  const step = played.length;
  const open = state === 'solving' || state === 'wrong';
  const finished = !open;

  async function next(retry = again) {
    const mine = ++turn.current;
    busy.current = false;
    setError(null);
    setLoading(true);
    try {
      const missed = puzzleState().missed;
      const p = retry ? (missed.find((m) => m.id !== puzzle?.id) ?? missed[0] ?? null) : await nextPuzzle(puzzleState().theme);
      if (mine !== turn.current) return;
      setAgain(retry && !!p);
      if (!p) return void next(false);
      setPuzzle(p);
      setPlayed([]);
      setState('solving');
      setFailed(false);
      setHint(false);
      setGain(null);
      setFlash(null);
    } catch (e) {
      if (mine !== turn.current) return;
      setError((e as Error).message);
      setNone(e instanceof NoPuzzlesHere);
    } finally {
      if (mine === turn.current) setLoading(false);
    }
  }

  function start(t: Theme) {
    // The puzzle is asked for here, not by the change of theme.
    shownTheme.current = t.id;
    chooseTheme(t.id);
    setChoosing(false);
    void next(false);
  }

  // A puzzle when the screen is first shown, and when a theme was picked elsewhere.
  useEffect(() => {
    if (!active) return;
    if (shownTheme.current !== kept.theme) {
      const first = shownTheme.current === null;
      shownTheme.current = kept.theme;
      if (first || !choosing) void next(false);
    }
  }, [active, kept.theme]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(
    () => () => {
      // Gone, or mounted anew: the request on its way is dropped, so the next mount asks again.
      turn.current++;
      shownTheme.current = null;
    },
    [],
  );

  useEffect(() => {
    let stale = false;
    call<PositionJson>('position', { fen })
      .then((p) => !stale && setPosition(p))
      .catch(() => undefined);
    return () => {
      stale = true;
    };
  }, [fen]);

  function settle(solved: boolean) {
    if (!puzzle || failed) return;
    if (!solved) setFailed(true);
    if (again) return retried(puzzle, solved);
    const before = puzzleState().rating;
    recordPuzzle(puzzle, solved, theme.id);
    setGain(puzzleState().rating - before);
  }

  async function move(uci: string) {
    if (!puzzle || !open || busy.current) return;
    busy.current = true;
    const mine = turn.current;
    try {
      const r = await call<PlayResult>('play', { fen, uci });
      if (mine !== turn.current) return;
      const mate = r.position.status === 'checkmate';
      if (r.uci !== puzzle.solution[step] && !mate) {
        setState('wrong');
        setFlash({ square: uci.slice(2, 4), kind: 'bad' });
        settle(false);
        return;
      }
      setFlash({ square: uci.slice(2, 4), kind: 'good' });
      setHint(false);
      setPlayed((p) => [...p, { uci: r.uci, san: r.san, fen: r.position.fen }]);
      const reply = puzzle.solution[step + 1];
      if (mate || !reply) {
        setState('solved');
        settle(true);
        return;
      }
      setState('solving');
      await new Promise((ok) => setTimeout(ok, REPLY_MS));
      const a = await call<PlayResult>('play', { fen: r.position.fen, uci: reply });
      if (mine !== turn.current) return;
      setFlash(null);
      setPlayed((p) => [...p, { uci: a.uci, san: a.san, fen: a.position.fen }]);
    } catch (e) {
      if (mine === turn.current) shell.notify((e as Error).message, 'error');
    } finally {
      if (mine === turn.current) busy.current = false;
    }
  }

  async function reveal() {
    if (!puzzle) return;
    const mine = ++turn.current;
    busy.current = false;
    settle(false);
    setState('shown');
    setHint(false);
    setFlash(null);
    try {
      let at = fen;
      for (const uci of puzzle.solution.slice(step)) {
        const r = await call<PlayResult>('play', { fen: at, uci });
        await new Promise((ok) => setTimeout(ok, 550));
        if (mine !== turn.current) return;
        at = r.position.fen;
        setPlayed((p) => [...p, { uci: r.uci, san: r.san, fen: at }]);
      }
    } catch (e) {
      if (mine === turn.current) shell.notify((e as Error).message, 'error');
    }
  }

  const last = played[played.length - 1]?.uci ?? puzzle?.last ?? null;
  const hintSquare = hint && open && puzzle ? puzzle.solution[step]?.slice(0, 2) : null;
  const side = puzzle?.side ?? 'w';

  if (choosing) {
    return (
      <div className="page themes">
        <div className="page-head">
          <div>
            <h1>What do you want to practise?</h1>
            <p className="muted">Puzzles from real games on Lichess, close to your rating of {kept.rating}.</p>
          </div>
          <div className="head-actions">
            <button
              className="button"
              onClick={() => {
                setChoosing(false);
                // A set may have come meanwhile.
                if (error) void next();
              }}
            >
              {puzzle ? 'Back to the puzzle' : 'Back'}
            </button>
          </div>
        </div>
        <PuzzleStorePanel shell={shell} />
        {[{ label: 'Everything', themes: [MIX] }, ...THEME_GROUPS].map((g) => (
          <section key={g.label}>
            <h2>{g.label}</h2>
            <div className="theme-grid">
              {g.themes.map((t) => {
                const mine = kept.themes[t.id];
                return (
                  <button key={t.id} className={`theme ${t.id === theme.id ? 'active' : ''}`} onClick={() => start(t)}>
                    <strong>{t.label}</strong>
                    <span className="muted small">{t.about}</span>
                    {mine && (
                      <span className="small">
                        {mine.solved} of {mine.played} solved
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    );
  }

  return (
    <div className="workspace tactics-workspace">
      <div className="board-column">
        <div className="board-row">
          {puzzle ? (
            <Board
              fen={fen}
              orientation={side}
              legal={open && position?.fen === fen && position.turn === side ? position.legal : []}
              onMove={(uci) => void move(uci)}
              lastMove={last ? { from: last.slice(0, 2), to: last.slice(2, 4) } : null}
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
          <button className="theme-now" onClick={() => setChoosing(true)}>
            <span>
              <strong>{again ? 'Puzzles you missed' : theme.label}</strong>
              <span className="muted small">{again ? `${kept.missed.length} left` : theme.about}</span>
            </span>
            <span className="small">Change</span>
          </button>
          {error && (
            <div role="alert">
              <p>{error}</p>
              <div className="panel-actions">
                {none ? (
                  <>
                    <button className="button primary" onClick={() => setChoosing(true)}>
                      Get puzzles…
                    </button>
                    <button
                      className="button ghost"
                      title="A few at a time, from lichess.org. Needs the internet."
                      onClick={() => {
                        setPref('livePuzzles', true);
                        void next();
                      }}
                    >
                      Ask Lichess instead
                    </button>
                  </>
                ) : (
                  <>
                    <button className="button" onClick={() => void next()}>
                      Try again
                    </button>
                    {stored === 0 && (
                      <button className="button ghost" onClick={() => setChoosing(true)}>
                        Keep puzzles on this device…
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          )}
          {!puzzle && loading && <p className="muted small">Fetching puzzles…</p>}
          {puzzle && !error && (
            <>
              <div className={`prompt ${state === 'shown' ? 'revealed' : state}`} role="status">
                {state === 'solved' ? (
                  <>
                    <Icon name="check" /> {failed ? 'That is it.' : 'Solved.'}
                  </>
                ) : state === 'wrong' ? (
                  <>
                    <Icon name="x" /> Not that one. Try again.
                  </>
                ) : state === 'shown' ? (
                  <>This was the solution.</>
                ) : (
                  <>
                    <span className={`dot ${side}`} /> {step > 0 ? 'Right. What next?' : `Find the best move for ${side === 'w' ? 'White' : 'Black'}.`}
                  </>
                )}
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
                  <>
                    <button className="button primary" onClick={() => void next()} disabled={loading} autoFocus>
                      Next puzzle
                    </button>
                    <button
                      className="button"
                      onClick={() => shell.openInAnalysis({ startFen: puzzle.fen, moves: played, title: `Puzzle ${puzzle.id}`, orientation: side })}
                    >
                      Analyse
                    </button>
                  </>
                ) : (
                  <>
                    <button className="button" onClick={() => setHint(true)} disabled={hint}>
                      <Icon name="bulb" /> Hint
                    </button>
                    <button className="button ghost" onClick={() => void reveal()}>
                      Show solution
                    </button>
                  </>
                )}
              </div>
              {hint && open && <p className="muted small">The piece to move is highlighted.</p>}
              {finished && (
                <p className="muted small">
                  Rated {puzzle.rating}
                  {puzzle.themes.some((t) => themeOf(t)) && ` · ${puzzle.themes.flatMap((t) => themeOf(t)?.label ?? []).join(', ')}`}
                  <br />
                  {puzzle.from && `${puzzle.from} · `}
                  <ExternalLink href={`https://lichess.org/training/${encodeURIComponent(puzzle.id)}`}>{puzzle.from ? 'on Lichess' : 'See it on Lichess'}</ExternalLink>
                </p>
              )}
            </>
          )}
        </div>

        <div className="panel">
          <div className="panel-head">
            <strong>Your progress</strong>
            {kept.played > 0 && (
              <button
                className="button ghost small"
                onClick={() => shell.notify('Puzzle progress reset', 'info', { label: 'Undo', run: resetPuzzles() })}
              >
                Reset
              </button>
            )}
          </div>
          <div className="stats three">
            <div>
              <span className="stat">
                {kept.rating}
                {gain !== null && gain !== 0 && <small className={gain > 0 ? 'up' : 'down'}>{gain > 0 ? `+${gain}` : `−${-gain}`}</small>}
              </span>
              <span className="muted small">rating</span>
            </div>
            <div>
              <span className="stat">{kept.played}</span>
              <span className="muted small">puzzles</span>
            </div>
            <div>
              <span className="stat">{kept.played ? Math.round((kept.solved / kept.played) * 100) : 0}%</span>
              <span className="muted small">solved first try</span>
            </div>
          </div>
          {again ? (
            <button className="button" onClick={() => void next(false)}>
              Back to new puzzles
            </button>
          ) : (
            kept.missed.length > 0 && (
              <button className="button" onClick={() => void next(true)}>
                Try the {kept.missed.length} you missed again
              </button>
            )
          )}
        </div>
      </div>
    </div>
  );
}
