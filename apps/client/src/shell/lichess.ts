// Free public services of lichess.org, used from the app without signing in:
// cloud evaluations, endgame tablebases, the master games explorer and a
// player's public games. Nothing here sends anything about the user.

export interface CloudPv {
  moves: string;
  cp?: number;
  mate?: number;
}
export interface CloudEval {
  depth: number;
  knodes: number;
  pvs: CloudPv[];
}

export interface TablebaseMove {
  uci: string;
  san: string;
  category: string;
  dtz: number | null;
  dtm: number | null;
}
export interface Tablebase {
  category: string;
  dtz: number | null;
  dtm: number | null;
  checkmate: boolean;
  stalemate: boolean;
  moves: TablebaseMove[];
}

export interface ExplorerMove {
  uci: string;
  san: string;
  white: number;
  draws: number;
  black: number;
  averageRating: number;
}
export interface Explorer {
  white: number;
  draws: number;
  black: number;
  moves: ExplorerMove[];
  opening: { eco: string; name: string } | null;
}

async function get(url: string, accept?: string): Promise<Response> {
  let r: Response;
  try {
    r = await fetch(url, accept ? { headers: { Accept: accept } } : undefined);
  } catch {
    throw new Error('Could not reach lichess.org. Check the internet connection.');
  }
  return r;
}

export async function cloudEval(fen: string, multiPv = 3): Promise<CloudEval> {
  const r = await get(`https://lichess.org/api/cloud-eval?fen=${encodeURIComponent(fen)}&multiPv=${multiPv}`);
  if (r.status === 404) throw new Error('Nobody has had this position analysed in the cloud yet.');
  if (!r.ok) throw new Error(`Lichess answered ${r.status}.`);
  return r.json();
}

export async function tablebase(fen: string): Promise<Tablebase> {
  const r = await get(`https://tablebase.lichess.ovh/standard?fen=${encodeURIComponent(fen)}`);
  if (r.status === 400) throw new Error('The tablebase covers positions with seven pieces or fewer.');
  if (!r.ok) throw new Error(`The tablebase answered ${r.status}.`);
  return r.json();
}

export async function masters(fen: string): Promise<Explorer> {
  const r = await get(`https://explorer.lichess.ovh/masters?fen=${encodeURIComponent(fen)}`);
  if (!r.ok) throw new Error(`The explorer answered ${r.status}.`);
  return r.json();
}

/** The earliest `since` that Lichess takes: the start of 2013. */
const FIRST_DAY = 1356998400070;

/** A player's finished public games as PGN: the latest `max`, or the first `max` that started at `since` (ms since 1970) or later, oldest first. */
export const userGames = (name: string, max: number, since?: number, onText?: (soFar: string) => void): Promise<string> =>
  gamesOf(name, `max=${max}&clocks=true&opening=true${since === undefined ? '' : `&since=${Math.max(FIRST_DAY, Math.floor(since))}&sort=dateAsc`}`, onText);

/** The games a player has not finished yet, as PGN without the moves. */
export const unfinishedGames = (name: string): Promise<string> => gamesOf(name, 'ongoing=true&finished=false&moves=false');

/** One game as PGN, or null if Lichess does not have it (it was aborted, say). */
export async function publicGame(id: string): Promise<string | null> {
  const r = await get(`https://lichess.org/game/export/${encodeURIComponent(id)}?clocks=true&opening=true`, 'application/x-chess-pgn');
  if (r.status === 404) return null;
  if (r.status === 429) throw new Error('Lichess asks for a pause. Try again in a minute.');
  if (!r.ok) throw new Error(`Lichess answered ${r.status}.`);
  return r.text();
}

async function gamesOf(name: string, query: string, onText?: (soFar: string) => void): Promise<string> {
  const user = name.trim();
  if (!/^[A-Za-z0-9_-]{2,30}$/.test(user)) throw new Error('That is not a Lichess user name.');
  const r = await get(`https://lichess.org/api/games/user/${user}?${query}`, 'application/x-chess-pgn');
  if (r.status === 404) throw new Error(`There is no Lichess user called ${user}.`);
  if (r.status === 429) throw new Error('Lichess asks for a pause. Try again in a minute.');
  if (!r.ok) throw new Error(`Lichess answered ${r.status}.`);
  if (!onText || !r.body) return r.text();
  // Lichess sends the games slowly, one after another: say how far it is.
  const reader = r.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let told = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    text += decoder.decode(value, { stream: true });
    if (Date.now() - told > 500) {
      told = Date.now();
      onText(text);
    }
  }
}

export function pieceCount(fen: string): number {
  return [...fen.split(' ')[0]].filter((c) => /[a-zA-Z]/.test(c)).length;
}
