// Analysis board: move through a game or line, try moves, see the
// built-in engine's evaluation and the open database's opening tree.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Shell } from '../App';
import { call, inMobileApp, pickFile } from '../api';
import { evalText, moveLabel, samePosition, START_FEN, storageGet, storageSet, turnOf, whiteShare } from '../chess';
import { Board, EvalBar } from '../components/Board';
import { Icon } from '../components/Icon';
import { MoveList } from '../components/MoveList';
import { endingText, positionEnding } from '../game/ending';
import type {
  Analysis as AnalysisJson,
  Color,
  GameJson,
  Line,
  MoveJson,
  PlayResult,
  PositionJson,
  SearchReport,
  TreeJson,
} from '../types';

interface Props {
  shell: Shell;
  line: Line;
  version: number;
  active: boolean;
}

export function Analysis({ shell, line, version, active }: Props) {
  const [startFen, setStartFen] = useState(line.startFen);
  const [moves, setMoves] = useState<MoveJson[]>(line.moves);
  const [ply, setPly] = useState(0);
  const [header, setHeader] = useState(line.header);
  const [title, setTitle] = useState(line.title);
  // The moves of the game that was opened, kept when the line is changed
  // so that it can be brought back; null for a new board or a FEN.
  const [gameMoves, setGameMoves] = useState<MoveJson[] | null>(line.moves.length > 0 ? line.moves : null);
  const [orientation, setOrientation] = useState<Color>('w');
  const [position, setPosition] = useState<PositionJson | null>(null);
  // The tree with the position it describes; `data` is null when it could
  // not be read.
  const [tree, setTree] = useState<{ fen: string; data: TreeJson | null } | null>(null);
  const [engineOn, setEngineOn] = useState(() => storageGet('sq.engine', true));
  const [analysis, setAnalysis] = useState<{ fen: string; result: AnalysisJson; final: boolean } | null>(null);
  const [fenInput, setFenInput] = useState('');
  // Other UCI engines the user has added (desktop app), the one in use ('' is
  // the built-in engine) and how many candidate lines to ask it for.
  const [engines, setEngines] = useState<ExternalEngine[]>(() => storageGet('sq.engines', []));
  const [engineUse, setEngineUse] = useState(() => storageGet('sq.engine.use', ''));
  const [engineLines, setEngineLines] = useState(() => storageGet('sq.engine.lines', 1));
  const request = useRef(0);
  // The right-hand pane shows the opening tree or the games that reached
  // this position.
  const [side, setSide] = useState<'tree' | 'games'>('tree');
  const [found, setFound] = useState<{ fen: string; report: SearchReport | null; error?: string } | null>(null);
  const foundSeq = useRef(0);

  // A new game or line from elsewhere in the app replaces the board.
  useEffect(() => {
    if (version === 0) return;
    setStartFen(line.startFen);
    setMoves(line.moves);
    setPly(0);
    setHeader(line.header);
    setTitle(line.title);
    setGameMoves(line.moves.length > 0 ? line.moves : null);
    setOrientation(line.orientation ?? (turnOf(line.startFen) === 'b' && !line.header ? 'b' : 'w'));
  }, [version, line]);

  const fen = ply === 0 ? startFen : moves[ply - 1].fen;
  const lastMove = ply > 0 ? { from: moves[ply - 1].uci.slice(0, 2), to: moves[ply - 1].uci.slice(2, 4) } : null;
  // The board as last rendered, for answers that arrive after the user may
  // have moved on.
  const shownFen = useRef(fen);
  const shownPly = useRef(ply);
  shownFen.current = fen;
  shownPly.current = ply;

  // How many moves the line shares with the opened game, and whether it is
  // still that game (only then is the game's result shown at its end).
  const shared = useMemo(() => {
    if (!gameMoves) return 0;
    let n = 0;
    while (n < moves.length && n < gameMoves.length && moves[n].uci === gameMoves[n].uci) n++;
    return n;
  }, [moves, gameMoves]);
  const onGameLine = gameMoves !== null && shared === moves.length && shared === gameMoves.length;

  // Position (legal moves, status) and opening tree for the current board.
  useEffect(() => {
    const token = ++request.current;
    // The line from its start, so that a threefold repetition shows. A
    // line that goes on after the rules ended it (a database game played
    // on after a repetition, say) is an error there: then the position
    // alone says what it can.
    call<PositionJson>('game_state', { start_fen: startFen, moves: moves.slice(0, ply).map((m) => m.uci) })
      .catch(() => call<PositionJson>('position', { fen }))
      .then((p) => token === request.current && setPosition(p))
      .catch((e: Error) => token === request.current && shell.notify(e.message, 'error'));
    if (shell.db) {
      call<TreeJson>('tree', { fen })
        .then((t) => token === request.current && setTree({ fen, data: t }))
        .catch(() => token === request.current && setTree({ fen, data: null }));
    } else {
      setTree(null);
    }
  }, [fen, startFen, ply, shell.db]); // eslint-disable-line react-hooks/exhaustive-deps

  const canAddEngines = shell.info?.external_engines === true;
  const chosenEngine = canAddEngines && engines.some((e) => e.path === engineUse) ? engineUse : '';

  useEffect(() => {
    storageSet('sq.engines', engines);
    storageSet('sq.engine.use', engineUse);
    storageSet('sq.engine.lines', engineLines);
  }, [engines, engineUse, engineLines]);

  /** Lets the user pick a UCI engine program, checks that it is one, and uses it. */
  async function addEngine() {
    try {
      const path = await pickFile('Choose a UCI engine (for example Stockfish)', 'Engine', []);
      if (!path) return;
      const found = await call<{ name: string; path: string }>('engine_probe', { path });
      setEngines((all) => [...all.filter((e) => e.path !== found.path), { name: found.name, path: found.path }]);
      setEngineUse(found.path);
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    }
  }

  function removeEngine() {
    setEngines((all) => all.filter((e) => e.path !== engineUse));
    setEngineUse('');
  }

  // Engine: a quick look first, then a deeper search, both dropped if
  // the board has moved on.
  useEffect(() => {
    storageSet('sq.engine', engineOn);
    if (!engineOn || !active) return;
    let cancelled = false;
    const line = moves.slice(0, ply).map((m) => m.uci);
    const timer = setTimeout(async () => {
      for (const [ms, final] of [
        [250, false],
        [2500, true],
      ] as const) {
        try {
          // The moves that led here let the engine see repetitions.
          const result = await call<AnalysisJson>('analyse', {
            fen,
            ms,
            start_fen: startFen,
            moves: line,
            ...(chosenEngine ? { engine: chosenEngine, lines: engineLines } : {}),
          });
          if (cancelled) return;
          setAnalysis({ fen, result, final });
          if (result.mate === 0 || result.best_uci === null) return;
        } catch (e) {
          if (!cancelled && chosenEngine) {
            // Say why the engine did not answer, and go back to the
            // built-in one rather than leave the panel thinking.
            shell.notify((e as Error).message, 'error');
            setEngineUse('');
          }
          return;
        }
      }
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [fen, engineOn, active, chosenEngine, engineLines]); // eslint-disable-line react-hooks/exhaustive-deps

  const current = analysis?.fen === fen ? analysis : null;

  // Games that reached this position, while that pane is shown: searched
  // again whenever the board moves on (after a short pause, as a search of
  // positions past the index reads every game).
  useEffect(() => {
    if (side !== 'games' || !shell.db || !active) return;
    const seq = ++foundSeq.current;
    const timer = setTimeout(() => {
      call<SearchReport>('search_games', { fen, limit: FOUND_LIMIT })
        .then((report) => seq === foundSeq.current && setFound({ fen, report }))
        .catch((e: Error) => seq === foundSeq.current && setFound({ fen, report: null, error: e.message }));
    }, 250);
    return () => clearTimeout(timer);
  }, [side, fen, shell.db, active]);

  const playMove = useCallback(
    async (uci: string) => {
      try {
        const r = await call<PlayResult>('play', { fen, uci });
        // Dropped if the board moved on meanwhile (another move, stepping
        // through the line, a new game or position): the move was made
        // from a position that is no longer shown.
        if (shownFen.current !== fen || shownPly.current !== ply) return;
        shownFen.current = r.position.fen;
        shownPly.current = ply + 1;
        setMoves((ms) =>
          ms[ply]?.uci === r.uci ? ms : [...ms.slice(0, ply), { uci: r.uci, san: r.san, fen: r.position.fen }],
        );
        setPly(ply + 1);
      } catch (e) {
        if (shownFen.current === fen) shell.notify((e as Error).message, 'error');
      }
    },
    [fen, ply, shell],
  );

  // Keyboard: arrows move through the line, F flips the board.
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      // Leave shortcuts such as Cmd/Ctrl+F (find) and Alt+arrows alone.
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if ((e.target as HTMLElement | null)?.closest?.('input, textarea, select')) return;
      if (e.key === 'ArrowLeft') setPly((p) => Math.max(0, p - 1));
      else if (e.key === 'ArrowRight') setPly((p) => Math.min(moves.length, p + 1));
      else if (e.key === 'ArrowUp' || e.key === 'Home') setPly(0);
      else if (e.key === 'ArrowDown' || e.key === 'End') setPly(moves.length);
      else if (e.key === 'f') setOrientation((o) => (o === 'w' ? 'b' : 'w'));
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, moves.length]);

  async function loadFen(text: string) {
    const f = text.trim();
    if (!f) return;
    try {
      const p = await call<PositionJson>('position', { fen: f });
      setStartFen(p.fen);
      setMoves([]);
      setPly(0);
      setHeader(undefined);
      setGameMoves(null);
      setTitle('Position from FEN');
      setOrientation(p.turn);
      setFenInput('');
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    }
  }

  function newBoard() {
    setStartFen(START_FEN);
    setMoves([]);
    setPly(0);
    setHeader(undefined);
    setGameMoves(null);
    setTitle(undefined);
    setOrientation('w');
  }

  async function copy(text: string, what: string) {
    try {
      await navigator.clipboard.writeText(text);
      shell.notify(`${what} copied`, 'success');
    } catch {
      shell.notify(`Could not copy the ${what.toLowerCase()}`, 'error');
    }
  }

  const status = position && position.fen === fen ? position : null;
  // Tree rows belong to one position; old rows are not shown (or clicked)
  // once the board has moved on.
  const treeData = tree?.fen === fen ? tree.data : null;
  const treeLoading = !!shell.db && tree?.fen !== fen;

  /** Opens a game found for this position, at the move that reached it. */
  async function openFound(id: number) {
    try {
      const g = await call<GameJson>('load_game', { id });
      const target = fen;
      const at = samePosition(g.start_fen, target) ? 0 : g.moves.findIndex((m) => samePosition(m.fen, target)) + 1;
      setStartFen(g.start_fen);
      setMoves(g.moves);
      setGameMoves(g.moves.length > 0 ? g.moves : null);
      setHeader(g.header);
      setTitle(undefined);
      setPly(at);
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    }
  }

  /** Back to the opened game's moves, at the move where the line left them. */
  function backToGame() {
    if (!gameMoves) return;
    setMoves(gameMoves);
    setPly(Math.min(ply, shared));
  }

  const foundNow = found?.fen === fen ? found : null;
  const gamesPane = !shell.db ? (
    <div className="empty">
      <p className="muted small">Open a database to see which games reached this position.</p>
      <button className="button" onClick={shell.openDatabase}>
        <Icon name="folder" /> Open database
      </button>
    </div>
  ) : !foundNow ? (
    <p className="muted small">Searching the database…</p>
  ) : foundNow.error ? (
    <p className="muted small">{foundNow.error}</p>
  ) : foundNow.report && foundNow.report.games.length > 0 ? (
    <>
      <ul className="games-list">
        {foundNow.report.games.map((g) => (
          <li key={g.id}>
            <button className="found-game" onClick={() => openFound(g.id)} title="Open this game at this position">
              <span className="found-players">
                {g.white}
                {g.white_elo ? ` (${g.white_elo})` : ''} – {g.black}
                {g.black_elo ? ` (${g.black_elo})` : ''}
              </span>
              <span className="muted small">
                {[g.result === '1/2-1/2' ? '½-½' : g.result, g.date.slice(0, 4).replace('?', '–'), g.event !== '?' && g.event]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {foundNow.report.total > foundNow.report.games.length && (
        <p className="muted small">
          Showing the first {foundNow.report.games.length.toLocaleString()} of {foundNow.report.total.toLocaleString()}{' '}
          games.
        </p>
      )}
    </>
  ) : (
    <p className="muted small">No game in the database reaches this position.</p>
  );

  const ending = status ? positionEnding(status) : null;
  const over = ending ? endingText(ending) : null;
  // A finished position shows its result rather than an evaluation.
  const evalShown = ending
    ? resultEval(ending.result)
    : current
      ? {
          share: whiteShare(current.result.cp, current.result.mate, fen),
          text: evalText(current.result.text, current.result.mate, fen),
        }
      : null;
  const engineArrow =
    current?.result.best_uci && engineOn
      ? [{ from: current.result.best_uci.slice(0, 2), to: current.result.best_uci.slice(2, 4), kind: 'engine' as const }]
      : [];

  return (
    <div className="workspace">
      <div className="board-column">
        <div className="board-row">
          {engineOn && (
            <EvalBar share={evalShown?.share ?? 50} text={evalShown?.text ?? ''} orientation={orientation} />
          )}
          <Board
            fen={fen}
            orientation={orientation}
            legal={status?.legal}
            onMove={playMove}
            lastMove={lastMove}
            checkSquare={status?.check_square}
            arrows={engineArrow}
          />
        </div>
        <div className="board-controls">
          <button className="icon-button" onClick={() => setPly(0)} disabled={ply === 0} title="Start (↑)">
            <Icon name="first" />
          </button>
          <button className="icon-button" onClick={() => setPly(ply - 1)} disabled={ply === 0} title="Back (←)">
            <Icon name="prev" />
          </button>
          <button
            className="icon-button"
            onClick={() => setPly(ply + 1)}
            disabled={ply >= moves.length}
            title="Forward (→)"
          >
            <Icon name="next" />
          </button>
          <button
            className="icon-button"
            onClick={() => setPly(moves.length)}
            disabled={ply >= moves.length}
            title="End (↓)"
          >
            <Icon name="last" />
          </button>
          <span className="controls-gap" />
          <button
            className="icon-button"
            onClick={() => setOrientation(orientation === 'w' ? 'b' : 'w')}
            title="Flip board (F)"
          >
            <Icon name="flip" />
          </button>
          <button className="icon-button" onClick={() => copy(fen, 'FEN')} title="Copy FEN">
            <Icon name="copy" />
          </button>
          <button className="icon-button" onClick={shell.openBoardSettings} title="Board style">
            <Icon name="palette" />
          </button>
          <button className="button ghost" onClick={newBoard}>
            New board
          </button>
          <button
            className={`button ${side === 'games' ? 'primary' : 'ghost'}`}
            onClick={() => setSide('games')}
            title="Search the database for games that reached this position"
          >
            <Icon name="search" /> Search database
          </button>
        </div>
        {over && <div className="result-banner">{over}</div>}
      </div>

      <div className="side-column">
        <div className="panel">
          <div className="panel-head">
            {header ? (
              <div className="game-title">
                <strong>
                  {header.white}
                  {header.white_elo ? ` (${header.white_elo})` : ''} – {header.black}
                  {header.black_elo ? ` (${header.black_elo})` : ''}
                </strong>
                <span className="muted small">
                  {[header.event, header.site, header.date, header.round && `Round ${header.round}`, header.eco]
                    .filter((x) => x && x !== '?')
                    .join(' · ')}
                </span>
              </div>
            ) : (
              <strong>{title ?? 'Analysis board'}</strong>
            )}
            <span className="tag">{status ? (status.turn === 'w' ? 'White to move' : 'Black to move') : ''}</span>
          </div>
          <MoveList
            startFen={startFen}
            moves={moves}
            current={ply}
            onSelect={setPly}
            result={header && onGameLine && ply === moves.length ? header.result : null}
            empty="Make a move on the board, or open a game from the database."
          />
          {gameMoves && !onGameLine && (
            <button className="button ghost small" onClick={backToGame} title="Bring back the moves of the game">
              Back to the game
            </button>
          )}
          <form
            className="fen-form"
            onSubmit={(e) => {
              e.preventDefault();
              loadFen(fenInput);
            }}
          >
            <input
              value={fenInput}
              onChange={(e) => setFenInput(e.target.value)}
              placeholder="Paste a FEN to set up a position"
              spellCheck={false}
              aria-label="FEN"
            />
            <button className="button" type="submit" disabled={!fenInput.trim()}>
              Set up
            </button>
          </form>
        </div>

        <div className="panel">
          <div className="panel-head">
            <strong>
              <Icon name="cpu" /> {current?.result.engine ?? shell.info?.engine ?? 'Engine'}
            </strong>
            <label className="switch">
              <input type="checkbox" checked={engineOn} onChange={(e) => setEngineOn(e.target.checked)} />
              <span>{engineOn ? 'On' : 'Off'}</span>
            </label>
          </div>
          {engineOn && canAddEngines && (
            <div className="engine-choice">
              <select
                aria-label="Engine"
                value={chosenEngine}
                onChange={(e) => setEngineUse(e.target.value)}
              >
                <option value="">Built-in engine</option>
                {engines.map((e) => (
                  <option key={e.path} value={e.path}>
                    {e.name}
                  </option>
                ))}
              </select>
              {chosenEngine && (
                <select
                  aria-label="Lines"
                  value={engineLines}
                  onChange={(e) => setEngineLines(Number(e.target.value))}
                >
                  {[1, 2, 3, 4, 5].map((n) => (
                    <option key={n} value={n}>
                      {n} {n === 1 ? 'line' : 'lines'}
                    </option>
                  ))}
                </select>
              )}
              <button className="button ghost" onClick={addEngine} title="Add a UCI engine such as Stockfish">
                Add engine…
              </button>
              {chosenEngine && (
                <button className="button ghost" onClick={removeEngine} title="Forget this engine">
                  Remove
                </button>
              )}
            </div>
          )}
          {engineOn &&
            (current ? (
              <div className="engine">
                <div className="engine-line">
                  <span className="engine-score">{evalShown?.text}</span>
                  <span className="muted small">
                    depth {current.result.depth} · {formatNodes(current.result.nodes)} nodes
                    {!current.final && ' · thinking…'}
                  </span>
                </div>
                {current.result.pv_san.length > 0 && (
                  <p className="pv">
                    {current.result.pv_san.map((san, i) => (
                      <span key={i}>
                        {(i === 0 || (turnOf(fen) === 'w') === (i % 2 === 0)) && (
                          <span className="muted">{moveLabel(fen, i)} </span>
                        )}
                        {i === 0 ? (
                          <button className="link" onClick={() => playMove(current.result.pv_uci[0])}>
                            {san}
                          </button>
                        ) : (
                          san
                        )}{' '}
                      </span>
                    ))}
                  </p>
                )}
                {(current.result.lines ?? []).slice(1).map((l, n) => (
                  <p key={n} className="pv">
                    <strong className="engine-score">{evalText(l.text, l.mate, fen)}</strong>{' '}
                    {l.pv_san.map((san, i) => (
                      <span key={i}>
                        {(i === 0 || (turnOf(fen) === 'w') === (i % 2 === 0)) && (
                          <span className="muted">{moveLabel(fen, i)} </span>
                        )}
                        {i === 0 ? (
                          <button className="link" onClick={() => playMove(l.pv_uci[0])}>
                            {san}
                          </button>
                        ) : (
                          san
                        )}{' '}
                      </span>
                    ))}
                  </p>
                ))}
                {over && <p className="muted small">The game is over in this position.</p>}
              </div>
            ) : (
              <p className="muted small">Thinking…</p>
            ))}
        </div>

        <div className="panel grow">
          <div className="panel-head">
            <div className="tabs" role="tablist" aria-label="From the database">
              <button
                role="tab"
                aria-selected={side === 'tree'}
                className={`tab ${side === 'tree' ? 'active' : ''}`}
                onClick={() => setSide('tree')}
              >
                Opening tree
              </button>
              <button
                role="tab"
                aria-selected={side === 'games'}
                className={`tab ${side === 'games' ? 'active' : ''}`}
                onClick={() => setSide('games')}
              >
                Games
              </button>
            </div>
            {side === 'tree' && treeData?.database_open && (
              <span className="muted small">
                {treeData.games.toLocaleString()} {treeData.games === 1 ? 'game' : 'games'} · {treeData.source}
              </span>
            )}
            {side === 'games' && foundNow?.report && (
              <span className="muted small">
                {foundNow.report.total.toLocaleString()} {foundNow.report.total === 1 ? 'game' : 'games'} ·{' '}
                {foundNow.report.method}
              </span>
            )}
          </div>
          {side === 'games' ? (
            gamesPane
          ) : !shell.db ? (
            inMobileApp ? (
              <p className="muted small">{shell.dbError ?? 'The games database is not open.'}</p>
            ) : (
              <div className="empty">
                <p className="muted small">Open a database to see which moves were played here and how they scored.</p>
                <button className="button" onClick={shell.openDatabase}>
                  <Icon name="folder" /> Open database
                </button>
              </div>
            )
          ) : treeLoading ? (
            <p className="muted small">Reading the database…</p>
          ) : treeData && treeData.moves.length > 0 ? (
            <table className="tree">
              <thead>
                <tr>
                  <th>Move</th>
                  <th className="num">Games</th>
                  <th>Results</th>
                  <th className="num">Score</th>
                  <th className="num">Elo</th>
                  <th className="num">Last</th>
                </tr>
              </thead>
              <tbody>
                {treeData.moves.slice(0, 30).map((m) => (
                  <tr key={m.uci} onClick={() => playMove(m.uci)} title={`Play ${m.san}`}>
                    <td className="tree-move">{m.san}</td>
                    <td className="num">{m.games.toLocaleString()}</td>
                    <td>
                      <ResultBar w={m.white_wins} d={m.draws} b={m.black_wins} />
                    </td>
                    <td className="num">{m.score === null ? '–' : `${Math.round(m.score * 100)}%`}</td>
                    <td className="num">{m.avg_elo ?? '–'}</td>
                    <td className="num">{m.last_year ?? '–'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="muted small">
              {!treeData
                ? 'The opening tree could not be read.'
                : treeData.games > 0
                  ? `${treeData.games === 1 ? 'The only game' : `All ${treeData.games.toLocaleString()} games`} reaching this position ended here.`
                  : // The index covers the first 40 plies of each game.
                    'No game in the database reaches this position in its first 20 moves.'}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

/** A UCI engine program the user has added. */
interface ExternalEngine {
  name: string;
  path: string;
}

/** Games listed for a position. */
const FOUND_LIMIT = 100;

/** The eval bar and score for a finished position: its result. */
function resultEval(result: string): { share: number; text: string } {
  if (result === '1-0') return { share: 100, text: '1-0' };
  if (result === '0-1') return { share: 0, text: '0-1' };
  return { share: 50, text: '½-½' };
}

function ResultBar({ w, d, b }: { w: number; d: number; b: number }) {
  const total = w + d + b || 1;
  const pct = (x: number) => `${(x / total) * 100}%`;
  return (
    <div
      className="resultbar"
      title={`White ${Math.round((w / total) * 100)}% · Draw ${Math.round((d / total) * 100)}% · Black ${Math.round((b / total) * 100)}%`}
    >
      <span className="rb-w" style={{ width: pct(w) }} />
      <span className="rb-d" style={{ width: pct(d) }} />
      <span className="rb-b" style={{ width: pct(b) }} />
    </div>
  );
}

function formatNodes(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}k`;
  return String(n);
}
