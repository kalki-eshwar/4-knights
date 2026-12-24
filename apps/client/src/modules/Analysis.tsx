// Analysis board: move through a game, try moves and variations, annotate
// them, see the engine's lines and what the database or an opening book
// knows. Everything on the right sits in one tabbed pane.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PaneTab } from '../shell/pane';
import { NO_FILTERS, describeFilters, filterQuery, filtersActive, type PaneFilters } from '../gameFilters';
import { EngineDialog } from '../components/EngineDialog';
import { FiltersDialog } from '../components/FiltersDialog';
import { PaneHost, type PaneDef } from '../components/PaneHost';
import { DEFAULT_SIDE, setLayout, shownPanes, usePaneLayout, withSideWidth } from '../shell/paneLayout';
import { Splitter } from '../components/Splitter';
import { setPref, usePref } from '../shell/prefs';
import { stepIndex, stepRoundIndex, type GameList, type RoundList, type Snapshot } from '../shell/tabs';
import type { ChangedGame, RenamedGames, Shell } from '../App';
import { call, inMobileApp } from '../api';
import { bookKey, useBooks } from '../books';
import { notesIn, save, type Note, type Notes, type Shape, type ShapeColor } from '../annotations';
import { STOCKFISH, engineChoices, engineUsable, externalArgs, limitArgs, useEngines } from '../engines';
import { evalText, moveLabel, START_FEN, storageGet, storageSet, turnOf, whiteShare } from '../chess';
import { Board, EvalBar } from '../components/Board';
import { EngineStats } from '../components/EngineSettings';
import { GameDetails } from '../components/GameDetails';
import { MarkGames } from '../components/MarkGames';
import { starText } from '../shell/marks';
import { Icon } from '../components/Icon';
import { RIcon } from '../components/Art';
import { PlayAsDialog } from '../components/PlayAsDialog';
import { Switch } from '../components/Switch';
import { MaterialRow } from '../components/Material';
import { Notation, NoteEditor } from '../components/Notation';
import { endingText, positionEnding } from '../game/ending';
import {
  addMove,
  isMain,
  keyOf,
  lineThrough,
  mainline,
  movesOf,
  pathTo,
  promote,
  remove,
  type GTree,
  followGame,
} from '../shell/gametree';
import { clockIn, heldBack, toMove } from '../shell/broadcasts';
import { readRoundGame } from '../shell/roundGame';
import { ClockTime, LiveBadge, RunningClock, TurnDot } from '../components/RunningClock';
import { RoundPanel } from '../components/RoundPanel';
import { better, keepReading, startingPoint, type Reading } from '../shell/readings';
import { useWide } from '../shell/usePhone';
import { buildTreePgn } from '../shell/pgn';
import { emptyHistory, record, redo, undo, type BoardState } from '../shell/history';
import { nameOf } from '../shell/databases';
import { nodeAfter, notesKey, openLine, originOf, sameGame } from '../shell/storedGame';
import { bindings, showCombo } from '../shortcuts';
import type {
  Analysis as AnalysisJson,
  Color,
  GameJson,
  GameUpdated,
  Line,
  PlayResult,
  PositionJson,
  SearchReport,
  TreeJson,
} from '../types';
import { placeText } from '../shell/place';

interface Props {
  shell: Shell;
  line: Line;
  version: number;
  active: boolean;
  /** The list of games this one was picked from, to step through. */
  list?: GameList;
  onStepList: (delta: number) => void;
  /** The broadcast round this game was opened from: its games to step through or pick from, and the tournament's other rounds. */
  round?: RoundList;
  onMoveInRound: (to: { delta?: number; index?: number; roundId?: string }) => void;
  /** To the page of the round's tournament. */
  onTournament: () => void;
  /** Tells the shell what the tab shows now (for its preview, and for the next start). */
  /** The board as it was last seen, for a screen that starts again after a failure: `line` is only what the tab opened with. */
  resume?: Line;
  onSnapshot: (s: Snapshot) => void;
  /** Hands over how to save the changes to a database game; returns how to take it back. */
  onSaver: (save: () => Promise<boolean>) => () => void;
  /** Closes the tab. */
  onClose: () => void;
}

/** The game a line opens as: its tree and notes (kept ones for a database game), the move to show, the side at the bottom. */
function seedGame(line: Line) {
  const { tree, notes, base, origin, changed } = openLine(line);
  // A restored tab names the node; a game opened at a position names the half-move.
  const at = line.cur ?? 0;
  const cur = at <= 0 ? 0 : line.imported ? (at < tree.nodes.length ? at : 0) : nodeAfter(tree, line.moves.slice(0, at));
  return {
    startFen: line.startFen,
    game: { tree, cur } as Game,
    notes,
    base,
    changed,
    /** Which database game this is, for keeping its notes. */
    from: { dbPath: line.dbPath, origin },
    header: line.header,
    title: line.title,
    orientation: line.orientation ?? (turnOf(line.startFen) === 'b' && !line.header ? ('b' as Color) : ('w' as Color)),
  };
}

type Tab = PaneTab;
interface Game {
  tree: GTree;
  cur: number;
}

export function Analysis({ shell, line, resume, version, active, list, onStepList, round, onMoveInRound, onTournament, onSnapshot, onSaver, onClose }: Props) {
  const [seed] = useState(() => seedGame(resume ?? line));
  const [startFen, setStartFen] = useState(seed.startFen);
  const [game, setGame] = useState<Game>(seed.game);
  const { tree, cur } = game;
  const [notes, setNotes] = useState<Notes>(seed.notes);
  const [header, setHeader] = useState(seed.header);
  const [from, setFrom] = useState(seed.from);
  const [title, setTitle] = useState(seed.title);
  const [orientation, setOrientation] = useState<Color>(seed.orientation);
  const [position, setPosition] = useState<PositionJson | null>(null);
  // The tree with the position it describes; `data` is null when it could
  // not be read.
  const [dbTree, setDbTree] = useState<{ fen: string; path: string; data: TreeJson | null } | null>(null);
  const [engineOn, setEngineOn] = useState(() => storageGet('sq.engine.on', false));
  /** The latest answer of each engine shown, by engine path ('' is the built-in engine). */
  const [analyses, setAnalyses] = useState<Record<string, Reading>>({});
  // Other UCI engines the user has added (desktop app), the one in use ('' is
  // the built-in engine) and how many candidate lines to ask it for.
  const store = useEngines();
  const { engines, lines: engineLines, limit } = store;
  const request = useRef(0);
  /** The last evaluation shown, kept on the bar while the next position is being searched. */
  const lastEval = useRef<{ share: number; text: string } | null>(null);
  const [tab, setTab] = useState<Tab>('notation');
  const [dbView, setDbView] = useState<'tree' | 'games'>('tree');
  const [showSettings, setShowSettings] = useState(false);
  const [filtering, setFiltering] = useState(false);
  const [askPlay, setAskPlay] = useState(false);
  const [editingDetails, setEditingDetails] = useState(false);
  const [marking, setMarking] = useState(false);
  /** A database game changed here: its changes are on this device only, until they are saved. */
  const [unsaved, setUnsaved] = useState(seed.changed);
  const [found, setFound] = useState<{ fen: string; path: string; filtersKey: string; report: SearchReport | null; error?: string } | null>(null);
  const foundSeq = useRef(0);
  const library = useBooks();
  const [filters, setFilters] = useState<PaneFilters>(NO_FILTERS);
  const layout = usePaneLayout();
  const hasBooks = library.books.length > 0;
  const shownList = shownPanes(layout, (p) => p !== 'book' || hasBooks);
  const activeTab = shownList.includes(tab) ? tab : shownList[0];
  /** Whether a pane is on screen: in front as a tab, or stacked and not folded. */
  const visible = (p: PaneTab) => (layout.mode === 'tabs' ? activeTab === p : shownList.includes(p) && !layout.folded.includes(p));
  const dbVisible = visible('database');
  const filtersKey = JSON.stringify(filterQuery(filters));
  // Drawing mode: a plain drag draws an arrow in the chosen colour (a
  // trackpad has no easy right button).
  const [pen, setPen] = useState(false);
  const notationView = usePref('notationView');
  const annotate = usePref('annotate');
  const turnDot = usePref('turnDot');
  const [penColor, setPenColor] = useState<ShapeColor>('G');
  // A pane another screen asked for ("Engine here", "Search database").
  const answered = useRef(shell.paneRequest?.n ?? 0);
  // The tournament's rounds and games stand beside the board where there is room.
  const wide = useWide(1000);
  const beside = usePref('roundPanel') && wide && !!round;
  const paneRequest = shell.paneRequest;
  useEffect(() => {
    if (!paneRequest || paneRequest.n === answered.current) return;
    answered.current = paneRequest.n;
    // Only the game on screen answers; the others let it go.
    if (!active) return;
    if (paneRequest.tab === 'database') setDbView('games');
    reveal(paneRequest.tab);
  }, [paneRequest, active]); // eslint-disable-line react-hooks/exhaustive-deps
  // A move another screen asked for ("show this mistake").
  const movedTo = useRef(shell.moveRequest?.n ?? 0);
  const moveRequest = shell.moveRequest;
  useEffect(() => {
    if (!moveRequest || moveRequest.n === movedTo.current) return;
    movedTo.current = moveRequest.n;
    if (active) setGame((g) => ({ ...g, cur: moveRequest.ply === 0 ? 0 : (mainline(g.tree)[moveRequest.ply - 1] ?? g.cur) }));
  }, [moveRequest, active]);
  // A change another screen asked for ("annotate the game").
  const changed = useRef(shell.changeRequest?.n ?? 0);
  const changeRequest = shell.changeRequest;
  useEffect(() => {
    if (!changeRequest || changeRequest.n === changed.current) return;
    changed.current = changeRequest.n;
    if (!active) return;
    const r = changeRequest.change({ tree, notes });
    setGame((g) => ({ tree: r.tree, cur: g.cur }));
    setNotes(r.notes);
  }, [changeRequest, active]); // eslint-disable-line react-hooks/exhaustive-deps
  const [bookName, setBookName] = useState<string | null>(null);

  // The line shown: the way to the current move, then on along main moves.
  const lineIds = useMemo(() => lineThrough(tree, cur), [tree, cur]);
  const moves = useMemo(() => movesOf(tree, lineIds), [tree, lineIds]);
  const ply = useMemo(() => pathTo(tree, cur).length, [tree, cur]);
  const mainMoves = useMemo(() => movesOf(tree, mainline(tree)), [tree]);

  // Notes are kept under the database the game was opened from, which need
  // not be the one that is open now.
  const savedKey = notesKey(from.dbPath, header?.id);
  /** The game as it was opened: nothing is kept until something is changed. */
  const opening = useRef({ tree: seed.game.tree, notes: seed.notes, base: seed.base, changed: false });

  // Undo and redo. `last` is the game as last seen here: when the moves or
  // notes differ from it, the user changed them.
  const history = useRef(emptyHistory());
  const last = useRef<BoardState>({ tree, cur, notes });
  const [canUndo, setCanUndo] = useState(false);
  useEffect(() => {
    const before = last.current;
    const now = { tree, cur, notes };
    last.current = now;
    if (before.tree === tree && before.notes === notes) return;
    history.current = record(history.current, before, now);
    setCanUndo(true);
  }, [tree, cur, notes]);
  function stepHistory(step: typeof undo): boolean {
    const r = step(history.current, { tree, cur, notes });
    if (!r) return false;
    history.current = r.history;
    last.current = r.state;
    setGame({ tree: r.state.tree, cur: r.state.cur });
    setNotes(r.state.notes);
    setCanUndo(r.history.past.length > 0);
    return true;
  }

  /** Deletes the move on the board and those after it, with their notes, and says how to get them back. */
  function deleteFromHere() {
    // The players' own moves in a broadcast are not the user's to take away.
    if (cur === 0 || (round && isMain(tree, cur))) return;
    const r = remove(tree, cur);
    setGame({ tree: r.tree, cur: r.at });
    setNotes(notesIn(r.tree, notes));
    const gone = tree.nodes.length - r.tree.nodes.length;
    const key = bindings()['notation.undo'][0];
    if (gone > 1) shell.notify(`${gone} moves deleted. ${key && !inMobileApp ? `Press ${showCombo(key)} or Undo` : 'Press Undo'} to get them back.`, 'info');
  }

  function showLine(l: Line) {
    const n = seedGame(l);
    opening.current = { tree: n.game.tree, notes: n.notes, base: n.base, changed: false };
    history.current = emptyHistory();
    last.current = { tree: n.game.tree, cur: n.game.cur, notes: n.notes };
    setCanUndo(false);
    setUnsaved(n.changed);
    setFrom(n.from);
    setStartFen(n.startFen);
    setGame(n.game);
    setNotes(n.notes);
    setHeader(n.header);
    setTitle(n.title);
    setOrientation(n.orientation);
  }

  // A game or line replaced in this tab (the next game of a list) replaces
  // the board. Only a new version is one: `line` is also another object when
  // the folder of its database was renamed, and what was changed on the board
  // since it opened must stay then.
  const shownVersion = useRef(version);
  useEffect(() => {
    if (shownVersion.current === version) return;
    shownVersion.current = version;
    showLine(line);
  }, [version]); // eslint-disable-line react-hooks/exhaustive-deps

  // A broadcast game that is being played: new moves are added as they come,
  // and whoever is looking at the last one is taken along.
  const playing = round?.games && round.index >= 0 ? round.games[round.index] : undefined;
  // The notes that came with the game: one the user took away stays away.
  const cameWith = useRef<{ version: number; notes: Notes }>({ version, notes: seed.notes });
  useEffect(() => {
    // Also on the first look: a board brought back after a restart, or left for a while, has the moves of then.
    if (!playing) return;
    let live = true;
    readRoundGame(playing)
      .then((now) => {
        if (!live) return;
        const b = last.current;
        const next = followGame(b.tree, b.cur, now.tree);
        const had = cameWith.current.version === version ? cameWith.current.notes : now.notes;
        cameWith.current = { version, notes: now.notes };
        const added = Object.fromEntries(Object.entries(now.notes).filter(([k]) => !(k in b.notes) && !(k in had)));
        const notesNow = Object.keys(added).length ? { ...b.notes, ...added } : b.notes;
        // The players' moves are not the user's changes: nothing to undo or to keep.
        const o = opening.current;
        if (o.tree === b.tree && o.notes === b.notes) opening.current = { ...o, tree: next.tree, notes: notesNow };
        last.current = { tree: next.tree, cur: next.cur, notes: notesNow };
        if (next.tree !== b.tree || next.cur !== b.cur) setGame(next);
        setNotes(notesNow);
        setHeader((h) => (h && now.line.header ? { ...h, result: now.line.header.result, plies: now.line.header.plies } : h));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [playing?.key, playing?.pgn, playing?.fen, version]);

  // The folder of the game's database was renamed.
  useEffect(() => setFrom((f) => (f.dbPath === line.dbPath ? f : { ...f, dbPath: line.dbPath })), [line.dbPath]);
  // The game was changed in its database, from here or from a list.
  useEffect(() => {
    const on = (e: Event) => {
      const { oldId, game: g } = (e as CustomEvent<ChangedGame>).detail;
      if (g.db_path === from.dbPath && g.header.id === oldId && oldId === header?.id) setHeader(g.header);
    };
    // Players were renamed: the board takes the new names, or saving would bring the old ones back.
    const renamed = (e: Event) => {
      const { path, ids } = (e as CustomEvent<RenamedGames>).detail;
      if (path !== from.dbPath || !header || !ids.has(header.id)) return;
      const id = header.id;
      call<GameJson>('load_game', { id })
        .then((g) => {
          if (g.db_path === path) setHeader((h) => (h?.id === id ? { ...h, white: g.header.white, black: g.header.black, event: g.header.event, site: g.header.site, stars: g.header.stars, labels: g.header.labels } : h));
        })
        .catch(() => undefined);
    };
    window.addEventListener('sq-game-changed', on);
    window.addEventListener('sq-players-renamed', renamed);
    return () => {
      window.removeEventListener('sq-game-changed', on);
      window.removeEventListener('sq-players-renamed', renamed);
    };
  }, [from.dbPath, header?.id]);

  /** Writes the game as it is on the board over the one in its database. */
  const saving = useRef(false);
  async function saveChanges(): Promise<boolean> {
    const path = from.dbPath;
    if (!savedKey || !path || !header || saving.current) return false;
    saving.current = true;
    const id = header.id;
    try {
      const r = await call<GameUpdated>('update_game', { path, id, origin: from.origin ?? originOf(startFen, mainMoves), pgn });
      const g = r.game;
      const origin = originOf(g.start_fen, g.moves);
      const key = notesKey(path, g.header.id)!;
      // What was changed while it was being saved is still to be saved.
      const now = last.current;
      const more = !sameGame(now, { tree, notes });
      save(savedKey, null);
      if (more) save(key, { tree: now.tree, notes: now.notes, origin });
      opening.current = { tree: now.tree, notes: now.notes, base: { tree, notes }, changed: more };
      setUnsaved(more);
      setHeader(g.header);
      setFrom({ dbPath: path, origin });
      shell.gameChanged(id, r);
      shell.notify(`Saved to ${r.database.named ? r.database.name : databaseName}`, 'success');
      return !more;
    } catch (e) {
      shell.notify((e as Error).message, 'error');
      return false;
    } finally {
      saving.current = false;
    }
  }

  const knownDb = shell.known.find((d) => d.path === from.dbPath);
  const databaseName = knownDb ? nameOf(knownDb) : 'the database';

  // Changes to a database game are kept for next time. Only opening a game
  // never writes, so it cannot take away what was kept.
  const toldFull = useRef(false);
  useEffect(() => {
    const o = opening.current;
    if (!savedKey || (!o.changed && o.tree === tree && o.notes === notes)) return;
    o.changed = true;
    const asStored = !!o.base && sameGame(o.base, { tree, notes });
    setUnsaved(!asStored);
    if (save(savedKey, asStored ? null : { tree, notes, origin: from.origin }) || toldFull.current) return;
    toldFull.current = true;
    shell.notify('This device has no room left to keep your changes to this game. Save them to the database to keep them.', 'error');
  }, [savedKey, tree, notes, from.origin]); // eslint-disable-line react-hooks/exhaustive-deps

  const fen = cur === 0 ? startFen : tree.nodes[cur].move!.fen;
  const here = keyOf(tree, cur);
  const note: Note | undefined = notes[here];
  const lastMove = cur > 0 ? { from: tree.nodes[cur].move!.uci.slice(0, 2), to: tree.nodes[cur].move!.uci.slice(2, 4) } : null;
  // The board as last rendered, for answers that arrive after the user may
  // have moved on.
  const snapshotTo = useRef(onSnapshot);
  snapshotTo.current = onSnapshot;
  const plies = useMemo(() => mainline(tree).length, [tree]);
  useEffect(() => {
    // Changes to a database game are kept with it; any others are only here.
    const own = !savedKey && (tree !== opening.current.tree || notes !== opening.current.notes);
    snapshotTo.current({ startFen, tree, notes, cur, fen, plies, header, title, orientation, dbPath: from.dbPath, origin: from.origin, own, changed: unsaved && !!savedKey });
  }, [startFen, tree, notes, cur, fen, plies, header, title, orientation, from, unsaved, savedKey]);
  // The question asked when this tab is closed saves the game through here.
  const saver = useRef(saveChanges);
  saver.current = saveChanges;
  useEffect(() => onSaver(() => saver.current()), []); // eslint-disable-line react-hooks/exhaustive-deps
  const shownFen = useRef(fen);
  const shownCur = useRef(cur);
  shownFen.current = fen;
  shownCur.current = cur;

  const setPly = useCallback(
    (n: number) =>
      setGame((g) => {
        const ids = lineThrough(g.tree, g.cur);
        const clamped = Math.max(0, Math.min(ids.length, n));
        return { ...g, cur: clamped === 0 ? 0 : ids[clamped - 1] };
      }),
    [],
  );
  const select = (id: number) => setGame((g) => ({ ...g, cur: id }));

  /** What a player's clock showed at the move on the board, for a game that came with clock times. */
  const clockAt = (side: Color): number | null => {
    const first = turnOf(startFen);
    const way = pathTo(tree, cur);
    for (let i = way.length - 1; i >= 0; i--) {
      if ((i % 2 === 0) !== (side === first)) continue;
      const ms = clockIn(tree.nodes[way[i]].extra?.commands);
      if (ms !== null) return ms;
    }
    return null;
  };
  // At the last move of a game being played, the clocks run.
  const hasClocks = useMemo(() => tree.nodes.some((n) => n.extra?.commands?.includes('%clk')), [tree]);
  const onMainLine = isMain(tree, cur);
  /** In a live game the end is where the next move is about to appear, so there is no way to go from here. */
  const atGameEnd = onMainLine && ply === mainMoves.length;
  const atLive = !!playing?.live && atGameEnd;
  const player = (side: Color) => {
    if (!hasClocks && !playing) return null;
    const ms = clockAt(side);
    return (
      <span className="board-player">
        <span className="board-player-name">{side === 'w' ? header?.white : header?.black}</span>
        {playing && turnOf(fen) === side && turnShown && <TurnDot side={side} />}
        {atLive ? <RunningClock game={playing!} side={side} /> : ms !== null && <ClockTime ms={ms} side={side} />}
      </span>
    );
  };

  // Position (legal moves, status) for the current board.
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
  }, [fen, startFen, ply, tree]); // eslint-disable-line react-hooks/exhaustive-deps

  // The opening tree of the database: read only while its tab is shown.
  useEffect(() => {
    if (!dbVisible || !shell.db || !active) return;
    let live = true;
    const path = shell.db.path;
    call<TreeJson>('tree', { fen })
      .then((t) => live && setDbTree({ fen, path, data: t }))
      .catch(() => live && setDbTree({ fen, path, data: null }));
    return () => {
      live = false;
    };
  }, [dbVisible, fen, shell.db, active]);

  // The screens that review, print, export or train from the game on the
  // board read it from the shell.
  const pgn = useMemo(() => buildTreePgn({ header, startFen, tree, notes }), [header, startFen, tree, notes]);
  const setBoardLine = shell.setBoardLine;
  useEffect(() => {
    if (active) setBoardLine({ startFen, moves: mainMoves, header, title, pgn, imported: { tree, notes }, dbPath: from.dbPath, origin: from.origin });
  }, [active, startFen, mainMoves, header, title, pgn, tree, notes, from, setBoardLine]);

  const setBoardFen = shell.setBoardFen;
  useEffect(() => {
    if (active) setBoardFen(fen);
  }, [active, fen, setBoardFen]);

  // The engines analysing: the ones the user switched on that can run here.
  const shown = store.shown.filter((p) => engineUsable(shell.info, engines, p)).filter((p, i, all) => all.indexOf(p) === i);
  if (shown.length === 0) shown.push(shell.info?.stockfish ? STOCKFISH : '');
  const shownKey = shown.join('\n');
  const chosenEngine = shown[0];
  const choices = engineChoices(shell.info, engines);
  const engineName = (p: string) => choices.find((e) => e.path === p)?.name ?? (p === STOCKFISH ? 'Stockfish' : p);

  // Engine: a quick look first, then a deeper search, both dropped if
  // the board has moved on.
  const optionsKey = JSON.stringify(shown.map((p) => store.options[p] ?? {}));
  // Paused: the engine stops and what it found stays. Locked: it goes on with
  // the position it was locked on, whatever the board shows.
  const [paused, setPaused] = useState(false);
  const [locked, setLocked] = useState<{ fen: string; startFen: string; path: string[] } | null>(null);
  const analysedFen = locked?.fen ?? fen;
  /** What else a reading depends on: another limit is another answer. */
  const settingsOf = (p: string) => JSON.stringify([store.options[p] ?? {}, limit]);
  useEffect(() => {
    // A search may have no end of its own, so it is told to stop.
    if (!engineOn || paused || !active) void call('stop_analysis', {}).catch(() => undefined);
  }, [engineOn, paused, active]);
  // Nothing goes on thinking for a board that is closed.
  const shownNow = useRef(shown);
  shownNow.current = shown;
  const activeNow = useRef(active);
  activeNow.current = active;
  useEffect(
    () => () => {
      if (activeNow.current) void call('stop_analysis', {}).catch(() => undefined);
    },
    [],
  );
  // A different game on the board lets go of the lock.
  useEffect(() => setLocked(null), [version]);
  useEffect(() => {
    storageSet('sq.engine.on', engineOn);
    if (!engineOn || !active || paused) return;
    let cancelled = false;
    // The position on the board, or the one the engine was locked on.
    const at = locked ?? { fen, startFen, path: moves.slice(0, ply).map((m) => m.uci) };
    const running = shownKey.split('\n');
    // The engines with threads to give share the cores; the small one has a single thread.
    const share = running.filter(Boolean).length;
    // What an engine says now, unless a deeper answer for the position is on screen: that one stays until it is passed.
    const show = (engine: string, result: AnalysisJson, final: boolean) => {
      const now: Reading = { fen: at.fen, result, lines: engineLines, final };
      keepReading(engine, settingsOf(engine), now);
      setAnalyses((all) => ({ ...all, [engine]: better(all[engine], now) }));
    };
    // What is known already is there at once: from the last time here, or
    // from the line the engine was on when the move was played.
    const before = locked || ply === 0 ? null : ply === 1 ? startFen : moves[ply - 2].fen;
    const known = new Map(running.map((e) => [e, startingPoint(e, settingsOf(e), at.fen, before, before ? moves[ply - 1].uci : null)]));
    setAnalyses((all) => {
      const next = { ...all };
      for (const [e, r] of known) if (r && all[e]?.fen !== at.fen) next[e] = r;
      return next;
    });
    async function run(engine: string) {
      // Searched to the end of the limit before: nothing would come of doing it again.
      const had = known.get(engine);
      if (had?.final && limit !== '' && had.lines === engineLines) return;
      for (;;) {
        try {
          let done = false;
          // A forced mate that has been seen at some depth needs no more time.
          let settled = false;
          const poll = setInterval(() => {
            call<AnalysisJson | null>('analysis_progress', { fen: at.fen, engine }).then(
              (partial) => {
                if (!partial || cancelled || done) return;
                show(engine, partial, false);
                if (!settled && partial.mate != null && partial.depth >= 40) {
                  settled = true;
                  void call('stop_analysis', { engine }).catch(() => undefined);
                }
              },
              () => undefined,
            );
          }, 400);
          let result: AnalysisJson;
          try {
            // The moves that led here let the engine see repetitions.
            result = await call<AnalysisJson>('analyse', {
              fen: at.fen,
              start_fen: at.startFen,
              moves: at.path,
              share,
              ...limitArgs(limit),
              ...externalArgs(engine, engineLines),
            });
          } finally {
            done = true;
            clearInterval(poll);
          }
          if (cancelled) return;
          // Without a limit it ends only when there is nothing more to find (the small engine goes to depth 64)…
          const final = limit !== '' || settled || result.mate === 0 || result.best_uci === null || (engine === '' && (result.mate != null || result.depth >= 64));
          show(engine, result, final);
          if (final) return;
          // …or when another screen borrowed the engine: then it goes on.
          await new Promise((r) => setTimeout(r, 1000));
          if (cancelled) return;
        } catch (e) {
          if (!cancelled && engine) {
            // Say why the engine did not answer, and drop it rather than
            // leave its block thinking.
            shell.notify(`${engineName(engine)}: ${(e as Error).message}`, 'error');
            store.toggleShown(engine);
          }
          return;
        }
      }
    }
    const timer = setTimeout(() => {
      for (const engine of running) void run(engine);
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      // The next search of an engine ends this one; an engine switched off has none.
      for (const engine of running) if (!shownNow.current.includes(engine)) void call('stop_analysis', { engine }).catch(() => undefined);
    };
  }, [analysedFen, engineOn, active, paused, shownKey, engineLines, limit, optionsKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const answerOf = (p: string) => (analyses[p]?.fen === analysedFen ? analyses[p] : null);
  const current = answerOf(chosenEngine);

  // Games that reached this position, while that pane is shown: searched
  // again whenever the board moves on (after a short pause, as a search of
  // positions past the index reads every game).
  useEffect(() => {
    if (!dbVisible || dbView !== 'games' || !shell.db || !active) return;
    const seq = ++foundSeq.current;
    const path = shell.db.path;
    const timer = setTimeout(() => {
      call<SearchReport>('search_games', { fen, limit: FOUND_LIMIT, ...filterQuery(filters) })
        .then((report) => seq === foundSeq.current && setFound({ fen, path, filtersKey, report }))
        .catch((e: Error) => seq === foundSeq.current && setFound({ fen, path, filtersKey, report: null, error: e.message }));
    }, 250);
    return () => clearTimeout(timer);
  }, [dbVisible, dbView, fen, shell.db, active, filtersKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const playMove = useCallback(
    async (uci: string) => {
      try {
        const r = await call<PlayResult>('play', { fen, uci });
        // Dropped if the board moved on meanwhile (another move, stepping
        // through the line, a new game or position): the move was made
        // from a position that is no longer shown.
        if (shownFen.current !== fen || shownCur.current !== cur) return;
        setGame((g) => {
          if (g.cur !== cur) return g;
          const { tree: next, id } = addMove(g.tree, cur, { uci: r.uci, san: r.san, fen: r.position.fen });
          return { tree: next, cur: id };
        });
        shownFen.current = r.position.fen;
      } catch (e) {
        if (shownFen.current === fen) shell.notify((e as Error).message, 'error');
      }
    },
    [fen, cur, shell],
  );

  // Keyboard shortcuts for the board and the notation (the keys come from
  // the settings; the app-wide ones are handled in the shell).
  const act = useRef<(id: string) => boolean>(() => false);
  act.current = (id: string) => {
    switch (id) {
      case 'board.prev':
        return setPly(ply - 1), true;
      case 'board.next':
        return setPly(ply + 1), true;
      case 'board.first':
        return setPly(0), true;
      case 'board.last':
        return setPly(moves.length), true;
      case 'board.flip':
        return setOrientation((o) => (o === 'w' ? 'b' : 'w')), true;
      case 'board.new':
        return newBoard(), true;
      case 'game.update':
        return unsaved && savedKey ? (void saveChanges(), true) : false;
      case 'board.playHere':
        return setAskPlay(true), true;
      case 'engine.toggle':
        return setEngineOn((v) => !v), true;
      case 'notation.draw':
        // Drawing belongs to annotation mode.
        return annotate ? (reveal('notation'), setPen((v) => !v), true) : false;
      case 'notation.view':
        return setPref('notationView', notationView === 'moves' ? 'sheet' : 'moves'), true;
      case 'notation.delete':
        return deleteFromHere(), true;
      case 'notation.undo':
        return stepHistory(undo);
      case 'notation.redo':
        return stepHistory(redo);
      case 'notation.promote': {
        const t = cur === 0 ? null : promote(tree, cur);
        if (t) setGame({ tree: t, cur });
        return true;
      }
      case 'pane.notation':
      case 'pane.engine':
      case 'pane.book':
      case 'pane.database':
        return reveal(id.slice(5) as Tab), true;
      case 'game.prev':
        return list ? (onStepList(-1), true) : round ? (onMoveInRound({ delta: -1 }), true) : false;
      case 'game.next':
        return list ? (onStepList(1), true) : round ? (onMoveInRound({ delta: 1 }), true) : false;
      default:
        if (!annotate && id.startsWith('sym.')) return false;
        if (id === 'sym.clear' && cur !== 0) return setNote(here, note ? { ...note, symbol: '' } : null), true;
        if (id.startsWith('sym.') && cur !== 0) {
          const sym = id.slice(4);
          setNote(here, { symbol: note?.symbol === sym ? '' : sym, comment: note?.comment ?? '', shapes: note?.shapes ?? [] });
          return true;
        }
        return false;
    }
  };
  useEffect(() => {
    if (!active) return;
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ id: string; handled: boolean }>).detail;
      if (act.current(d.id)) d.handled = true;
    };
    window.addEventListener('sq-action', on);
    return () => window.removeEventListener('sq-action', on);
  }, [active]);

  /** An empty board: in place of the game here when that is kept elsewhere, else in a tab of its own. */
  function newBoard() {
    shell.openInAnalysis({ startFen: START_FEN, moves: [] });
  }

  /** Brings a pane into view: unhides and unfolds it, and puts it in front. */
  function reveal(p: PaneTab) {
    if (p === 'book' && !hasBooks) return;
    if (layout.hidden.includes(p) || layout.folded.includes(p)) {
      setLayout({ ...layout, hidden: layout.hidden.filter((x) => x !== p), folded: layout.folded.filter((x) => x !== p) });
    }
    if (p === 'engine') setEngineOn(true);
    setTab(p);
  }

  const setNote = (key: string, n: Note | null) =>
    setNotes((all) => {
      const { [key]: _old, ...rest } = all;
      return n ? { ...rest, [key]: n } : rest;
    });
  const drawShapes = (shapes: Shape[]) => setNote(here, { symbol: note?.symbol ?? '', comment: note?.comment ?? '', shapes });

  const status = position && position.fen === fen ? position : null;
  // Tree rows belong to one position; old rows are not shown (or clicked)
  // once the board has moved on.
  const treeData = dbTree?.fen === fen && dbTree.path === shell.db?.path ? dbTree.data : null;
  const treeLoading = !!shell.db && !(dbTree?.fen === fen && dbTree.path === shell.db.path);

  /** Opens a game found for this position, at the move that reached it. The tab steps through the games found. */
  function openFound(id: number) {
    void shell.openGameFrom(id, { query: { fen, ...filterQuery(filters) }, fen, label: filtersActive(filters) ? 'Games reaching this position, filtered' : 'Games reaching this position' });
  }

  /** Back to the game's own moves, at the move where the line left them. */
  function backToGame() {
    const at = pathTo(tree, cur);
    for (let i = 0; i < at.length; i++) {
      const p = tree.nodes[at[i]].parent;
      if (tree.nodes[p].children[0] !== at[i]) return select(p);
    }
  }

  const foundNow = found?.fen === fen && found.path === shell.db?.path && found.filtersKey === filtersKey ? found : null;
  const filterBar = (
    <div className="games-filters">
      <button className={`button ghost small ${filtersActive(filters) || filters.sort ? 'active' : ''}`} onClick={() => setFiltering(true)} aria-haspopup="dialog">
        <Icon name="filter" /> Filter and sort…
      </button>
      {(filtersActive(filters) || filters.sort) && (
        <>
          <span className="muted small filter-summary">{describeFilters(filters)}</span>
          <button className="button ghost small" onClick={() => setFilters(NO_FILTERS)}>
            Clear
          </button>
        </>
      )}
      {filtering && <FiltersDialog filters={filters} onApply={setFilters} onClose={() => setFiltering(false)} />}
    </div>
  );
  const gamesPane = !foundNow ? (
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
    <p className="muted small">{filtersActive(filters) ? 'No game that reaches this position matches the filters.' : 'No game in the database reaches this position.'}</p>
  );

  const ending = status ? positionEnding(status) : null;
  const over = ending ? endingText(ending) : null;
  /** In a broadcast game: whose move it is in the position shown, unless the game ended there. */
  const turnShown = !!playing && !over && (playing.live || !atGameEnd);
  /** To the move just played in a live game, past whatever was tried on the board. */
  const toLive = () => setGame((g) => ({ ...g, cur: mainline(g.tree).pop() ?? 0 }));
  /** The move just played, with its number: "34. Qb6". */
  const newest = playing?.live && mainMoves.length ? `${moveLabel(startFen, mainMoves.length - 1)} ${mainMoves[mainMoves.length - 1].san}` : null;
  // A finished position shows its result rather than an evaluation.
  const evalShown =
    ending && !locked
      ? resultEval(ending.result)
      : current
        ? {
            share: whiteShare(current.result.cp, current.result.mate, analysedFen),
            text: evalText(current.result.text, current.result.mate, analysedFen),
          }
        : null;
  if (evalShown) lastEval.current = evalShown;
  const barEval = evalShown ?? (engineOn ? lastEval.current : null);
  const engineArrow =
    current?.result.best_uci && engineOn && analysedFen === fen
      ? [{ from: current.result.best_uci.slice(0, 2), to: current.result.best_uci.slice(2, 4), kind: 'engine' as const }]
      : [];

  // The book: moves of the chosen opening book for this position.
  // Until one is chosen, the first that knows the position.
  const book = library.books.find((b) => b.name === bookName) ?? library.books.find((b) => b.positions[bookKey(fen)]) ?? library.books[0] ?? null;
  const bookMoves = book?.positions[bookKey(fen)] ?? [];

  const pvLine = (fenAt: string, sans: string[], ucis: string[]) =>
    sans.slice(0, 24).map((san, i) => (
      <span key={i}>
        {(i === 0 || (turnOf(fenAt) === 'w') === (i % 2 === 0)) && <span className="muted">{moveLabel(fenAt, i)} </span>}
        {i === 0 && fenAt === fen ? (
          <button className="link" onClick={() => playMove(ucis[0])}>
            {san}
          </button>
        ) : (
          san
        )}{' '}
      </span>
    ));

  const defs: Record<PaneTab, PaneDef> = {
    notation: {
      available: true,
      body: () => (
        <>
                <div className="game-title">
                  {header ? (
                    <>
                      <div className="game-players">
                        <span className="player">
                          <i className="dot w" aria-hidden />
                          <strong>{header.white}</strong>
                          {header.white_elo ? <span className="muted">{header.white_elo}</span> : null}
                        </span>
                        <span className="game-result" title="Result">
                          {header.result === '1/2-1/2' ? '½-½' : header.result}
                        </span>
                        <span className="player">
                          <i className="dot b" aria-hidden />
                          <strong>{header.black}</strong>
                          {header.black_elo ? <span className="muted">{header.black_elo}</span> : null}
                        </span>
                      </div>
                    </>
                  ) : (
                    <strong>{title ?? 'Analysis board'}</strong>
                  )}
                  <div className="game-title-row">
                    {header && (
                      <span className="muted small">
                        {[header.event, placeText(header.site), header.date, header.round && `Round ${header.round}`, header.eco]
                          .filter((x) => x && !/^[?.\s]*$/.test(x))
                          .join(' · ')}
                      </span>
                    )}
                    {header && (header.stars || header.labels?.length) ? (
                      <span className="game-marks">
                        {header.stars ? <span className="stars" aria-label={`${header.stars} of 5 stars`}>{starText(header.stars)}</span> : null}
                        {header.labels?.map((l) => (
                          <button key={l} className="tag" onClick={() => shell.showGames({ label: l })} title="Show the games with this tag">
                            {l}
                          </button>
                        ))}
                      </span>
                    ) : null}
                    {(savedKey || mainMoves.length > 0) && (
                      <div className="game-title-actions">
                        <button className="button ghost small" onClick={() => setEditingDetails(true)} aria-haspopup="dialog" title="Change the players, event, date or result">
                          Edit details…
                        </button>
                        {savedKey && (
                          <button className="button ghost small" onClick={() => setMarking(true)} aria-haspopup="dialog" title="Give the game stars and tags of your own">
                            Stars and tags…
                          </button>
                        )}
                        {savedKey && (
                          <button
                            className="button ghost small"
                            onClick={() => void shell.deleteGames(from.dbPath!, [header!.id]).then((ok) => ok && onClose())}
                            title={`Delete this game from ${databaseName}`}
                          >
                            Delete game
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
                <Notation
                  view={notationView}
                  tree={tree}
                  startFen={startFen}
                  current={cur}
                  notes={notes}
                  onSelect={select}
                  result={header && atGameEnd ? header.result : null}
                  empty="Make a move on the board, or open a game from the database."
                />
                {!onMainLine && (
                  <button className="button ghost small" onClick={backToGame} title="Go back to the main line, where this variation starts">
                    Back to the main line
                  </button>
                )}
                <NoteEditor
                  pen={pen}
                  setPen={setPen}
                  penColor={penColor}
                  setPenColor={setPenColor}
                  annotate={annotate}
                  fixed={!!round}
                  tree={tree}
                  current={cur}
                  notes={notes}
                  onChange={setNote}
                  onPromote={() => {
                    const t = promote(tree, cur);
                    if (t) setGame({ tree: t, cur });
                  }}
                  onDelete={deleteFromHere}
                  onUndo={canUndo ? () => void stepHistory(undo) : undefined}
                />
        </>
      ),
    },
    engine: {
      available: true,
      body: () => (
        <>
                <div className="panel-head">
                  <strong>
                    <Icon name="cpu" /> {!engineOn ? 'Engine' : shown.length > 1 ? `${shown.length} engines` : engineName(chosenEngine)}
                  </strong>
                  <div className="engine-head-actions">
                    <Switch on={engineOn} onChange={setEngineOn} label={engineOn ? 'Turn the engine off' : 'Turn the engine on'} />
                    {engineOn && (
                      <button
                        className={`icon-button ${locked ? 'active' : ''}`}
                        onClick={() => setLocked(locked ? null : { fen, startFen, path: moves.slice(0, ply).map((m) => m.uci) })}
                        aria-pressed={!!locked}
                        aria-label={locked ? 'Unlock the engine' : 'Lock the engine on this position'}
                        title={locked ? 'Locked on a position: the engine keeps analysing it as you move. Press to follow the board again.' : 'Lock the engine on this position: it keeps analysing it as you move.'}
                      >
                        <Icon name={locked ? 'lock' : 'unlock'} />
                      </button>
                    )}
                    {engineOn && (
                      <button
                        className={`icon-button ${paused ? 'active' : ''}`}
                        onClick={() => setPaused(!paused)}
                        aria-pressed={paused}
                        aria-label={paused ? 'Resume the engine' : 'Pause the engine'}
                        title={paused ? 'Resume the engine' : 'Pause the engine (what it found stays)'}
                      >
                        <Icon name={paused ? 'resume' : 'pause'} />
                      </button>
                    )}
                    {engineOn && (
                      <button
                        className={`icon-button ${showSettings ? 'active' : ''}`}
                        onClick={() => setShowSettings(true)}
                        aria-haspopup="dialog"
                        aria-label="Engine settings"
                        title="Engine settings"
                      >
                        <RIcon name="cog" size={18} />
                      </button>
                    )}
                  </div>
                </div>
                {showSettings && <EngineDialog shell={shell} onClose={() => setShowSettings(false)} />}
                {engineOn && locked && locked.fen !== fen && (
                  <p className="muted small engine-locked">
                    <Icon name="lock" size={14} /> Locked on another position. The engine is not following the board.{' '}
                    <button className="link" onClick={() => setLocked(null)}>
                      Follow the board
                    </button>
                  </p>
                )}
                {!engineOn && <p className="muted small">The engine is off.</p>}
                {engineOn &&
                  shown.map((p) => {
                    const cur = answerOf(p);
                    return (
                      <div className="engine" key={p || 'built-in'}>
                        {shown.length > 1 && <div className="engine-name">{engineName(p)}</div>}
                        {cur ? (
                          <>
                            <div className="engine-line">
                              <span className={`engine-score ${p === chosenEngine ? '' : 'minor'}`}>{p === chosenEngine ? evalShown?.text : evalText(cur.result.text, cur.result.mate, analysedFen)}</span>
                              <EngineStats line={{ ...(cur.result.lines?.[0] ?? cur.result), time: cur.result.ms } as never} />
                              <span className="muted small">{paused ? 'paused' : cur.final ? 'finished' : 'thinking…'}</span>
                            </div>
                            {(cur.result.lines && cur.result.lines.length > 0 ? cur.result.lines : [{ ...cur.result, mate: cur.result.mate }]).map((l, n) => (
                              <p key={n} className="pv">
                                <strong className="pv-score">{evalText(l.text, l.mate, analysedFen)}</strong> {pvLine(analysedFen, l.pv_san, l.pv_uci)}
                              </p>
                            ))}
                          </>
                        ) : (
                          <p className="muted small">{paused ? 'Paused. Press play to go on.' : 'Thinking…'}</p>
                        )}
                      </div>
                    );
                  })}
                {engineOn && over && <p className="muted small">The game is over in this position.</p>}
        </>
      ),
    },
    book: {
      available: hasBooks,
      body: () => (
        <>
                <div className="panel-head">
                  <select aria-label="Book" value={book?.name ?? ''} onChange={(e) => setBookName(e.target.value)}>
                    {library.books.map((b) => (
                      <option key={b.name} value={b.name}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                  <button className="button ghost small" onClick={() => shell.go('books', 'prepare')}>
                    Manage books
                  </button>
                </div>
                {bookMoves.length > 0 ? (
                  <table className="tree">
                    <thead>
                      <tr>
                        <th>Move</th>
                        <th className="num">Games</th>
                        <th>Share</th>
                      </tr>
                    </thead>
                    <tbody>
                      {bookMoves.map((m) => (
                        <tr key={m.uci} onClick={() => playMove(m.uci)} title={`Play ${m.san}`}>
                          <td className="tree-move">{m.san}</td>
                          <td className="num">{m.games.toLocaleString()}</td>
                          <td>
                            <div className="weight-bar" style={{ width: `${Math.max(4, m.weight)}%` }}>
                              {m.weight.toFixed(0)}%
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <p className="muted small">The book has no move for this position. You are out of book.</p>
                )}
        </>
      ),
    },
    database: {
      available: true,
      body: () => (
        <>
                <div className="panel-head">
                  <div className="tabs" role="tablist" aria-label="From the database">
                    <button role="tab" aria-selected={dbView === 'tree'} className={`tab ${dbView === 'tree' ? 'active' : ''}`} onClick={() => setDbView('tree')}>
                      Opening tree
                    </button>
                    <button role="tab" aria-selected={dbView === 'games'} className={`tab ${dbView === 'games' ? 'active' : ''}`} onClick={() => setDbView('games')}>
                      Games
                    </button>
                  </div>
                  {shell.db && dbView === 'tree' && treeData?.database_open && (
                    <span className="muted small">
                      {treeData.games.toLocaleString()} {treeData.games === 1 ? 'game' : 'games'}
                    </span>
                  )}
                  {shell.db && dbView === 'games' && foundNow?.report && (
                    <span className="muted small">
                      {foundNow.report.total.toLocaleString()} {foundNow.report.total === 1 ? 'game' : 'games'}
                    </span>
                  )}
                </div>
                {shell.known.length > 1 && (
                  <label className="field-row db-pick">
                    <span>Database</span>
                    <select
                      value={shell.db?.path ?? ''}
                      onChange={(e) => void shell.switchDatabase(e.target.value)}
                      aria-label="Database the tree and games come from"
                    >
                      {!shell.db && <option value="">None open</option>}
                      {shell.known.map((d) => (
                        <option key={d.path} value={d.path}>
                          {nameOf(d)} · {d.games.toLocaleString()} games
                        </option>
                      ))}
                    </select>
                    <button className="link" onClick={() => shell.go('manager', 'database')}>
                      Manage…
                    </button>
                  </label>
                )}
                {!shell.db ? (
                  inMobileApp ? (
                    <p className="muted small">{shell.dbError ?? 'The games database is not open.'}</p>
                  ) : (
                    <div className="empty">
                      <p className="muted small">Open a database to see which moves were played here and which games reached this position.</p>
                      <button className="button" onClick={shell.openDatabase}>
                        <Icon name="folder" /> Open database
                      </button>
                    </div>
                  )
                ) : dbView === 'games' ? (
                  <>
                    {filterBar}
                    {gamesPane}
                  </>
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
        </>
      ),
    },
  };

  const details = editingDetails && (
    <GameDetails
      header={header}
      note={savedKey ? `Saved to ${databaseName}. The moves and notes stay as they are.` : 'Kept with the game on this board. Save it to a database to keep it for good.'}
      onClose={() => setEditingDetails(false)}
      onSave={async (d) => {
        if (savedKey) return shell.saveDetails(from.dbPath!, header!.id, d);
        setHeader({ id: 0, plies: mainMoves.length, ...d });
        return true;
      }}
    />
  );

  return (
    <div className="workspace analysis-workspace" style={{ ["--side-w" as string]: `${layout.sideWidth}px` }}>
      {details}
      {beside && round && <RoundPanel round={round} onMove={onMoveInRound} onOverview={onTournament} onHide={() => setPref('roundPanel', false)} />}
      {marking && savedKey && header && <MarkGames shell={shell} path={from.dbPath!} ids={[header.id]} games={[header]} onClose={() => setMarking(false)} />}
      <div className="board-column">
        <div className="board-stack">
        {playing && (
          <div className="turn-row live-row">
            {playing.live ? <LiveBadge /> : <span className="bc-badge">{playing.result.replace('1/2-1/2', '½-½')}</span>}
            {playing.live && !atLive ? (
              <span className="live-now">
                {newest ? `Now ${newest}` : 'Not begun yet'}
                {toMove(playing) && (
                  <>
                    {' · '}
                    <TurnDot side={toMove(playing)!} />
                    <RunningClock game={playing} side={toMove(playing)!} />
                  </>
                )}
              </span>
            ) : (
              turnShown && <span>{turnOf(fen) === 'w' ? 'White to move' : 'Black to move'}</span>
            )}
            {playing.live && heldBack(playing) && (
              <span className="live-held" title={`The organisers send the moves out ${heldBack(playing)} late, on every site.`}>
                {heldBack(playing)} behind
              </span>
            )}
          </div>
        )}
        {turnDot && !playing && (
          <div className="turn-row">
            <span
              className={`turn-dot ${turnOf(fen)}`}
              role="img"
              aria-label={turnOf(fen) === 'w' ? 'White to move' : 'Black to move'}
              title={turnOf(fen) === 'w' ? 'White to move' : 'Black to move'}
            />
          </div>
        )}
        <div className={`material-slot ${engineOn ? 'with-bar' : ''}`}>
          <MaterialRow fen={fen} side={orientation === 'w' ? 'b' : 'w'} />
          {player(orientation === 'w' ? 'b' : 'w')}
        </div>
        <div className="board-row">
          {engineOn && (
            <EvalBar share={barEval?.share ?? 50} text={barEval?.text ?? ''} orientation={orientation} />
          )}
          <Board
            fen={fen}
            orientation={orientation}
            legal={status?.legal}
            onMove={playMove}
            lastMove={lastMove}
            checkSquare={status?.check_square}
            arrows={engineArrow}
            shapes={note?.shapes}
            onShapes={annotate && visible('notation') ? drawShapes : undefined}
            draw={annotate && pen && visible('notation') ? penColor : null}
          />
        </div>
        <div className={`material-slot ${engineOn ? 'with-bar' : ''}`}>
          <MaterialRow fen={fen} side={orientation === 'w' ? 'w' : 'b'} />
          {player(orientation)}
        </div>
        <div className="board-controls">
          <button className="icon-button" onClick={() => setPly(0)} disabled={ply === 0} title="Start (↑)">
            <Icon name="first" />
          </button>
          <button className="icon-button" onClick={() => setPly(ply - 1)} disabled={ply === 0} title="Back (←)">
            <Icon name="prev" />
          </button>
          <button className="icon-button" onClick={() => setPly(ply + 1)} disabled={ply >= moves.length} title="Forward (→)">
            <Icon name="next" />
          </button>
          <button className="icon-button" onClick={() => setPly(moves.length)} disabled={ply >= moves.length} title="End (↓)">
            <Icon name="last" />
          </button>
          {playing?.live && (
            <button className={`button live-button ${atLive ? 'on' : ''}`} onClick={toLive} disabled={atLive} title={atLive ? 'You are at the move just played, and go along with the game' : 'Go to the move just played, and along with the game'}>
              <span className="bc-dot live" aria-hidden /> {atLive ? 'At the live move' : 'Go to the live move'}
            </button>
          )}
          <span className="controls-gap" />
          <button className="icon-button" onClick={() => setOrientation(orientation === 'w' ? 'b' : 'w')} title="Flip board (F)">
            <Icon name="flip" />
          </button>
          <button className="icon-button" onClick={shell.openBoardSettings} title="Board style">
            <Icon name="palette" />
          </button>
          <button className="button ghost" onClick={newBoard} title="Open an empty board">
            New board
          </button>
        </div>
        {over && <div className="result-banner">{over}</div>}
        </div>
      </div>
      <Splitter width={layout.sideWidth} onChange={(w) => setLayout(withSideWidth(layout, w))} onReset={() => setLayout(withSideWidth(layout, DEFAULT_SIDE))} />
      <div className="side-column">
        {list && (
          <div className="list-bar">
            <button className="icon-button" onClick={() => onStepList(-1)} disabled={stepIndex(list, -1) === null} aria-label="Previous game" title="Previous game (Ctrl+Alt+Left)">
              <Icon name="prev" />
            </button>
            <span className="list-count">
              {list.index >= 0 ? `Game ${(list.index + 1).toLocaleString()} of ${(list.total ?? list.ids?.length ?? 0).toLocaleString()}` : 'Reading the list…'}
            </span>
            <span className="muted small list-label">{list.label ?? ''}</span>
            <button className="icon-button" onClick={() => onStepList(1)} disabled={stepIndex(list, 1) === null} aria-label="Next game" title="Next game (Ctrl+Alt+Right)">
              <Icon name="next" />
            </button>
          </div>
        )}
        {round && !beside && (
          <div className="list-bar round-bar">
            <button className="icon-button" onClick={() => onMoveInRound({ delta: -1 })} disabled={stepRoundIndex(round, -1) === null} aria-label="Previous game" title="Previous game of the round (Ctrl+Alt+Left)">
              <Icon name="prev" />
            </button>
            {round.games ? (
              <select
                className="round-games"
                aria-label="Game of the round"
                value={round.index}
                onChange={(e) => onMoveInRound({ index: Number(e.target.value) })}
                title="Any game of this round"
              >
                {round.index < 0 && <option value={-1}>{round.games.length} games</option>}
                {round.games.map((g, i) => (
                  <option key={g.key} value={i}>
                    {`${g.board}. ${g.white} – ${g.black}  ${g.live ? '(live)' : g.result.replace('1/2-1/2', '½-½')}`}
                  </option>
                ))}
              </select>
            ) : (
              <span className="list-count">Reading the round…</span>
            )}
            <button className="icon-button" onClick={() => onMoveInRound({ delta: 1 })} disabled={stepRoundIndex(round, 1) === null} aria-label="Next game" title="Next game of the round (Ctrl+Alt+Right)">
              <Icon name="next" />
            </button>
            <span className="round-where">
              <button className="link small list-label" title="Show the tournament on the Broadcasts screen" onClick={onTournament}>
                {round.tourName}
              </button>
              {wide && (
                <button className="link small" onClick={() => setPref('roundPanel', true)}>
                  Show the games
                </button>
              )}
              {round.rounds && round.rounds.length > 1 ? (
                <select className="round-pick" aria-label="Round" value={round.roundId} onChange={(e) => onMoveInRound({ roundId: e.target.value })} title="Another round of this tournament">
                  {round.rounds.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="muted small">{round.roundName}</span>
              )}
            </span>
          </div>
        )}
        {unsaved && savedKey && (
          <div className="unsaved" role="status">
            <span>Your changes are not in {databaseName} yet.</span>
            <button className="button primary small" onClick={() => void saveChanges()}>
              Save changes
            </button>
            <button className="button ghost small" onClick={() => void shell.saveToDatabase(true)} title="Keep the stored game as it is and add this one to a database">
              Save as a new game…
            </button>
          </div>
        )}
        <PaneHost layout={layout} defs={defs} shown={shownList} activeTab={activeTab} onActive={setTab} />
      </div>
      {askPlay && (
        <PlayAsDialog
          turn={turnOf(fen)}
          onClose={() => setAskPlay(false)}
          onPick={(c) => {
            setAskPlay(false);
            if (over) return shell.notify('The game is over in this position.', 'error');
            shell.playFrom(fen, c);
          }}
        />
      )}
    </div>
  );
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
