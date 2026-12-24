// Broadcasts: live and past tournaments from lichess.org, with their games.
// Public, no sign-in. Plain functions only; the screen is modules/Broadcasts.tsx.

import { turnOf } from '../chess';
import type { Color } from '../types';

export interface BroadcastTour {
  id: string;
  name: string;
  slug?: string;
  url?: string;
  tier?: number;
  dates?: number[];
  info?: { format?: string; tc?: string; location?: string; players?: string; website?: string; standings?: string };
}
export interface BroadcastRound {
  id: string;
  name: string;
  url?: string;
  startsAt?: number;
  finished?: boolean;
  ongoing?: boolean;
}
/** One line of the list: a tournament and the round to look at. */
export interface BroadcastPreview {
  tour: BroadcastTour;
  round: BroadcastRound;
  group?: string;
}
export interface BroadcastTop {
  active: BroadcastPreview[];
  upcoming: BroadcastPreview[];
  past: BroadcastPreview[];
  nextPage: number | null;
}
export interface BroadcastDetail {
  tour: BroadcastTour;
  rounds: BroadcastRound[];
  defaultRoundId?: string;
}

async function get(path: string, accept: string): Promise<Response> {
  let r: Response;
  try {
    // Lichess lets answers be used again for 15 seconds: a live game read from such a copy would stand still.
    r = await fetch(`https://lichess.org${path}`, { headers: { Accept: accept }, cache: 'no-store' });
  } catch {
    throw new Error('Could not reach lichess.org. Check the internet connection.');
  }
  if (r.status === 429) throw new Error('Lichess asks for a pause. Try again in a minute.');
  if (r.status === 404) throw new Error('Lichess has no such broadcast.');
  if (!r.ok) throw new Error(`Lichess answered ${r.status}.`);
  return r;
}

const list = (v: unknown): BroadcastPreview[] => (Array.isArray(v) ? (v as BroadcastPreview[]).filter((p) => p?.tour?.id && p?.round?.id) : []);

interface Paged {
  currentPageResults?: unknown;
  nextPage?: number | null;
}
const page = (p: Paged) => ({ results: list(p.currentPageResults), nextPage: typeof p.nextPage === 'number' ? p.nextPage : null });

/** The list on lichess.org/broadcast. Only the first page has live and upcoming ones. */
export async function fetchTop(pageNo = 1): Promise<BroadcastTop> {
  const j = (await (await get(`/api/broadcast/top?page=${pageNo}`, 'application/json')).json()) as Record<string, unknown>;
  const past = page((j.past ?? {}) as Paged);
  return { active: list(j.active), upcoming: list(j.upcoming), past: past.results, nextPage: past.nextPage };
}

/** Broadcasts of any age whose name, place or players match `q` (Lichess's own search); 24 to a page. */
export async function fetchSearch(q: string, pageNo = 1): Promise<{ results: BroadcastPreview[]; nextPage: number | null }> {
  const text = q.trim();
  if (text.length < 2) return { results: [], nextPage: null };
  return page((await (await get(`/api/broadcast/search?q=${encodeURIComponent(text)}&page=${pageNo}`, 'application/json')).json()) as Paged);
}

export type BroadcastView = 'live' | 'soon' | 'finished';

/** The current broadcasts sorted by what their round is doing. A tournament between rounds waits for its next one, so it is "soon". */
export function groupCurrent(active: BroadcastPreview[], upcoming: BroadcastPreview[], now = Date.now()): { live: BroadcastPreview[]; soon: BroadcastPreview[] } {
  const all = [...active, ...upcoming];
  const seen = new Set<string>();
  const live: BroadcastPreview[] = [];
  const soon: BroadcastPreview[] = [];
  for (const p of all) {
    if (seen.has(p.tour.id)) continue;
    seen.add(p.tour.id);
    (roundStatus(p.round, now) === 'live' ? live : soon).push(p);
  }
  // The next to start first, then those between rounds, then those with no time set.
  const rank = (p: BroadcastPreview) => (p.round.finished ? 1 : p.round.startsAt ? 0 : 2);
  soon.sort((a, b) => rank(a) - rank(b) || (a.round.startsAt ?? 0) - (b.round.startsAt ?? 0));
  return { live, soon };
}

/** What to show first: live games if there are any, else what starts next, else the finished ones. */
export function firstView(counts: { live: number; soon: number }): BroadcastView {
  return counts.live > 0 ? 'live' : counts.soon > 0 ? 'soon' : 'finished';
}

export async function fetchTour(id: string): Promise<BroadcastDetail> {
  if (!/^[A-Za-z0-9]{8}$/.test(id)) throw new Error('That is not a broadcast.');
  const j = (await (await get(`/api/broadcast/${id}`, 'application/json')).json()) as Partial<BroadcastDetail>;
  if (!j.tour) throw new Error('Lichess sent no broadcast.');
  return { tour: j.tour, rounds: Array.isArray(j.rounds) ? j.rounds : [], defaultRoundId: j.defaultRoundId };
}

/** All the games of a round as PGN, with the moves so far, clocks and engine marks. */
export async function fetchRound(id: string): Promise<string> {
  if (!/^[A-Za-z0-9]{8}$/.test(id)) throw new Error('That is not a round.');
  return (await get(`/api/broadcast/round/${id}.pgn`, 'application/x-chess-pgn')).text();
}

/** The games of a stream of PGN as they become complete: three line ends close one. */
export function gameSplitter(onGame: (pgn: string) => void): (text: string) => void {
  let rest = '';
  return (text) => {
    const parts = (rest + text.replace(/\r/g, '')).split('\n\n\n');
    rest = parts.pop()!;
    for (const p of parts) if (p.trim()) onGame(p.trim() + '\n');
  };
}

/** Every game of a round, and each again whenever a move is made in it, until the connection ends. */
/** Lichess says something at least once a minute; after this long without, the connection is dead. */
const SILENT_MS = 75_000;
const OPEN_MS = 15_000;

export async function fetchStream(id: string, onOpen: () => void, onGame: (pgn: string) => void, signal: AbortSignal): Promise<void> {
  if (!/^[A-Za-z0-9]{8}$/.test(id)) throw new Error('That is not a round.');
  // A connection can die without ending: another network, a computer that slept.
  const dead = new AbortController();
  const end = () => dead.abort();
  signal.addEventListener('abort', end);
  let timer = setTimeout(end, OPEN_MS);
  try {
    await listen(id, onOpen, onGame, dead.signal, () => {
      clearTimeout(timer);
      timer = setTimeout(end, SILENT_MS);
    });
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', end);
  }
}

async function listen(id: string, onOpen: () => void, onGame: (pgn: string) => void, signal: AbortSignal, alive: () => void): Promise<void> {
  const r = await fetch(`https://lichess.org/api/stream/broadcast/round/${id}.pgn`, { cache: 'no-store', signal });
  if (!r.ok || !r.body) throw new Error(`Lichess answered ${r.status}.`);
  alive();
  onOpen();
  const reader = r.body.getReader();
  const words = new TextDecoder();
  const take = gameSplitter(onGame);
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    alive();
    take(words.decode(value, { stream: true }));
  }
}

export interface RoundGame {
  /** Where it is in the round: the key that follows a game across refreshes. */
  key: string;
  pgn: string;
  board: string;
  white: string;
  black: string;
  whiteElo: string;
  blackElo: string;
  whiteTitle: string;
  blackTitle: string;
  result: string;
  /** Full moves played so far. */
  moves: number;
  /** Half-moves played so far, up to the position in `fen` where that is ahead of the moves. */
  plies: number;
  /** Still being played. */
  live: boolean;
  /** What each player's clock showed after their last move, in ms; null where the broadcast has no clock times. */
  clock: Record<Color, number | null>;
  /** The position now and the move that led to it (UCI), where Lichess says them. */
  fen: string | null;
  lastMove: string | null;
  /** When the last move of a live game was made (ms since 1970), by this computer's clock. */
  movedAt: number | null;
  /** Seconds the organisers hold the moves back for everyone; nobody can show them sooner. */
  delay?: number;
}

/** "15 minutes" for moves that are held back, or null. */
export function heldBack(g: Pick<RoundGame, 'delay'> | undefined): string | null {
  if (!g?.delay || g.delay < 1) return null;
  const min = Math.round(g.delay / 60);
  return min < 1 ? `${Math.round(g.delay)} seconds` : min === 1 ? 'a minute' : `${min} minutes`;
}

/** "1:23:45", "0:03:12.5" or "12:07" in ms. */
export function parseClock(text: string): number | null {
  const m = /^(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(text.trim());
  return m ? Math.round((Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000) : null;
}

/** The time a move's `[%clk …]` gives, in ms. */
export function clockIn(comment: string | undefined): number | null {
  const m = comment ? /\[%clk\s+([\d:.]+)\s*\]/.exec(comment) : null;
  return m ? parseClock(m[1]) : null;
}

/** The last clock time of each player in the moves of a PGN. */
function lastClocks(moves: string): Record<Color, number | null> {
  const clock: Record<Color, number | null> = { w: null, b: null };
  // A move with its comment: "12. Nf3 { … }" is White's, "12... Nc6 { … }" Black's.
  for (const m of moves.matchAll(/\d+\.(\.\.)?\s*[^\s{}]+\s*\{([^}]*)\}/g)) {
    const ms = clockIn(m[2]);
    if (ms !== null) clock[m[1] ? 'b' : 'w'] = ms;
  }
  return clock;
}

/** Whose clock is running, or null when neither is known to. */
export const clockRuns = (g: RoundGame): Color | null => (g.movedAt !== null && g.lastMove ? toMove(g) : null);

/** Who is to move in a game that is being played, or null. */
export const toMove = (g: RoundGame): Color | null => (g.live && g.fen ? turnOf(g.fen) : null);

/** Half-moves played before a position, by its move number and side to move. */
export function pliesAt(fen: string): number {
  const [, turn, , , , move] = fen.split(' ');
  return Math.max(0, (Number(move) || 1) - 1) * 2 + (turn === 'b' ? 1 : 0);
}

/** The half-moves in a game's moves, without comments and side lines. */
function countPlies(bare: string): number {
  let text = bare;
  for (let was = ''; was !== text; ) {
    was = text;
    text = text.replace(/\([^()]*\)/g, ' ');
  }
  return text.split(/\s+/).filter((w) => /^(?:\d+\.+)?(?:[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8]|O-O|0-0|--|Z0)/.test(w)).length;
}

/** What a player's clock shows at `now`: that of the player to move in a live game counts down. */
export function timeLeft(g: RoundGame, side: Color, now = Date.now()): number | null {
  const ms = g.clock[side];
  if (ms === null || clockRuns(g) !== side) return ms;
  return Math.max(0, ms - Math.max(0, now - g.movedAt!));
}

function tag(text: string, name: string): string {
  const m = new RegExp(`^\\[${name} "((?:[^"\\\\]|\\\\.)*)"\\]`, 'm').exec(text);
  return m ? m[1].replace(/\\(["\\])/g, '$1') : '';
}

/** The games of a round's PGN, in order, each with the few tags the list shows. */
export function splitGames(pgn: string): RoundGame[] {
  const parts = pgn.replace(/\r\n/g, '\n').split(/\n(?=\[Event ")/);
  const games: RoundGame[] = [];
  for (const raw of parts) {
    const text = raw.trim();
    if (!text.startsWith('[Event ')) continue;
    const body = text.replace(/^(?:\[[^\n]*\]\n?)+/, '');
    // Move numbers outside comments: "12." or "12..." followed by a move.
    const bare = body.replace(/\{[^}]*\}/g, ' ');
    const numbers = [...bare.matchAll(/(\d+)\.(?:\.\.)?\s*[A-Za-z0O]/g)].map((m) => Number(m[1]));
    const result = tag(text, 'Result') || '*';
    games.push({
      key: tag(text, 'GameURL') || tag(text, 'Site') || `${games.length}`,
      pgn: text + '\n',
      board: tag(text, 'Round').split('.')[1] ?? String(games.length + 1),
      white: tag(text, 'White') || '?',
      black: tag(text, 'Black') || '?',
      whiteElo: tag(text, 'WhiteElo'),
      blackElo: tag(text, 'BlackElo'),
      whiteTitle: tag(text, 'WhiteTitle'),
      blackTitle: tag(text, 'BlackTitle'),
      result,
      moves: numbers.length ? Math.max(...numbers) : 0,
      plies: (tag(text, 'FEN') ? pliesAt(tag(text, 'FEN')) : 0) + countPlies(bare),
      live: result === '*',
      clock: lastClocks(body),
      fen: null,
      lastMove: null,
      movedAt: null,
    });
  }
  return games;
}

interface NowPlaying {
  id?: string;
  fen?: string;
  lastMove?: string;
  /** Seconds the player to move has been thinking. */
  thinkTime?: number;
  /** Hundredths of a second, White first. */
  players?: { clock?: number }[];
}

/** `games` with what Lichess says is on their boards now; a game it does not mention stays as its moves tell. */
export function withPositions(games: RoundGame[], playing: unknown, now = Date.now()): RoundGame[] {
  const by = new Map((Array.isArray(playing) ? (playing as NowPlaying[]) : []).filter((p) => p?.id).map((p) => [p.id!, p]));
  return games.map((g) => {
    const p = by.get(g.key.split('/').pop() ?? '');
    if (!p) return g;
    // The moves can be the newer ones; then they say where the game is.
    const plies = typeof p.fen === 'string' ? pliesAt(p.fen) : g.plies;
    if (g.live && plies < g.plies) return g;
    const clock = (i: number, had: number | null) => (typeof p.players?.[i]?.clock === 'number' ? p.players[i].clock! * 10 : had);
    return {
      ...g,
      plies,
      clock: { w: clock(0, g.clock.w), b: clock(1, g.clock.b) },
      fen: typeof p.fen === 'string' ? p.fen : null,
      lastMove: typeof p.lastMove === 'string' ? p.lastMove : null,
      movedAt: g.live && typeof p.thinkTime === 'number' ? now - p.thinkTime * 1000 : null,
    };
  });
}

type Now = { games?: unknown; round?: { delay?: unknown } } | null;

const fetchNow = (id: string) => get(`/api/broadcast/-/-/${id}`, 'application/json').then((r) => r.json() as Promise<Now>);

function withNow(games: RoundGame[], now: Now): RoundGame[] {
  const delay = now?.round?.delay;
  const at = withPositions(games, now?.games);
  return typeof delay === 'number' && delay > 0 ? at.map((g) => ({ ...g, delay })) : at;
}

/** A round's games: their moves (`moves`), and with the positions and clocks on the boards now (`games`). */
export async function fetchGames(id: string): Promise<{ pgn: string; games: RoundGame[]; moves: RoundGame[] }> {
  const [pgn, now] = await Promise.all([
    fetchRound(id),
    // Only an extra: without it the clocks stand still and the previews read the moves.
    Promise.race([
      fetchNow(id),
      // Never what the games wait for.
      new Promise<null>((done) => setTimeout(() => done(null), 5000)),
    ]).catch(() => null),
  ]);
  const moves = splitGames(pgn);
  return { pgn, games: withNow(moves, now), moves };
}

/** Games whose moves were just read, with the positions and clocks on the boards now. */
export async function fetchPositions(id: string, moves: RoundGame[]): Promise<RoundGame[]> {
  return withNow(moves, await fetchNow(id));
}

export type RoundStatus = 'live' | 'upcoming' | 'finished';

export function roundStatus(round: BroadcastRound, now = Date.now()): RoundStatus {
  if (round.ongoing) return 'live';
  if (round.finished) return 'finished';
  // A round with no start time is not scheduled yet; one whose time has come is on, even before Lichess marks it so.
  if (!round.startsAt || round.startsAt > now) return 'upcoming';
  return 'live';
}

/** "Sat 12 Dec, 14:30" in the viewer's time zone. */
export function when(ms: number | undefined): string {
  if (!ms) return '';
  return new Date(ms).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/** "12–21 Dec 2026", or one date. */
export function dateRange(dates: number[] | undefined): string {
  if (!dates?.length) return '';
  const f = (ms: number, year: boolean) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}) });
  const [a, b] = [dates[0], dates[dates.length - 1]];
  return a === b || f(a, true) === f(b, true) ? f(a, true) : `${f(a, false)} – ${f(b, true)}`;
}

/** Players, ratings and the result as Lichess lists them: "GM Name 2631". */
export const who = (name: string, title: string, elo: string): string => [title, name, elo].filter(Boolean).join(' ');
