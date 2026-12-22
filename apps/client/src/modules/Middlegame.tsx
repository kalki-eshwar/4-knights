// Middlegame training: what to do in a typical position, a fresh one from a
// strong player's game each time, eight moves to play it, and then how it
// went and how the game went on.

import { useEffect, useRef, useState } from 'react';
import type { Shell } from '../App';
import { call } from '../api';
import { turnOf } from '../chess';
import { Board } from '../components/Board';
import { activeEngine, externalArgs, useEngines } from '../engines';
import { evalText } from '../shell/autoAnnotate';
import { countGames } from '../shell/headers';
import { quietPly, THEMES, TRY_MOVES, VERDICTS, verdictOf, type Theme, type Verdict } from '../shell/middlegames';
import { inTurn } from '../shell/mistakes';
import { lineTokens } from '../openingLines';
import { mateScore, scoreCp } from '../shell/review';
import { movesFromSan } from '../shell/sanLine';
import { lineOfGame } from '../shell/storedGame';
import type { Analysis, Color, GameJson, Line, MoveJson, PlayResult, PositionJson, SearchReport } from '../types';

interface Start {
  theme: Theme;
  fen: string;
  side: Color;
  /** The game it is from, open at this position; null for the opening line. */
  game: Line | null;
  said: string;
}

/** A position is offered while neither side is further ahead than this (centipawns). */
const OPEN_GAME = 150;

interface Outcome {
  verdict: Verdict;
  before: number;
  after: number;
  best: string[];
}

export function Middlegame({ shell, active }: { shell: Shell; active: boolean }) {
  const [theme, setTheme] = useState<Theme | null>(null);
  const [start, setStart] = useState<Start | null>(null);
  const [moves, setMoves] = useState<MoveJson[]>([]);
  const [position, setPosition] = useState<PositionJson | null>(null);
  const [looking, setLooking] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [level, setLevel] = useState(6);
  const store = useEngines();
  const engine = activeEngine(shell.info, store);
  const run = useRef(0);
  useEffect(() => () => void run.current++, []);

  const fail = (e: unknown) => shell.notify((e as Error).message, 'error');

  async function begin(s: Start) {
    const id = ++run.current;
    setStart(s);
    setMoves([]);
    setOutcome(null);
    setThinking(false);
    setPosition(null);
    try {
      const p = await call<PositionJson>('position', { fen: s.fen });
      if (id === run.current) setPosition(p);
    } catch (e) {
      fail(e);
    }
  }

  /** A position with this structure from a game of strong players, or the end of the opening line. */
  async function find(t: Theme, side?: Color) {
    const id = ++run.current;
    setTheme(t);
    setLooking(true);
    try {
      if (shell.db) {
        for (const min_elo of [2500, 2300, undefined]) {
          const args = { min_elo, pattern: t.spec };
          const total = await countGames(args);
          if (id !== run.current) return;
          if (!total) continue;
          for (let i = 0; i < 10; i++) {
            const page = await call<SearchReport>('search_games', { ...args, offset: Math.floor(Math.random() * Math.min(total, 5000)), limit: 1 });
            // Some tournaments are between engines, which are rated far higher than people.
            if (!page.games.length || Math.max(page.games[0].white_elo ?? 0, page.games[0].black_elo ?? 0) > 2900) continue;
            const [g, at] = await Promise.all([call<GameJson>('load_game', { id: page.games[0].id }), call<{ ply: number | null }>('pattern_at', { id: page.games[0].id, pattern: t.spec })]);
            if (id !== run.current) return;
            const line = lineOfGame(g);
            const ply = at.ply === null ? null : quietPly(line.moves.map((m) => m.san), at.ply, t.spec.lasting);
            if (ply === null) continue;
            const fen = line.moves[ply - 1].fen;
            // Something to play for on both sides: not one that is won already.
            const a = await inTurn(() => call<Analysis>('analyse', { fen, ms: 250, ...externalArgs(engine, 1) }));
            if (id !== run.current) return;
            if (Math.abs(scoreCp(a.cp, a.mate, fen)) > OPEN_GAME) continue;
            await begin({ theme: t, fen, side: side ?? turnOf(fen), game: { ...line, cur: ply }, said: `${g.header.white} – ${g.header.black}${/^\d{4}/.test(g.header.date) ? `, ${g.header.date.slice(0, 4)}` : ''}` });
            return;
          }
        }
      }
      const played = await movesFromSan(lineTokens(t.line));
      if (id !== run.current) return;
      const fen = played[played.length - 1].fen;
      await begin({ theme: t, fen, side: side ?? turnOf(fen), game: null, said: 'From the opening' });
    } catch (e) {
      if (id === run.current) fail(e);
    } finally {
      // `begin` counts one up; anything more is another search, or the way back.
      if (run.current <= id + 1) setLooking(false);
    }
  }

  const fen = moves.length ? moves[moves.length - 1].fen : (start?.fen ?? '');
  const own = start ? Math.floor((moves.length + (turnOf(start.fen) === start.side ? 1 : 0)) / 2) : 0;
  const over = !!outcome || !!position?.ending || own >= TRY_MOVES;
  const mine = !!start && !over && !!position && position.fen === fen && turnOf(fen) === start.side;

  async function step(list: MoveJson[], id: number) {
    const p = await call<PositionJson>('game_state', { start_fen: start!.fen, moves: list.map((m) => m.uci) });
    if (id !== run.current) return null;
    setMoves(list);
    setPosition(p);
    return p;
  }

  async function play(uci: string) {
    if (!mine) return;
    const id = run.current;
    try {
      const r = await call<PlayResult>('play', { fen, uci });
      if (id === run.current) await step([...moves, { uci: r.uci, san: r.san, fen: r.position.fen }], id);
    } catch (e) {
      fail(e);
    }
  }

  // The engine's moves.
  useEffect(() => {
    if (!active || !start || over || !position || position.fen !== fen || turnOf(fen) === start.side) return;
    const id = run.current;
    // Asked again when the screen comes back: the answer to the first one must not be played too.
    let on = true;
    const here = () => on && id === run.current;
    setThinking(true);
    call<PlayResult>('bot_move', { start_fen: start.fen, moves: moves.map((m) => m.uci), level })
      .then((r) => (here() ? step([...moves, { uci: r.uci, san: r.san, fen: r.position.fen }], id) : null))
      .catch((e) => here() && fail(e))
      .finally(() => here() && setThinking(false));
    return () => void (on = false);
  }, [position, active]); // eslint-disable-line react-hooks/exhaustive-deps

  // Eight moves played, or the game over: how did it go?
  useEffect(() => {
    if (!start || !over || outcome || !position || position.fen !== fen) return;
    const id = run.current;
    const score = async (f: string, san?: string) => {
      const mate = mateScore(san, f);
      if (mate !== null) return { cp: mate, line: [] as string[] };
      const a = await inTurn(() => call<Analysis>('analyse', { fen: f, ms: 1200, ...externalArgs(engine, 1) }));
      return { cp: scoreCp(a.cp, a.mate, f), line: a.pv_san.slice(0, 8) };
    };
    (async () => {
      const before = await score(start.fen);
      const drawn = position.ending && position.ending.winner === null;
      const after = drawn ? { cp: 0, line: [] } : await score(fen, moves[moves.length - 1]?.san);
      if (id === run.current) setOutcome({ verdict: verdictOf(before.cp, after.cp, start.side), before: before.cp, after: after.cp, best: before.line });
    })().catch((e) => id === run.current && fail(e));
  }, [over, position]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!theme || !start) {
    return (
      <div className="page">
        <h1>Middlegames</h1>
        <p className="lead">Pick a structure. You get a position from a strong player’s game, {TRY_MOVES} moves to play it against the engine, and then how it went.</p>
        {!shell.db && <p className="muted">Open a database, such as the Masters one, for a new position every time. Without it each structure has one.</p>}
        {looking && theme && (
          <p className="muted" role="status">
            Looking for a position: {theme.name}. This takes longer in a big database.{' '}
            <button
              className="link"
              onClick={() => {
                run.current++;
                setLooking(false);
                setTheme(null);
              }}
            >
              Stop
            </button>
          </p>
        )}
        <div className="theme-grid">
          {THEMES.map((t) => (
            <button key={t.id} className="card action" onClick={() => void find(t)} disabled={looking}>
              <strong>{t.name}</strong>
              <span className="muted small">{looking && theme?.id === t.id ? 'Looking for a position…' : t.about}</span>
            </button>
          ))}
        </div>
      </div>
    );
  }

  const last = moves[moves.length - 1]?.uci ?? null;
  const plans = start.side === 'w' ? theme.white : theme.black;
  return (
    <div className="page trainer">
      <div className="trainer-board">
        <Board
          fen={fen}
          orientation={start.side}
          legal={mine ? position!.legal : []}
          onMove={(uci) => void play(uci)}
          lastMove={last ? { from: last.slice(0, 2), to: last.slice(2, 4) } : null}
          checkSquare={position?.fen === fen ? position.check_square : null}
          rival={{ color: start.side === 'w' ? 'b' : 'w', thinking, ended: null, round: start.fen, live: true, hurry: false }}
        />
      </div>
      <div className="trainer-side">
        <h1>{theme.name}</h1>
        <p>
          <strong>{start.said}</strong>
          <br />
          <span className="muted small">
            You play {start.side === 'w' ? 'White' : 'Black'}
            {!over && ` · move ${Math.min(TRY_MOVES, own + 1)} of ${TRY_MOVES}`}
          </span>
        </p>
        {outcome ? (
          <div className="trainer-result" role="status">
            <p className="trainer-status">
              <strong>{VERDICTS[outcome.verdict]}</strong>
            </p>
            <p className="muted">
              Before: {evalText(outcome.before)}. Now: {evalText(outcome.after)}.
            </p>
            {outcome.best.length > 0 && <p className="notation small muted">The engine would have begun {outcome.best.join(' ')}</p>}
          </div>
        ) : (
          <p className="trainer-status" role="status">
            <strong>{over ? 'Looking at how it went…' : mine ? 'Your move.' : thinking ? 'The engine is thinking…' : '…'}</strong>
          </p>
        )}
        <div className="trainer-buttons">
          <button className={`button ${over ? 'primary' : ''}`} onClick={() => void find(theme)} disabled={looking}>
            {looking ? 'Looking…' : 'Another position'}
          </button>
          <button className="button" onClick={() => void begin(start)} disabled={!moves.length}>
            Start again
          </button>
          <button className="button" onClick={() => void begin({ ...start, side: start.side === 'w' ? 'b' : 'w' })}>
            Change sides
          </button>
          {start.game && over && (
            <button className="button" onClick={() => shell.openInAnalysis(start.game!)}>
              See the game
            </button>
          )}
        </div>
        <div>
          <h2 className="plans-title">What to aim for</h2>
          <ul className="plans">
            {plans.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </div>
        <label className="trainer-field">
          Engine
          <select value={level} onChange={(e) => setLevel(Number(e.target.value))}>
            {[4, 5, 6, 7, 8].map((n) => (
              <option key={n} value={n}>
                Level {n}
              </option>
            ))}
          </select>
        </label>
        <p className="muted small">
          <button
            className="link"
            onClick={() => {
              run.current++;
              setStart(null);
              setTheme(null);
            }}
          >
            All structures
          </button>
        </p>
      </div>
    </div>
  );
}
