// The Week in Chess: the week's tournament games in one free file, published
// every Monday since 1994 by Mark Crowther. It is free for personal use only,
// so the app fetches issues from the site itself when asked to, and nothing
// of it comes with the program.

import { call, inNativeApp } from '../api';
import { storageGet, storageSet } from '../chess';
import type { DbInfo, ImportReport } from '../types';
import type { DbKind } from './databases';

export const WEEKLY_SITE = 'https://theweekinchess.com/twic';
export const WEEKLY = { label: 'Weekly games', folder: 'weekly', kind: 'reference' } as const satisfies { label: string; folder: string; kind: DbKind };
/** The first issue whose games can be fetched. */
export const FIRST_ISSUE = 920;

/** How far back to go the first time, in weekly issues. */
export const HOW_FAR = [
  { issues: 4, label: 'Last 4 weeks' },
  { issues: 13, label: 'Last 3 months' },
  { issues: 52, label: 'Last year' },
  { issues: 104, label: 'Last 2 years' },
];

const KEY = 'sq.weekly';
const WEEK = 7 * 24 * 3600 * 1000;
/** Issue 1676 came out on Monday 21 December 2026; there is one every week. */
const KNOWN = { issue: 1676, day: Date.UTC(2026, 11, 21) };

/** The day an issue came out. */
export const issueDate = (n: number): Date => new Date(KNOWN.day + (n - KNOWN.issue) * WEEK);
/** The issue that should be the newest by now, without asking the site. */
export const expectedIssue = (now = Date.now()): number => KNOWN.issue + Math.floor((now - KNOWN.day) / WEEK);

/** The newest issue in the database, or null when none was fetched. */
export function lastIssue(): number | null {
  const n = storageGet<{ last?: unknown } | null>(KEY, null)?.last;
  return typeof n === 'number' && Number.isInteger(n) && n >= FIRST_ISSUE ? n : null;
}

/** The issues to fetch, oldest first, so that stopping part way leaves no gap. */
export function issuesToGet(latest: number, last: number | null, back: number): number[] {
  const from = Math.max(FIRST_ISSUE, last === null ? latest - back + 1 : last + 1);
  return Array.from({ length: Math.max(0, latest - from + 1) }, (_, i) => from + i);
}

/** What fetches: the native side of the app, as the site does not serve web pages of others. */
export interface Source {
  latest: () => Promise<number>;
  issue: (n: number) => Promise<string>;
}

const native: Source = {
  latest: async () => (await import('@tauri-apps/api/core')).invoke<number>('weekly_latest'),
  issue: async (number) => (await import('@tauri-apps/api/core')).invoke<string>('weekly_issue', { number }),
};

const said = (e: unknown): Error => (e instanceof Error ? e : new Error(String(e)));

export interface WeeklyResult {
  issues: number;
  games: number;
  database: DbInfo | null;
  latest: number;
}

/**
 * Fetches the issues that are not there yet into the database of weekly
 * games. Each is stored before the next is fetched, so what was fetched
 * stays when it is stopped or fails.
 */
export async function getWeekly(
  back: number,
  tell: (text: string, done: number, of: number) => void,
  stopped: () => boolean,
  stored: (d: DbInfo) => void,
  source: Source = native,
): Promise<WeeklyResult> {
  if (!inNativeApp && source === native) throw new Error('Weekly games can only be fetched by the installed app.');
  try {
    tell('Looking for new issues…', 0, 0);
    const latest = await source.latest();
    const path = await call<string>('own_database_path', { name: WEEKLY.folder });
    // The database was deleted since: start again.
    const there = await call<{ total: number }>('browse_names', { path, kind: 'event', limit: 1 }).then(
      (r) => r.total > 0,
      () => false,
    );
    const want = issuesToGet(latest, there ? lastIssue() : null, back);
    let games = 0;
    let issues = 0;
    let database: DbInfo | null = null;
    for (const n of want) {
      if (stopped()) break;
      tell(`Fetching issue ${n}…`, issues, want.length);
      const text = await source.issue(n);
      if (stopped()) break;
      tell(`Adding issue ${n}…`, issues, want.length);
      const r = await call<ImportReport>('import_pgn_text_into', { path, name: `twic${n}.pgn`, text, sync: true });
      games += r.games;
      issues++;
      database = r.database;
      storageSet(KEY, { last: n });
      stored(r.database);
    }
    return { issues, games, database, latest };
  } catch (e) {
    throw said(e);
  }
}
