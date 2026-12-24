// Application shell: sidebar navigation, shared state (open database,
// analysis line), notifications and theme.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { reconcileEngines } from './engines';
import { call, onWebsite, inDesktopApp, inMobileApp, inNativeApp, isMobile, pickFolder, pickNewFolder, saveText } from './api';
import { applyBoardPrefs, type BoardPrefs, loadBoardPrefs } from './boardTheme';
import { START_FEN, storageGet, storageSet } from './chess';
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
import { OnlineGames } from './modules/OnlineGames';
import { Openings } from './modules/Openings';
import { Opponent } from './modules/Opponent';
import { Players } from './modules/Players';
import { Books } from './modules/Books';
import { Deep } from './modules/Deep';
import { Eco } from './modules/Eco';
import { Endgames } from './modules/Endgames';
import { Middlegame } from './modules/Middlegame';
import { Mistakes } from './modules/Mistakes';
import { Lichess } from './modules/Lichess';
import { CloudAnalysis, Crowd, Tablebases } from './modules/Lookups';
import { Browse } from './modules/Browse';
import { Cleanup } from './modules/Cleanup';
import { Manager } from './modules/Manager';
import { Motifs } from './modules/Motifs';
import { Reference } from './modules/Reference';

import { moveSaved, type Notes } from './annotations';
import type { Details } from './shell/details';
import { Replay } from './modules/Replay';
import { Print } from './modules/Print';
import { Prepare } from './modules/Prepare';
import { Repertoire } from './modules/Repertoire';
import { Review } from './modules/Review';
import { Stats } from './modules/Stats';
import { Tournaments } from './modules/Tournaments';
import { Weekly } from './modules/Weekly';
import { Trainer } from './modules/Trainer';
import { Broadcasts } from './modules/Broadcasts';
import { Settings } from './modules/Settings';
import { NewGame } from './modules/NewGame';
import { screenInfo } from './shell/screens';
import type { ModuleId } from './shell/modules';
import { ribbonFor, type Now } from './shell/ribbon';
import { SECTIONS, sectionOf, type SectionId } from './shell/sections';
import { roundTabOf, withTabAfter, lastGameTab, afterClose, asksForTab, backFrom, boardToReuse, HOME_ID, openPlace, wentBack, type Place, homeTab, indexInList, movedTabs, moveTab, newGameId, renumberedTabs, restoreTabs, roundIndexOf, saveTabs, stepIndex, tabTitle, unsaved, withSnapshot, withTab, withoutTab, type GameList, type GameListSeed, type RoundList, type Snapshot, type Tab } from './shell/tabs';
import { accountServer } from './shell/cloud/account';
import { CloudServer, serviceOf } from './shell/cloud/server';
import { People } from './modules/People';
import { Bars } from './components/Bars';
import { RestartNotice } from './components/RestartNotice';
import { useServerWatch } from './shell/serverWatch';
import { fetchGames, fetchTour, type RoundGame } from './shell/broadcasts';
import { followGame, mainline, movesOf, type GTree } from './shell/gametree';
import { lineOfGame } from './shell/storedGame';
import { buildTreePgn } from './shell/pgn';
import { isBusy, openInTurn } from './shell/mainDb';
import { cleanName, edit as editKnown, folderOf, forget, kindOf, loadKnown, moved as movedKnown, named, nameOf, remember, type DbKind, type KnownDb } from './shell/databases';
import { tacticPgn } from './shell/tactic';
import { Modal } from './components/Modal';
import { SaveToDialog } from './components/SaveToDialog';
import { AddGames, type RepGames } from './components/AddGames';
import { SaveGames, type SaveReason } from './components/SaveGames';
import { AskParts, askedParts } from './components/Parts';
import { loadSaved, save as keepChanges } from './annotations';
import { notesKey } from './shell/storedGame';
import { buildPgn } from './shell/pgn';
import { readPasted } from './shell/paste';
import { readRoundGame } from './shell/roundGame';
import { keepTries, triesOf } from './shell/roundTries';
import { watchRound } from './shell/liveRound';
import type { PaneTab } from './shell/pane';
import { PasteDialog } from './components/PasteDialog';
import { BuildBook } from './components/BuildBook';
import { WorkBar } from './components/WorkBar';
import { RecoveryCode } from './components/RecoveryCode';
import { OpenShared } from './components/ShareDatabase';
import { readLink, shareMoved } from './shell/cloud/share';
import { ShareLink, type Shareable } from './components/ShareLink';
import { broadcastLink, gameLink, positionLink, readLinked, unpack, type Linked } from './shell/links';
import { fetchOnlineGame, lineOfOnlineGame } from './shell/onlineGame';
import { onlineAsk } from './shell/onlineAsk';
import { changed as syncSoon, moved as databaseMoved, startSyncing, useAccount } from './shell/cloud/account';
import { comboFromEvent, owner } from './shortcuts';
import { useMailWatch } from './shell/mailWatch';
import { getPrefs, setPref, usePref } from './shell/prefs';
import { DatabaseView } from './modules/Database';
import { Correspondence } from './modules/Correspondence';
import { Home } from './modules/Home';
import { Online } from './modules/Online';
import { Play } from './modules/Play';
import { Tactics } from './modules/Tactics';
import type { GameMarks, MarkChange } from './shell/marks';
import type { Color, DbInfo, GameJson, GameUpdated, ImportReport, Info, Line, SearchReport } from './types';

export type { ModuleId } from './shell/modules';
/** The detail of a `sq-game-changed` event. */
export interface ChangedGame {
  oldId: number;
  game: GameJson;
}
/** Which games to show on the Database screen; what is left out is not asked for. */
export interface GamesWanted {
  player?: string;
  event?: string;
  site?: string;
  label?: string;
}
/** Sent as `sq-players-renamed` when what is known about these games (names, stars, tags) was changed. */
export interface RenamedGames {
  path: string;
  ids: Set<number>;
}
/** A change to the moves and notes of a game. */
export type GameChange = (g: { tree: GTree; notes: Notes }) => { tree: GTree; notes: Notes };
export type Theme = 'system' | 'light' | 'dark';

export interface Toast {
  id: number;
  kind: 'info' | 'error' | 'success';
  text: string;
  /** A button in the message, such as Undo. */
  action?: { label: string; run: () => void };
}

/** A broadcast round and its games, as the Broadcasts screen hands them over. */
export type RoundSource = Pick<RoundList, 'tourId' | 'tourName' | 'roundId' | 'roundName' | 'rounds' | 'games'>;

export interface Shell {
  info: Info | null;
  db: DbInfo | null;
  /** Takes in the summary of a database after games were added to it. */
  setDb: (db: DbInfo) => void;
  /** The name of the database in front while it cannot open because another is still busy. */
  waitingFor: string | null;
  /** Opens a screen; `section` says which section's tools to show with it. */
  go: (module: ModuleId, section?: SectionId) => void;
  /** The game or line on the analysis board, for the screens that work on it. */
  boardLine: Line;
  /** The position shown on the analysis board. */
  boardFen: string;
  /** What the tools of a screen depend on (see ribbon.ts). */
  now: Now;
  /** Says whether a screen has a game on it, being played or over. */
  setGameOn: (module: ModuleId, on: boolean) => void;
  setBoardFen: (fen: string) => void;
  setBoardLine: (line: Line) => void;
  /** Opens a section at the screen last used in it, or at its first one when it is in front already. */
  openSection: (section: SectionId) => void;
  /** Goes back to where the tab in front was before; null when there is nowhere to go. */
  back: { label: string; go: () => void } | null;
  /** Opens a game or line on the board: in place of the game there, or in a new tab (see `boardToReuse`). */
  openInAnalysis: (line: Line) => void;
  /** Puts a game on the board and stays on the screen in front, which works on that game. */
  loadLine: (line: Line) => void;
  /** Opens a database game on a board that steps through the games of `seed.query` (the search it was found by). */
  openGameFrom: (id: number, seed: GameListSeed) => Promise<void>;
  /** Opens game `index` of a broadcast round on a board that steps through the round's games. */
  openRound: (src: RoundSource, index: number) => Promise<void>;
  /** The tournament a board asked the Broadcasts screen to show; `n` changes with every request. */
  tourRequest: { tour: string; round: string; n: number } | null;
  /** Shows the changelog. */
  openChangelog: () => void;
  /** Opens the analysis board with one of its panes in front (the engine, the database...). */
  showInAnalysis: (tab: PaneTab, section?: SectionId) => void;
  /** Starts a game against the engine from a position, with the person on `player`'s side. */
  playFrom: (fen: string, player: Color) => void;
  /** The game asked for with `playFrom`; `n` changes with every request. */
  playRequest: { fen: string; player: Color; n: number } | null;
  /** Shows the game in its tab (or in a new one, if that was closed), after its first `ply` half-moves when given. */
  showMove: (line: Line, ply?: number) => void;
  /** Shows the game in its tab and changes it there, as if the user had (so it can be undone). */
  changeGame: (line: Line, change: GameChange) => void;
  /** The change asked for with `changeGame`; `n` changes with every request. */
  changeRequest: { change: GameChange; n: number } | null;
  /** The move asked for with `showMove`; `n` changes with every request. */
  moveRequest: { ply: number; n: number } | null;
  /** A pane asked for with `showInAnalysis`; `n` changes with every request. */
  paneRequest: { tab: PaneTab; n: number } | null;
  /** Opens the window that builds an opening book from the main database. */
  openBuildBook: () => void;
  copyPosition: () => Promise<void>;
  copyGame: () => Promise<void>;
  saveGame: () => Promise<void>;
  /** Saves the changes to a database game on the board; any other game (or this one too, `asNew`) is added to a database. */
  saveToDatabase: (asNew?: boolean) => Promise<void>;
  /** Changes the name of a database and its folder. Where it is now, or null if that failed (the reason has been shown). */
  renameDatabase: (path: string, name: string) => Promise<string | null>;
  /** Changes the players, event, date and so on of a stored game. Whether that worked. */
  saveDetails: (path: string, id: number, d: Details) => Promise<boolean>;
  /** Deletes games, with a message that can undo it. Whether that worked. */
  deleteGames: (path: string, ids: number[]) => Promise<boolean>;
  /** Changes the stars and tags of games, with a message that can undo it. Whether that worked. */
  markGames: (path: string, ids: number[], change: MarkChange) => Promise<boolean>;
  /** Tells the app that stars or tags were changed; `before` is what those games had. */
  marksChanged: (path: string, before: GameMarks[], said: string) => void;
  /** Opens the main database on these games. */
  showGames: (wanted: GamesWanted) => void;
  /** The games asked for with `showGames`; `n` changes with every request. */
  gamesRequest: { wanted: GamesWanted; n: number } | null;
  /** Opens a player's record or a tournament's table. */
  showName: (kind: 'player' | 'event', name: string) => void;
  /** The name asked for with `showName`; `n` changes with every request. */
  nameRequest: { kind: 'player' | 'event'; name: string; n: number } | null;
  /** Brings back every deleted game of a database. */
  restoreGames: (path: string) => Promise<void>;
  /** Tells the app that stored games of a database were changed. */
  databaseChanged: (d: DbInfo) => void;
  /** Tells the app that a stored game was changed; `oldId` is the number it had. */
  gameChanged: (oldId: number, r: GameUpdated) => void;
  /** Changes with every change to stored games. */
  gamesVersion: number;
  /** Opens what is on the clipboard (a FEN or a PGN) on the analysis board; asks for it in a box when the system will not hand it over. */
  pasteFromClipboard: (section?: SectionId) => Promise<void>;
  /** Opens FEN or PGN text on the analysis board. */
  openText: (text: string, section?: SectionId) => Promise<void>;
  /** Same, but stays on the screen: for the screens that work on the game on the board. */
  loadText: (text: string) => Promise<boolean>;
  /** Opens one group of the settings. */
  openSettings: (group: 'account') => void;
  settingsRequest: { group: 'account'; n: number } | null;
  /** The databases known on this device; the open one is the main database. */
  known: KnownDb[];
  /** Makes another known database the main one (the search, the opening tree and the games list read it). */
  switchDatabase: (path: string) => Promise<void>;
  forgetDatabase: (path: string) => void;
  /** Opens the screen of a database (and makes it the main database while that is in front). */
  openDatabaseTab: (path: string) => void;
  /** Changes the name and kind (so the icon) of a known database. A null name goes back to the default one. */
  editDatabase: (path: string, change: { label?: string | null; kind?: DbKind }) => void;
  /** Opens the database of games played on Lichess, or the user's own games; it is made the first time. */
  openOwnDatabase: (kind: 'lichess' | 'mine') => Promise<void>;
  /** Adds a database to the list of known ones, with a name and kind for it if it has none yet. */
  addKnownDatabase: (info: DbInfo, defaults?: { label?: string; kind?: DbKind }) => void;
  notify: (text: string, kind?: Toast['kind'], action?: Toast['action']) => void;
  openDatabase: () => Promise<void>;
  newDatabase: () => Promise<void>;
  /** Asks for the link of a database somebody shared, and opens it. */
  openShared: () => void;
  /** Offers links to the game and the position on the board. */
  share: () => void;
  shareLink: (title: string, ways: Shareable[]) => void;
  /** Opens what a link is about. */
  openLinked: (link: Linked) => Promise<void>;
  /** Puts a game on the board and has it reviewed. */
  reviewGame: (line: Line) => void;
  /** Asks how games go into the repertoire: the side, up to which move, which branches. */
  toRepertoire: (from: RepGames) => void;
  theme: Theme;
  setTheme: (t: Theme) => void;
  /** Opens the board picker. */
  openBoardSettings: () => void;
  setBoardPrefs: (p: BoardPrefs) => void;
  /** Why the chess backend cannot be reached, or null. Shown in Settings only. */
  backendError: string | null;
  /** On phones: why the app's games database could not be opened. */
  dbError: string | null;
}

/** The number of requests from one screen to another so far. */
let requests = 0;

const SCREENS: ModuleId[] = ['home', 'database', 'analysis', 'play', 'online', 'correspondence', 'people', 'tactics', 'engines', 'settings', 'review', 'print', 'export', 'prepare', 'opponent', 'onlinegames', 'repertoire', 'trainer', 'players', 'tournaments', 'stats', 'openings', 'match', 'lichess', 'broadcasts', 'deep', 'cloud', 'tablebases', 'books', 'eco', 'endgames', 'mistakes', 'middlegame', 'crowd', 'replay', 'manager', 'cleanup', 'browse', 'weekly', 'reference', 'motifs', 'newgame'];

/** What a tab's board shows, as the game on "the board" for the screens that work on it. */
function lineOfSnapshot(s: Snapshot): Line {
  return {
    startFen: s.startFen,
    moves: movesOf(s.tree, mainline(s.tree)),
    header: s.header,
    title: s.title,
    pgn: buildTreePgn({ header: s.header, startFen: s.startFen, tree: s.tree, notes: s.notes }),
    imported: { tree: s.tree, notes: s.notes },
    dbPath: s.dbPath,
    origin: s.origin,
  };
}

/** A game of a list, at what the search behind the list looked for. */
async function lineFound(g: GameJson, seed: GameListSeed): Promise<Line> {
  const line = lineOfGame(g, seed.fen);
  if (seed.fen || !seed.query.pattern) return line;
  const at = await call<{ ply: number | null }>('pattern_at', { id: g.header.id, pattern: seed.query.pattern }).catch(() => null);
  return at?.ply ? { ...line, cur: Math.min(at.ply, g.moves.length) } : line;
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

/** Whether a dialog is on the screen: keys and pastes are not for the page behind it then. */
const dialogOpen = () => [...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].some((d) => d.getClientRects().length > 0);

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
  /** The screens that are kept running, in front or not: moving on from one must not end a game played there. */
  const alive = useRef(new Set(initial.tabs.flatMap((t) => t.module ?? [])));
  /** Whether the click being handled asks for a new tab. */
  const tabClick = useRef(false);
  useEffect(() => {
    const mac = /Mac|iP(hone|ad|od)/.test(navigator.userAgent);
    const onClick = (e: MouseEvent) => {
      tabClick.current = asksForTab(e, mac);
      if (tabClick.current) setTimeout(() => (tabClick.current = false), 0);
    };
    window.addEventListener('click', onClick, true);
    return () => window.removeEventListener('click', onClick, true);
  }, []);
  const inNewTab = useCallback(() => !phoneRef.current && (getPrefs().newTabs || tabClick.current), []);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [boardLine, setBoardLine] = useState<Line>(() => {
    // The last game of the tabs that came back, for the screens that work on
    // "the game on the board" before its tab is shown again.
    const t = lastGameTab(initial.tabs, null);
    return (t && (t.snap ? lineOfSnapshot(t.snap) : t.line)) || { startFen: START_FEN, moves: [] };
  });
  const [boardFen, setBoardFen] = useState(START_FEN);
  const [games, setGames] = useState<Now['games']>({});
  const setGameOn = useCallback((m: ModuleId, on: boolean) => setGames((g) => (!!g[m] === on ? g : { ...g, [m]: on })), []);
  const phone = usePhone();
  const [dbError, setDbError] = useState<string | null>(null);
  const [info, setInfo] = useState<Info | null>(null);
  const [rawDb, setDb] = useState<DbInfo | null>(null);
  /** The only way a database becomes the main one after the start. */
  const [openMain] = useState(() => openInTurn((path, create) => call<DbInfo>('open_database', { path, create }), setDb));
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [theme, setTheme] = useState<Theme>(() => {
    // Anything else stored (an older or damaged value) would leave no
    // theme button lit and no theme applied.
    const stored = storageGet<unknown>('sq.theme', 'system');
    return stored === 'light' || stored === 'dark' ? stored : 'system';
  });
  const [backendError, setBackendError] = useState<string | null>(null);
  const account = useAccount();
  const [laterCloud, setLaterCloud] = useState(false);
  const [boardPrefs, setBoardPrefs] = useState<BoardPrefs>(loadBoardPrefs);
  const [boardSettingsOpen, setBoardSettingsOpen] = useState(false);
  const [askParts] = useState(() => inNativeApp && !askedParts());
  const [paneRequest, setPaneRequest] = useState<{ tab: PaneTab; n: number } | null>(null);
  const [moveRequest, setMoveRequest] = useState<{ ply: number; n: number } | null>(null);
  const [changeRequest, setChangeRequest] = useState<{ change: GameChange; n: number } | null>(null);
  const [playRequest, setPlayRequest] = useState<{ fen: string; player: Color; n: number } | null>(null);
  /** The link of a shared database to open; '' asks for one. */
  const [sharedLink, setSharedLink] = useState<string | null>(null);
  const [sharing, setSharing] = useState<{ title: string; ways: Shareable[] } | null>(null);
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

  const notify = useCallback((text: string, kind: Toast['kind'] = 'info', action?: Toast['action']) => {
    const id = ++toastId;
    // The same thing said again takes the place of the first: a double tap is not two messages.
    setToasts((t) => [...t.filter((x) => x.text !== text || x.kind !== kind).slice(-3), { id, kind, text, action }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), action ? 10_000 : kind === 'error' ? 7000 : 3500);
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
        // The website opens the one used last on any device that has one.
        const last = storageGet<string | null>('sq.lastdb', null) ?? (onWebsite ? (loadKnown()[0]?.path ?? null) : null);
        if (!d && last && (!isMobile || onWebsite)) {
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
        if (!inNativeApp && !onWebsite) retry = window.setTimeout(start, 3000);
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

  const feel = usePref('feel');
  useEffect(() => {
    document.documentElement.dataset.feel = feel;
  }, [feel]);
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

  /** The question about saving that is on screen: about which tabs, and what to do with the answer. */
  const [asking, setAsking] = useState<{ ids: string[]; reason: SaveReason; done: (answer: 'saved' | 'left' | 'stay') => void } | null>(null);
  const askingNow = useRef(false);

  /** Lets go of what is unsaved in a tab, just before the tab closes or shows another game; Undo opens it again. */
  const letGo = useCallback(
    (id: string) => {
      const at = tabsRef.current.findIndex((x) => x.id === id);
      const left = tabsRef.current[at];
      const what = left && unsaved(left);
      if (!what) return;
      // Not to come back with the broadcast game either.
      if (left.round) keepTries(left.round.key, null);
      const key = what === 'changes' ? notesKey(left.snap?.dbPath, left.snap?.header?.id) : null;
      const kept = key ? loadSaved(key) : null;
      if (key) keepChanges(key, null);
      notify(what === 'changes' ? 'The changes were not saved.' : 'The game was not saved.', 'info', {
        label: 'Undo',
        run: () => {
          if (key && kept) keepChanges(key, kept);
          const line = left.snap ? { ...lineOfSnapshot(left.snap), cur: left.snap.cur, orientation: left.snap.orientation } : left.line;
          const back: Tab = { ...left, id: newGameId(), line, version: 1 };
          const next = tabsRef.current.slice();
          next.splice(Math.max(1, Math.min(at, next.length)), 0, back);
          commit(next);
          setActiveId(back.id);
        },
      });
    },
    [commit, notify, setActiveId],
  );

  /**
   * Asks whether to save what is unsaved in the tabs `ids`. Null when they are
   * to stay; else they may go, and what is returned is called as they do.
   */
  const askToSave = useCallback(
    (ids: string[], reason: SaveReason): Promise<(() => void) | null> => {
      const some = tabsRef.current.filter((t) => ids.includes(t.id) && unsaved(t)).map((t) => t.id);
      if (!some.length || !getPrefs().askToSave) return Promise.resolve(() => undefined);
      if (askingNow.current) return Promise.resolve(null);
      askingNow.current = true;
      return new Promise((resolve) => {
        setAsking({
          ids: some,
          reason,
          done: (answer) => {
            askingNow.current = false;
            setAsking(null);
            resolve(answer === 'stay' ? null : () => answer === 'left' && reason !== 'quit' && some.forEach(letGo));
          },
        });
      });
    },
    [letGo],
  );
  /** Does `then` once another game may take the place of the one in `t`. */
  const whenFree = useCallback(
    (t: Tab | null | undefined, then: () => void) => {
      if (!t || !unsaved(t)) return then();
      void askToSave([t.id], 'replace').then((leave) => {
        if (!leave) return;
        leave();
        then();
      });
    },
    [askToSave],
  );

  /** Shows a game or line on the board: in place of the game there when that loses nothing, else in a new tab. */
  const openGameTab = useCallback(
    (l: Line, opts: { list?: GameList; round?: RoundList; section?: SectionId; newTab?: boolean; then?: () => void } = {}) => {
      const section = opts.section ?? 'analyse';
      // A phone has no tab strip to close tabs from: its one board is reused.
      const existing = phoneRef.current
        ? lastGameTab(tabsRef.current, boardTab.current)
        : (opts.newTab ?? inNewTab())
          ? null
          : boardToReuse(tabsRef.current, boardTab.current);
      whenFree(existing, () => {
        const here = activeRef.current;
        if (existing) {
          const from = here === existing.id ? existing.from : here;
          commit(tabsRef.current.map((t) => (t.id === existing.id ? { ...t, line: l, version: (t.version ?? 0) + 1, snap: undefined, list: opts.list, round: opts.round, section, own: l.own, saved: undefined, from } : t)));
          setActiveId(existing.id);
          boardTab.current = existing.id;
        } else {
          const id = newGameId();
          commit(withTab(tabsRef.current, { id, kind: 'game', line: l, version: 1, list: opts.list, round: opts.round, section, own: l.own, from: here }));
          setActiveId(id);
          boardTab.current = id;
        }
        setBoard(l);
        setToolsOpen(false);
        opts.then?.();
      });
    },
    [commit, inNewTab, setActiveId, setBoard, whenFree],
  );

  /** Opens a screen in the tab in front, or in one of its own (see `openPlace`). */
  const openScreen = useCallback(
    (place: Place) => {
      const r = openPlace(tabsRef.current, activeRef.current, place, inNewTab());
      alive.current.add(place.module);
      commit(r.tabs);
      setActiveId(r.active);
    },
    [commit, inNewTab, setActiveId],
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
      // The Database screen is another one for each database.
      const dbPath = m === 'database' ? (dbPathRef.current ?? undefined) : undefined;
      // Settings have no section; a screen keeps the one it was opened from.
      const open = tabsRef.current.find((t) => t.kind === 'screen' && t.module === m);
      openScreen({ module: m, dbPath, section: m === 'settings' ? null : (sec ?? open?.section ?? sectionOf(m)) });
    },
    [commit, openGameTab, openScreen, setActiveId],
  );
  const mailScreen = useRef(false);
  mailScreen.current = module === 'correspondence';
  useMailWatch(
    useCallback((text) => {
      // Its own screen shows it already.
      if (!mailScreen.current) notify(text, 'info', { label: 'Look', run: () => go('correspondence', 'play') });
    }, [go, notify]),
  );

  useServerWatch(useCallback((text) => notify(text, 'info', { label: 'Look', run: () => go('people', 'play') }), [go, notify]));

  // Where each section was last, to come back to; a game being played there goes on meanwhile.
  const lastIn = useRef<Partial<Record<SectionId, ModuleId>>>({});
  useEffect(() => {
    if (section) lastIn.current[section] = module;
  }, [section, module]);
  const openSection = useCallback(
    (id: SectionId) => {
      const start = SECTIONS.find((x) => x.id === id)!.start;
      const t = tabsRef.current.find((x) => x.id === activeRef.current);
      const here = t?.kind === 'game' ? (t.section ?? 'analyse') : (t?.section ?? null);
      const last = lastIn.current[id];
      go(here !== id && last && (last === 'analysis' || alive.current.has(last)) ? last : start, id);
    },
    [go],
  );

  const backTo = backFrom(tabs, activeTab.id);
  const goBack = useCallback(() => {
    const to = backFrom(tabsRef.current, activeRef.current);
    if (!to) return false;
    if ('tab' in to) setActiveId(to.tab);
    else {
      alive.current.add(to.place.module);
      commit(wentBack(tabsRef.current, activeRef.current));
    }
    return true;
  }, [commit, setActiveId]);

  /** Puts a game on "the board" without leaving the screen (the screens that work on the game there replace it). */
  const loadLine = useCallback(
    (l: Line) => {
      const g = phoneRef.current ? lastGameTab(tabsRef.current, boardTab.current) : boardToReuse(tabsRef.current, boardTab.current);
      whenFree(g, () => {
        if (g) {
          commit(tabsRef.current.map((t) => (t.id === g.id ? { ...t, line: l, version: (t.version ?? 0) + 1, snap: undefined, list: undefined, round: undefined, own: l.own, saved: undefined } : t)));
          boardTab.current = g.id;
        } else {
          const id = newGameId();
          commit(withTab(tabsRef.current, { id, kind: 'game', line: l, version: 1, section: 'analyse', own: l.own }));
          boardTab.current = id;
        }
        setBoard(l);
      });
    },
    [commit, setBoard, whenFree],
  );

  const openInAnalysis = useCallback((l: Line) => openGameTab(l), [openGameTab]);

  const showMove = useCallback(
    (l: Line, ply?: number, then?: () => void) => {
      const same = (moves: { uci: string }[]) => moves.length === l.moves.length && moves.every((m, i) => m.uci === l.moves[i].uci);
      const t = lastGameTab(tabsRef.current, boardTab.current);
      const shown = t && (t.snap ? lineOfSnapshot(t.snap) : t.line);
      if (shown && shown.startFen === l.startFen && same(shown.moves)) {
        setActiveId(t.id);
        if (ply !== undefined) setMoveRequest((r) => ({ ply, n: (r?.n ?? 0) + 1 }));
        then?.();
        return;
      }
      const cur = !ply ? 0 : l.imported ? (mainline(l.imported.tree)[ply - 1] ?? 0) : ply;
      openGameTab({ ...l, cur }, { then });
    },
    [openGameTab, setActiveId],
  );

  const reviewGame = useCallback((l: Line) => showMove(l, undefined, () => go('review', 'analyse')), [showMove, go]);

  const changeGame = useCallback(
    (l: Line, change: GameChange) => {
      // Once its board is there to take it, also when it had to be opened.
      showMove(l, undefined, () => window.setTimeout(() => setChangeRequest((r) => ({ change, n: (r?.n ?? 0) + 1 })), 60));
    },
    [showMove],
  );

  // A game opened from a list: the game, at the position searched for.
  const openSeq = useRef(0);
  const openGameFrom = useCallback(
    async (id: number, seed: GameListSeed) => {
      const seq = ++openSeq.current;
      // Asked now: the click is long over when the game has been read.
      const newTab = inNewTab();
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
        const dbPath = g.db_path;
        const list: GameList | undefined = all && index >= 0 ? { ...seed, dbPath, ids: all.ids, index, total: all.total } : undefined;
        if (all && index < 0) notify('This game is further down its search than the list reaches, so there is no next game.', 'info');
        openGameTab(await lineFound(g, seed), { newTab, list: list ?? (all ? undefined : { ...seed, dbPath, ids: null, index: -1, total: null }) });
        if (g.truncated) {
          notify(`Game ${id} has an unreadable or illegal move after move ${Math.floor(g.moves.length / 2) + 1}; it opens up to there.`, 'info');
        }
      } catch (e) {
        if (seq === openSeq.current) notify((e as Error).message, 'error');
      }
    },
    [inNewTab, notify, openGameTab],
  );

  const closeTab = useCallback(
    (id: string) => {
      if (id === HOME_ID) return;
      const before = tabsRef.current;
      const next = withoutTab(before, id);
      if (next.length === before.length) return;
      const target = afterClose(before, activeRef.current, id);
      const closed = before.find((t) => t.id === id)?.module;
      if (closed && !next.some((t) => t.module === closed)) alive.current.delete(closed);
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

  /** Closes a tab, asking first about what is not saved on it. */
  const askAndClose = useCallback(
    (id: string) => {
      const t = tabsRef.current.find((x) => x.id === id);
      if (!t || !unsaved(t) || !getPrefs().askToSave) return closeTab(id);
      // The board that is asked about is the one on screen.
      setActiveId(id);
      void askToSave([id], 'close').then((leave) => {
        if (!leave) return;
        leave();
        closeTab(id);
      });
    },
    [askToSave, closeTab, setActiveId],
  );

  const moveTabTo = useCallback((id: string, to: number) => commit(moveTab(tabsRef.current, id, to)), [commit]);

  const snapshotOf = useCallback(
    (id: string, snap: Snapshot) => {
      const t = tabsRef.current.find((x) => x.id === id);
      const o = t?.snap;
      if (!t) return;
      if (o && o.tree === snap.tree && o.notes === snap.notes && o.cur === snap.cur && o.fen === snap.fen && o.header === snap.header && o.title === snap.title && o.orientation === snap.orientation && o.startFen === snap.startFen && o.dbPath === snap.dbPath && o.origin === snap.origin && o.own === snap.own && o.changed === snap.changed) return;
      commit(tabsRef.current.map((x) => (x.id === id ? withSnapshot(x, snap) : x)));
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
      const leave = await askToSave([id], 'replace');
      if (!leave) return;
      const seq = ++stepSeq.current;
      try {
        // The ids are those of the database the list came from.
        if (dbPathRef.current !== list.dbPath) await openMain(list.dbPath);
        const g = await call<GameJson>('load_game', { id: list.ids[to] });
        const now = tabsRef.current.find((t) => t.id === id);
        if (seq !== stepSeq.current || !now?.list) return;
        const l = await lineFound(g, list);
        leave();
        commit(tabsRef.current.map((t) => (t.id === id ? { ...t, line: l, version: (t.version ?? 0) + 1, snap: undefined, list: { ...now.list!, index: to } } : t)));
        if (boardTab.current === id) setBoard(l);
      } catch (e) {
        if (seq === stepSeq.current) notify((e as Error).message, 'error');
      }
    },
    [askToSave, commit, notify, openMain, setBoard],
  );

  // The games of a broadcast round: open one, step through them, jump to one or to another round.
  // One that is being played opens at the move just made, a finished one at its start.
  // What the user tried in it before is still there.
  const lineOfRoundGame = useCallback(async (g: RoundGame): Promise<Line> => {
    const got = await readRoundGame(g);
    const tried = triesOf(g.key);
    const tree = tried ? followGame(tried.tree, 0, got.tree).tree : got.tree;
    const notes = tried ? { ...got.notes, ...tried.notes } : got.notes;
    return { ...got.line, imported: { tree, notes }, cur: g.live ? (mainline(tree).pop() ?? 0) : 0, own: tried ? true : undefined };
  }, []);
  /** Keeps what was tried in the broadcast game on a tab, as another game takes its place. */
  const keepRoundGame = useCallback((t: Tab | undefined) => {
    if (t?.round?.key && t.snap && t.own) keepTries(t.round.key, { tree: t.snap.tree, notes: t.snap.notes });
  }, []);
  /** Puts game `l` of `round` on the tab `id`. */
  const showInRound = useCallback(
    (id: string, l: Line, round: RoundList) => {
      commit(tabsRef.current.map((t) => (t.id === id ? { ...t, line: l, version: (t.version ?? 0) + 1, snap: undefined, own: l.own, saved: undefined, list: undefined, round } : t)));
      if (boardTab.current === id) setBoard(l);
    },
    [commit, setBoard],
  );

  // Every tournament has one tab, beside the screen it was opened from: its games follow each other there.
  // The game asked for last is the one that is shown, however long another takes to read.
  const [repGames, setRepGames] = useState<RepGames | null>(null);
  const roundSeq = useRef(0);
  const [tourRequest, setTourRequest] = useState<Shell['tourRequest']>(null);
  const openRound = useCallback(
    async (src: RoundSource, index: number) => {
      const g = src.games?.[index];
      if (!g) return;
      const seq = ++roundSeq.current;
      const round: RoundList = { ...src, key: g.key, index, readAt: Date.now() };
      try {
        const shown = roundTabOf(tabsRef.current, src.tourId);
        // Already on its board: that is where it is, with whatever was tried.
        if (shown?.round?.key === g.key) {
          commit(tabsRef.current.map((t) => (t.id === shown.id ? { ...t, round } : t)));
          return setActiveId(shown.id);
        }
        keepRoundGame(shown);
        const l = await lineOfRoundGame(g);
        if (seq !== roundSeq.current) return;
        const there = roundTabOf(tabsRef.current, src.tourId);
        if (there) {
          boardTab.current = there.id;
          showInRound(there.id, l, round);
          setActiveId(there.id);
        } else if (phoneRef.current) openGameTab(l, { section: 'analyse', round });
        else {
          const id = newGameId();
          const here = activeRef.current;
          commit(withTabAfter(tabsRef.current, { id, kind: 'game', line: l, version: 1, round, section: 'analyse', own: l.own, from: here }, here));
          boardTab.current = id;
          setBoard(l);
          setActiveId(id);
        }
      } catch (e) {
        if (seq === roundSeq.current) notify((e as Error).message, 'error');
      }
    },
    [commit, keepRoundGame, lineOfRoundGame, notify, openGameTab, setActiveId, setBoard, showInRound],
  );

  const moveInRound = useCallback(
    async (id: string, to: { delta?: number; index?: number; roundId?: string }) => {
      const r = tabsRef.current.find((t) => t.id === id)?.round;
      if (!r) return;
      const seq = ++roundSeq.current;
      try {
        let { games, roundId, roundName, readAt } = r;
        let index = to.index ?? -1;
        if (to.roundId && to.roundId !== r.roundId) {
          games = (await fetchGames(to.roundId)).games;
          readAt = Date.now();
          roundId = to.roundId;
          roundName = r.rounds?.find((x) => x.id === to.roundId)?.name ?? roundName;
          // What is being played, else the first board.
          index = Math.max(0, games.findIndex((g) => g.live && g.plies > 0));
        } else {
          // The games known are shown at once: a round that is being played is followed, and brings what is new.
          if (!games) {
            games = (await fetchGames(r.roundId)).games;
            readAt = Date.now();
          }
          if (to.delta !== undefined) {
            const here = roundIndexOf(games, r.key, r.index);
            index = here < 0 ? -1 : here + to.delta;
          }
        }
        if (seq !== roundSeq.current) return;
        const g = games[index];
        if (!g) {
          notify(to.delta ? 'That was the last game of the round.' : games.length ? 'That game is not in the round.' : `${roundName} has no games yet.`, 'info');
          return;
        }
        if (g.key === r.key) return;
        keepRoundGame(tabsRef.current.find((t) => t.id === id));
        const l = await lineOfRoundGame(g);
        const now = tabsRef.current.find((t) => t.id === id)?.round;
        if (seq !== roundSeq.current || !now) return;
        // The round went on while the game was read: what is newer stays.
        const newer = now.roundId === roundId && now.games && now.readAt > readAt && now.games.some((x) => x.key === g.key) ? now : { games, readAt };
        showInRound(id, l, { ...now, roundId, roundName, games: newer.games, key: g.key, index: newer.games!.findIndex((x) => x.key === g.key), readAt: newer.readAt });
      } catch (e) {
        if (seq === roundSeq.current) notify((e as Error).message, 'error');
      }
    },
    [keepRoundGame, lineOfRoundGame, notify, showInRound],
  );

  // A round tab brought back after a restart reads its round again when it is shown, so that it can step.
  const roundTab = activeTab.kind === 'game' && activeTab.round && !activeTab.round.games ? activeTab : null;
  useEffect(() => {
    if (!roundTab?.round) return;
    const { id, round } = roundTab;
    let live = true;
    Promise.all([fetchGames(round.roundId), round.rounds ? null : fetchTour(round.tourId)])
      .then(([{ games }, tour]) => {
        const t = tabsRef.current.find((x) => x.id === id);
        if (!live || !t?.round || t.round.games) return;
        const index = roundIndexOf(games, t.round.key, t.round.index);
        const rounds = tour ? tour.rounds.map((x) => ({ id: x.id, name: x.name })) : t.round.rounds;
        commit(tabsRef.current.map((x) => (x.id === id ? { ...x, round: { ...t.round!, games, index, rounds, readAt: Date.now() } } : x)));
      })
      .catch((e: Error) => live && notify(`Could not read the games of the round: ${e.message}`, 'error'));
    return () => {
      live = false;
    };
  }, [roundTab?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // While a round is being played, the board in front of the user and the games beside it keep up with it.
  const livePlay = activeTab.kind === 'game' && activeTab.round?.games?.some((g) => g.live) ? activeTab : null;
  const liveRound = livePlay?.round?.roundId;
  useEffect(() => {
    if (!livePlay || !liveRound) return;
    const id = livePlay.id;
    // Back at a board that was left for a while: at once.
    return watchRound(liveRound, { games: livePlay.round!.games!, at: livePlay.round!.readAt }, ({ games, at }) => {
      const r = tabsRef.current.find((t) => t.id === id)?.round;
      // Another game or round may have been chosen meanwhile.
      if (!r || r.roundId !== liveRound || r.games === games) return;
      const index = games.findIndex((g) => g.key === r.key);
      commit(tabsRef.current.map((t) => (t.id === id ? { ...t, round: { ...t.round!, games, index, readAt: at } } : t)));
    });
  }, [livePlay?.id, liveRound]); // eslint-disable-line react-hooks/exhaustive-deps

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
  /** The database that is to open when the main one is no longer busy. */
  const [waiting, setWaiting] = useState<string | null>(null);
  const [switchAgain, setSwitchAgain] = useState(0);
  useEffect(() => {
    if (!needsDb || rawDb?.path === needsDb || backendError || switchFailed.current === needsDb) return;
    let live = true;
    let again: number | undefined;
    openMain(needsDb)
      .then(() => {
        switchFailed.current = '';
        setWaiting(null);
      })
      .catch((e: Error) => {
        if (!live) return;
        if (isBusy(e)) {
          // Another database is being imported into, say: this one opens when that is done.
          setWaiting(needsDb);
          again = window.setTimeout(() => setSwitchAgain((n) => n + 1), 1000);
          return;
        }
        // Said once; a database that cannot be opened is not tried again at every render.
        switchFailed.current = needsDb;
        setWaiting(null);
        notify(`Could not open ${needsDb}: ${e.message}`, 'error');
      });
    return () => {
      live = false;
      window.clearTimeout(again);
    };
  }, [needsDb, rawDb?.path, backendError, switchAgain, notify, openMain]);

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

  // Closing the window, or quitting: asks first about every board with something unsaved on it.
  useEffect(() => {
    const all = () => tabsRef.current.map((t) => t.id);
    if (!inDesktopApp) {
      // A browser asks in its own words, and only when the tabs would not come back.
      const onLeave = (e: BeforeUnloadEvent) => {
        if (getPrefs().askToSave && !storageGet<boolean>('sq.tabs.restore', true) && tabsRef.current.some(unsaved)) e.preventDefault();
      };
      window.addEventListener('beforeunload', onLeave);
      return () => window.removeEventListener('beforeunload', onLeave);
    }
    let stop: (() => void) | undefined;
    let gone = false;
    void import('@tauri-apps/api/window').then(async ({ getCurrentWindow }) => {
      const un = await getCurrentWindow().onCloseRequested(async (e) => {
        if (!(await askToSave(all(), 'quit'))) return e.preventDefault();
        saveNow();
      });
      if (gone) un();
      else stop = un;
    });
    return () => {
      gone = true;
      stop?.();
    };
  }, [askToSave, saveNow]);

  const openDatabaseTab = useCallback(
    (path: string) => {
      setToolsOpen(false);
      openScreen({ module: 'database', dbPath: path, section: 'database' });
    },
    [openScreen],
  );

  const openAt = useCallback(
    async (path: string, create: boolean, stay = false) => {
      try {
        const d = await openMain(path, create);
        const known = knownNow.current.find((k) => k.path === d.path);
        notify(`${known ? nameOf(known) : d.name} is now the main database: ${d.games.toLocaleString()} games`, 'success');
        if (!stay) openDatabaseTab(d.path);
      } catch (e) {
        notify((e as Error).message, 'error');
      }
    },
    [notify, openDatabaseTab, openMain],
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
    // A browser has no folders: the databases there are, are on this page.
    if (onWebsite) return go('manager', 'database');
    const path = await pick(() => pickFolder('Open a database folder'));
    if (path) await openAt(path, false);
  }, [go, openAt, pick]);

  const newDatabase = useCallback(async () => {
    if (onWebsite) {
      const label = cleanName(window.prompt('A name for the new database', 'My games') ?? '');
      if (!label) return;
      const plain = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'games';
      try {
        const d = await call<DbInfo>('open_database', { path: await call<string>('own_database_path', { name: `${plain}-${Date.now().toString(36)}` }), create: true });
        addKnownDatabase(d, { label });
        await openAt(d.path, false);
      } catch (e) {
        notify(`Could not create the database: ${(e as Error).message}`, 'error');
      }
      return;
    }
    const path = await pick(() => pickNewFolder('Create a new database', 'My games'));
    if (path) await openAt(path, true);
  }, [openAt, pick]);

  // Making a database the main one opens its tab: the tab in front decides which database is the main one.
  const switchDatabase = useCallback(async (path: string) => openDatabaseTab(path), [openDatabaseTab]);
  const forgetDatabase = useCallback(
    (path: string) => {
      setKnown((list) => forget(list, path));
      const shown = (p: { module?: string; dbPath?: string }) => p.module === 'database' && p.dbPath === path;
      const rest = tabsRef.current.map((t) => (t.trail?.some(shown) ? { ...t, trail: t.trail.filter((p) => !shown(p)) } : t));
      const tab = rest.find((t) => t.kind === 'screen' && shown(t));
      const back = tab?.trail?.[tab.trail.length - 1];
      if (back) alive.current.add(back.module);
      commit(tab && back ? wentBack(rest, tab.id) : rest);
      if (tab && !back) closeTab(tab.id);
    },
    [closeTab, commit],
  );
  const editDatabase = useCallback((path: string, change: { label?: string | null; kind?: DbKind }) => setKnown((list) => editKnown(list, path, change)), []);
  const addKnownDatabase = useCallback((info: DbInfo, defaults: { label?: string; kind?: DbKind } = {}) => {
    setKnown((list) => {
      const had = list.find((d) => d.path === info.path);
      const next = remember(list, info);
      if (had?.label || had?.kind) return next;
      // The name it was given, stored in it, stays.
      return editKnown(next, info.path, info.named ? { kind: defaults.kind } : defaults);
    });
  }, []);

  const [settingsRequest, setSettingsRequest] = useState<Shell['settingsRequest']>(null);
  const openSettings = useCallback(
    (group: 'account') => {
      setSettingsRequest((r) => ({ group, n: (r?.n ?? 0) + 1 }));
      go('settings');
    },
    [go],
  );

  const [gamesVersion, setGamesVersion] = useState(0);
  /** Takes in a database's summary after its games changed. */
  const databaseChanged = useCallback((d: DbInfo) => {
    if (dbPathRef.current === d.path) setDb(d);
    setKnown((list) => (list.some((k) => k.path === d.path) ? remember(list, d) : list));
    setGamesVersion((n) => n + 1);
  }, []);
  /** Takes in the summary of a database games were added to. It need not be the main one any more: that does not make it so again. */
  const databaseGrew = useCallback((d: DbInfo) => {
    setDb((now) => (!now || now.path === d.path ? d : now));
    setKnown((list) => (list.some((k) => k.path === d.path) ? remember(list, d) : list));
  }, []);
  // The account's data is kept the same with its other devices while the app runs.
  const renameNow = useRef<(path: string, name: string) => Promise<string | null>>(async () => null);
  const knownNow = useRef(known);
  knownNow.current = known;
  useEffect(
    () =>
      startSyncing({
        databases: () => knownNow.current.map((d) => ({ path: d.path, kind: kindOf(d), label: nameOf(d), games: d.games })),
        databaseReady: (info, label, kind) => {
          addKnownDatabase(info, { label, kind });
          databaseChanged(info);
        },
        rename: (path, name) => renameNow.current(path, name),
      }),
    [addKnownDatabase, databaseChanged],
  );
  useEffect(() => syncSoon(), [gamesVersion, known]);

  const gameChanged = useCallback(
    (oldId: number, r: GameUpdated) => {
      const id = r.game.header.id;
      if (id !== oldId) commit(renumberedTabs(tabsRef.current, r.database.path, new Map([[oldId, id]])));
      databaseChanged(r.database);
      // The boards that show this game take its new players, event and so on.
      window.dispatchEvent(new CustomEvent<ChangedGame>('sq-game-changed', { detail: { oldId, game: r.game } }));
    },
    [commit, databaseChanged],
  );
  const saveDetails = useCallback(
    async (path: string, id: number, d: Details) => {
      try {
        gameChanged(id, await call<GameUpdated>('update_game_details', { path, id, ...d }));
        notify('Game details saved', 'success');
        return true;
      } catch (e) {
        notify(`Could not save the details: ${(e as Error).message}`, 'error');
        return false;
      }
    },
    [gameChanged, notify],
  );
  const marksChanged = useCallback(
    (path: string, before: GameMarks[], said: string) => {
      const tell = () => {
        setGamesVersion((n) => n + 1);
        window.dispatchEvent(new CustomEvent<RenamedGames>('sq-players-renamed', { detail: { path, ids: new Set(before.map((m) => m.id)) } }));
      };
      tell();
      notify(said, 'success', {
        label: 'Undo',
        run: () =>
          void call('set_marks', { path, marks: before }).then(
            () => {
              tell();
              notify('Undone', 'success');
            },
            (e: Error) => notify(`Could not undo it: ${e.message}`, 'error'),
          ),
      });
    },
    [notify],
  );
  const markGames = useCallback(
    async (path: string, ids: number[], change: MarkChange) => {
      try {
        const r = await call<{ undo: GameMarks[] }>('mark_games', { path, ids, ...change });
        if (r.undo.length) marksChanged(path, r.undo, r.undo.length === 1 ? 'Saved' : `Saved for ${r.undo.length.toLocaleString()} games`);
        return true;
      } catch (e) {
        notify(`Could not save the stars and tags: ${(e as Error).message}`, 'error');
        return false;
      }
    },
    [marksChanged, notify],
  );
  const [gamesRequest, setGamesRequest] = useState<Shell['gamesRequest']>(null);
  const showGames = useCallback(
    (wanted: GamesWanted) => {
      // Counted up for good, so that a screen opened anew can tell an old request.
      setGamesRequest({ wanted, n: ++requests });
      go('database', 'database');
    },
    [go],
  );
  const [nameRequest, setNameRequest] = useState<Shell['nameRequest']>(null);
  const showName = useCallback(
    (kind: 'player' | 'event', name: string) => {
      setNameRequest({ kind, name, n: ++requests });
      go(kind === 'player' ? 'players' : 'tournaments', 'database');
    },
    [go],
  );
  const restoreGames = useCallback(
    async (path: string, ids?: number[]) => {
      try {
        const r = await call<{ ids: number[]; database: DbInfo }>('restore_games', { path, ids });
        databaseChanged(r.database);
        notify(r.ids.length === 1 ? 'The game is back' : `${r.ids.length.toLocaleString()} games are back`, 'success');
      } catch (e) {
        notify(`Could not bring the games back: ${(e as Error).message}`, 'error');
      }
    },
    [databaseChanged, notify],
  );
  const deleteGames = useCallback(
    async (path: string, ids: number[]) => {
      try {
        const r = await call<{ ids: number[]; database: DbInfo }>('delete_games', { path, ids });
        commit(renumberedTabs(tabsRef.current, r.database.path, new Map(r.ids.map((id) => [id, null]))));
        databaseChanged(r.database);
        notify(r.ids.length === 1 ? 'Game deleted' : `${r.ids.length.toLocaleString()} games deleted`, 'success', {
          label: 'Undo',
          run: () => void restoreGames(path, r.ids),
        });
        return true;
      } catch (e) {
        notify(`Could not delete: ${(e as Error).message}`, 'error');
        return false;
      }
    },
    [commit, databaseChanged, notify, restoreGames],
  );

  const renameHere = useCallback(
    async (path: string, name: string): Promise<string | null> => {
      try {
        const r = await call<{ database: DbInfo; folder_renamed: boolean }>('rename_database', { path, name });
        const d = r.database;
        // Everything that went by the old folder follows it, in one step:
        // a tab left behind would look for a folder that is gone.
        if (d.path !== path) {
          if (!moveSaved(path, d.path)) {
            notify('This device has no room left to move your unsaved notes to the new name.', 'error');
          }
          const { tabs: next, idOf } = movedTabs(tabsRef.current, path, d.path);
          commit(next);
          setActiveId(idOf(activeRef.current));
          setBoardLine((l) => (l.dbPath === path ? { ...l, dbPath: d.path } : l));
          if (storageGet<string | null>('sq.lastdb', null) === path) storageSet('sq.lastdb', d.path);
        }
        setKnown((list) => movedKnown(list, path, d));
        setDb((now) => (now && (now.path === path || now.path === d.path) ? d : now));
        return d.path;
      } catch (e) {
        notify((e as Error).message, 'error');
        return null;
      }
    },
    [commit, notify, setActiveId],
  );
  const renameDatabase = useCallback(
    async (path: string, name: string) => {
      const now = await renameHere(path, name);
      if (now) await databaseMoved(path, now);
      if (now) shareMoved(path, now);
      return now;
    },
    [renameHere],
  );
  renameNow.current = renameHere;

  const openOwnDatabase = useCallback(
    async (kind: 'lichess' | 'mine') => {
      const existing = known.find((d) => d.kind === kind);
      if (existing) return openDatabaseTab(existing.path);
      const [label, folder] = kind === 'lichess' ? ['Lichess', 'lichess'] : ['My games', 'my-games'];
      try {
        const path = await call<string>('own_database_path', { name: folder });
        const d = await openMain(path, true);
        addKnownDatabase(d, { label, kind });
        openDatabaseTab(d.path);
      } catch (e) {
        notify(`Could not open ${label}: ${(e as Error).message}`, 'error');
      }
    },
    [known, addKnownDatabase, openDatabaseTab, openMain, notify],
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
  /** The game in the tab `id` is kept somewhere now. */
  const markSaved = useCallback((id: string | null) => commit(tabsRef.current.map((t) => (t.id === id && t.own ? { ...t, saved: true } : t))), [commit]);
  const saveGame = useCallback(async () => {
    try {
      const id = boardTab.current;
      if (await saveText('game.pgn', gamePgn())) {
        markSaved(id);
        notify('Saved game.pgn', 'success');
      }
    } catch (e) {
      notify((e as Error).message, 'error');
    }
  }, [gamePgn, markSaved, notify]);

  /** How each board saves the changes to its database game. */
  const savers = useRef(new Map<string, () => Promise<boolean>>());
  /** Saves what is unsaved in the tabs `ids`: changes where they belong, the user's own games in the database at `path` (null: a PGN file). */
  const saveTabGames = useCallback(
    async (ids: string[], path: string | null): Promise<boolean> => {
      const at = (id: string) => tabsRef.current.find((t) => t.id === id);
      const pgnOf = (t: Tab) => (t.snap ? lineOfSnapshot(t.snap).pgn! : (t.line!.pgn ?? buildPgn({ header: t.line!.header, startFen: t.line!.startFen, moves: t.line!.moves })));
      const own: Tab[] = [];
      let all = true;
      for (const id of ids) {
        const t = at(id);
        const what = t && unsaved(t);
        if (what === 'changes') all = !!(await savers.current.get(id)?.()) && all;
        else if (what === 'game') own.push(t!);
      }
      if (!own.length) return all;
      try {
        if (!path) {
          if (!(await saveText(own.length === 1 ? 'game.pgn' : 'games.pgn', own.map(pgnOf).join('\n')))) return false;
          own.forEach((t) => markSaved(t.id));
          return all;
        }
        const target = known.find((d) => d.path === path);
        let stored = 0;
        for (const t of own) {
          const r = await call<ImportReport>('import_pgn_text_into', { path, name: 'game.pgn', text: pgnOf(t) });
          const name = target ? nameOf(target) : r.database.name;
          setKnown((list) => remember(list, r.database));
          if (dbPathRef.current === r.database.path) setDb(r.database);
          // A game that is there already is not stored again, so notes and variations made here would be lost.
          const more = !!t.snap && (t.snap.tree.nodes.length - 1 > t.snap.plies || Object.keys(t.snap.notes).length > 0);
          if (r.games > 0) stored++;
          else if (!r.duplicates || more) {
            all = false;
            notify(r.duplicates ? `The moves of this game are already in ${name}, so your notes and variations were not added. Save it as a PGN file to keep them.` : 'The game could not be saved there. Try a PGN file.', 'error');
            continue;
          } else notify(`That game is already in ${name}`, 'info');
          markSaved(t.id);
        }
        if (stored) notify(`${stored === 1 ? 'Saved' : `Saved ${stored} games`} to ${target ? nameOf(target) : 'the database'}`, 'success');
        return all;
      } catch (e) {
        notify((e as Error).message, 'error');
        return false;
      }
    },
    [known, markSaved, notify],
  );

  /** Saves the game on the board into the database in the folder `path`. */
  const saveInto = useCallback(
    async (path: string) => {
      const target = known.find((d) => d.path === path);
      const tactic = !!target && kindOf(target) === 'tactics';
      const id = boardTab.current;
      try {
        const text = tactic ? tacticPgn(boardLine, boardFen) : gamePgn();
        const r = await call<ImportReport>('import_pgn_text_into', { path, name: 'game.pgn', text });
        const name = target ? nameOf(target) : r.database.name;
        if (r.games > 0 && !tactic) markSaved(id);
        if (r.games > 0) notify(tactic ? `Saved the position to ${name}` : `Saved to ${name}`, 'success');
        else if (r.duplicates > 0) notify(`That ${tactic ? 'position' : 'game'} is already in ${name}`, 'info');
        else notify('The game has no moves to save yet', 'error');
        setKnown((list) => remember(list, r.database));
        if (rawDb?.path === r.database.path) setDb(r.database);
      } catch (e) {
        notify((e as Error).message, 'error');
      }
    },
    [known, boardLine, boardFen, gamePgn, markSaved, notify, rawDb?.path],
  );

  const [savePick, setSavePick] = useState(false);
  const saveToDatabase = useCallback(async (asNew = false) => {
    if (!asNew) {
      // A changed database game on the board is saved where it came from.
      const detail = { id: 'game.update', handled: false };
      window.dispatchEvent(new CustomEvent('sq-action', { detail }));
      if (detail.handled) return;
    }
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
        loadLine({ ...got.line, imported: { tree: got.tree, notes: got.notes }, own: true });
        return true;
      } catch (e) {
        notify((e as Error).message, 'error');
        return false;
      }
    },
    [loadLine, notify],
  );
  const openLinked = useCallback(
    async (link: Linked) => {
      try {
        if (link.kind === 'position' || link.kind === 'game') {
          const got = await readPasted(link.kind === 'game' ? await unpack(link.packed) : link.fen);
          const cur = link.kind === 'game' && link.at ? mainline(got.tree)[link.at - 1] : undefined;
          openGameTab({ ...got.line, cur, imported: { tree: got.tree, notes: got.notes }, own: true }, { section: 'analyse' });
        } else if (link.kind === 'online') {
          const here = serviceOf(accountServer());
          if (link.site && link.site !== here) throw new Error(`This game was played on another server (${new URL(link.site).host}).`);
          const g = await fetchOnlineGame(new CloudServer(here), link.id);
          if (g.result) openGameTab({ ...lineOfOnlineGame(g), own: true }, { section: 'analyse' });
          else {
            onlineAsk.ask({ watch: link.id });
            go('online', 'play');
          }
        } else {
          const [d, { games }] = await Promise.all([fetchTour(link.tour), fetchGames(link.round)]);
          const index = games.findIndex((g) => g.key.endsWith(`/${link.game}`));
          if (index < 0) throw new Error('That game is not in the broadcast any more.');
          const round = d.rounds.find((r) => r.id === link.round);
          await openRound({ tourId: link.tour, tourName: d.tour.name, roundId: link.round, roundName: round?.name ?? '', rounds: d.rounds.map((r) => ({ id: r.id, name: r.name })), games }, index);
        }
      } catch (e) {
        notify((e as Error).message, 'error');
      }
    },
    [go, notify, openGameTab, openRound],
  );
  const share = useCallback(() => {
    const site = serviceOf(accountServer());
    const round = tabsRef.current.find((t) => t.id === boardTab.current)?.round;
    const playing = round?.games?.[round.index];
    const live = playing?.live && round ? broadcastLink(site, round.tourId, round.roundId, playing.key) : null;
    const { moves, header, startFen } = boardLine;
    const here = moves.findIndex((m) => m.fen === boardFen) + 1;
    const ways: Shareable[] = [];
    if (live) ways.push({ id: 'live', label: 'The live game', about: 'Whoever opens the link follows the game as it is played.', make: async () => ({ link: live }) });
    if (moves.length) {
      ways.push({
        id: 'game',
        label: live ? 'The moves so far' : 'The game',
        about: `The game with its comments and variations${here ? ', opening at the move on your board' : ''}.`,
        make: async () => {
          const { link, whole } = await gameLink(site, gamePgn(), buildPgn({ header, startFen, moves }), here || null);
          return { link, note: whole ? undefined : 'It is too long for a link with its comments and variations, so they are not in it.' };
        },
      });
    }
    ways.push({ id: 'position', label: 'This position', about: 'Only the position on your board.', make: async () => ({ link: positionLink(site, boardFen) }) });
    const names = header && (header.white || header.black) ? `${header.white || '?'} – ${header.black || '?'}` : moves.length ? 'The game on your board' : 'The position on your board';
    setSharing({ title: names, ways });
  }, [boardFen, boardLine, gamePgn]);
  const shareLink = useCallback((title: string, ways: Shareable[]) => setSharing({ title, ways }), []);
  const openText = useCallback(
    async (text: string, sec?: SectionId) => {
      if (readLink(text)) return setSharedLink(text.trim());
      const linked = readLinked(text);
      if (linked) return openLinked(linked);
      try {
        const got = await readPasted(text);
        openGameTab({ ...got.line, imported: { tree: got.tree, notes: got.notes }, own: true }, { section: sec });
      } catch (e) {
        notify((e as Error).message, 'error');
      }
    },
    [notify, openGameTab, openLinked],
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

  // The website opened with a link to something.
  useEffect(() => {
    if (!onWebsite) return;
    const look = () => {
      const linked = readLinked(location.hash);
      if (linked) void openLinked(linked);
      else if (readLink(location.hash)) setSharedLink(location.href);
      else return;
      // The key does not stay in the address, for whoever looks at the screen or the history.
      history.replaceState(null, '', '/');
    };
    look();
    window.addEventListener('hashchange', look);
    return () => window.removeEventListener('hashchange', look);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Cmd/Ctrl+V anywhere that is not a text field opens what was pasted.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if ((e.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
      // The game would open unseen behind the dialog.
      if (dialogOpen()) return;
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
      case 'nav.back':
        return goBack();
      case 'nav.home':
        return at('home');
      case 'nav.play':
        return openSection('play'), true;
      case 'nav.analyse':
        return at('analysis', 'analyse');
      case 'nav.prepare':
        return at('prepare', 'prepare');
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
        return activeRef.current === HOME_ID ? false : (askAndClose(activeRef.current), true);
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
      // Behind a dialog the board is out of reach: a key must not change it.
      if (dialogOpen()) return;
      const typing = !!(e.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable="true"]');
      // Plain keys belong to the box being typed in.
      if (typing && !/^(Mod|Alt|Ctrl|Meta)\+/.test(combo)) return;
      const id = owner(combo);
      // In a text box undo and redo are the box's own.
      if (typing && (id === 'notation.undo' || id === 'notation.redo')) return;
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

  /** Whether a screen is kept running: it was opened, and its tab was not closed while it was in front. */
  const open = (m: ModuleId) => alive.current.has(m);

  const labelOf = (t: Tab) => tabTitle(t, (m) => screenInfo(m).label, (p) => { const d = known.find((x) => x.path === p); return d && nameOf(d); });
  const shell: Shell = {
    paneRequest,
    moveRequest,
    changeRequest,
    changeGame,
    showMove,
    playRequest,
    playFrom,
    openBuildBook,
    showInAnalysis,
    copyPosition,
    copyGame,
    saveGame,
    saveToDatabase,
    renameDatabase,
    saveDetails,
    deleteGames,
    markGames,
    marksChanged,
    showGames,
    gamesRequest,
    showName,
    nameRequest,
    restoreGames,
    databaseChanged,
    gameChanged,
    gamesVersion,
    pasteFromClipboard,
    openText,
    loadText,
    known,
    openSettings,
    settingsRequest,
    switchDatabase,
    forgetDatabase,
    openDatabaseTab,
    openOwnDatabase,
    openRound,
    tourRequest,
    editDatabase,
    addKnownDatabase,
    info,
    db,
    setDb: databaseGrew,
    waitingFor: waiting && waiting === needsDb && waiting !== rawDb?.path ? nameOf(known.find((d) => d.path === waiting) ?? { name: folderOf(waiting) }) : null,
    go,
    openSection,
    back: backTo
      ? { label: 'tab' in backTo ? labelOf(tabs.find((t) => t.id === backTo.tab)!) : labelOf({ id: '', kind: 'screen', ...backTo.place }), go: () => void goBack() }
      : null,
    boardLine,
    boardFen,
    now: { games, moves: boardLine.moves.length > 0, db: !!db },
    setGameOn,
    setBoardFen,
    setBoardLine,
    openInAnalysis,
    loadLine,
    openGameFrom,
    openChangelog,
    notify,
    openDatabase,
    newDatabase,
    openShared: () => setSharedLink(''),
    share,
    shareLink,
    openLinked,
    reviewGame,
    toRepertoire: setRepGames,
    theme,
    setTheme,
    openBoardSettings,
    setBoardPrefs,
    backendError,
    dbError,
  };

  const ribbon = ribbonFor(module, section, shell.now);

  return (
    <div className={`app ${!phone && ribbon.length === 0 ? 'no-ribbon' : ''}`}>
      <WorkBar />
      <RecoveryCode />
      {/* One question at a time: a new account's code comes first. */}
      {sharedLink !== null && !account.code && <OpenShared key={sharedLink} shell={shell} link={sharedLink} onClose={() => setSharedLink(null)} />}
      {sharing && <ShareLink shell={shell} title={sharing.title} ways={sharing.ways} onClose={() => setSharing(null)} />}
      {phone ? (
        <PhoneBar shell={shell} module={module} section={section} tools={ribbon.length > 0} onTools={() => setToolsOpen(true)} />
      ) : (
        <TopBar
          shell={shell}
          module={module}
          section={section}
          groups={ribbon}
          tabBar={
            <TabBar
              shell={shell}
              tabs={tabs}
              activeId={activeTab.id}
              onActivate={setActiveId}
              onClose={askAndClose}
              onMove={moveTabTo}
              previews
            />
          }
        />
      )}

      <main className="main">
        <Bars>
          {backendError && (
            <div className="banner error">
              {inNativeApp || onWebsite
                ? `The chess engine could not start: ${backendError}`
                : 'This browser preview has no chess service to talk to. Start it with `sq serve`; the page reconnects by itself.'}
            </div>
          )}
          <RestartNotice />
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
          {account.waiting && !account.syncing && !laterCloud && module !== 'settings' && (
            <div className="banner info">
              Your repertoire, progress or settings changed on another device.{' '}
              <button className="link" onClick={() => location.reload()}>
                Load them now
              </button>{' '}
              <button className="link" onClick={() => setLaterCloud(true)}>
                Later
              </button>
            </div>
          )}
        </Bars>
        <section hidden={module !== 'home'} className="module">
          <ErrorBoundary name="Home">
            <Home shell={shell} active={module === 'home'} />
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
                  resume={t.snap ? { ...lineOfSnapshot(t.snap), cur: t.snap.cur, orientation: t.snap.orientation } : undefined}
                  version={t.version ?? 1}
                  active={activeTab.id === t.id}
                  list={t.list}
                  onStepList={(d) => void stepList(t.id, d)}
                  round={t.round}
                  onMoveInRound={(to) => void moveInRound(t.id, to)}
                  onTournament={() => {
                    if (t.round) setTourRequest((r) => ({ tour: t.round!.tourId, round: t.round!.roundId, n: (r?.n ?? 0) + 1 }));
                    go('broadcasts');
                  }}
                  onSnapshot={(snap) => snapshotOf(t.id, snap)}
                  onSaver={(save) => {
                    savers.current.set(t.id, save);
                    return () => void (savers.current.get(t.id) === save && savers.current.delete(t.id));
                  }}
                  onClose={() => askAndClose(t.id)}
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
        {open('correspondence') && (
        <section hidden={module !== 'correspondence'} className="module">
          <ErrorBoundary name="Correspondence">
            <Correspondence shell={shell} active={module === 'correspondence'} />
          </ErrorBoundary>
        </section>
        )}
        {open('people') && (
        <section hidden={module !== 'people'} className="module">
          <ErrorBoundary name="Friends">
            <People shell={shell} active={module === 'people'} />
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
        {open('opponent') && (
        <section hidden={module !== 'opponent'} className="module">
          <ErrorBoundary name="opponent">
            <Opponent shell={shell} active={module === 'opponent'} />
          </ErrorBoundary>
        </section>
        )}
        {open('onlinegames') && (
        <section hidden={module !== 'onlinegames'} className="module">
          <ErrorBoundary name="onlinegames">
            <OnlineGames shell={shell} />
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
            <Lichess shell={shell} active={module === 'lichess'} />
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
            <Books shell={shell} active={module === 'books'} />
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
        {open('mistakes') && (
        <section hidden={module !== 'mistakes'} className="module">
          <ErrorBoundary name="my mistakes">
            <Mistakes shell={shell} active={module === 'mistakes'} />
          </ErrorBoundary>
        </section>
        )}
        {open('middlegame') && (
        <section hidden={module !== 'middlegame'} className="module">
          <ErrorBoundary name="middlegames">
            <Middlegame shell={shell} active={module === 'middlegame'} />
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
        {open('replay') && (
        <section hidden={module !== 'replay'} className="module">
          <ErrorBoundary name="Guess the move">
            <Replay shell={shell} active={module === 'replay'} />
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
        {open('cleanup') && (
        <section hidden={module !== 'cleanup'} className="module">
          <ErrorBoundary name="Clean up">
            <Cleanup shell={shell} />
          </ErrorBoundary>
        </section>
        )}
        {open('browse') && (
        <section hidden={module !== 'browse'} className="module">
          <ErrorBoundary name="Browse">
            <Browse shell={shell} />
          </ErrorBoundary>
        </section>
        )}
        {open('weekly') && (
        <section hidden={module !== 'weekly'} className="module">
          <ErrorBoundary name="Weekly games">
            <Weekly shell={shell} />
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
        {open('newgame') && (
        <section hidden={module !== 'newgame'} className="module">
          <ErrorBoundary name="New game">
            <NewGame shell={shell} />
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
      {asking && (
        <SaveGames
          shell={shell}
          tabs={tabs.filter((t) => asking.ids.includes(t.id))}
          reason={asking.reason}
          comeBack={storageGet<boolean>('sq.tabs.restore', true)}
          onSave={async (path) => {
            const ok = await saveTabGames(asking.ids, path);
            if (ok) asking.done('saved');
            return ok;
          }}
          onLeave={() => asking.done('left')}
          onCancel={() => asking.done('stay')}
        />
      )}
      {repGames && (
        <Modal title="Add to your repertoire" className="wide rep-add-games" onClose={() => setRepGames(null)}>
          <AddGames shell={shell} from={repGames} onDone={() => setRepGames(null)} />
        </Modal>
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
      {phone && <PhoneTabs shell={shell} module={module} section={section} tools={ribbon.length > 0} onTools={() => setToolsOpen(true)} />}
      {phone && toolsOpen && section && (
        <ToolsSheet shell={shell} section={section} module={module} groups={ribbon} onClose={() => setToolsOpen(false)} />
      )}

      {askParts && <AskParts shell={shell} />}
      {boardSettingsOpen && (
        <BoardSettings prefs={boardPrefs} onChange={setBoardPrefs} onClose={closeBoardSettings} />
      )}

      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            {t.text}
            {t.action && (
              <button
                className="link"
                onClick={() => {
                  setToasts((all) => all.filter((x) => x.id !== t.id));
                  t.action!.run();
                }}
              >
                {t.action.label}
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
