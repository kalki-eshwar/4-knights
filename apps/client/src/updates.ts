// Updates: the app itself (desktop; the stores update the phone apps) and
// content published upstream, such as game collections, opening books and
// engines. Looked for when the app starts and every hour while it is
// open, and on demand from Settings. With "Install updates automatically" on
// (the default) a new app version is installed in the background, and new
// versions of books and engines that were already downloaded are fetched.
// An installed app update waits for a restart, which the user chooses; the
// open tabs come back after it. Game collections change the user's database,
// so those always wait for a click.

import { useSyncExternalStore } from 'react';
import { call, inDesktopApp, inNativeApp } from './api';
import { addBook, isBook } from './books';
import { storageGet, storageSet } from './chess';
import { addEngineAt } from './engines';
import { every } from './shell/every';

export interface Offer {
  id: string;
  name: string;
  description: string;
  /** `database`: one of the built-in databases, whole (the Masters one). */
  kind: 'games' | 'book' | 'engine' | 'database';
  /** For games: the database it is added to (`ocd`); none means the user's own. */
  database?: string | null;
  version: string;
  size: number;
}

interface Installed {
  id: string;
  version: string;
  kind: Offer['kind'];
  database?: string | null;
  name: string;
  path: string;
  text: string | null;
}

export interface AppUpdate {
  version: string;
  notes: string;
}

interface State {
  checking: boolean;
  checkedAt: number;
  error: string | null;
  app: AppUpdate | null;
  /** A new version that is installed and starts with the next restart. */
  ready: AppUpdate | null;
  /** Everything upstream offers for this device. */
  content: Offer[];
  /** Content versions installed here, by pack id. */
  installed: Record<string, string>;
  /** Pack id or 'app' while it downloads, with progress 0 to 1 (null when unknown). */
  busy: { id: string; progress: number | null } | null;
  autoInstall: boolean;
}

let state: State = {
  checking: false,
  checkedAt: storageGet('sq.updates.checked', 0),
  error: null,
  app: null,
  ready: null,
  content: [],
  installed: storageGet('sq.content.installed', {}),
  busy: null,
  autoInstall: storageGet('sq.updates.autoinstall', true),
};
const listeners = new Set<() => void>();
const set = (next: Partial<State>) => {
  state = { ...state, ...next };
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** Installed content that has a newer version. What was never installed is the user's choice, not an update. */
export const contentDue = (s: Pick<State, 'content' | 'installed'>): Offer[] =>
  s.content.filter((o) => s.installed[o.id] !== undefined && s.installed[o.id] !== o.version);

const message = (e: unknown) => (e instanceof Error ? e.message : typeof e === 'string' ? e : JSON.stringify(e));

// The handle of the update found, kept out of the store (it is not plain data).
let pendingApp: { downloadAndInstall: (cb?: (e: { event: string; data?: { contentLength?: number; chunkLength?: number } }) => void) => Promise<void> } | null = null;

async function checkApp(): Promise<void> {
  if (!inDesktopApp) return;
  const { check } = await import('@tauri-apps/plugin-updater');
  const update = await check();
  // The version just installed is still "new" to the updater until the restart.
  if (update && state.ready?.version === update.version) return set({ app: null });
  pendingApp = update;
  set({ app: update ? { version: update.version, notes: update.body ?? '' } : null });
}

async function checkContent(): Promise<void> {
  if (!inNativeApp) return;
  // A Tauri command of its own, not part of the `api` call.
  const { invoke } = await import('@tauri-apps/api/core');
  set({ content: await invoke<Offer[]>('content_list') });
}

/** Looks for updates. Errors are kept for Settings; a quiet failure is fine offline. */
export async function checkForUpdates(opts: { automatic?: boolean } = {}): Promise<void> {
  if (state.checking || !inNativeApp) return;
  set({ checking: true, error: null });
  const errors: string[] = [];
  await checkApp().catch((e) => errors.push(`App: ${message(e)}`));
  await checkContent().catch((e) => errors.push(`Content: ${message(e)}`));
  storageSet('sq.updates.checked', Date.now());
  set({ checking: false, checkedAt: Date.now(), error: errors.length ? errors.join(' ') : null });
  if (opts.automatic && state.autoInstall) {
    for (const o of contentDue(state)) {
      // Games change a database, so they wait for a click.
      if (o.kind === 'games' || o.kind === 'database') continue;
      await installContent(o).catch(() => undefined);
    }
    // The app is installed in the background; the restart is the user's call.
    if (state.app && !state.busy) await installAppUpdate().catch(() => undefined);
  }
}

/** Downloads a pack and puts it where it is used: the database, the books or the engines. */
export async function installContent(offer: Offer): Promise<void> {
  const { invoke } = await import('@tauri-apps/api/core');
  const { listen } = await import('@tauri-apps/api/event');
  set({ busy: { id: offer.id, progress: 0 }, error: null });
  const stop = await listen<{ id: string; done: number; total: number }>('content-progress', (e) => {
    if (e.payload.id === offer.id) {
      set({ busy: { id: offer.id, progress: e.payload.total ? e.payload.done / e.payload.total : null } });
    }
  });
  try {
    const got = await invoke<Installed>('content_install', { id: offer.id });
    if (got.kind === 'games' && got.database) {
      await call('catalog_add', { id: got.database, path: got.path });
    } else if (got.kind === 'games') {
      await call('import_pgn', { path: got.path });
    } else if (got.kind === 'book') {
      const book: unknown = JSON.parse(got.text ?? '');
      if (!isBook(book)) throw new Error('The book file is not in a format this app reads.');
      addBook(book);
    } else if (got.kind === 'engine') {
      await addEngineAt(got.path);
    }
    const installed = { ...state.installed, [got.id]: got.version };
    storageSet('sq.content.installed', installed);
    set({ installed });
  } catch (e) {
    set({ error: `${offer.name}: ${message(e)}` });
    throw e;
  } finally {
    stop();
    set({ busy: null });
  }
}

/** Downloads and installs the new app. It starts with the next restart (see `restartApp`). */
export async function installAppUpdate(): Promise<void> {
  if (!pendingApp || state.busy) return;
  const offered = state.app;
  set({ busy: { id: 'app', progress: 0 }, error: null });
  let total = 0;
  let done = 0;
  try {
    await pendingApp.downloadAndInstall((e) => {
      if (e.event === 'Started') total = e.data?.contentLength ?? 0;
      if (e.event === 'Progress') {
        done += e.data?.chunkLength ?? 0;
        set({ busy: { id: 'app', progress: total ? done / total : null } });
      }
    });
    pendingApp = null;
    set({ busy: null, app: null, ready: offered });
  } catch (e) {
    set({ error: `Update: ${message(e)}`, busy: null });
    throw e;
  }
}

let beforeRestart: () => void = () => undefined;

/** The shell says what must be saved before the app restarts (the open tabs). */
export function onBeforeRestart(fn: () => void) {
  beforeRestart = fn;
}

/** Restarts the app, which then runs the version that was installed. */
export async function restartApp(): Promise<void> {
  try {
    beforeRestart();
    const { relaunch } = await import('@tauri-apps/plugin-process');
    await relaunch();
  } catch (e) {
    set({ error: `Restart: ${message(e)}` });
    throw e;
  }
}

/** A pack was taken off this device: it is on offer again. */
export function forgetContent(id: string) {
  const { [id]: _, ...installed } = state.installed;
  storageSet('sq.content.installed', installed);
  set({ installed });
}

export function setAutoInstall(autoInstall: boolean) {
  storageSet('sq.updates.autoinstall', autoInstall);
  set({ autoInstall });
}

const HOUR = 3600 * 1000;
/** Starting the app again right away does not look again. */
const JUST_CHECKED = 10 * 60 * 1000;

/** Called once when the app starts, and again every hour while it stays open. */
let started = false;
export function checkAtLaunch() {
  if (started) return;
  started = true;
  const recent = Date.now() - state.checkedAt < JUST_CHECKED;
  every(HOUR, () => checkForUpdates({ automatic: true }), recent ? state.checkedAt : 0);
}

export const useUpdates = () => useSyncExternalStore(subscribe, () => state);
