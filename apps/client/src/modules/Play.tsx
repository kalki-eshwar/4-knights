// Play: against the built-in engine at eight levels, or two people on one
// board, with optional clocks. Games against people are on the Online
// screen.
//
// How a game ends is decided in Rust: the position after each move says
// whether the board has ended the game (mate, stalemate, repetition, the
// fifty-move rule, dead material), and `end_game` turns a resignation, a
// flag or an agreed draw into a result. This screen only asks.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useFlip } from '../shell/useFlip';
import type { Shell } from '../App';
import { call } from '../api';
import { START_FEN, storageGet, storageSet } from '../chess';
import { Board } from '../components/Board';
import { stageRetry, useStageProblem } from '../board3d/stage';
import { useHas3D } from '../shell/solid';
import { RIVALS, useBoardPrefs } from '../boardTheme';
import { type GameAction, GameLayout, type PlayerSide } from '../components/GameLayout';
import { Icon } from '../components/Icon';
import { MoveList } from '../components/MoveList';
import { afterMove, charge, type Clocks, newClocks, run, timeLeft } from '../game/clock';
import { type EndEvent, type Ending, endGame, endingText, positionEnding, winnerOf } from '../game/ending';
import { readSavedGame, type SavedGame } from '../game/savedGame';
import { CLOCKS, MAX_LEVEL, type Mode, ODDS, oddsFen, readSetup, type Setup, takebackKeep } from '../game/playSetup';
import type { Color, GameHeader, MoveJson, PlayResult, PositionJson } from '../types';

interface Game {
  id: number;
  /** Stays the same when a move is taken back, which changes `id`. */
  round: number;
  mode: Mode;
  player: Color;
  level: number;
  clockId: string;
  startFen: string;
  moves: MoveJson[];
  position: PositionJson;
  ending: Ending | null;
  increment: number;
  hasClock: boolean;
  /** Clocks after each move (index 0: the start), so Take back restores them. */
  clockLog: { w: number; b: number }[];
}

let gameCounter = 0;

/** Where the game being played is kept (on this device only). */
const KEPT = 'sq.play.game';

const colorName = (c: Color) => (c === 'w' ? 'White' : 'Black');

export function Play({ shell, active }: { shell: Shell; active: boolean }) {
  // Checked field by field: a damaged or older entry must not start a game
  // nobody can move in.
  const [setup, setSetup] = useState<Setup>(() => readSetup(storageGet<unknown>('sq.play', null)));
  const [game, setGame] = useState<Game | null>(null);
  const [showSetup, setShowSetup] = useState(false);
  /** Move shown on the board while looking back (null: the live position). */
  const [viewPly, setViewPly] = useState<number | null>(null);
  const [preview, setPreview] = useState<PositionJson | null>(null);
  const [thinking, setThinking] = useState(false);
  const [clocks, setClocks] = useState<{ w: number; b: number }>({ w: 0, b: 0 });
  const clockRef = useRef<Clocks>(newClocks(0, 0));
  const setClock = useCallback((c: Clocks) => {
    clockRef.current = c;
    setClocks({ w: c.w, b: c.b });
  }, []);
  // The app in the background (another app in front, the screen off) counts
  // as another screen: the clocks stop.
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || !document.hidden);
  useEffect(() => {
    const onChange = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);
  /** Whether clocks may run now (this screen shown, the app in front). */
  const mayRun = useRef(false);
  mayRun.current = active && visible;
  /** The engine request in flight, as "game id:fen". */
  const botRequest = useRef<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const gameRef = useRef<Game | null>(null);
  gameRef.current = game;

  useEffect(() => storageSet('sq.play', setup), [setup]);

  // A game that is being played is kept with every move and whenever the
  // screen goes away, with the time then left, and comes back at the next start.
  const cameBack = useRef(false);
  const keep = useCallback(() => {
    const g = gameRef.current;
    // Nothing to say before the kept game has been looked at.
    if (!g && !cameBack.current) return;
    if (!g || g.ending || !g.moves.length) return storageSet(KEPT, null);
    const { w, b } = charge(clockRef.current, performance.now());
    const kept: SavedGame = { mode: g.mode, player: g.player, level: g.level, clockId: g.clockId, startFen: g.startFen, moves: g.moves, clockLog: g.clockLog, clocks: { w, b } };
    storageSet(KEPT, kept);
  }, []);
  useEffect(keep, [keep, game, visible, active]);
  useEffect(() => {
    window.addEventListener('pagehide', keep);
    return () => {
      window.removeEventListener('pagehide', keep);
      keep();
    };
  }, [keep]);
  useEffect(() => {
    if (cameBack.current || !shell.info) return;
    const kept = gameRef.current || shell.playRequest ? null : readSavedGame(storageGet<unknown>(KEPT, null));
    if (!kept) {
      cameBack.current = true;
      return;
    }
    let live = true;
    call<PositionJson>('game_state', { start_fen: kept.startFen, moves: kept.moves.map((m) => m.uci) })
      .then((position) => {
        if (!live) return;
        cameBack.current = true;
        // One started meanwhile goes first.
        if (gameRef.current) return;
        const tc = CLOCKS.find((c) => c.id === kept.clockId) ?? CLOCKS[0];
        setClock({ ...newClocks(0, performance.now()), ...kept.clocks });
        setGame({ ...kept, id: ++gameCounter, round: gameCounter, position, ending: positionEnding(position), increment: tc.inc, hasClock: tc.base > 0 });
      })
      // Not a game that can be played: there is nothing to come back to.
      .catch(() => live && (cameBack.current = true));
    return () => {
      live = false;
    };
  }, [shell.info]); // eslint-disable-line react-hooks/exhaustive-deps

  // Sparring: the level follows the results.
  const adapted = useRef(0);
  useEffect(() => {
    if (!game || !game.ending || game.mode !== 'bot' || !setup.adapt || adapted.current === game.id) return;
    adapted.current = game.id;
    const won = winnerOf(game.ending);
    if (won === null) return;
    const delta = won === game.player ? 1 : -1;
    const next = Math.min(MAX_LEVEL, Math.max(1, game.level + delta));
    if (next !== setup.level || next !== game.level) {
      setSetup((st) => ({ ...st, level: next }));
      shell.notify(next === game.level ? 'The level stays as it is.' : `Next game: level ${next}.`, 'info');
    }
  }, [game?.ending]); // eslint-disable-line react-hooks/exhaustive-deps

  // Asked again once the backend answers (`info` arrives), in case it was
  // not up yet: without it no game can start.
  useEffect(() => {
    if (preview) return;
    let live = true;
    call<PositionJson>('position', { fen: START_FEN })
      .then((p) => live && setPreview(p))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [shell.info, preview]);

  /** Records a result for game `id` at `plies` moves; ignored if that game
   *  has already ended, moved on, been taken back or replaced. */
  const settle = useCallback((id: number, plies: number, ending: Ending) => {
    setGame((g) => (g && g.id === id && !g.ending && g.moves.length === plies ? { ...g, ending } : g));
  }, []);

  /** The game whose end_game answer is awaited: until it comes, that game
   *  takes no moves, engine replies or take-backs, so a resignation cannot
   *  be dropped (or a flag undone) by something landing meanwhile. */
  const closing = useRef<number | null>(null);
  const isClosing = (g: Game) => closing.current === g.id;

  /** Asks Rust for the result of a resignation, a flag or an agreed draw. */
  const endBy = useCallback(
    async (event: EndEvent, side: Color) => {
      const g = gameRef.current;
      if (!g || g.ending || closing.current === g.id) return;
      closing.current = g.id;
      try {
        settle(g.id, g.moves.length, await endGame(g.position.fen, event, side));
      } catch (e) {
        shell.notify((e as Error).message, 'error');
      } finally {
        if (closing.current === g.id) closing.current = null;
      }
    },
    [settle, shell],
  );

  /** Whether `side`'s time is up at this moment (not at the last tick). */
  const outOfTime = (g: Game, side: Color) => g.hasClock && timeLeft(clockRef.current, side, performance.now()) <= 0;

  // Clocks tick for the side to move once both sides have moved. They stop
  // while another screen is open, or the app is in the background: nobody
  // is waiting on the other side. Time is charged from timestamps, so a
  // move costs exactly the time it took, and the flag falls within a tick
  // of the time running out.
  const ticking = !!game && game.hasClock && !game.ending && game.moves.length >= 2 && active && visible;
  const turnNow = game?.position.turn;
  useEffect(() => {
    if (!ticking || !turnNow) {
      if (clockRef.current.running) setClock(run(clockRef.current, null, performance.now()));
      return;
    }
    const turn = turnNow;
    setClock(run(clockRef.current, turn, performance.now()));
    const timer = setInterval(() => {
      const c = charge(clockRef.current, performance.now());
      setClock(c);
      if (c[turn] <= 0) {
        clearInterval(timer);
        endBy('flag', turn);
      }
    }, 100);
    return () => {
      clearInterval(timer);
      setClock(run(clockRef.current, null, performance.now()));
    };
  }, [ticking, turnNow, game?.id, game?.position.fen, setClock]); // eslint-disable-line react-hooks/exhaustive-deps

  const applyMove = useCallback(
    (g: Game, move: MoveJson, position: PositionJson): Game => {
      // positionEnding: `ending` from a backend that sends it, else `status`.
      const ending = positionEnding(position);
      if (g.hasClock) {
        // The mover's clock stops now, and every move earns the increment,
        // the first ones too (as online). The other clock starts at once
        // if it should run.
        const plies = g.moves.length + 1;
        const next = !ending && plies >= 2 && mayRun.current ? position.turn : null;
        setClock(afterMove(clockRef.current, g.position.turn, g.increment * 1000, next, performance.now()));
      }
      const clockLog = [...g.clockLog, { w: clockRef.current.w, b: clockRef.current.b }];
      return { ...g, moves: [...g.moves, move], position, clockLog, ending };
    },
    [setClock],
  );

  // A new move brings the board back to the live position.
  useEffect(() => setViewPly(null), [game?.id, game?.moves.length]);

  // The engine replies when it is its turn. A reply still running from an
  // earlier game (or an earlier position) is ignored when it arrives; it
  // never stops the engine from answering in the current one.
  useEffect(() => {
    if (!game || game.mode !== 'bot' || game.ending || game.position.turn === game.player) return;
    const key = `${game.id}:${game.position.fen}`;
    if (botRequest.current === key) return;
    botRequest.current = key;
    const { id } = game;
    const fen = game.position.fen;
    setThinking(true);
    call<PlayResult>('bot_move', {
      start_fen: game.startFen,
      moves: game.moves.map((m) => m.uci),
      level: game.level,
    })
      .then((r) => {
        const g = gameRef.current;
        if (!g || g.id !== id || g.ending || isClosing(g) || g.position.fen !== fen || outOfTime(g, g.position.turn)) return;
        setGame(applyMove(g, { uci: r.uci, san: r.san, fen: r.position.fen }, r.position));
      })
      .catch((e: Error) => {
        if (botRequest.current === key) shell.notify(e.message, 'error');
      })
      .finally(() => {
        if (botRequest.current === key) {
          botRequest.current = null;
          setThinking(false);
        }
      });
  }, [game?.position.fen, game?.id, game?.ending]); // eslint-disable-line react-hooks/exhaustive-deps

  async function userMove(uci: string) {
    const g = gameRef.current;
    if (!g || g.ending || isClosing(g) || outOfTime(g, g.position.turn)) return;
    try {
      const r = await call<PlayResult>('play', { fen: g.position.fen, uci });
      const moves = [...g.moves.map((m) => m.uci), r.uci];
      const position = await call<PositionJson>('game_state', { start_fen: g.startFen, moves });
      const latest = gameRef.current;
      // The game may have ended (a flag fell) or moved on while we waited.
      if (!latest || latest.ending || isClosing(latest) || latest.id !== g.id || latest.moves.length !== g.moves.length) return;
      if (outOfTime(latest, latest.position.turn)) return;
      setGame(applyMove(latest, { uci: r.uci, san: r.san, fen: position.fen }, position));
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    }
  }

  async function start() {
    if (!preview) return;
    const player: Color =
      setup.mode === 'local' ? 'w' : setup.color === 'random' ? (Math.random() < 0.5 ? 'w' : 'b') : setup.color;
    const tc = CLOCKS.find((c) => c.id === setup.clock) ?? CLOCKS[0];
    const odds = setup.mode === 'bot' ? setup.odds : 'none';
    const fen = odds === 'none' ? START_FEN : oddsFen(odds, player);
    let first = preview;
    if (odds !== 'none') {
      try {
        first = await call<PositionJson>('position', { fen });
      } catch (e) {
        shell.notify((e as Error).message, 'error');
        return;
      }
    }
    setClock(newClocks(tc.base * 1000, performance.now()));
    // Forget any engine reply still coming for the last game.
    botRequest.current = null;
    setThinking(false);
    setShowSetup(false);
    // On phones Start sits below the board; bring the board into view.
    rootRef.current?.closest('.module')?.scrollTo({ top: 0 });
    setGame({
      id: ++gameCounter,
      round: gameCounter,
      mode: setup.mode,
      player,
      level: setup.level,
      clockId: tc.id,
      startFen: fen,
      moves: [],
      position: first,
      ending: null,
      increment: tc.inc,
      hasClock: tc.base > 0,
      clockLog: [{ w: tc.base * 1000, b: tc.base * 1000 }],
    });
  }

  /** A game against the engine from a position on the analysis board, the person on `player`'s side. */
  async function startFromPosition(fen: string, player: Color) {
    const tc = CLOCKS.find((c) => c.id === setup.clock) ?? CLOCKS[0];
    let first: PositionJson;
    try {
      first = await call<PositionJson>('position', { fen });
    } catch (e) {
      shell.notify((e as Error).message, 'error');
      return;
    }
    setClock(newClocks(tc.base * 1000, performance.now()));
    botRequest.current = null;
    setThinking(false);
    setShowSetup(false);
    setViewPly(null);
    rootRef.current?.closest('.module')?.scrollTo({ top: 0 });
    setGame({
      id: ++gameCounter,
      round: gameCounter,
      mode: 'bot',
      player,
      level: setup.level,
      clockId: tc.id,
      startFen: fen,
      moves: [],
      position: first,
      ending: positionEnding(first),
      increment: tc.inc,
      hasClock: tc.base > 0,
      clockLog: [{ w: tc.base * 1000, b: tc.base * 1000 }],
    });
  }

  // "Play from here" on the analysis board.
  const handledRequest = useRef(0);
  const request = shell.playRequest;
  useEffect(() => {
    if (!request || request.n === handledRequest.current) return;
    handledRequest.current = request.n;
    void startFromPosition(request.fen, request.player);
  }, [request]); // eslint-disable-line react-hooks/exhaustive-deps

  async function undo() {
    const g = gameRef.current;
    if (!g || g.ending || isClosing(g) || thinking) return;
    const keep = takebackKeep({ mode: g.mode, player: g.player, turn: g.position.turn, plies: g.moves.length });
    if (keep >= g.moves.length) return;
    const moves = g.moves.slice(0, keep);
    try {
      const position = await call<PositionJson>('game_state', {
        start_fen: g.startFen,
        moves: moves.map((m) => m.uci),
      });
      const latest = gameRef.current;
      if (!latest || latest.id !== g.id || latest.moves.length !== g.moves.length || latest.ending || isClosing(latest)) return;
      const restored = g.clockLog[keep] ?? g.clockLog[0];
      setClock({ ...newClocks(0, performance.now()), w: restored.w, b: restored.b });
      setGame({
        ...g,
        id: ++gameCounter,
        moves,
        position,
        ending: positionEnding(position),
        clockLog: g.clockLog.slice(0, keep + 1),
      });
    } catch (e) {
      shell.notify((e as Error).message, 'error');
    }
  }

  const total = game?.moves.length ?? 0;
  const shownPly = viewPly ?? total;
  const goTo = useCallback(
    (ply: number) => {
      const n = gameRef.current?.moves.length ?? 0;
      const p = Math.max(0, Math.min(n, ply));
      setViewPly(p === n ? null : p);
    },
    [],
  );

  // Arrow keys step through the moves, as on the analysis board: not
  // before a game (they would stop the setup from scrolling), while typing,
  // or in a dialog such as the board picker.
  const hasGame = game !== null;
  useEffect(() => {
    if (!active || !hasGame) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target instanceof HTMLElement ? e.target : null;
      if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable || t.closest('[role="dialog"]'))) return;
      const n = gameRef.current?.moves.length ?? 0;
      const at = viewPly ?? n;
      if (e.key === 'ArrowLeft') goTo(at - 1);
      else if (e.key === 'ArrowRight') goTo(at + 1);
      else if (e.key === 'ArrowUp' || e.key === 'Home') goTo(0);
      else if (e.key === 'ArrowDown' || e.key === 'End') goTo(n);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, hasGame, viewPly, goTo]);

  const levels = shell.info?.bot_levels ?? [];
  const levelName = (n: number) => levels.find((l) => l.level === n)?.name ?? `Level ${n}`;
  const flipped = useFlip(active, game?.round);
  const near: Color = game ? (game.mode === 'bot' ? game.player : 'w') : setup.color === 'b' ? 'b' : 'w';
  const orientation: Color = flipped ? (near === 'w' ? 'b' : 'w') : near;
  const live = viewPly === null;
  const prefs = useBoardPrefs();
  // Who sits across the 3D board and makes the engine's moves.
  const problem = useStageProblem();
  const solid = useHas3D();
  const invited = prefs.view === '3d' && solid ? RIVALS.find((r) => r.id === prefs.rival) : undefined;
  const across = problem ? undefined : invited;
  const winner = game?.ending ? winnerOf(game.ending) : null;
  const myTurn = !!game && !game.ending && live && (game.mode === 'local' || game.position.turn === game.player);
  const position = game?.position ?? preview;
  const shownMove = game && shownPly > 0 ? game.moves[shownPly - 1] : null;
  const shownFen = game ? (shownPly === 0 ? game.startFen : game.moves[shownPly - 1].fen) : (position?.fen ?? START_FEN);
  const tc = CLOCKS.find((c) => c.id === (game?.clockId ?? setup.clock)) ?? CLOCKS[0];

  const side = (c: Color): PlayerSide => {
    const engineName = `${across?.name ?? shell.info?.engine ?? 'Engine'} · ${levelName(game?.level ?? setup.level)}`;
    const name = !game || game.mode === 'local' ? colorName(c) : c === game.player ? 'You' : engineName;
    return {
      color: c,
      name,
      you: false,
      note: thinking && game?.mode === 'bot' && game.position.turn === c ? 'thinking…' : undefined,
      clock: game?.hasClock
        ? { ms: clocks[c], running: !game.ending && game.position.turn === c && game.moves.length >= 2 }
        : null,
    };
  };

  // The copy and save tools work on the game being played.
  const publishLine = shell.setBoardLine;
  const publishFen = shell.setBoardFen;
  const { setGameOn } = shell;
  useEffect(() => setGameOn('play', hasGame), [hasGame, setGameOn]);
  // "New game" on the bar.
  useEffect(() => {
    if (!active) return;
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ id: string; handled: boolean }>).detail;
      if (d.id !== 'play.new') return;
      d.handled = true;
      setShowSetup(true);
    };
    window.addEventListener('sq-action', on);
    return () => window.removeEventListener('sq-action', on);
  }, [active]);
  const playedMoves = game?.moves;
  const playedStart = game?.startFen;
  const playedFen = game?.position.fen;
  const playedResult = game?.ending?.result ?? '*';
  const engineSide = game?.mode === 'bot' ? (game.player === 'w' ? 'b' : 'w') : null;
  const engineCalled = `${shell.info?.engine ?? 'Engine'}, ${levelName(game?.level ?? setup.level)}`;
  // Who played and how it ended, for the game when it is saved or analysed.
  const header = useMemo<GameHeader>(() => {
    const name = (c: Color) => (c === engineSide ? engineCalled : engineSide ? 'You' : c === 'w' ? 'White' : 'Black');
    const now = new Date();
    const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('.');
    return { id: 0, white: name('w'), black: name('b'), white_elo: null, black_elo: null, event: 'Casual game', site: shell.info?.name ?? '4Knights', date, round: null, result: playedResult, eco: null, plies: playedMoves?.length ?? 0 };
  }, [engineSide, engineCalled, playedResult, playedMoves, shell.info?.name]);
  useEffect(() => {
    if (!active || !playedMoves || !playedStart || !playedFen) return;
    publishLine({ startFen: playedStart, moves: playedMoves, header, title: 'Game from the play board' });
    publishFen(playedFen);
  }, [active, playedMoves, playedStart, playedFen, header, publishLine, publishFen]);

  const top: Color = orientation === 'w' ? 'b' : 'w';
  const bottom: Color = orientation;

  /** The game as it goes to the analysis board. */
  const finished = (g: NonNullable<typeof game>) => ({
    own: true,
    orientation,
    startFen: g.startFen,
    moves: g.moves,
    header,
    title: g.mode === 'bot' ? `Your game against ${levelName(g.level)} (${g.ending?.result ?? '*'})` : `Two-player game (${g.ending?.result ?? '*'})`,
  });
  const analyse = () => game && shell.openInAnalysis(finished(game));

  const boardStyle: GameAction = {
    id: 'board-style',
    label: 'Board style',
    icon: 'palette',
    onClick: shell.openBoardSettings,
  };

  let actions: GameAction[] = [];
  if (game && !game.ending) {
    actions = [
      {
        id: 'takeback',
        label: 'Take back',
        icon: 'undo',
        // Also when there is nothing to take back (only the engine's first
        // move, when the player has Black).
        disabled:
          thinking ||
          takebackKeep({ mode: game.mode, player: game.player, turn: game.position.turn, plies: game.moves.length }) >=
            game.moves.length,
        onClick: undo,
      },
    ];
    if (game.mode === 'local') {
      actions.push(
        {
          id: 'draw',
          label: 'Agree a draw',
          glyph: '½',
          confirm: {
            question: 'Agree a draw?',
            choices: [{ label: 'Yes, draw', onPick: () => endBy('agree', game.position.turn) }],
          },
        },
        {
          // On one board either player may resign, whoever is to move.
          id: 'resign',
          label: 'Resign',
          icon: 'flag',
          danger: true,
          confirm: {
            question: 'Who resigns?',
            cancelLabel: 'Nobody',
            choices: [
              { label: 'White resigns', danger: true, onPick: () => endBy('resign', 'w') },
              { label: 'Black resigns', danger: true, onPick: () => endBy('resign', 'b') },
            ],
          },
        },
      );
    } else {
      actions.push({
        id: 'resign',
        label: 'Resign',
        icon: 'flag',
        danger: true,
        confirm: {
          question: 'Resign this game?',
          choices: [{ label: 'Yes, resign', danger: true, onPick: () => endBy('resign', game.player) }],
        },
      });
    }
    actions.push(boardStyle);
  } else if (game) {
    actions = [
      { id: 'again', label: 'Play again', text: true, primary: true, onClick: start },
      { id: 'new', label: 'New game', text: true, onClick: () => setShowSetup(true) },
      { id: 'review', label: 'Review', icon: 'search', text: true, disabled: game.moves.length === 0, onClick: () => shell.reviewGame(finished(game)) },
      { id: 'analyse', label: 'Analyse', icon: 'board', text: true, disabled: game.moves.length === 0, onClick: analyse },
      boardStyle,
    ];
  }

  const status = !game ? null : game.ending ? (
    <div className="game-result" role="status">
      <strong>{game.ending.result}</strong>
      <span>{endingText(game.ending)}</span>
    </div>
  ) : !live ? (
    <button className="link small" onClick={() => goTo(total)}>
      You are looking at an earlier move. Back to the game
    </button>
  ) : (
    <span className="muted small">
      {game.mode === 'local'
        ? `${colorName(game.position.turn)} to move`
        : game.position.turn === game.player
          ? 'Your move'
          : 'The engine is thinking'}
      {problem && invited && game.mode === 'bot' && (
        <span className="block">
          {invited.name} is not here: {problem.charAt(0).toLowerCase() + problem.slice(1)}{' '}
          <button className="link small" onClick={stageRetry}>
            Try again
          </button>
        </span>
      )}
    </span>
  );

  const setupPanel = (
    <div className="panel setup-panel">
      <div className="panel-head">
        <strong>New game</strong>
        {game && (
          <button className="link small" onClick={() => setShowSetup(false)}>
            Back to the game
          </button>
        )}
      </div>
      <div className="segmented" role="radiogroup" aria-label="Opponent">
        <button className={setup.mode === 'bot' ? 'active' : ''} onClick={() => setSetup({ ...setup, mode: 'bot' })}>
          <Icon name="cpu" /> Engine
        </button>
        <button
          className={setup.mode === 'local' ? 'active' : ''}
          onClick={() => setSetup({ ...setup, mode: 'local' })}
        >
          <Icon name="users" /> Two players
        </button>
      </div>

      {setup.mode === 'bot' && (
        <>
          <div className="setting">
            <span className="setting-label">Strength</span>
            <div className="levels">
              {levels.map((l) => (
                <button
                  key={l.level}
                  className={`level ${setup.level === l.level ? 'active' : ''}`}
                  onClick={() => setSetup({ ...setup, level: l.level })}
                  title={l.name}
                >
                  {l.level}
                </button>
              ))}
            </div>
            <span className="muted small">{levelName(setup.level)}</span>
          </div>
          <div className="setting">
            <span className="setting-label">Handicap</span>
            <div className="chips">
              {ODDS.map((o) => (
                <button key={o.id} className={`chip ${setup.odds === o.id ? 'active' : ''}`} onClick={() => setSetup({ ...setup, odds: o.id })}>
                  {o.label}
                </button>
              ))}
            </div>
          </div>
          <label className="setting check">
            <input type="checkbox" checked={setup.adapt} onChange={(e) => setSetup({ ...setup, adapt: e.target.checked })} />
            <span>Sparring: raise the level after a win and lower it after a loss</span>
          </label>
          <div className="setting">
            <span className="setting-label">Your colour</span>
            <div className="segmented small">
              {(['w', 'random', 'b'] as const).map((c) => (
                <button
                  key={c}
                  className={setup.color === c ? 'active' : ''}
                  onClick={() => setSetup({ ...setup, color: c })}
                >
                  {c === 'w' ? 'White' : c === 'b' ? 'Black' : 'Random'}
                </button>
              ))}
            </div>
          </div>
        </>
      )}

      <div className="setting">
        <span className="setting-label">Clock</span>
        <div className="chips">
          {CLOCKS.map((c) => (
            <button
              key={c.id}
              className={`chip ${setup.clock === c.id ? 'active' : ''}`}
              onClick={() => setSetup({ ...setup, clock: c.id })}
            >
              {c.label}
            </button>
          ))}
        </div>
      </div>

      <div className="panel-actions">
        <button className="button primary" onClick={start} disabled={!preview}>
          Start game
        </button>
        <button className="button" onClick={shell.openBoardSettings}>
          <Icon name="palette" /> Board style
        </button>
      </div>
    </div>
  );

  const aside = (
    <>
      {game && (
        <div className="panel game-info">
          <div className="game-info-head">
            <Icon name={game.mode === 'bot' ? 'cpu' : 'users'} size={22} />
            <span>
              <strong>{game.mode === 'bot' ? `Against ${levelName(game.level)}` : 'Two players, one board'}</strong>
              <span className="muted small">
                {tc.base > 0 ? tc.label : 'No clock'} · Casual
                {game.mode === 'bot' && ` · You play ${colorName(game.player).toLowerCase()}`}
              </span>
            </span>
          </div>
        </div>
      )}
      <div className="panel muted-panel">
        <div className="panel-head">
          <strong>
            <Icon name="globe" /> Online play
          </strong>
        </div>
        <p className="muted small">
          Play people, rated or casual, from the{' '}
          <button className="link" onClick={() => shell.go('online')}>
            Online
          </button>{' '}
          screen.
        </p>
      </div>
    </>
  );

  return (
    <div ref={rootRef} className="game-host">
      <GameLayout
        fen={shownFen}
        gameKey={game?.id}
        board={
          <Board
            fen={shownFen}
            orientation={orientation}
            legal={myTurn && position ? position.legal : []}
            onMove={userMove}
            lastMove={shownMove ? { from: shownMove.uci.slice(0, 2), to: shownMove.uci.slice(2, 4) } : null}
            checkSquare={live ? position?.check_square : null}
            rival={
              game?.mode === 'bot'
                ? {
                    color: game.player === 'w' ? 'b' : 'w',
                    thinking: thinking && live,
                    ended: !game.ending || game.ending.termination === 'aborted' ? null : winner === null ? 'drawn' : winner === game.player ? 'lost' : 'won',
                    round: game.round,
                    live,
                    hurry: game.hasClock && tc.base <= 180,
                  }
                : !game && setup.mode === 'bot'
                  ? // Whoever is chosen takes the seat at once.
                    { color: near === 'w' ? 'b' : 'w', thinking: false, ended: null, round: 'setup', live: true, hurry: false }
                  : null
            }
          />
        }
        top={game ? side(top) : undefined}
        bottom={game ? side(bottom) : undefined}
        moves={
          <MoveList
            startFen={game?.startFen ?? START_FEN}
            moves={game?.moves ?? []}
            current={shownPly}
            onSelect={game ? goTo : undefined}
            result={game?.ending?.result}
            empty="White to play."
          />
        }
        nav={game ? { ply: shownPly, total, go: goTo } : undefined}
        actions={actions}
        status={status}
        aside={aside}
        setup={!game || showSetup ? setupPanel : undefined}
      />
    </div>
  );
}
