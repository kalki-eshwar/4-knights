// The tabs of the app: Home first and always there, then the screens and
// games the user opened, in the order they were opened. This file is the
// plain logic (opening, closing, stepping through a list of games, saving
// and reading back); App.tsx holds the state and tabs.tsx draws it.

import type { Color, GameHeader, Line } from '../types';
import type { GTree } from './gametree';
import type { Notes } from '../annotations';
import type { RoundGame } from './broadcasts';

export const HOME_ID = 'home';
/** How many tabs are kept for the next start. */
export const MAX_SAVED = 40;

/** Where a game was picked from: the search behind it, to step to the next game. */
export interface GameListSeed {
  /** The search that found the games (without paging). */
  query: Record<string, unknown>;
  /** The position the search looked for: the next game opens at it. */
  fen?: string;
  label?: string;
}

export interface GameList extends GameListSeed {
  /** The database the ids belong to. */
  dbPath: string;
  /** Every game of the search, in order; null until read (and after a restart). */
  ids: number[] | null;
  /** Where the shown game is in `ids`; -1 while that is not known. */
  index: number;
  total: number | null;
}

/** The games of a broadcast round a game was opened from, to step through and to choose from. */
export interface RoundList {
  tourId: string;
  tourName: string;
  roundId: string;
  roundName: string;
  /** The rounds of the tournament, to move to another one; null until read. */
  rounds: { id: string; name: string }[] | null;
  /** The games of the round, kept in memory only (read again after a restart); null until read. */
  games: RoundGame[] | null;
  /** The key of the game shown (`RoundGame.key`): it follows the game when the round is read again. */
  key: string;
  /** Where the shown game is in `games`; -1 while that is not known. */
  index: number;
  /** When `games` was read (ms since 1970), to read a live round again. */
  readAt: number;
}

/** What a game tab shows now: enough to draw its preview and to open it again. */
export interface Snapshot {
  startFen: string;
  tree: GTree;
  notes: Notes;
  /** The node on the board. */
  cur: number;
  fen: string;
  /** Half-moves played on the main line. */
  plies: number;
  header?: GameHeader;
  title?: string;
  orientation: Color;
}

export interface Tab {
  id: string;
  kind: 'home' | 'screen' | 'game';
  /** A screen tab's screen (a `ModuleId` of the app). */
  module?: string;
  /** A database tab: the folder of the database it shows (the main database while it is in front). */
  dbPath?: string;
  /** The ribbon shown with it (a `SectionId` of the app). */
  section?: string | null;
  /** A game tab: what it was opened with (`version` counts the times it was replaced). */
  line?: Line;
  version?: number;
  snap?: Snapshot;
  list?: GameList;
  /** A game opened from a broadcast round. */
  round?: RoundList;
}

export const homeTab = (): Tab => ({ id: HOME_ID, kind: 'home' });
export const screenId = (m: string) => `screen:${m}`;
/** The tab of a database: one for each, so several can be open side by side. */
export const databaseTabId = (path: string) => `screen:database:${path}`;

let counter = 0;
/** A new id for a game tab, unlike any earlier one (also after a restart). */
export function newGameId(): string {
  return `game:${Date.now().toString(36)}${(counter++).toString(36)}`;
}

/** The tabs with `tab` added at the end; a screen that is already open is not added twice. */
export function withTab(tabs: Tab[], tab: Tab): Tab[] {
  return tabs.some((t) => t.id === tab.id) ? tabs : [...tabs, tab];
}

/** `id` moved to place `to` of the tabs (Home stays first, so the least is 1). */
export function moveTab(tabs: Tab[], id: string, to: number): Tab[] {
  if (id === HOME_ID) return tabs;
  const from = tabs.findIndex((t) => t.id === id);
  if (from < 0) return tabs;
  const rest = tabs.filter((t) => t.id !== id);
  const at = Math.max(1, Math.min(rest.length, to));
  if (at === from) return tabs;
  rest.splice(at, 0, tabs[from]);
  return rest;
}

/** The tab to show once `closing` is gone: its right neighbour, else its left one. */
export function afterClose(tabs: Tab[], active: string, closing: string): string {
  if (active !== closing) return tabs.some((t) => t.id === active) ? active : HOME_ID;
  const at = tabs.findIndex((t) => t.id === closing);
  const rest = tabs.filter((t) => t.id !== closing);
  return (rest[at] ?? rest[at - 1] ?? rest[0] ?? homeTab()).id;
}

/** The tabs without `closing`; Home cannot be closed. */
export function withoutTab(tabs: Tab[], closing: string): Tab[] {
  return closing === HOME_ID ? tabs : tabs.filter((t) => t.id !== closing);
}

/** The game tab used last among those open, for the screens that work on "the game on the board". */
export function lastGameTab(tabs: Tab[], preferred: string | null): Tab | null {
  const preferredTab = tabs.find((t) => t.id === preferred && t.kind === 'game');
  return preferredTab ?? [...tabs].reverse().find((t) => t.kind === 'game') ?? null;
}

/** The index to go to from `list`'s, `delta` games on, or null at either end or when unknown. */
export function stepIndex(list: Pick<GameList, 'ids' | 'index' | 'total'>, delta: number): number | null {
  if (!list.ids || list.index < 0) return null;
  const next = list.index + delta;
  return next >= 0 && next < list.ids.length ? next : null;
}

/** The index to go to from `round`'s, `delta` games on, or null at either end or when unknown. */
export function stepRoundIndex(round: Pick<RoundList, 'games' | 'index'>, delta: number): number | null {
  if (!round.games || round.index < 0) return null;
  const next = round.index + delta;
  return next >= 0 && next < round.games.length ? next : null;
}

/** Where the game with `key` is in a round that was read again; `hint` (its old place) when it is not there. */
export function roundIndexOf(games: Pick<RoundGame, 'key'>[], key: string, hint: number): number {
  const at = games.findIndex((g) => g.key === key);
  if (at >= 0) return at;
  return hint >= 0 && hint < games.length ? hint : -1;
}

/** Where a game is in a list: its position, or -1 when the list does not have it. */
export function indexInList(ids: number[], id: number | undefined, hint = -1): number {
  if (id === undefined) return -1;
  if (ids[hint] === id) return hint;
  return ids.indexOf(id);
}

/** The position a game tab opens at: the start, or the move it was opened on. */
export function lineFen(l: Line): string {
  const at = l.cur ?? 0;
  if (l.imported) {
    const n = l.imported.tree.nodes[at];
    return n?.move ? n.move.fen : l.startFen;
  }
  return at > 0 && l.moves[at - 1] ? l.moves[at - 1].fen : l.startFen;
}

/** How many half-moves a line has on its main line. */
export function lineLength(l: Line): number {
  if (!l.imported) return l.moves.length;
  const nodes = l.imported.tree.nodes;
  let n = 0;
  let at = 0;
  while (nodes[at]?.children.length && n < nodes.length) {
    at = nodes[at].children[0];
    n++;
  }
  return n;
}

const players = (h: GameHeader) => `${h.white} – ${h.black}`;

/** The name on a tab; `databaseName` is the name of the database a database tab shows. */
export function tabTitle(tab: Tab, screenLabel: (m: string) => string, databaseName?: (path: string) => string | undefined): string {
  if (tab.kind === 'home') return 'Home';
  if (tab.kind === 'screen') {
    if (tab.dbPath) return databaseName?.(tab.dbPath) ?? screenLabel('database');
    return tab.module ? screenLabel(tab.module) : 'Screen';
  }
  const header = tab.snap?.header ?? tab.line?.header;
  if (header && (header.white || header.black)) return players(header);
  return tab.snap?.title ?? tab.line?.title ?? 'Analysis board';
}

// ---------------------------------------------------------------- saving

interface SavedGame {
  startFen: string;
  tree: GTree;
  notes: Notes;
  cur: number;
  header?: GameHeader;
  title?: string;
  orientation: Color;
}

interface SavedTab {
  id: string;
  kind: 'screen' | 'game';
  module?: string;
  dbPath?: string;
  section?: string | null;
  game?: SavedGame;
  list?: { query: Record<string, unknown>; fen?: string; label?: string; dbPath: string; index: number; total: number | null };
  round?: { tourId: string; tourName: string; roundId: string; roundName: string; key: string; index: number };
}

export interface SavedTabs {
  v: 1;
  active: string;
  tabs: SavedTab[];
}

/** The tabs as plain data for the next start. A game's list keeps its search, not its ids (a long list would not fit). */
export function saveTabs(tabs: Tab[], active: string): SavedTabs {
  const out: SavedTab[] = [];
  for (const t of tabs) {
    if (t.kind === 'screen' && t.module) out.push({ id: t.id, kind: 'screen', module: t.module, dbPath: t.dbPath, section: t.section ?? null });
    else if (t.kind === 'game') {
      const s = t.snap;
      const l = t.line;
      if (!s && !l) continue;
      out.push({
        id: t.id,
        kind: 'game',
        game: s
          ? { startFen: s.startFen, tree: s.tree, notes: s.notes, cur: s.cur, header: s.header, title: s.title, orientation: s.orientation }
          : { startFen: l!.startFen, tree: l!.imported?.tree ?? { nodes: [] }, notes: l!.imported?.notes ?? {}, cur: l!.cur ?? 0, header: l!.header, title: l!.title, orientation: l!.orientation ?? 'w' },
        list: t.list ? { query: t.list.query, fen: t.list.fen, label: t.list.label, dbPath: t.list.dbPath, index: t.list.index, total: t.list.total } : undefined,
        round: t.round ? { tourId: t.round.tourId, tourName: t.round.tourName, roundId: t.round.roundId, roundName: t.round.roundName, key: t.round.key, index: t.round.index } : undefined,
      });
    }
  }
  // Keep the newest if there are too many; the active one always stays.
  let kept = out;
  if (out.length > MAX_SAVED) {
    kept = out.slice(out.length - MAX_SAVED);
    const a = out.find((t) => t.id === active);
    if (a && !kept.includes(a)) kept = [a, ...kept.slice(1)];
  }
  return { v: 1, active, tabs: kept };
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isStr = (x: unknown): x is string => typeof x === 'string';
const isInt = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x);

/** Whether `t` is a game tree that the board can open: nodes numbered in order, linked both ways. */
export function validTree(t: unknown): t is GTree {
  if (!isObj(t) || !Array.isArray(t.nodes) || t.nodes.length === 0 || t.nodes.length > 20000) return false;
  const nodes = t.nodes as unknown[];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (!isObj(n) || n.id !== i || !Array.isArray(n.children) || !isInt(n.parent)) return false;
    if (i === 0 ? n.parent !== -1 || n.move !== null : !(n.parent >= 0 && n.parent < nodes.length && n.parent !== i)) return false;
    if (i > 0) {
      const m = n.move;
      if (!isObj(m) || !isStr(m.uci) || !isStr(m.san) || !isStr(m.fen)) return false;
    }
    for (const c of n.children as unknown[]) {
      if (!isInt(c) || c <= 0 || c >= nodes.length) return false;
      const child = nodes[c] as Record<string, unknown>;
      if (!isObj(child) || child.parent !== i) return false;
    }
  }
  // Every move node must hang from its parent's children, or it is lost to the board.
  for (let i = 1; i < nodes.length; i++) {
    const parent = nodes[(nodes[i] as { parent: number }).parent] as { children: number[] };
    if (!parent.children.includes(i)) return false;
  }
  return true;
}

function validHeader(h: unknown): h is GameHeader {
  return isObj(h) && isStr(h.white) && isStr(h.black) && isStr(h.result);
}

function restoreGame(g: unknown): SavedGame | null {
  if (!isObj(g) || !isStr(g.startFen) || !validTree(g.tree)) return null;
  const cur = isInt(g.cur) && g.cur >= 0 && g.cur < g.tree.nodes.length ? g.cur : 0;
  return {
    startFen: g.startFen,
    tree: g.tree,
    notes: isObj(g.notes) ? (g.notes as Notes) : {},
    cur,
    header: validHeader(g.header) ? g.header : undefined,
    title: isStr(g.title) ? g.title : undefined,
    orientation: g.orientation === 'b' ? 'b' : 'w',
  };
}

/** The tabs read back from what `saveTabs` wrote. Anything damaged is left out; null if nothing usable. */
export function restoreTabs(raw: unknown, screens: readonly string[], sections: readonly string[]): { tabs: Tab[]; active: string } | null {
  if (!isObj(raw) || raw.v !== 1 || !Array.isArray(raw.tabs)) return null;
  const tabs: Tab[] = [homeTab()];
  const seen = new Set<string>([HOME_ID]);
  for (const r of raw.tabs.slice(0, MAX_SAVED) as unknown[]) {
    if (!isObj(r) || !isStr(r.id) || seen.has(r.id)) continue;
    if (r.kind === 'screen' && isStr(r.module) && screens.includes(r.module)) {
      const section = isStr(r.section) && sections.includes(r.section) ? r.section : null;
      const dbPath = r.module === 'database' && isStr(r.dbPath) && r.dbPath ? r.dbPath : undefined;
      tabs.push({ id: r.id, kind: 'screen', module: r.module, dbPath, section });
      seen.add(r.id);
    } else if (r.kind === 'game') {
      const g = restoreGame(r.game);
      if (!g) continue;
      const tab: Tab = {
        id: r.id,
        kind: 'game',
        version: 1,
        line: {
          startFen: g.startFen,
          moves: [],
          header: g.header,
          title: g.title,
          orientation: g.orientation,
          cur: g.cur,
          imported: { tree: g.tree, notes: g.notes },
        },
      };
      const l = r.list;
      if (isObj(l) && isObj(l.query) && isStr(l.dbPath)) {
        tab.list = {
          query: l.query,
          fen: isStr(l.fen) ? l.fen : undefined,
          label: isStr(l.label) ? l.label : undefined,
          dbPath: l.dbPath,
          ids: null,
          index: isInt(l.index) ? l.index : -1,
          total: isInt(l.total) ? l.total : null,
        };
      }
      const b = r.round;
      if (isObj(b) && isStr(b.tourId) && isStr(b.roundId) && b.tourId && b.roundId) {
        tab.round = {
          tourId: b.tourId,
          tourName: isStr(b.tourName) ? b.tourName : '',
          roundId: b.roundId,
          roundName: isStr(b.roundName) ? b.roundName : '',
          rounds: null,
          games: null,
          key: isStr(b.key) ? b.key : '',
          index: isInt(b.index) ? b.index : -1,
          readAt: 0,
        };
      }
      tabs.push(tab);
      seen.add(r.id);
    }
  }
  const active = isStr(raw.active) && seen.has(raw.active) ? raw.active : HOME_ID;
  return { tabs, active };
}
