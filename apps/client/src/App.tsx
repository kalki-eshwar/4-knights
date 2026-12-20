// Application shell: sidebar navigation, shared state (open database,
// analysis line), notifications and theme.

import { useCallback, useEffect, useRef, useState } from 'react';
import { reconcileEngines } from './engines';
import { call, inMobileApp, inNativeApp, isMobile, pickFolder, pickNewFolder, saveText } from './api';
import { applyBoardPrefs, type BoardPrefs, loadBoardPrefs } from './boardTheme';
import { START_FEN, storageGet, storageSet } from './chess';
import { BoardSettings } from './components/BoardSettings';
import { ErrorBoundary } from './components/ErrorBoundary';
import { PhoneBar, PhoneTabs, ToolsSheet } from './components/Phone';
import { TopBar } from './components/Ribbon';
import { checkAtLaunch, contentDue, installAppUpdate, useUpdates } from './updates';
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
import { Repertoire } from './modules/Repertoire';
import { Review } from './modules/Review';
import { Stats } from './modules/Stats';
import { Tournaments } from './modules/Tournaments';
import { Trainer } from './modules/Trainer';
import { Settings } from './modules/Settings';
import { Soon } from './modules/Soon';
import { sectionOf, type SectionId } from './shell/sections';
import { forget, loadKnown, remember, type KnownDb } from './shell/databases';
import { buildPgn } from './shell/pgn';
import { readPasted } from './shell/paste';
import type { PaneTab } from './shell/pane';
import { PasteDialog } from './components/PasteDialog';
import { BuildBook } from './components/BuildBook';
import { WorkBar } from './components/WorkBar';
import { comboFromEvent, owner } from './shortcuts';
import { DatabaseView } from './modules/Database';
import { Home } from './modules/Home';
import { Online } from './modules/Online';
import { Play } from './modules/Play';
import { Tactics } from './modules/Tactics';
import type { Color, DbInfo, ImportReport, Info, Line } from './types';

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
  | 'repertoire'
  | 'trainer'
  | 'players'
  | 'tournaments'
  | 'stats'
  | 'openings'
  | 'match'
  | 'lichess'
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
  openInAnalysis: (line: Line) => void;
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

const SCREENS: ModuleId[] = ['home', 'database', 'analysis', 'play', 'online', 'tactics', 'engines', 'settings', 'review', 'print', 'export', 'repertoire', 'trainer', 'players', 'tournaments', 'stats', 'openings', 'match', 'lichess', 'deep', 'cloud', 'tablebases', 'books', 'eco', 'endgames', 'crowd', 'manager', 'reference', 'motifs'];

let toastId = 0;

export default function App() {
  const [module, setModule] = useState<ModuleId>(() => {
    // A stored value from an older version may name a screen that is gone.
    const stored = storageGet<string>('sq.module', 'home');
    return SCREENS.find((n) => n === stored) ?? 'home';
  });
  const [section, setSection] = useState<SectionId | null>(() => sectionOf(storageGet<string>('sq.module', 'home')));
  const [soon, setSoon] = useState<string | null>(null);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [boardLine, setBoardLine] = useState<Line>({ startFen: START_FEN, moves: [] });
  const [boardFen, setBoardFen] = useState(START_FEN);
  const phone = usePhone();
  const [dbError, setDbError] = useState<string | null>(null);
  const [info, setInfo] = useState<Info | null>(null);
  const [db, setDb] = useState<DbInfo | null>(null);
  const [line, setLine] = useState<{ line: Line; version: number }>({
    line: { startFen: START_FEN, moves: [] },
    version: 0,
  });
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
  const [buildOpen, setBuildOpen] = useState(false);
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
    if (db) setKnown((list) => remember(list, db));
  }, [db?.path, db?.games]); // eslint-disable-line react-hooks/exhaustive-deps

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

  const go = useCallback((m: ModuleId, sec?: SectionId) => {
    setModule(m);
    // Home and Settings have no ribbon; a screen keeps the section it was opened from.
    setSection(m === 'home' || m === 'settings' ? null : (sec ?? sectionOf(m)));
    setToolsOpen(false);
    storageSet('sq.module', m === 'soon' ? 'home' : m);
  }, []);

  const goSoon = useCallback(
    (feature: string, sec?: SectionId) => {
      setSoon(feature);
      go('soon', sec);
    },
    [go],
  );

  /** Puts a game on the analysis board and tells the screens that work on "the game on the board". */
  const loadLine = useCallback((l: Line) => {
    setLine((prev) => ({ line: l, version: prev.version + 1 }));
    setBoardLine(l);
    setBoardFen(l.moves.length ? l.moves[l.moves.length - 1].fen : l.startFen);
  }, []);

  const openInAnalysis = useCallback(
    (l: Line) => {
      loadLine(l);
      go('analysis');
    },
    [go, loadLine],
  );

  const openAt = useCallback(
    async (path: string, create: boolean, stay = false) => {
      try {
        const d = await call<DbInfo>('open_database', { path, create });
        setDb(d);
        notify(`${d.name} is now the main database: ${d.games.toLocaleString()} games`, 'success');
        if (!stay) go('database');
      } catch (e) {
        notify((e as Error).message, 'error');
      }
    },
    [go, notify],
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

  const switchDatabase = useCallback((path: string) => openAt(path, false, true), [openAt]);
  const forgetDatabase = useCallback((path: string) => setKnown((list) => forget(list, path)), []);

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

  const saveToDatabase = useCallback(async () => {
    if (!db) {
      notify('Open or create a database first (Database > Open or New). Or save the game as a PGN file.', 'error');
      return;
    }
    if (db.read_only) {
      notify(`${db.name} is read-only. Open or create a database of your own to save games.`, 'error');
      return;
    }
    try {
      const r = await call<ImportReport>('import_pgn_text', { name: 'game.pgn', text: gamePgn() });
      if (r.games > 0) notify(`Saved to ${db.name}`, 'success');
      else if (r.duplicates > 0) notify(`That game is already in ${db.name}`, 'info');
      else notify('The game has no moves to save yet', 'error');
      const d = await call<DbInfo | null>('database_info');
      if (d) setDb(d);
    } catch (e) {
      notify((e as Error).message, 'error');
    }
  }, [db, gamePgn, notify]);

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
      if (await loadText(text)) go('analysis', sec);
    },
    [go, loadText],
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
        <TopBar shell={shell} module={module} section={section} soon={soon} />
      )}

      <main className="main">
        {backendError && (
          <div className="banner error">
            {inNativeApp
              ? `The chess engine could not start: ${backendError}`
              : 'This browser preview has no chess service to talk to. Start it with `sq serve`; the page reconnects by itself.'}
          </div>
        )}
        {(updates.app || dueContent > 0) && module !== 'settings' && (
          <div className="banner info">
            {updates.busy?.id === 'app'
              ? 'Updating 4Knights; it restarts when done.'
              : updates.app
                ? `4Knights ${updates.app.version} is available.`
                : `${dueContent} content update${dueContent === 1 ? '' : 's'} available.`}{' '}
            {updates.app && !updates.busy && (
              <button className="link" onClick={() => void installAppUpdate().catch(() => go('settings'))}>
                Install and restart
              </button>
            )}{' '}
            <button className="link" onClick={() => go('settings')}>
              {updates.app ? 'Details' : 'Review'}
            </button>
          </div>
        )}
        <section hidden={module !== 'home'} className="module">
          <ErrorBoundary name="Home">
            <Home shell={shell} />
          </ErrorBoundary>
        </section>
        <section hidden={module !== 'database'} className="module">
          <ErrorBoundary name="Database">
            <DatabaseView shell={shell} />
          </ErrorBoundary>
        </section>
        <section hidden={module !== 'analysis'} className="module">
          <ErrorBoundary name="Analysis">
            <Analysis shell={shell} line={line.line} version={line.version} active={module === 'analysis'} />
          </ErrorBoundary>
        </section>
        <section hidden={module !== 'play'} className="module">
          <ErrorBoundary name="Play">
            <Play shell={shell} active={module === 'play'} />
          </ErrorBoundary>
        </section>
        <section hidden={module !== 'online'} className="module">
          <ErrorBoundary name="Online">
            <Online shell={shell} active={module === 'online'} />
          </ErrorBoundary>
        </section>
        <section hidden={module !== 'review'} className="module">
          <ErrorBoundary name="review">
            <Review shell={shell} active={module === 'review'} />
          </ErrorBoundary>
        </section>
        <section hidden={module !== 'print'} className="module">
          <ErrorBoundary name="print">
            <Print shell={shell} />
          </ErrorBoundary>
        </section>
        <section hidden={module !== 'export'} className="module">
          <ErrorBoundary name="export">
            <Export shell={shell} />
          </ErrorBoundary>
        </section>
        <section hidden={module !== 'repertoire'} className="module">
          <ErrorBoundary name="repertoire">
            <Repertoire shell={shell} />
          </ErrorBoundary>
        </section>
        <section hidden={module !== 'trainer'} className="module">
          <ErrorBoundary name="trainer">
            <Trainer shell={shell} active={module === 'trainer'} />
          </ErrorBoundary>
        </section>
        <section hidden={module !== 'lichess'} className="module">
          <ErrorBoundary name="lichess">
            <Lichess shell={shell} />
          </ErrorBoundary>
        </section>
        <section hidden={module !== 'deep'} className="module">
          <ErrorBoundary name="deep">
            <Deep shell={shell} />
          </ErrorBoundary>
        </section>
        <section hidden={module !== 'cloud'} className="module">
          <ErrorBoundary name="cloud">
            <CloudAnalysis shell={shell} active={module === 'cloud'} />
          </ErrorBoundary>
        </section>
        <section hidden={module !== 'tablebases'} className="module">
          <ErrorBoundary name="tablebases">
            <Tablebases shell={shell} active={module === 'tablebases'} />
          </ErrorBoundary>
        </section>
        <section hidden={module !== 'books'} className="module">
          <ErrorBoundary name="books">
            <Books shell={shell} />
          </ErrorBoundary>
        </section>
        <section hidden={module !== 'eco'} className="module">
          <ErrorBoundary name="eco">
            <Eco shell={shell} />
          </ErrorBoundary>
        </section>
        <section hidden={module !== 'endgames'} className="module">
          <ErrorBoundary name="endgames">
            <Endgames shell={shell} active={module === 'endgames'} />
          </ErrorBoundary>
        </section>
        <section hidden={module !== 'crowd'} className="module">
          <ErrorBoundary name="crowd">
            <Crowd shell={shell} active={module === 'crowd'} />
          </ErrorBoundary>
        </section>
        <section hidden={module !== 'manager'} className="module">
          <ErrorBoundary name="manager">
            <Manager shell={shell} />
          </ErrorBoundary>
        </section>
        <section hidden={module !== 'reference'} className="module">
          <ErrorBoundary name="reference">
            <Reference shell={shell} />
          </ErrorBoundary>
        </section>
        <section hidden={module !== 'motifs'} className="module">
          <ErrorBoundary name="motifs">
            <Motifs shell={shell} />
          </ErrorBoundary>
        </section>
        <section hidden={module !== 'players'} className="module">
          <ErrorBoundary name="players">
            <Players shell={shell} />
          </ErrorBoundary>
        </section>
        <section hidden={module !== 'tournaments'} className="module">
          <ErrorBoundary name="tournaments">
            <Tournaments shell={shell} />
          </ErrorBoundary>
        </section>
        <section hidden={module !== 'stats'} className="module">
          <ErrorBoundary name="stats">
            <Stats shell={shell} active={module === 'stats'} />
          </ErrorBoundary>
        </section>
        <section hidden={module !== 'openings'} className="module">
          <ErrorBoundary name="openings">
            <Openings shell={shell} />
          </ErrorBoundary>
        </section>
        <section hidden={module !== 'match'} className="module">
          <ErrorBoundary name="match">
            <Match shell={shell} />
          </ErrorBoundary>
        </section>
        <section hidden={module !== 'engines'} className="module">
          <ErrorBoundary name="Engines">
            <Engines shell={shell} />
          </ErrorBoundary>
        </section>
        <section hidden={module !== 'settings'} className="module">
          <ErrorBoundary name="Settings">
            <Settings shell={shell} />
          </ErrorBoundary>
        </section>
        <section hidden={module !== 'soon'} className="module">
          <ErrorBoundary name="Planned feature">
            <Soon shell={shell} feature={soon} />
          </ErrorBoundary>
        </section>
        <section hidden={module !== 'tactics'} className="module">
          <ErrorBoundary name="Tactics">
            <Tactics shell={shell} active={module === 'tactics'} />
          </ErrorBoundary>
        </section>
      </main>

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
