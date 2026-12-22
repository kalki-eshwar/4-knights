// Application shell: sidebar navigation, shared state (open database,
// analysis line), notifications and theme.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { reconcileEngines } from './engines';
import { call, inMobileApp, inNativeApp, isMobile, pickFolder, pickNewFolder, saveText } from './api';
import { applyBoardPrefs, type BoardPrefs, loadBoardPrefs } from './boardTheme';
import { samePosition, START_FEN, storageGet, storageSet } from './chess';
import { BoardSettings } from './components/BoardSettings';
import { ErrorBoundary } from './components/ErrorBoundary';
import { PhoneBar, PhoneTabs, ToolsSheet } from './components/Phone';
import { TopBar } from './components/Ribbon';
import { TabBar } from './components/TabBar';
import { Changelog } from './components/Changelog';
import { checkAtLaunch, contentDue, installAppUpdate, onBeforeRestart, restartApp, useUpdates } from './updates';
import { usePhone } from './shell/usePhone';
import { Analysis } from './modules/Analysis';
import { Engines } from './modules/Engines';
import { Export } from './modules/Export';
import { Match } from './modules/Match';
import { Openings } from './modules/Openings';
import { Players } from './modules/Players';
import { Books } from './modules/Books';
import { Deep } from './modules/Deep';
import { Eco } from './modules/Eco';
import { Endgames } from './modules/Endgames';
import { Lichess } from './modules/Lichess';
import { CloudAnalysis, Crowd, Tablebases } from './modules/Lookups';
import { Manager } from './modules/Manager';
import { Motifs } from './modules/Motifs';
import { Reference } from './modules/Reference';

import { Print } from './modules/Print';
import { Prepare } from './modules/Prepare';
import { Repertoire } from './modules/Repertoire';
import { Review } from './modules/Review';
import { Stats } from './modules/Stats';
import { Tournaments } from './modules/Tournaments';
import { Trainer } from './modules/Trainer';
import { Broadcasts } from './modules/Broadcasts';
import { Settings } from './modules/Settings';
import { Soon } from './modules/Soon';
import { SECTIONS, sectionOf, type SectionId } from './shell/sections';
import { lastGameTab, afterClose, databaseTabId, HOME_ID, homeTab, indexInList, moveTab, newGameId, restoreTabs, roundIndexOf, saveTabs, screenId, stepIndex, withTab, withoutTab, type GameList, type GameListSeed, type RoundList, type Snapshot, type Tab } from './shell/tabs';
import { fetchRound, fetchTour, splitGames } from './shell/broadcasts';
import { mainline, movesOf } from './shell/gametree';
import { buildTreePgn } from './shell/pgn';
import { edit as editKnown, forget, kindOf, loadKnown, named, nameOf, remember, type DbKind, type KnownDb } from './shell/databases';
import { tacticPgn } from './shell/tactic';
import { SaveToDialog } from './components/SaveToDialog';
import { buildPgn } from './shell/pgn';
import { readPasted } from './shell/paste';
import type { PaneTab } from './shell/pane';
import { PasteDialog } from './components/PasteDialog';
import { BuildBook } from './components/BuildBook';
import { WorkBar } from './components/WorkBar';
import { comboFromEvent, owner } from './shortcuts';
import { getPrefs, setPref } from './shell/prefs';
import { DatabaseView } from './modules/Database';
import { Home } from './modules/Home';
import { Online } from './modules/Online';
import { Play } from './modules/Play';
import { Tactics } from './modules/Tactics';
import type { Color, DbInfo, GameJson, ImportReport, Info, Line, SearchReport } from './types';

export type ModuleId =
  | 'home'
  | 'database'
  | 'analysis'
  | 'play'
  | 'online'
  | 'tactics'
  | 'engines'
  | 'review'
  | 'print'
  | 'export'
  | 'prepare'
  | 'repertoire'
  | 'trainer'
  | 'players'
  | 'tournaments'
  | 'stats'
  | 'openings'
  | 'match'
  | 'lichess'
  | 'broadcasts'
  | 'deep'
  | 'cloud'
  | 'tablebases'
  | 'books'
  | 'eco'
  | 'endgames'
  | 'crowd'
  | 'manager'
  | 'reference'
  | 'motifs'
  | 'settings'
  | 'soon';
export type Theme = 'system' | 'light' | 'dark';

export interface Toast {
  id: number;
  kind: 'info' | 'error' | 'success';
  text: string;
}

/** A broadcast round and its games, as the Broadcasts screen hands them over. */
export type RoundSource = Pick<RoundList, 'tourId' | 'tourName' | 'roundId' | 'roundName' | 'rounds' | 'games'>;

export interface Shell {
  info: Info | null;
  db: DbInfo | null;
  setDb: (db: DbInfo | null) => void;
  /** Opens a screen; `section` says which ribbon to show beside it. */
  go: (module: ModuleId, section?: SectionId) => void;
  /** The game or line on the analysis board, for the screens that work on it. */
  boardLine: Line;
  /** The position shown on the analysis board. */
  boardFen: string;
  setBoardFen: (fen: string) => void;
  setBoardLine: (line: Line) => void;
  /** Opens the page for a feature that is not built yet. */
  goSoon: (feature: string, section?: SectionId) => void;
  /** Opens a game or line in a new tab. */
  openInAnalysis: (line: Line) => void;
  /** Opens a database game in a new tab that steps through the games of `seed.query` (the search it was found by). */
  openGameFrom: (id: number, seed: GameListSeed) => Promise<void>;
  /** Opens game `index` of a broadcast round in a new tab that steps through the round's games. */
  openRound: (src: RoundSource, index: number) => Promise<void>;
  /** Shows the changelog. */
  openChangelog: () => void;
  /** Opens the analysis board with one of its panes in front (the engine, the database...). */
  showInAnalysis: (tab: PaneTab, section?: SectionId) => void;
  /** Starts a game against the engine from a position, with the person on `player`'s side. */
  playFrom: (fen: string, player: Color) => void;
  /** The game asked for with `playFrom`; `n` changes with every request. */
  playRequest: { fen: string; player: Color; n: number } | null;
  /** A pane asked for with `showInAnalysis`; `n` changes with every request. */
  paneRequest: { tab: PaneTab; n: number } | null;
  /** Opens the window that builds an opening book from the main database. */
  openBuildBook: () => void;
  copyPosition: () => Promise<void>;
  copyGame: () => Promise<void>;
  saveGame: () => Promise<void>;
  /** Adds the game on the board to the open database. */
  saveToDatabase: () => Promise<void>;
  /** Opens what is on the clipboard (a FEN or a PGN) on the analysis board; asks for it in a box when the system will not hand it over. */
  pasteFromClipboard: (section?: SectionId) => Promise<void>;
  /** Opens FEN or PGN text on the analysis board. */
  openText: (text: string, section?: SectionId) => Promise<void>;
  /** Same, but stays on the screen: for the screens that work on the game on the board. */
  loadText: (text: string) => Promise<boolean>;
  /** The databases known on this device; the open one is the main database. */
  known: KnownDb[];
  /** Makes another known database the main one (the search, the opening tree and the games list read it). */
  switchDatabase: (path: string) => Promise<void>;
  forgetDatabase: (path: string) => void;
  /** Opens a database in a tab of its own (and makes it the main database while that tab is in front). */
  openDatabaseTab: (path: string) => void;
  /** Changes the name and kind (so the icon) of a known database. A null name goes back to the default one. */
  editDatabase: (path: string, change: { label?: string | null; kind?: DbKind }) => void;
  /** Opens the database of games played on Lichess, or the user's own games; it is made the first time. */
  openOwnDatabase: (kind: 'lichess' | 'mine') => Promise<void>;
  /** Adds a database to the list of known ones, with a name and kind for it if it has none yet. */
  addKnownDatabase: (info: DbInfo, defaults?: { label?: string; kind?: DbKind }) => void;
  notify: (text: string, kind?: Toast['kind']) => void;
  openDatabase: () => Promise<void>;
  newDatabase: () => Promise<void>;
  theme: Theme;
  setTheme: (t: Theme) => void;
  /** Opens the board picker. */
  openBoardSettings: () => void;
  /** Why the chess backend cannot be reached, or null. Shown in Settings only. */
  backendError: string | null;
  /** On phones: why the app's games database could not be opened. */
  dbError: string | null;
}

const SCREENS: ModuleId[] = ['home', 'database', 'analysis', 'play', 'online', 'tactics', 'engines', 'settings', 'review', 'print', 'export', 'prepare', 'repertoire', 'trainer', 'players', 'tournaments', 'stats', 'openings', 'match', 'lichess', 'broadcasts', 'deep', 'cloud', 'tablebases', 'books', 'eco', 'endgames', 'crowd', 'manager', 'reference', 'motifs'];

/** A database game as a line to open, at the half-move where `fen` occurs if it does. */
function lineOfGame(g: GameJson, fen?: string): Line {
  const at = fen ? (samePosition(g.start_fen, fen) ? 0 : g.moves.findIndex((m) => samePosition(m.fen, fen)) + 1) : 0;
  return { startFen: g.start_fen, moves: g.moves, header: g.header, cur: at > 0 ? at : 0 };
}

/** What a tab's board shows, as the game on "the board" for the screens that work on it. */
function lineOfSnapshot(s: Snapshot): Line {
  return {
    startFen: s.startFen,
    moves: movesOf(s.tree, mainline(s.tree)),
    header: s.header,
    title: s.title,
    pgn: buildTreePgn({ header: s.header, startFen: s.startFen, tree: s.tree, notes: s.notes }),
  };
}

/** The screens that can be tabs of their own (Home and the game board are not). */
const SCREEN_IDS = SCREENS.filter((m) => m !== 'home' && m !== 'analysis');
const SECTION_IDS: string[] = SECTIONS.map((x) => x.id);

/** The tabs left open last time: used when asked for, or after an update restart. */
function initialTabs(): { tabs: Tab[]; active: string } {
  const fresh = { tabs: [homeTab()], active: HOME_ID };
  const forced = storageGet<boolean>('sq.tabs.force', false);
  storageSet('sq.tabs.force', false);
  if (!forced && !storageGet<boolean>('sq.tabs.restore', true)) return fresh;
  return restoreTabs(storageGet<unknown>('sq.tabs', null), SCREEN_IDS, SECTION_IDS) ?? fresh;
}

let toastId = 0;

export default function App() {
  const [initial] = useState(initialTabs);
  const [tabs, setTabs] = useState<Tab[]>(initial.tabs);
  const [activeId, setActiveIdState] = useState(initial.active);
  const tabsRef = useRef(tabs);
  const activeRef = useRef(activeId);
  const commit = useCallback((next: Tab[]) => {
    tabsRef.current = next;
    setTabs(next);
  }, []);
  const setActiveId = useCallback((id: string) => {
    activeRef.current = id;
    setActiveIdState(id);
  }, []);
  /** The game tab last in front: "the game on the board" for the screens that work on it. */
  const boardTab = useRef<string | null>(null);
  const activeTab = tabs.find((t) => t.id === activeId) ?? tabs[0];
  const module: ModuleId = activeTab.kind === 'home' ? 'home' : activeTab.kind === 'game' ? 'analysis' : (activeTab.module as ModuleId);
  const section: SectionId | null = activeTab.kind === 'home' ? null : ((activeTab.section as SectionId | null) ?? sectionOf(module));
  const [soon, setSoon] = useState<string | null>(null);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [boardLine, setBoardLine] = useState<Line>({ startFen: START_FEN, moves: [] });
  const [boardFen, setBoardFen] = useState(START_FEN);
  const phone = usePhone();
  const [dbError, setDbError] = useState<string | null>(null);
  const [info, setInfo] = useState<Info | null>(null);
  const [rawDb, setDb] = useState<DbInfo | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [theme, setTheme] = useState<Theme>(() => {
    // Anything else stored (an older or damaged value) would leave no
    // theme button lit and no theme applied.
    const stored = storageGet<unknown>('sq.theme', 'system');
    return stored === 'light' || stored === 'dark' ? stored : 'system';
  });
  const [backendError, setBackendError] = useState<string | null>(null);
  const [boardPrefs, setBoardPrefs] = useState<BoardPrefs>(loadBoardPrefs);
  const [boardSettingsOpen, setBoardSettingsOpen] = useState(false);
  const [paneRequest, setPaneRequest] = useState<{ tab: PaneTab; n: number } | null>(null);
  const [playRequest, setPlayRequest] = useState<{ fen: string; player: Color; n: number } | null>(null);
  const [pasteBox, setPasteBox] = useState<SectionId | null | false>(false);
  const [known, setKnown] = useState<KnownDb[]>(loadKnown);
  /** The main database, under the name the user gave it. */
  const db = useMemo(() => named(rawDb, known), [rawDb, known]);
  const dbPathRef = useRef<string | null>(null);
  dbPathRef.current = rawDb?.path ?? null;
  const [buildOpen, setBuildOpen] = useState(false);
  const [changelogOpen, setChangelogOpen] = useState(false);
  const openChangelog = useCallback(() => setChangelogOpen(true), []);
  const [laterVersion, setLaterVersion] = useState<string | null>(null);
  const openBuildBook = useCallback(() => setBuildOpen(true), []);

  const notify = useCallback((text: string, kind: Toast['kind'] = 'info') => {
    const id = ++toastId;
    setToasts((t) => [...t.slice(-3), { id, kind, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 7000 : 3500);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let retry: number | undefined;
    const start = async () => {
      try {
        const i = await call<Info>('info');
        if (cancelled) return;
        setInfo(i);
        reconcileEngines(i);
        setBackendError(null);
        let d = await call<DbInfo | null>('database_info');
        // On desktop, reopen the database used last time.
        const last = storageGet<string | null>('sq.lastdb', null);
        if (!d && last && !isMobile) {
          try {
            d = await call<DbInfo>('open_database', { path: last, create: false });
          } catch (e) {
            // Moved or deleted: say so once, rather than failing quietly
            // at every start.
            if (cancelled) return;
            storageSet('sq.lastdb', null);
            notify(`Could not reopen the last database (${last}): ${(e as Error).message}`, 'error');
          }
        }
        if (cancelled) return;
        if (!d && inMobileApp) {
          const why = await call<string | null>('startup_error').catch(() => null);
          if (cancelled) return;
          setDbError(why ?? 'The games database could not be opened.');
        }
        setDb(d);
      } catch (e) {
        if (cancelled) return;
        setBackendError((e as Error).message);
        // In a browser the backend is `sq serve`, which may simply not be
        // started yet: keep trying, and the banner goes once it answers.
        if (!inNativeApp) retry = window.setTimeout(start, 3000);
      }
    };
    void start();
    return () => {
      cancelled = true;
      window.clearTimeout(retry);
    };
  }, [notify]);

  useEffect(() => {
    if (db && !isMobile) storageSet('sq.lastdb', db.path);
  }, [db?.path]); // eslint-disable-line react-hooks/exhaustive-deps

  // Every database that was open is remembered, with its size.
  useEffect(() => {
    if (rawDb) setKnown((list) => remember(list, rawDb));
  }, [rawDb?.path, rawDb?.games]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (theme === 'system') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = theme;
    storageSet('sq.theme', theme);
  }, [theme]);

  useEffect(() => applyBoardPrefs(boardPrefs), [boardPrefs]);
  useEffect(() => {
    // A little after start-up, so it never competes with opening the database.
    const t = window.setTimeout(checkAtLaunch, 5000);
    return () => window.clearTimeout(t);
  }, []);
  const updates = useUpdates();
  const dueContent = contentDue(updates).length;
  const openBoardSettings = useCallback(() => setBoardSettingsOpen(true), []);
  const closeBoardSettings = useCallback(() => setBoardSettingsOpen(false), []);

  const phoneRef = useRef(phone);
  phoneRef.current = phone;

  /** Tells the screens that work on "the game on the board" which game that is. */
  const setBoard = useCallback((l: Line) => {
    setBoardLine(l);
    setBoardFen(l.moves.length ? l.moves[l.moves.length - 1].fen : l.startFen);
  }, []);

  /** Opens a game or line as a new tab to the right of the others and shows it. */
  const openGameTab = useCallback(
    (l: Line, opts: { list?: GameList; round?: RoundList; section?: SectionId } = {}) => {
      const section = opts.section ?? 'analyse';
      // A phone has no tab strip to close tabs from: its one board is reused.
      const existing = phoneRef.current ? lastGameTab(tabsRef.current, boardTab.current) : null;
      if (existing) {
        commit(tabsRef.current.map((t) => (t.id === existing.id ? { ...t, line: l, version: (t.version ?? 0) + 1, snap: undefined, list: opts.list, round: opts.round, section } : t)));
        setActiveId(existing.id);
        boardTab.current = existing.id;
      } else {
        const id = newGameId();
        commit(withTab(tabsRef.current, { id, kind: 'game', line: l, version: 1, list: opts.list, round: opts.round, section }));
        setActiveId(id);
        boardTab.current = id;
      }
      setBoard(l);
      setToolsOpen(false);
    },
    [commit, setActiveId, setBoard],
  );

  const go = useCallback(
    (m: ModuleId, sec?: SectionId) => {
      setToolsOpen(false);
      if (m === 'home') return setActiveId(HOME_ID);
      if (m === 'analysis') {
        // The game last in front, or a new empty board.
        const g = lastGameTab(tabsRef.current, boardTab.current);
        if (!g) return openGameTab({ startFen: START_FEN, moves: [] }, { section: sec });
        if (sec && g.section !== sec) commit(tabsRef.current.map((t) => (t.id === g.id ? { ...t, section: sec } : t)));
        return setActiveId(g.id);
      }
      // The database screen is one tab for each database, so several can be open.
      const dbPath = m === 'database' ? (dbPathRef.current ?? undefined) : undefined;
      // Home and Settings have no ribbon; a screen keeps the section it was opened from.
      const found = dbPath
        ? tabsRef.current.find((t) => t.kind === 'screen' && t.module === 'database' && (t.dbPath === dbPath || !t.dbPath))
        : tabsRef.current.find((t) => t.id === screenId(m));
      const id = found?.id ?? (dbPath ? databaseTabId(dbPath) : screenId(m));
      const wanted = m === 'settings' ? null : (sec ?? found?.section ?? sectionOf(m));
      if (!found) commit(withTab(tabsRef.current, { id, kind: 'screen', module: m, dbPath, section: wanted }));
      else if (found.section !== wanted || (dbPath && !found.dbPath)) {
        // A database tab kept from before there were one for each takes the database that is open.
        commit(tabsRef.current.map((t) => (t.id === id ? { ...t, section: wanted, dbPath: t.dbPath ?? dbPath } : t)));
      }
      setActiveId(id);
    },
    [commit, openGameTab, setActiveId],
  );

  const goSoon = useCallback(
    (feature: string, sec?: SectionId) => {
      setSoon(feature);
      go('soon', sec);
    },
    [go],
  );

  /** Puts a game on "the board" without leaving the screen (the screens that work on the game there replace it). */
  const loadLine = useCallback(
    (l: Line) => {
      const g = lastGameTab(tabsRef.current, boardTab.current);
      if (g) {
        commit(tabsRef.current.map((t) => (t.id === g.id ? { ...t, line: l, version: (t.version ?? 0) + 1, snap: undefined, list: undefined, round: undefined } : t)));
        boardTab.current = g.id;
      } else {
        const id = newGameId();
        commit(withTab(tabsRef.current, { id, kind: 'game', line: l, version: 1, section: 'analyse' }));
        boardTab.current = id;
      }
      setBoard(l);
    },
    [commit, setBoard],
  );

  const openInAnalysis = useCallback((l: Line) => openGameTab(l), [openGameTab]);

  // A game opened from a list: the game, at the position searched for.
  const openSeq = useRef(0);
  const openGameFrom = useCallback(
    async (id: number, seed: GameListSeed) => {
      const seq = ++openSeq.current;
      try {
        // The list is read now, from the database the game came from, in the
        // order it was seen in, so the tab opens already knowing "game 3 of
        // 2,000" and what comes next, whatever happens to the screen after.
        const [g, all] = await Promise.all([
          call<GameJson>('load_game', { id }),
          call<SearchReport>('search_games', { ...seed.query, all_ids: true }).catch(() => null),
        ]);
        if (seq !== openSeq.current) return;
        const index = all ? all.ids.indexOf(id) : -1;
        const dbPath = db?.path ?? '';
        const list: GameList | undefined = all && index >= 0 ? { ...seed, dbPath, ids: all.ids, index, total: all.total } : undefined;
        if (all && index < 0) notify('This game is further down its search than the list reaches, so there is no next game.', 'info');
        openGameTab(lineOfGame(g, seed.fen), { list: list ?? (all ? undefined : { ...seed, dbPath, ids: null, index: -1, total: null }) });
        if (g.truncated) {
          notify(`Game ${id} has an unreadable or illegal move after move ${Math.floor(g.moves.length / 2) + 1}; it opens up to there.`, 'info');
        }
      } catch (e) {
        if (seq === openSeq.current) notify((e as Error).message, 'error');
      }
    },
    [db?.path, notify, openGameTab],
  );

  const closeTab = useCallback(
    (id: string) => {
      if (id === HOME_ID) return;
      const before = tabsRef.current;
      const next = withoutTab(before, id);
      if (next.length === before.length) return;
      const target = afterClose(before, activeRef.current, id);
      commit(next);
      setActiveId(target);
      if (boardTab.current === id) {
        const g = lastGameTab(next, null);
        boardTab.current = g?.id ?? null;
        setBoard(g?.snap ? lineOfSnapshot(g.snap) : g?.line ? { ...g.line, moves: g.line.moves } : { startFen: START_FEN, moves: [] });
      }
    },
    [commit, setActiveId, setBoard],
  );

  const moveTabTo = useCallback((id: string, to: number) => commit(moveTab(tabsRef.current, id, to)), [commit]);

  const snapshotOf = useCallback(
    (id: string, snap: Snapshot) => {
      const t = tabsRef.current.find((x) => x.id === id);
      const o = t?.snap;
      if (!t) return;
      if (o && o.tree === snap.tree && o.notes === snap.notes && o.cur === snap.cur && o.fen === snap.fen && o.header === snap.header && o.title === snap.title && o.orientation === snap.orientation && o.startFen === snap.startFen) return;
      commit(tabsRef.current.map((x) => (x.id === id ? { ...x, snap } : x)));
    },
    [commit],
  );

  // The next and previous game of a list a tab was opened from.
  const stepSeq = useRef(0);
  const stepList = useCallback(
    async (id: string, delta: number) => {
      const list = tabsRef.current.find((t) => t.id === id)?.list;
      if (!list?.ids) return;
      const to = stepIndex(list, delta);
      if (to === null) return;
      const seq = ++stepSeq.current;
      try {
        // The ids are those of the database the list came from.
        if (dbPathRef.current !== list.dbPath) setDb(await call<DbInfo>('open_database', { path: list.dbPath, create: false }));
        const g = await call<GameJson>('load_game', { id: list.ids[to] });
        const now = tabsRef.current.find((t) => t.id === id);
        if (seq !== stepSeq.current || !now?.list) return;
        const l = lineOfGame(g, list.fen);
        commit(tabsRef.current.map((t) => (t.id === id ? { ...t, line: l, version: (t.version ?? 0) + 1, snap: undefined, list: { ...now.list!, index: to } } : t)));
        if (boardTab.current === id) setBoard(l);
      } catch (e) {
        if (seq === stepSeq.current) notify((e as Error).message, 'error');
      }
    },
    [commit, notify, setBoard],
  );

  // The games of a broadcast round: open one, step through them, jump to one or to another round.
  const lineOfRoundGame = useCallback(async (g: { pgn: string }): Promise<Line> => {
    const got = await readPasted(g.pgn);
    return { ...got.line, imported: { tree: got.tree, notes: got.notes } };
  }, []);

  const openRound = useCallback(
    async (src: RoundSource, index: number) => {
      const g = src.games?.[index];
      if (!g) return;
      try {
        const l = await lineOfRoundGame(g);
        openGameTab(l, { section: 'analyse', round: { ...src, key: g.key, index, readAt: Date.now() } });
      } catch (e) {
        notify((e as Error).message, 'error');
      }
    },
    [lineOfRoundGame, notify, openGameTab],
  );

  const roundSeq = useRef(0);
  const moveInRound = useCallback(
    async (id: string, to: { delta?: number; index?: number; roundId?: string }) => {
      const r = tabsRef.current.find((t) => t.id === id)?.round;
      if (!r) return;
      const seq = ++roundSeq.current;
      try {
        let { games, roundId, roundName } = r;
        let index = to.index ?? -1;
        if (to.roundId && to.roundId !== r.roundId) {
          games = splitGames(await fetchRound(to.roundId));
          roundId = to.roundId;
          roundName = r.rounds?.find((x) => x.id === to.roundId)?.name ?? roundName;
          index = 0;
        } else {
          // A round being played has new games and moves: read it again when it has been a while.
          if (!games || Date.now() - r.readAt > 20_000) games = splitGames(await fetchRound(r.roundId));
          if (to.delta !== undefined) {
            const here = roundIndexOf(games, r.key, r.index);
            index = here < 0 ? -1 : here + to.delta;
          }
        }
        if (seq !== roundSeq.current) return;
        const g = games[index];
        if (!g) {
          notify(to.delta ? 'That was the last game of the round.' : 'That game is not in the round.', 'info');
          return;
        }
        const l = await lineOfRoundGame(g);
        const now = tabsRef.current.find((t) => t.id === id);
        if (seq !== roundSeq.current || !now?.round) return;
        const round: RoundList = { ...now.round, roundId, roundName, games, key: g.key, index, readAt: Date.now() };
        commit(tabsRef.current.map((t) => (t.id === id ? { ...t, line: l, version: (t.version ?? 0) + 1, snap: undefined, round } : t)));
        if (boardTab.current === id) setBoard(l);
      } catch (e) {
        if (seq === roundSeq.current) notify((e as Error).message, 'error');
      }
    },
    [commit, lineOfRoundGame, notify, setBoard],
  );

  // A round tab brought back after a restart reads its round again when it is shown, so that it can step.
  const roundTab = activeTab.kind === 'game' && activeTab.round && !activeTab.round.games ? activeTab : null;
  useEffect(() => {
    if (!roundTab?.round) return;
    const { id, round } = roundTab;
    let live = true;
    Promise.all([fetchRound(round.roundId), round.rounds ? null : fetchTour(round.tourId)])
      .then(([text, tour]) => {
        const t = tabsRef.current.find((x) => x.id === id);
        if (!live || !t?.round || t.round.games) return;
        const games = splitGames(text);
        const index = roundIndexOf(games, t.round.key, t.round.index);
        const rounds = tour ? tour.rounds.map((x) => ({ id: x.id, name: x.name })) : t.round.rounds;
        commit(tabsRef.current.map((x) => (x.id === id ? { ...x, round: { ...t.round!, games, index, rounds, readAt: Date.now() } } : x)));
      })
      .catch((e: Error) => live && notify(`Could not read the games of the round: ${e.message}`, 'error'));
    return () => {
      live = false;
    };
  }, [roundTab?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // A tab opened from a list (or brought back after a restart) reads the whole
  // list once the database it came from is open, so that it can step.
  const listTab = activeTab.kind === 'game' && activeTab.list && !activeTab.list.ids ? activeTab : null;
  useEffect(() => {
    if (!listTab?.list || !db || listTab.list.dbPath !== db.path) return;
    const { id, list } = listTab;
    let live = true;
    call<SearchReport>('search_games', { ...list.query, all_ids: true })
      .then((r) => {
        const t = tabsRef.current.find((x) => x.id === id);
        if (!live || !t?.list || t.list.ids) return;
        const here = t.snap?.header?.id ?? t.line?.header?.id;
        const index = indexInList(r.ids, here, t.list.index);
        if (index < 0) {
          // Further down than the list reaches: it cannot be stepped.
          commit(tabsRef.current.map((x) => (x.id === id ? { ...x, list: undefined } : x)));
          notify('This game is further down its search than the list reaches, so there is no next game.', 'info');
          return;
        }
        commit(tabsRef.current.map((x) => (x.id === id ? { ...x, list: { ...t.list!, ids: r.ids, index, total: r.total } } : x)));
      })
      .catch((e: Error) => live && notify(`Could not read the list of games: ${e.message}`, 'error'));
    return () => {
      live = false;
    };
  }, [listTab?.id, listTab?.list?.dbPath, db?.path]); // eslint-disable-line react-hooks/exhaustive-deps

  // The tab in front decides which database is the main one: a database's own
  // tab, or a game that was opened from a list of one.
  const needsDb = activeTab.kind === 'screen' && activeTab.module === 'database' ? activeTab.dbPath : activeTab.kind === 'game' ? activeTab.list?.dbPath : undefined;
  const switchFailed = useRef('');
  useEffect(() => {
    if (!needsDb || rawDb?.path === needsDb || backendError || switchFailed.current === needsDb) return;
    let live = true;
    call<DbInfo>('open_database', { path: needsDb, create: false })
      .then((d) => {
        switchFailed.current = '';
        if (live) setDb(d);
      })
      .catch((e: Error) => {
        // Said once; a database that cannot be opened is not tried again at every render.
        switchFailed.current = needsDb;
        if (live) notify(`Could not open ${needsDb}: ${e.message}`, 'error');
      });
    return () => {
      live = false;
    };
  }, [needsDb, rawDb?.path, backendError, notify]);

  // The tab in front is the one "the game on the board" comes from.
  useEffect(() => {
    if (activeTab.kind === 'game') boardTab.current = activeTab.id;
  }, [activeTab.id, activeTab.kind]);

  // The open tabs are kept for the next start (and for the restart after an update).
  const saveNow = useCallback(() => storageSet('sq.tabs', saveTabs(tabsRef.current, activeRef.current)), []);
  useEffect(() => {
    const t = window.setTimeout(saveNow, 400);
    return () => window.clearTimeout(t);
  }, [tabs, activeId, saveNow]);
  useEffect(() => {
    window.addEventListener('beforeunload', saveNow);
    window.addEventListener('pagehide', saveNow);
    // An update restart brings the tabs back whatever the setting says.
    onBeforeRestart(() => {
      saveNow();
      storageSet('sq.tabs.force', true);
    });
    return () => {
      window.removeEventListener('beforeunload', saveNow);
      window.removeEventListener('pagehide', saveNow);
    };
  }, [saveNow]);

  const openDatabaseTab = useCallback(
    (path: string) => {
      setToolsOpen(false);
      const found = tabsRef.current.find((t) => t.kind === 'screen' && t.module === 'database' && (t.dbPath === path || !t.dbPath));
      const id = found?.id ?? databaseTabId(path);
      if (!found) commit(withTab(tabsRef.current, { id, kind: 'screen', module: 'database', dbPath: path, section: 'database' }));
      else if (!found.dbPath) commit(tabsRef.current.map((t) => (t.id === id ? { ...t, dbPath: path } : t)));
      setActiveId(id);
    },
    [commit, setActiveId],
  );

  const openAt = useCallback(
    async (path: string, create: boolean, stay = false) => {
      try {
        const d = await call<DbInfo>('open_database', { path, create });
        setDb(d);
        notify(`${d.name} is now the main database: ${d.games.toLocaleString()} games`, 'success');
        if (!stay) openDatabaseTab(d.path);
      } catch (e) {
        notify((e as Error).message, 'error');
      }
    },
    [notify, openDatabaseTab],
  );

  /** A folder from a dialog, or null; a dialog that fails says why. */
  const pick = useCallback(
    async (ask: () => Promise<string | null>) => {
      try {
        return await ask();
      } catch (e) {
        notify(`Could not show the folder dialog: ${(e as Error)?.message ?? String(e)}`, 'error');
        return null;
      }
    },
    [notify],
  );

  const openDatabase = useCallback(async () => {
    const path = await pick(() => pickFolder('Open a database folder'));
    if (path) await openAt(path, false);
  }, [openAt, pick]);

  const newDatabase = useCallback(async () => {
    const path = await pick(() => pickNewFolder('Create a new database', 'My games'));
    if (path) await openAt(path, true);
  }, [openAt, pick]);

  // Making a database the main one opens its tab: the tab in front decides which database is the main one.
  const switchDatabase = useCallback(async (path: string) => openDatabaseTab(path), [openDatabaseTab]);
  const forgetDatabase = useCallback(
    (path: string) => {
      setKnown((list) => forget(list, path));
      const tab = tabsRef.current.find((t) => t.kind === 'screen' && t.module === 'database' && t.dbPath === path);
      if (tab) closeTab(tab.id);
    },
    [closeTab],
  );
  const editDatabase = useCallback((path: string, change: { label?: string | null; kind?: DbKind }) => setKnown((list) => editKnown(list, path, change)), []);
  const addKnownDatabase = useCallback((info: DbInfo, defaults: { label?: string; kind?: DbKind } = {}) => {
    setKnown((list) => {
      const had = list.find((d) => d.path === info.path);
      const next = remember(list, info);
      return had?.label || had?.kind ? next : editKnown(next, info.path, defaults);
    });
  }, []);

  const openOwnDatabase = useCallback(
    async (kind: 'lichess' | 'mine') => {
      const existing = known.find((d) => d.kind === kind);
      if (existing) return openDatabaseTab(existing.path);
      const [label, folder] = kind === 'lichess' ? ['Lichess', 'lichess'] : ['My games', 'my-games'];
      try {
        const path = await call<string>('own_database_path', { name: folder });
        const d = await call<DbInfo>('open_database', { path, create: true });
        setDb(d);
        addKnownDatabase(d, { label, kind });
        openDatabaseTab(d.path);
      } catch (e) {
        notify(`Could not open ${label}: ${(e as Error).message}`, 'error');
      }
    },
    [known, addKnownDatabase, openDatabaseTab, notify],
  );

  const showInAnalysis = useCallback(
    (tab: PaneTab, sec?: SectionId) => {
      setPaneRequest((p) => ({ tab, n: (p?.n ?? 0) + 1 }));
      go('analysis', sec);
    },
    [go],
  );

  const flash = useCallback(
    async (what: string, text: string) => {
      try {
        await navigator.clipboard.writeText(text);
        notify(`${what} copied`, 'success');
      } catch {
        notify(`Could not copy the ${what.toLowerCase()}: the system refused access to the clipboard.`, 'error');
      }
    },
    [notify],
  );
  const copyPosition = useCallback(() => flash('Position', boardFen), [flash, boardFen]);
  const gamePgn = useCallback(
    () => boardLine.pgn ?? buildPgn({ header: boardLine.header, startFen: boardLine.startFen, moves: boardLine.moves }),
    [boardLine],
  );
  const copyGame = useCallback(() => flash('Game', gamePgn()), [flash, gamePgn]);
  const saveGame = useCallback(async () => {
    try {
      if (await saveText('game.pgn', gamePgn())) notify('Saved game.pgn', 'success');
    } catch (e) {
      notify((e as Error).message, 'error');
    }
  }, [gamePgn, notify]);

  /** Saves the game on the board into the database in the folder `path`. */
  const saveInto = useCallback(
    async (path: string) => {
      const target = known.find((d) => d.path === path);
      const tactic = !!target && kindOf(target) === 'tactics';
      try {
        const text = tactic ? tacticPgn(boardLine, boardFen) : gamePgn();
        const r = await call<ImportReport>('import_pgn_text_into', { path, name: 'game.pgn', text });
        const name = target ? nameOf(target) : r.database.name;
        if (r.games > 0) notify(tactic ? `Saved the position to ${name}` : `Saved to ${name}`, 'success');
        else if (r.duplicates > 0) notify(`That ${tactic ? 'position' : 'game'} is already in ${name}`, 'info');
        else notify('The game has no moves to save yet', 'error');
        setKnown((list) => remember(list, r.database));
        if (rawDb?.path === r.database.path) setDb(r.database);
      } catch (e) {
        notify((e as Error).message, 'error');
      }
    },
    [known, boardLine, boardFen, gamePgn, notify, rawDb?.path],
  );

  const [savePick, setSavePick] = useState(false);
  const saveToDatabase = useCallback(async () => {
    if (known.length === 0) {
      notify('Open or create a database first (Database > Open or New). Or save the game as a PGN file.', 'error');
    } else if (known.length === 1) {
      await saveInto(known[0].path);
    } else {
      // More than one: say which, so it never lands in the wrong one.
      setSavePick(true);
    }
  }, [known, notify, saveInto]);

  const loadText = useCallback(
    async (text: string): Promise<boolean> => {
      try {
        const got = await readPasted(text);
        loadLine({ ...got.line, imported: { tree: got.tree, notes: got.notes } });
        return true;
      } catch (e) {
        notify((e as Error).message, 'error');
        return false;
      }
    },
    [loadLine, notify],
  );
  const openText = useCallback(
    async (text: string, sec?: SectionId) => {
      try {
        const got = await readPasted(text);
        openGameTab({ ...got.line, imported: { tree: got.tree, notes: got.notes } }, { section: sec });
      } catch (e) {
        notify((e as Error).message, 'error');
      }
    },
    [notify, openGameTab],
  );
  const pasteFromClipboard = useCallback(
    async (sec?: SectionId) => {
      try {
        const text = await navigator.clipboard.readText();
        if (text.trim()) return await openText(text, sec);
      } catch {
        // The system asks first, or refuses: a box to paste into instead.
      }
      setPasteBox(sec ?? null);
    },
    [openText],
  );

  // Cmd/Ctrl+V anywhere that is not a text field opens what was pasted.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if ((e.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
      const text = e.clipboardData?.getData('text/plain') ?? '';
      if (!text.trim()) return;
      e.preventDefault();
      void openText(text, section ?? undefined);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [openText, section]);

  // Keyboard shortcuts. The app-wide ones are done here; the others go to
  // the screen that has the board (it says whether it used the key).
  const keys = useRef<(id: string) => boolean>(() => false);
  keys.current = (id: string) => {
    const at = (m: ModuleId, sec?: SectionId) => (go(m, sec), true);
    switch (id) {
      case 'nav.home':
        return at('home');
      case 'nav.play':
        return at('play', 'play');
      case 'nav.analyse':
        return at('analysis', 'analyse');
      case 'nav.prepare':
        return at('tactics', 'prepare');
      case 'nav.database':
        return at('database', 'database');
      case 'nav.settings':
        return at('settings');
      case 'help.shortcuts':
        go('settings');
        setTimeout(() => document.getElementById('shortcuts')?.scrollIntoView(), 60);
        return true;
      case 'db.open':
        return void openDatabase(), true;
      case 'db.new':
        return void newDatabase(), true;
      case 'game.save':
        return void saveGame(), true;
      case 'game.saveToDatabase':
        return void saveToDatabase(), true;
      case 'game.copy':
        return void copyGame(), true;
      case 'position.copy':
        return void copyPosition(), true;
      case 'db.search':
        return showInAnalysis('database', section ?? undefined), true;
      case 'game.review':
        return at('review', 'analyse');
      case 'notation.annotate':
        return setPref('annotate', !getPrefs().annotate), true;
      case 'tab.close':
        return activeRef.current === HOME_ID ? false : (closeTab(activeRef.current), true);
      case 'board.style':
        return openBoardSettings(), true;
      default: {
        const detail = { id, handled: false };
        window.dispatchEvent(new CustomEvent('sq-action', { detail }));
        return detail.handled;
      }
    }
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const combo = comboFromEvent(e);
      if (!combo) return;
      const typing = !!(e.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable="true"]');
      // Plain keys belong to the box being typed in.
      if (typing && !/^(Mod|Alt|Ctrl|Meta)\+/.test(combo)) return;
      const id = owner(combo);
      if (id && keys.current(id)) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const playFrom = useCallback(
    (fen: string, player: Color) => {
      setPlayRequest((r) => ({ fen, player, n: (r?.n ?? 0) + 1 }));
      go('play', 'play');
    },
    [go],
  );

  /** Whether a screen has a tab: only screens that are open are kept running. */
  const open = (m: ModuleId) => tabs.some((t) => t.kind === 'screen' && t.module === m);

  const shell: Shell = {
    paneRequest,
    playRequest,
    playFrom,
    openBuildBook,
    showInAnalysis,
    copyPosition,
    copyGame,
    saveGame,
    saveToDatabase,
    pasteFromClipboard,
    openText,
    loadText,
    known,
    switchDatabase,
    forgetDatabase,
    openDatabaseTab,
    openOwnDatabase,
    openRound,
    editDatabase,
    addKnownDatabase,
    info,
    db,
    setDb,
    go,
    goSoon,
    boardLine,
    boardFen,
    setBoardFen,
    setBoardLine,
    openInAnalysis,
    openGameFrom,
    openChangelog,
    notify,
    openDatabase,
    newDatabase,
    theme,
    setTheme,
    openBoardSettings,
    backendError,
    dbError,
  };

  return (
    <div className="app">
      <WorkBar />
      {phone ? (
        <PhoneBar shell={shell} module={module} section={section} onTools={() => setToolsOpen(true)} />
      ) : (
        <TopBar
          shell={shell}
          module={module}
          section={section}
          soon={soon}
          tabBar={
            <TabBar
              shell={shell}
              tabs={tabs}
              activeId={activeTab.id}
              onActivate={setActiveId}
              onClose={closeTab}
              onMove={moveTabTo}
              previews
            />
          }
        />
      )}

      <main className="main">
        {backendError && (
          <div className="banner error">
            {inNativeApp
              ? `The chess engine could not start: ${backendError}`
              : 'This browser preview has no chess service to talk to. Start it with `sq serve`; the page reconnects by itself.'}
          </div>
        )}
        {(updates.ready || updates.app || dueContent > 0) && module !== 'settings' && !(updates.ready && !updates.app && dueContent === 0 && laterVersion === updates.ready.version) && (
          <div className="banner info">
            {updates.busy?.id === 'app'
              ? 'Installing the update to 4Knights…'
              : updates.ready
                ? `4Knights ${updates.ready.version} is installed. Restart to start using it; your tabs come back.`
                : updates.app
                  ? `4Knights ${updates.app.version} is available.`
                  : `${dueContent} content update${dueContent === 1 ? '' : 's'} available.`}{' '}
            {updates.ready && !updates.busy && (
              <button className="link" onClick={() => void restartApp().catch(() => go('settings'))}>
                Restart now
              </button>
            )}
            {!updates.ready && updates.app && !updates.busy && (
              <button className="link" onClick={() => void installAppUpdate().catch(() => go('settings'))}>
                Install
              </button>
            )}{' '}
            {updates.ready && !updates.app && dueContent === 0 ? (
              <button className="link" onClick={() => setLaterVersion(updates.ready!.version)}>
                Later
              </button>
            ) : (
              <button className="link" onClick={() => go('settings')}>
                {updates.app ? 'Details' : 'Review'}
              </button>
            )}
          </div>
        )}
        <section hidden={module !== 'home'} className="module">
          <ErrorBoundary name="Home">
            <Home shell={shell} />
          </ErrorBoundary>
        </section>
        {open('database') && (
        <section hidden={module !== 'database'} className="module">
          <ErrorBoundary name="Database">
            <DatabaseView shell={shell} />
          </ErrorBoundary>
        </section>
        )}
        {tabs
          .filter((t) => t.kind === 'game')
          .map((t) => (
            <section key={t.id} hidden={activeTab.id !== t.id} className="module">
              <ErrorBoundary name="Analysis">
                <Analysis
                  shell={shell}
                  line={t.line!}
                  version={t.version ?? 1}
                  active={activeTab.id === t.id}
                  list={t.list}
                  onStepList={(d) => void stepList(t.id, d)}
                  round={t.round}
                  onMoveInRound={(to) => void moveInRound(t.id, to)}
                  onSnapshot={(snap) => snapshotOf(t.id, snap)}
                />
              </ErrorBoundary>
            </section>
          ))}
        {open('play') && (
        <section hidden={module !== 'play'} className="module">
          <ErrorBoundary name="Play">
            <Play shell={shell} active={module === 'play'} />
          </ErrorBoundary>
        </section>
        )}
        {open('online') && (
        <section hidden={module !== 'online'} className="module">
          <ErrorBoundary name="Online">
            <Online shell={shell} active={module === 'online'} />
          </ErrorBoundary>
        </section>
        )}
        {open('review') && (
        <section hidden={module !== 'review'} className="module">
          <ErrorBoundary name="review">
            <Review shell={shell} active={module === 'review'} />
          </ErrorBoundary>
        </section>
        )}
        {open('print') && (
        <section hidden={module !== 'print'} className="module">
          <ErrorBoundary name="print">
            <Print shell={shell} />
          </ErrorBoundary>
        </section>
        )}
        {open('export') && (
        <section hidden={module !== 'export'} className="module">
          <ErrorBoundary name="export">
            <Export shell={shell} />
          </ErrorBoundary>
        </section>
        )}
        {open('prepare') && (
        <section hidden={module !== 'prepare'} className="module">
          <ErrorBoundary name="prepare">
            <Prepare shell={shell} />
          </ErrorBoundary>
        </section>
        )}
        {open('repertoire') && (
        <section hidden={module !== 'repertoire'} className="module">
          <ErrorBoundary name="repertoire">
            <Repertoire shell={shell} />
          </ErrorBoundary>
        </section>
        )}
        {open('trainer') && (
        <section hidden={module !== 'trainer'} className="module">
          <ErrorBoundary name="trainer">
            <Trainer shell={shell} active={module === 'trainer'} />
          </ErrorBoundary>
        </section>
        )}
        {open('lichess') && (
        <section hidden={module !== 'lichess'} className="module">
          <ErrorBoundary name="lichess">
            <Lichess shell={shell} />
          </ErrorBoundary>
        </section>
        )}
        {open('broadcasts') && (
        <section hidden={module !== 'broadcasts'} className="module">
          <ErrorBoundary name="broadcasts">
            <Broadcasts shell={shell} active={module === 'broadcasts'} />
          </ErrorBoundary>
        </section>
        )}
        {open('deep') && (
        <section hidden={module !== 'deep'} className="module">
          <ErrorBoundary name="deep">
            <Deep shell={shell} />
          </ErrorBoundary>
        </section>
        )}
        {open('cloud') && (
        <section hidden={module !== 'cloud'} className="module">
          <ErrorBoundary name="cloud">
            <CloudAnalysis shell={shell} active={module === 'cloud'} />
          </ErrorBoundary>
        </section>
        )}
        {open('tablebases') && (
        <section hidden={module !== 'tablebases'} className="module">
          <ErrorBoundary name="tablebases">
            <Tablebases shell={shell} active={module === 'tablebases'} />
          </ErrorBoundary>
        </section>
        )}
        {open('books') && (
        <section hidden={module !== 'books'} className="module">
          <ErrorBoundary name="books">
            <Books shell={shell} />
          </ErrorBoundary>
        </section>
        )}
        {open('eco') && (
        <section hidden={module !== 'eco'} className="module">
          <ErrorBoundary name="eco">
            <Eco shell={shell} />
          </ErrorBoundary>
        </section>
        )}
        {open('endgames') && (
        <section hidden={module !== 'endgames'} className="module">
          <ErrorBoundary name="endgames">
            <Endgames shell={shell} active={module === 'endgames'} />
          </ErrorBoundary>
        </section>
        )}
        {open('crowd') && (
        <section hidden={module !== 'crowd'} className="module">
          <ErrorBoundary name="crowd">
            <Crowd shell={shell} active={module === 'crowd'} />
          </ErrorBoundary>
        </section>
        )}
        {open('manager') && (
        <section hidden={module !== 'manager'} className="module">
          <ErrorBoundary name="manager">
            <Manager shell={shell} />
          </ErrorBoundary>
        </section>
        )}
        {open('reference') && (
        <section hidden={module !== 'reference'} className="module">
          <ErrorBoundary name="reference">
            <Reference shell={shell} />
          </ErrorBoundary>
        </section>
        )}
        {open('motifs') && (
        <section hidden={module !== 'motifs'} className="module">
          <ErrorBoundary name="motifs">
            <Motifs shell={shell} />
          </ErrorBoundary>
        </section>
        )}
        {open('players') && (
        <section hidden={module !== 'players'} className="module">
          <ErrorBoundary name="players">
            <Players shell={shell} />
          </ErrorBoundary>
        </section>
        )}
        {open('tournaments') && (
        <section hidden={module !== 'tournaments'} className="module">
          <ErrorBoundary name="tournaments">
            <Tournaments shell={shell} />
          </ErrorBoundary>
        </section>
        )}
        {open('stats') && (
        <section hidden={module !== 'stats'} className="module">
          <ErrorBoundary name="stats">
            <Stats shell={shell} active={module === 'stats'} />
          </ErrorBoundary>
        </section>
        )}
        {open('openings') && (
        <section hidden={module !== 'openings'} className="module">
          <ErrorBoundary name="openings">
            <Openings shell={shell} />
          </ErrorBoundary>
        </section>
        )}
        {open('match') && (
        <section hidden={module !== 'match'} className="module">
          <ErrorBoundary name="match">
            <Match shell={shell} />
          </ErrorBoundary>
        </section>
        )}
        {open('engines') && (
        <section hidden={module !== 'engines'} className="module">
          <ErrorBoundary name="Engines">
            <Engines shell={shell} />
          </ErrorBoundary>
        </section>
        )}
        {open('settings') && (
        <section hidden={module !== 'settings'} className="module">
          <ErrorBoundary name="Settings">
            <Settings shell={shell} />
          </ErrorBoundary>
        </section>
        )}
        {open('soon') && (
        <section hidden={module !== 'soon'} className="module">
          <ErrorBoundary name="Planned feature">
            <Soon shell={shell} feature={soon} />
          </ErrorBoundary>
        </section>
        )}
        {open('tactics') && (
        <section hidden={module !== 'tactics'} className="module">
          <ErrorBoundary name="Tactics">
            <Tactics shell={shell} active={module === 'tactics'} />
          </ErrorBoundary>
        </section>
        )}
      </main>

      {changelogOpen && <Changelog version={info?.version ?? ''} onClose={() => setChangelogOpen(false)} />}
      {savePick && (
        <SaveToDialog
          shell={shell}
          onClose={() => setSavePick(false)}
          onPick={(path) => {
            setSavePick(false);
            void saveInto(path);
          }}
        />
      )}
      {buildOpen && <BuildBook shell={shell} onClose={() => setBuildOpen(false)} />}
      {pasteBox !== false && (
        <PasteDialog
          onClose={() => setPasteBox(false)}
          onOpen={(text) => {
            const sec = pasteBox ?? undefined;
            setPasteBox(false);
            void openText(text, sec);
          }}
        />
      )}
      {phone && <PhoneTabs shell={shell} module={module} section={section} onTools={() => setToolsOpen(true)} />}
      {phone && toolsOpen && section && (
        <ToolsSheet shell={shell} section={section} soon={soon} module={module} onClose={() => setToolsOpen(false)} />
      )}

      {boardSettingsOpen && (
        <BoardSettings prefs={boardPrefs} onChange={setBoardPrefs} onClose={closeBoardSettings} />
      )}

      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            {t.text}
          </div>
        ))}
      </div>
    </div>
  );
}
