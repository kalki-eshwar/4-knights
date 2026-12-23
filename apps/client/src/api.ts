// Bridge to the Rust application API. Inside the desktop app this goes
// through Tauri's IPC; in a plain browser (development) it goes to
// `sq serve` over HTTP via the Vite proxy.

import { importLimitBytes, importRefusal } from './importLimit';

/** Defined when the app is built as the website (see vite.config.ts). */
declare const __WEB_APP__: boolean | undefined;
/** The website: the app in a browser, for people who are signed in. Its databases are in the browser, so there are no folders. */
export const onWebsite = typeof __WEB_APP__ !== 'undefined' && __WEB_APP__;

/** Running inside the native app (desktop or mobile) rather than a browser. */
export const inNativeApp = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

/** Phone or tablet. iPadOS reports itself as a Mac, so touch decides. */
export const isMobile =
  typeof navigator !== 'undefined' &&
  (/iPhone|iPad|iPod|Android/i.test(navigator.userAgent) ||
    (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1));

/** The desktop app, where native file and folder dialogs are available. */
export const inDesktopApp = inNativeApp && !isMobile;

/**
 * The phone or tablet app. It keeps one database in its own storage and has
 * no folders to choose, so folder actions (which would fall back to typing a
 * path into `window.prompt`) are not offered there.
 */
export const inMobileApp = inNativeApp && isMobile;

/** The words of whatever a failed call rejected with. Tauri passes the
 *  command's error through as it is: usually a string, but it can be an
 *  object, which `String` would turn into "[object Object]". */
function errorText(e: unknown): string {
  if (typeof e === 'string') return e;
  if (e instanceof Error) return e.message;
  if (e && typeof e === 'object') {
    const { message, error } = e as { message?: unknown; error?: unknown };
    if (typeof message === 'string' && message) return message;
    if (typeof error === 'string' && error) return error;
    try {
      return JSON.stringify(e);
    } catch {
      // Not serialisable either.
    }
  }
  return String(e);
}

/**
 * Commands that can take minutes on a big database: an import, a merge or an
 * export, opening or catching up with a database whose index needs repair, a
 * search or a puzzle hunt through every game, and (on phones) waiting for the
 * database to open at start-up; and waiting for the person to sign in to
 * Lichess in the browser, which stops by itself; and an analysis. They have no time limit. Database commands that
 * find another one running answer "busy" within seconds.
 */
const UNLIMITED = new Set([
  'import_pgn',
  'import_pgn_text',
  'import_pgn_text_into',
  'rename_database',
  'delete_games',
  'restore_games',
  'update_game',
  'update_game_details',
  'find_duplicates',
  'similar_names',
  'rename_players',
  'mark_games',
  'set_marks',
  'rename_label',
  'browse_names',
  'rename_named',
  'set_named',
  'set_players',
  'merge_database',
  'export_database',
  'catalog_install',
  'catalog_add',
  'open_database',
  'database_info',
  'search_games',
  'puzzles',
  'startup_error',
  'oauth_wait',
  'add_puzzles',
  // Goes on until it is told to stop, when the person wants no limit.
  'analyse',
]);

/** How long any other command may take. */
const TIME_LIMIT_MS = 90_000;

/** The time limit of a command in milliseconds, or null if it has none. */
export const timeLimit = (cmd: string): number | null => (UNLIMITED.has(cmd) ? null : TIME_LIMIT_MS);

function noAnswer(cmd: string, ms: number): Error {
  return new Error(`The ${cmd} request got no answer in ${Math.round(ms / 1000)} s.`);
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// ---- Work in progress: any command that takes more than a moment is shown
// at the top of the window, so a wait never looks like a frozen app. ----

const SLOW_MS = 700;
/** Commands that run all the time or have a progress display of their own. */
const QUIET = new Set(['analyse', 'import_progress', 'game_state', 'position', 'play', 'bot_move', 'engine_options', 'oauth_wait', 'puzzle_store', 'add_puzzles']);
const LABELS: Record<string, string> = {
  search_games: 'Searching the games',
  tree: 'Reading the opening tree',
  import_pgn: 'Importing games',
  import_pgn_text: 'Importing games',
  import_pgn_text_into: 'Importing games',
  catalog_install: 'Setting up the database',
  catalog_add: 'Adding the games',
  merge_database: 'Merging databases',
  export_database: 'Exporting games',
  open_database: 'Opening the database',
  load_game: 'Loading the game',
  rename_database: 'Renaming the database',
  delete_games: 'Deleting games',
  restore_games: 'Bringing the games back',
  update_game: 'Saving the game',
  update_game_details: 'Saving the game',
  find_players: 'Looking for the player',
  player_tree: 'Reading the player’s games',
  player_report: 'Comparing the player’s openings',
  database_pgn: 'Gathering your games',
  find_duplicates: 'Looking for duplicate games',
  similar_names: 'Comparing the names',
  rename_players: 'Changing the names',
  set_players: 'Changing the names',
  rename_named: 'Changing the names',
  set_named: 'Changing the names',
  browse_names: 'Counting the names',
  mark_games: 'Marking the games',
  set_marks: 'Marking the games',
  rename_label: 'Changing the tag',
  parse_pgn: 'Reading the game',
  stored_puzzles: 'Choosing a puzzle',
  engine_probe: 'Checking the engine',
  stats: 'Gathering statistics',
};
const working = new Map<number, string>();
const listeners = new Set<(labels: string[]) => void>();
let workId = 0;
const announceWork = () => listeners.forEach((l) => l([...new Set(working.values())]));

/** Calls `listener` with what is taking a while, now and whenever it changes. */
export function watchWork(listener: (labels: string[]) => void): () => void {
  listeners.add(listener);
  listener([...new Set(working.values())]);
  return () => void listeners.delete(listener);
}

/** Set once the page starts to go away (reload, close, navigation). */
let leaving = false;
globalThis.addEventListener?.('pagehide', () => (leaving = true));

export async function call<T>(cmd: string, args: object = {}): Promise<T> {
  if (QUIET.has(cmd)) return run<T>(cmd, args);
  const id = ++workId;
  const timer = setTimeout(() => {
    working.set(id, LABELS[cmd] ?? 'Working');
    announceWork();
  }, SLOW_MS);
  try {
    return await run<T>(cmd, args);
  } finally {
    clearTimeout(timer);
    if (working.delete(id)) announceWork();
  }
}

/** The core in the page itself, which the website runs (see src/web/). */
let inPage: (<T>(cmd: string, args: object) => Promise<T>) | null = null;
export function useCore(f: NonNullable<typeof inPage>) {
  inPage = f;
}

async function run<T>(cmd: string, args: object): Promise<T> {
  const limit = timeLimit(cmd);
  if (inPage) return inPage<T>(cmd, args);
  if (inNativeApp) {
    const { invoke } = await import('@tauri-apps/api/core');
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const request = invoke<T>('api', { cmd, args });
      if (limit === null) return await request;
      // A command that never answers (a bug) would otherwise leave the
      // screen waiting for ever. It may still finish in Rust; its answer
      // is then dropped.
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(noAnswer(cmd, limit)), limit);
      });
      return await Promise.race([request, late]);
    } catch (e) {
      throw new Error(errorText(e));
    } finally {
      clearTimeout(timer);
    }
  }
  const controller = new AbortController();
  const timer = limit === null ? undefined : setTimeout(() => controller.abort(), limit);
  try {
    let response: Response | undefined;
    // `sq serve` says 503 only when it is too busy to take the request at
    // all, before reading it, so one more try cannot run a command twice.
    for (const wait of [0, 1000]) {
      if (wait) await pause(wait);
      try {
        response = await fetch(`/api/${encodeURIComponent(cmd)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(args),
          signal: controller.signal,
        });
      } catch {
        // The page is being reloaded or closed, which cancels its requests:
        // that is no failure to report or act on (the analysis board took
        // it for a broken engine and switched Stockfish off for good).
        if (leaving) return new Promise<never>(() => {});
        if (controller.signal.aborted && limit !== null) throw noAnswer(cmd, limit);
        // The browser's own words ("Failed to fetch", "Load failed") say nothing.
        throw new Error(`Could not reach the chess backend for ${cmd}.`);
      }
      if (response.status !== 503) break;
    }
    if (!response) throw new Error(`The ${cmd} request was not sent.`);
    let data: unknown;
    try {
      data = await response.json();
    } catch {
      if (leaving) return new Promise<never>(() => {});
      if (controller.signal.aborted && limit !== null) throw noAnswer(cmd, limit);
      throw new Error(`The ${cmd} request failed (${response.status}).`);
    }
    if (!response.ok) {
      const error = (data as { error?: unknown } | null)?.error;
      throw new Error(
        error !== undefined && error !== null ? errorText(error) : response.statusText || `HTTP ${response.status}`,
      );
    }
    return data as T;
  } finally {
    clearTimeout(timer);
  }
}

/** Asks for an existing folder. Returns null when cancelled. */
export async function pickFolder(title: string): Promise<string | null> {
  if (inDesktopApp) {
    const { open } = await import('@tauri-apps/plugin-dialog');
    const picked = await open({ title, directory: true, multiple: false });
    return typeof picked === 'string' ? picked : null;
  }
  return window.prompt(`${title}\n\nFolder path:`)?.trim() || null;
}

/** Asks where to create a new folder. Returns null when cancelled. */
export async function pickNewFolder(title: string, defaultName: string): Promise<string | null> {
  if (inDesktopApp) {
    const { save } = await import('@tauri-apps/plugin-dialog');
    return (await save({ title, defaultPath: defaultName })) ?? null;
  }
  return window.prompt(`${title}\n\nPath of the new database folder:`)?.trim() || null;
}

/** Asks for a file to open. Returns null when cancelled. */
export async function pickFile(title: string, name: string, extensions: string[]): Promise<string | null> {
  if (inDesktopApp) {
    const { open } = await import('@tauri-apps/plugin-dialog');
    const picked = await open({
      title,
      multiple: false,
      filters: extensions.length > 0 ? [{ name, extensions }] : undefined,
    });
    return typeof picked === 'string' ? picked : null;
  }
  return window.prompt(`${title}\n\nFile path:`)?.trim() || null;
}

/**
 * Lets the user choose a PGN file and reads it in the interface. Used where
 * the backend cannot open the file by path: phones, tablets and the browser
 * preview. Returns null when cancelled.
 */
export function readPgnFile(): Promise<{ name: string; text: string } | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.pgn,application/x-chess-pgn,text/plain';
    input.style.display = 'none';
    let settled = false;
    const finish = (value: { name: string; text: string } | null, error?: unknown) => {
      if (settled) return;
      settled = true;
      input.remove();
      if (error) reject(error instanceof Error ? error : new Error(String(error)));
      else resolve(value);
    };
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      if (!file) return finish(null);
      // Checked before reading, so a file too big for this device never
      // gets as far as using up its memory.
      const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
      const refusal = importRefusal(file, importLimitBytes(memory));
      if (refusal) return finish(null, new Error(refusal));
      try {
        finish({ name: file.name, text: await file.text() });
      } catch (e) {
        finish(null, e);
      }
    });
    input.addEventListener('cancel', () => finish(null));
    document.body.appendChild(input);
    input.click();
  });
}

/**
 * A file name made from free text (a player's or a book's name): characters
 * that separate folders or that some systems refuse become "-", so the save
 * dialog does not take "Smith/Jones.pgn" for a file in a folder "Smith".
 */
export function safeFileName(name: string): string {
  // eslint-disable-next-line no-control-regex
  const clean = name.replace(/[/\\:*?"<>|\u0000-\u001f\u007f]/g, '-').trim();
  return clean.replace(/^\.+/, '') || 'untitled';
}

/**
 * Saves text as a file: through the save dialog in the desktop app, and as a
 * download in a browser. Returns false when the user cancelled.
 */
export async function saveText(suggestedName: string, text: string): Promise<boolean> {
  suggestedName = safeFileName(suggestedName);
  if (inDesktopApp) {
    const { save } = await import('@tauri-apps/plugin-dialog');
    const path = await save({ title: 'Save', defaultPath: suggestedName });
    if (!path) return false;
    await call('save_text', { path, text });
    return true;
  }
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = suggestedName;
  a.style.display = 'none';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return true;
}

/** Lets the user choose text files and reads them. Returns [] when cancelled. */
export function readTextFiles(accept: string, multiple = true): Promise<{ name: string; text: string }[]> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = multiple;
    input.style.display = 'none';
    input.addEventListener('change', async () => {
      try {
        const files = Array.from(input.files ?? []);
        resolve(await Promise.all(files.map(async (f) => ({ name: f.name, text: await f.text() }))));
      } catch (e) {
        reject(e);
      } finally {
        input.remove();
      }
    });
    input.addEventListener('cancel', () => {
      input.remove();
      resolve([]);
    });
    document.body.append(input);
    input.click();
  });
}
