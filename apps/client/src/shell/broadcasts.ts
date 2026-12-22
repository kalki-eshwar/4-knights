// Broadcasts: live and past tournaments from lichess.org, with their games.
// Public, no sign-in. Plain functions only; the screen is modules/Broadcasts.tsx.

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
    r = await fetch(`https://lichess.org${path}`, { headers: { Accept: accept } });
  } catch {
    throw new Error('Could not reach lichess.org. Check the internet connection.');
  }
  if (r.status === 429) throw new Error('Lichess asks for a pause. Try again in a minute.');
  if (r.status === 404) throw new Error('Lichess has no such broadcast.');
  if (!r.ok) throw new Error(`Lichess answered ${r.status}.`);
  return r;
}

const list = (v: unknown): BroadcastPreview[] => (Array.isArray(v) ? (v as BroadcastPreview[]).filter((p) => p?.tour?.id && p?.round?.id) : []);

/** The list on lichess.org/broadcast. Only the first page has live and upcoming ones. */
export async function fetchTop(page = 1): Promise<BroadcastTop> {
  const j = (await (await get(`/api/broadcast/top?page=${page}`, 'application/json')).json()) as Record<string, unknown>;
  const past = (j.past ?? {}) as { currentPageResults?: unknown; nextPage?: number | null };
  return {
    active: list(j.active),
    upcoming: list(j.upcoming),
    past: list(past.currentPageResults),
    nextPage: typeof past.nextPage === 'number' ? past.nextPage : null,
  };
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
  /** Still being played. */
  live: boolean;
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
      live: result === '*',
    });
  }
  return games;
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

/** Keeps the previews whose tournament or round name, place or players contain every word typed. */
export function matches(p: BroadcastPreview, text: string): boolean {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = [p.tour.name, p.group, p.round.name, p.tour.info?.location, p.tour.info?.players].filter(Boolean).join(' ').toLowerCase();
  return words.every((w) => hay.includes(w));
}
