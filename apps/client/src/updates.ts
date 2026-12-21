// Updates: the app itself (desktop; the stores update the phone apps) and
// content published upstream, such as game collections, opening books and
// engines. Checked when the app starts and every few hours while it is open
// (unless "Check for updates automatically" is switched off), and on demand
// from Settings. With "Install updates automatically" on (the default) a new app version
// is installed as the app starts, and new versions of books and engines that
// were already downloaded are fetched in the background. Game collections
// change the user's database, so those always wait for a click.

import { useSyncExternalStore } from 'react';
import { call, inDesktopApp, inNativeApp } from './api';
import { addBook, isBook } from './books';
import { storageGet, storageSet } from './chess';
import { addEngineAt } from './engines';

export interface Offer {
  id: string;
  name: string;
  description: string;
  kind: 'games' | 'book' | 'engine';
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
  /** Everything upstream offers for this device. */
  content: Offer[];
  /** Content versions installed here, by pack id. */
  installed: Record<string, string>;
  /** Pack id or 'app' while it downloads, with progress 0 to 1 (null when unknown). */
  busy: { id: string; progress: number | null } | null;
  /** Look for updates by itself, at launch and every few hours. */
  autoCheck: boolean;
  autoInstall: boolean;
}

const DAY = 24 * 3600 * 1000;

let state: State = {
  checking: false,
  checkedAt: storageGet('sq.updates.checked', 0),
  error: null,
  app: null,
  content: [],
  installed: storageGet('sq.content.installed', {}),
  busy: null,
  autoCheck: storageGet('sq.updates.autocheck', true),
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

/** Content that is new, or newer than what is installed. */
export const contentDue = (s: Pick<State, 'content' | 'installed'>): Offer[] =>
  s.content.filter((o) => s.installed[o.id] !== o.version);

const message = (e: unknown) => (e instanceof Error ? e.message : typeof e === 'string' ? e : JSON.stringify(e));

// The handle of the update found, kept out of the store (it is not plain data).
let pendingApp: { downloadAndInstall: (cb?: (e: { event: string; data?: { contentLength?: number; chunkLength?: number } }) => void) => Promise<void> } | null = null;

async function checkApp(): Promise<void> {
  if (!inDesktopApp) return;
  const { check } = await import('@tauri-apps/plugin-updater');
  const update = await check();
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
export async function checkForUpdates(opts: { automatic?: boolean; atLaunch?: boolean } = {}): Promise<void> {
  if (state.checking || !inNativeApp) return;
  set({ checking: true, error: null });
  const errors: string[] = [];
  await checkApp().catch((e) => errors.push(`App: ${message(e)}`));
  await checkContent().catch((e) => errors.push(`Content: ${message(e)}`));
  storageSet('sq.updates.checked', Date.now());
  set({ checking: false, checkedAt: Date.now(), error: errors.length ? errors.join(' ') : null });
  if (opts.automatic && state.autoCheck && state.autoInstall) {
    for (const o of contentDue(state)) {
      // Games change the user's database, so they wait for a click, and so do
      // things never downloaded: updates only, never first installs.
      if (o.kind === 'games' || state.installed[o.id] === undefined) continue;
      await installContent(o).catch(() => undefined);
    }
    // The app replaces itself as it starts, when a restart costs nothing.
    if (opts.atLaunch && state.app) await installAppUpdate().catch(() => undefined);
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

/** Downloads the new app and restarts into it. */
export async function installAppUpdate(): Promise<void> {
  if (!pendingApp) return;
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
    const { relaunch } = await import('@tauri-apps/plugin-process');
    await relaunch();
  } catch (e) {
    set({ error: `Update: ${message(e)}`, busy: null });
    throw e;
  }
}

/** Switches the automatic look for updates on or off. Switched on, it looks at once. */
export function setAutoCheck(autoCheck: boolean) {
  storageSet('sq.updates.autocheck', autoCheck);
  set({ autoCheck });
  if (autoCheck) void checkForUpdates({ automatic: true });
}

export function setAutoInstall(autoInstall: boolean) {
  storageSet('sq.updates.autoinstall', autoInstall);
  set({ autoInstall });
}

const SIX_HOURS = 6 * 3600 * 1000;

/** Called once when the app starts, and again every few hours while it stays open. */
let started = false;
export function checkAtLaunch() {
  if (started) return;
  started = true;
  const run = (atLaunch: boolean) => {
    if (!state.autoCheck) return;
    if (Date.now() - state.checkedAt < (atLaunch ? SIX_HOURS : DAY)) return;
    void checkForUpdates({ automatic: true, atLaunch });
  };
  run(true);
  window.setInterval(() => run(false), SIX_HOURS);
}

export const useUpdates = () => useSyncExternalStore(subscribe, () => state);
