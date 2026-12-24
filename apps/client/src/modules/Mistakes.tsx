// Learn from your mistakes: goes through the user's own games with the
// engine, keeps the positions where a game was thrown away, and asks for a
// better move until it is found without help.

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Shell } from '../App';
import { call } from '../api';
import { Board } from '../components/Board';
import { activeEngine, externalArgs, useEngines } from '../engines';
import { evalText } from '../shell/autoAnnotate';
import { checkGame } from '../shell/checkGame';
import { explainMoves } from '../shell/explain';
import { addLessons, allLessons, checkedGames, gameChecked, inTurn, judgeAnswer, lessonsOf, ownerOf, removeLesson, subscribeLessons, updateLesson, type Found, type Lesson } from '../shell/mistakes';
import { mateScore, review, scoreCp } from '../shell/review';
import { movesFromSan } from '../shell/sanLine';
import { dueLines, nextDue, nextTime, practised, whenText } from '../shell/schedule';
import { lineOfGame } from '../shell/storedGame';
import type { Analysis, Color, GameJson, PlayResult, PositionJson, SearchReport } from '../types';

const SAID: Record<Found, string> = {
  best: 'Yes, that is the move.',
  good: 'Yes. That is just as good as the engine’s move.',
  same: 'That is the move from the game. Look for something better.',
  poor: 'Not that one. Try again.',
};

interface Scan {
  game: number;
  of: number;
  /** Share of the game that is done, 0 to 1. */
  part: number;
  found: number;
  name: string;
}

export function Mistakes({ shell, active }: { shell: Shell; active: boolean }) {
  const lessons = useSyncExternalStore(subscribeLessons, allLessons);
  const [current, setCurrent] = useState<Lesson | null>(null);
  const [position, setPosition] = useState<PositionJson | null>(null);
  const [answer, setAnswer] = useState<{ fen: string; uci: string } | null>(null);
  const [said, setSaid] = useState<Found | null>(null);
  const [wrong, setWrong] = useState(false);
  const [shown, setShown] = useState(false);
  const [checking, setChecking] = useState(false);
  const [ahead, setAhead] = useState(false);
  const [setup, setSetup] = useState(false);
  const store = useEngines();
  const engine = activeEngine(shell.info, store);
  const run = useRef(0);
  // Here and not in the panel that starts it: it goes on during the exercises.
  const scanner = useScanner(shell, engine);

  const due = dueLines(lessons).length;
  const solved = said === 'best' || said === 'good';
  const over = solved || shown;

  function show(l: Lesson | null) {
    run.current++;
    setCurrent(l);
    setPosition(null);
    setAnswer(null);
    setSaid(null);
    setWrong(false);
    setShown(false);
    setChecking(false);
  }
  const next = (early = ahead) => {
    const last = current?.id ?? null;
    const l = nextDue(allLessons(), last);
    show(l ?? (early ? (allLessons().find((x) => x.id !== last) ?? null) : null));
  };

  // The first exercise, and another once there is one again. A solved one stays until it was read:
  // a wrong answer to one practised early makes it due at once.
  useEffect(() => {
    if (active && !current && due > 0) next();
  }, [active, due > 0]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!current || !active) return;
    let on = true;
    call<PositionJson>('position', { fen: current.fen })
      .then((p) => on && setPosition(p))
      .catch((e) => on && shell.notify((e as Error).message, 'error'));
    return () => void (on = false);
  }, [current?.id, active]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Writes down how it went, once for each time an exercise is shown. */
  const settle = (clean: boolean) => {
    if (!current) return;
    const l = practised(current, clean);
    updateLesson(l);
    setCurrent(l);
  };

  async function answerWith(uci: string) {
    if (!current || over || checking) return;
    const id = run.current;
    setChecking(true);
    setSaid(null);
    try {
      const r = await call<PlayResult>('play', { fen: current.fen, uci });
      if (id !== run.current) return;
      setAnswer({ fen: r.position.fen, uci: r.uci });
      let score = mateScore(r.san, r.position.fen);
      if (score === null && r.uci !== current.bestUci && r.uci !== current.uci) {
        const a = await inTurn(() => call<Analysis>('analyse', { fen: r.position.fen, ms: 700, ...externalArgs(engine, 1) }));
        score = scoreCp(a.cp, a.mate, r.position.fen);
      }
      if (id !== run.current) return;
      const found = judgeAnswer(current, r.uci, score);
      setSaid(found);
      if (found === 'best' || found === 'good') settle(!wrong);
      else {
        setWrong(true);
        window.setTimeout(() => id === run.current && setAnswer(null), 700);
      }
    } catch (e) {
      if (id === run.current) {
        setAnswer(null);
        shell.notify((e as Error).message, 'error');
      }
    } finally {
      if (id === run.current) setChecking(false);
    }
  }

  function reveal() {
    setAnswer(null);
    setSaid(null);
    setShown(true);
    settle(false);
  }

  if (!lessons.length || setup) {
    return (
      <div className="page narrow">
        <h1>Learn from your mistakes</h1>
        <p className="lead">4Knights goes through your own games, finds the moves that cost you, and asks you for a better one. Each comes back until you know it.</p>
        <Finder shell={shell} scanner={scanner} />
        {lessons.length > 0 && (
          <p>
            <button className="button" onClick={() => setSetup(false)}>
              Back to the exercises
            </button>
          </p>
        )}
      </div>
    );
  }

  const later = nextTime(lessons);
  const arrows = !current
    ? []
    : over
      ? [{ from: current.bestUci.slice(0, 2), to: current.bestUci.slice(2, 4), kind: 'good' as const }, { from: current.uci.slice(0, 2), to: current.uci.slice(2, 4), kind: 'bad' as const }]
      : [];
  return (
    <div className="page trainer">
      <div className="trainer-board">
        <Board
          fen={answer?.fen ?? current?.fen ?? '8/8/8/8/8/8/8/8 w - - 0 1'}
          orientation={current?.color ?? 'w'}
          legal={!over && !checking && !answer && position && position.fen === current?.fen ? position.legal : []}
          onMove={(uci) => void answerWith(uci)}
          lastMove={answer ? { from: answer.uci.slice(0, 2), to: answer.uci.slice(2, 4) } : null}
          checkSquare={!answer && position?.fen === current?.fen ? position?.check_square : null}
          arrows={answer ? [] : arrows}
        />
      </div>
      <div className="trainer-side">
        <h1>Learn from your mistakes</h1>
        {current ? (
          <>
            <p>
              <strong>{[current.white, current.black].filter(Boolean).join(' – ') || 'Your game'}</strong>
              <br />
              <span className="muted small">
                {[/^\d{4}/.test(current.date) ? current.date.replace(/\.\?\?/g, '') : '', `move ${current.number}`, `you play ${current.color === 'w' ? 'White' : 'Black'}`].filter(Boolean).join(' · ')}
              </span>
            </p>
            <p className="trainer-status" role="status">
              <strong>{checking && !said ? 'Checking your move…' : said ? SAID[said] : shown ? `Better was ${current.line[0]}.` : `You played ${current.san}. Find a better move.`}</strong>
            </p>
            {over && (
              <div className="trainer-result">
                <p className="muted">
                  In the game: {current.san} ({evalText(current.after)}). Better: {current.line[0]} ({evalText(current.before)}).
                </p>
                {current.why && <p>{current.why}</p>}
                <p className="notation small muted">{current.line.join(' ')}</p>
                <p className="muted small">{wrong || shown ? 'It comes back today.' : current.due !== undefined ? `It comes back ${whenText(current.due)}.` : ''}</p>
              </div>
            )}
            <div className="trainer-buttons">
              {over ? (
                <button className="button primary" onClick={() => next()} autoFocus>
                  {due > 0 || ahead ? 'Next' : 'Finish'}
                </button>
              ) : (
                <button className="button" onClick={reveal} disabled={checking}>
                  Show the move
                </button>
              )}
              <button className="button" onClick={() => shell.openInAnalysis({ startFen: current.fen, moves: [], title: `${current.white} – ${current.black}, move ${current.number}`, orientation: current.color })}>
                Analyse
              </button>
              <button
                className="button ghost"
                title="Do not ask this one again"
                onClick={() => {
                  removeLesson(current.id);
                  next();
                }}
              >
                Drop it
              </button>
            </div>
          </>
        ) : (
          <div className="trainer-result" role="status">
            <p className="trainer-status">
              <strong>All done for today.</strong>
            </p>
            <p className="muted">{later !== null ? `The next one comes back ${whenText(later)}.` : ''}</p>
            <button
              className="button"
              onClick={() => {
                setAhead(true);
                next(true);
              }}
            >
              Practise anyway
            </button>
          </div>
        )}
        <p className="muted small">
          {due > 0 ? `${due} to do today` : 'Nothing more is due today'}, {lessons.length} in all.{' '}
          <button className="link" onClick={() => setSetup(true)}>
            Check more games
          </button>
        </p>
        {scanner.scan && <Progress scanner={scanner} />}
      </div>
    </div>
  );
}

interface Scanner {
  scan: Scan | null;
  report: string | null;
  find: (player: string, count: number) => Promise<void>;
  stop: () => void;
}

/** Goes through games of the open database that were not checked yet, the newest first. */
function useScanner(shell: Shell, engine: string): Scanner {
  const db = shell.db;
  const [scan, setScan] = useState<Scan | null>(null);
  const [report, setReport] = useState<string | null>(null);
  const run = useRef(0);
  const path = useRef(db?.path);
  path.current = db?.path;
  useEffect(() => () => void run.current++, []);

  async function find(player: string, count: number) {
    if (!db) return;
    const id = ++run.current;
    setReport(null);
    setScan({ game: 0, of: count, part: 0, found: 0, name: '' });
    let games = 0;
    let found = 0;
    try {
      const checked = checkedGames();
      const todo: SearchReport['games'] = [];
      for (let offset = 0; todo.length < count; offset += 100) {
        const page = await call<SearchReport>('search_games', { player, sort: 'date', descending: true, offset, limit: 100 });
        todo.push(...page.games.filter((g) => g.plies >= 10 && !checked.has(`${db.path}#${g.id}`)));
        if (page.games.length < 100) break;
      }
      todo.length = Math.min(todo.length, count);
      for (const g of todo) {
        // The numbers of the games mean nothing in another database.
        if (path.current !== db.path) break;
        const line = lineOfGame(await call<GameJson>('load_game', { id: g.id }));
        const side: Color = g.black.toLowerCase().includes(player.toLowerCase()) && !g.white.toLowerCase().includes(player.toLowerCase()) ? 'b' : 'w';
        const step = (part: number) => setScan({ game: games + 1, of: todo.length, part, found, name: `${g.white} – ${g.black}` });
        step(0);
        const got = await checkGame(line, {
          ms: 200,
          engine: externalArgs(engine, 1),
          lineLength: 6,
          run: inTurn,
          onStep: (n) => (step(n / (line.moves.length + 1)), id === run.current),
        });
        if (!got) break;
        const rev = review(got.evals, line.moves, line.startFen);
        const lines = await Promise.all(got.lines.map((l, i) => (rev.moves[i]?.color === side && rev.moves[i].cls !== 'ok' ? movesFromSan(l, i === 0 ? line.startFen : line.moves[i - 1].fen) : [])));
        const told = await explainMoves(line, got, rev.moves.filter((m) => m.color === side && m.cls !== 'ok'));
        const why = Object.fromEntries(Object.entries(told).map(([i, e]) => [i, [e.why, e.better].filter(Boolean).join(' ')]));
        found += addLessons(lessonsOf(line, rev, lines, side, Date.now(), why));
        gameChecked(`${db.path}#${g.id}`);
        games++;
      }
      if (id !== run.current && !games) return;
      setReport(
        !todo.length
          ? `Every game of ${player} here has been checked already, or there is none.`
          : `Checked ${games} ${games === 1 ? 'game' : 'games'}: ${found ? `${found} new ${found === 1 ? 'exercise' : 'exercises'}.` : 'no new mistakes worth an exercise. Well played!'}`,
      );
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    } finally {
      setScan(null);
    }
  }

  return { scan, report, find, stop: () => void run.current++ };
}

function Progress({ scanner: { scan, stop } }: { scanner: Scanner }) {
  if (!scan) return null;
  return (
    <div className="progress-block" role="status">
      <progress value={scan.game ? scan.game - 1 + scan.part : 0} max={scan.of} aria-label="Checking the games" />
      <span className="muted small">
        {scan.game ? `Game ${scan.game} of ${scan.of}: ${scan.name}` : 'Looking for games…'}
        {scan.found ? ` · ${scan.found} found` : ''}
      </span>
      <button className="button ghost small" onClick={stop}>
        Stop
      </button>
    </div>
  );
}

function Finder({ shell, scanner }: { shell: Shell; scanner: Scanner }) {
  const db = shell.db;
  const { scan, report } = scanner;
  const [name, setName] = useState('');
  const [count, setCount] = useState(10);
  const own = shell.known.filter((d) => d.kind === 'mine' || d.kind === 'lichess');

  // Whose games these are: the name that is in most of them.
  useEffect(() => {
    if (!db) return;
    let on = true;
    setName('');
    call<SearchReport>('search_games', { sort: 'date', descending: true, limit: 60 })
      .then((r) => on && setName(ownerOf(r.games) ?? ''))
      .catch(() => undefined);
    return () => void (on = false);
  }, [db?.path]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <section className="setting-block">
      <h2>Check your games</h2>
      {own.length > 0 && (
        <div className="segmented" role="radiogroup" aria-label="Database">
          {own.map((d) => (
            <button key={d.path} role="radio" aria-checked={db?.path === d.path} className={db?.path === d.path ? 'active' : ''} disabled={!!scan} onClick={() => void shell.switchDatabase(d.path)}>
              {d.label ?? d.name}
            </button>
          ))}
        </div>
      )}
      {!db ? (
        <p className="muted">
          Open the database with your games first, or{' '}
          <button className="link" onClick={() => shell.go('onlinegames', 'prepare')}>
            bring them in from Lichess or Chess.com
          </button>
          .
        </p>
      ) : (
        <>
          <p className="muted small">
            Reads the newest games in <strong>{own.find((d) => d.path === db.path)?.label ?? db.name}</strong> that were not checked before.
          </p>
          <div className="form-grid">
            <label>
              Your name in the games
              <input value={name} onChange={(e) => setName(e.target.value)} disabled={!!scan} placeholder="As it is written there" />
            </label>
            <label>
              Games
              <select value={count} onChange={(e) => setCount(Number(e.target.value))} disabled={!!scan}>
                {[5, 10, 25, 50, 100].map((n) => (
                  <option key={n} value={n}>
                    {n} (about {Math.max(1, Math.round((n * 80 * 0.21) / 60))} min)
                  </option>
                ))}
              </select>
            </label>
          </div>
          {scan ? (
            <Progress scanner={scanner} />
          ) : (
            <p>
              <button className="button primary" onClick={() => void scanner.find(name.trim(), count)} disabled={!name.trim()}>
                Find my mistakes
              </button>
            </p>
          )}
          {report && <p role="status">{report}</p>}
        </>
      )}
    </section>
  );
}
