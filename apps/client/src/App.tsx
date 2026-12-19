// Application shell: sidebar navigation, shared state (open database,
// analysis line), notifications and theme.

import { useCallback, useEffect, useState } from 'react';
import { call, inMobileApp, inNativeApp, isMobile, pickFolder, pickNewFolder } from './api';
import { applyBoardPrefs, type BoardPrefs, loadBoardPrefs } from './boardTheme';
import { START_FEN, storageGet, storageSet } from './chess';
import { BoardSettings } from './components/BoardSettings';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Icon, type IconName } from './components/Icon';
import { Analysis } from './modules/Analysis';
import { DatabaseView } from './modules/Database';
import { Home } from './modules/Home';
import { Online } from './modules/Online';
import { Play } from './modules/Play';
import { Tactics } from './modules/Tactics';
import type { DbInfo, Info, Line } from './types';

export type ModuleId = 'home' | 'database' | 'analysis' | 'play' | 'online' | 'tactics';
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
  go: (module: ModuleId) => void;
  openInAnalysis: (line: Line) => void;
  notify: (text: string, kind?: Toast['kind']) => void;
  openDatabase: () => Promise<void>;
  newDatabase: () => Promise<void>;
  theme: Theme;
  setTheme: (t: Theme) => void;
  /** Opens the board picker. */
  openBoardSettings: () => void;
  /** On phones: why the app's games database could not be opened. */
  dbError: string | null;
}

const NAV: { id: ModuleId; label: string; icon: IconName }[] = [
  { id: 'home', label: 'Home', icon: 'home' },
  { id: 'database', label: 'Database', icon: 'database' },
  { id: 'analysis', label: 'Analysis', icon: 'board' },
  { id: 'play', label: 'Play', icon: 'play' },
  { id: 'online', label: 'Online', icon: 'globe' },
  { id: 'tactics', label: 'Tactics', icon: 'target' },
];

let toastId = 0;

export default function App() {
  const [module, setModule] = useState<ModuleId>(() => {
    // A stored value from an older version may name a screen that is gone.
    const stored = storageGet<string>('sq.module', 'home');
    return NAV.find((n) => n.id === stored)?.id ?? 'home';
  });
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

  useEffect(() => {
    if (theme === 'system') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = theme;
    storageSet('sq.theme', theme);
  }, [theme]);

  useEffect(() => applyBoardPrefs(boardPrefs), [boardPrefs]);
  const openBoardSettings = useCallback(() => setBoardSettingsOpen(true), []);
  const closeBoardSettings = useCallback(() => setBoardSettingsOpen(false), []);

  const go = useCallback((m: ModuleId) => {
    setModule(m);
    storageSet('sq.module', m);
  }, []);

  const openInAnalysis = useCallback(
    (l: Line) => {
      setLine((prev) => ({ line: l, version: prev.version + 1 }));
      go('analysis');
    },
    [go],
  );

  const openAt = useCallback(
    async (path: string, create: boolean) => {
      try {
        const d = await call<DbInfo>('open_database', { path, create });
        setDb(d);
        notify(`Opened ${d.name}: ${d.games.toLocaleString()} games`, 'success');
        go('database');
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

  const shell: Shell = {
    info,
    db,
    setDb,
    go,
    openInAnalysis,
    notify,
    openDatabase,
    newDatabase,
    theme,
    setTheme,
    openBoardSettings,
    dbError,
  };

  return (
    <div className="app">
      <nav className="sidebar">
        <div className="brand">
          <span className="brand-mark" aria-hidden>
            {'\u265D\uFE0E\u265E\uFE0E\u265C\uFE0E'}
          </span>
          <span className="brand-name">{info?.name ?? '4 Knights'}</span>
        </div>
        {NAV.map((n) => (
          <button
            key={n.id}
            className={`nav-item ${module === n.id ? 'active' : ''}`}
            onClick={() => go(n.id)}
            aria-current={module === n.id ? 'page' : undefined}
          >
            <Icon name={n.icon} />
            <span>{n.label}</span>
          </button>
        ))}
        <div className="sidebar-spacer" />
        <div className="sidebar-db" title={db?.path}>
          {db ? (
            <>
              <span className="sidebar-db-name">{db.name}</span>
              <span className="muted">{db.games.toLocaleString()} games</span>
            </>
          ) : (
            <span className="muted">No database open</span>
          )}
        </div>
        <button className="nav-item sidebar-board" onClick={openBoardSettings}>
          <Icon name="palette" />
          <span>Board</span>
        </button>
        <div className="theme-switch" role="radiogroup" aria-label="Theme">
          {(['system', 'light', 'dark'] as Theme[]).map((t) => (
            <button
              key={t}
              role="radio"
              aria-checked={theme === t}
              className={theme === t ? 'active' : ''}
              onClick={() => setTheme(t)}
              title={`${t[0].toUpperCase()}${t.slice(1)} theme`}
            >
              <Icon name={t === 'system' ? 'auto' : t === 'light' ? 'sun' : 'moon'} />
            </button>
          ))}
        </div>
      </nav>

      <main className="main">
        {backendError && (
          <div className="banner error">
            The chess backend is not reachable: {backendError}
            {!inNativeApp && (
              <>
                {' '}
                Start it with <code>sq serve</code>.
              </>
            )}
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
        <section hidden={module !== 'tactics'} className="module">
          <ErrorBoundary name="Tactics">
            <Tactics shell={shell} active={module === 'tactics'} />
          </ErrorBoundary>
        </section>
      </main>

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
