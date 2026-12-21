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

/** A player's public games as PGN: the latest `max`, or those played since `since` (ms since 1970), oldest first. */
export async function userGames(name: string, max: number, since?: number): Promise<string> {
  const user = name.trim();
  if (!/^[A-Za-z0-9_-]{2,30}$/.test(user)) throw new Error('That is not a Lichess user name.');
  const range = since ? `&since=${Math.max(0, Math.floor(since))}&sort=dateAsc` : '';
  const r = await get(`https://lichess.org/api/games/user/${user}?max=${max}&clocks=true&opening=true${range}`, 'application/x-chess-pgn');
  if (r.status === 404) throw new Error(`There is no Lichess user called ${user}.`);
  if (r.status === 429) throw new Error('Lichess asks for a pause. Try again in a minute.');
  if (!r.ok) throw new Error(`Lichess answered ${r.status}.`);
  return r.text();
}

export function pieceCount(fen: string): number {
  return [...fen.split(' ')[0]].filter((c) => /[a-zA-Z]/.test(c)).length;
}
