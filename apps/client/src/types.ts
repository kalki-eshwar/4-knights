// JSON shapes returned by the Rust application API (crates/app).

import type { EndingJson } from './game/ending';

export type { EndingJson, GameResult, Termination } from './game/ending';

export type Color = 'w' | 'b';

export interface Info {
  name: string;
  version: string;
  engine: string;
  bot_levels: { level: number; name: string }[];
  online_play: boolean;
  /** Whether other UCI engines can be run (the desktop app). */
  external_engines?: boolean;
  /** The Stockfish inside the program, such as "Stockfish 19"; absent where this build has none. */
  stockfish?: string | null;
  start_fen: string;
}

export interface DbInfo {
  path: string;
  name: string;
  games: number;
  players: number;
  events: number;
  annotated: number;
  first_year: number | null;
  last_year: number | null;
  index_positions: number;
  white_wins: number;
  draws: number;
  black_wins: number;
  /** A database that ships with the app or was downloaded: games cannot be added to it. */
  read_only?: boolean;
}

export interface ImportReport {
  file: string;
  games: number;
  duplicates: number;
  errors: number;
  seconds: number;
  games_per_second: number;
  database: DbInfo;
}

/** The import in progress, from `import_progress`. */
export interface ImportProgress {
  active: boolean;
  unpacking: boolean;
  file: string;
  games: number;
  duplicates: number;
  bytes_done: number;
  bytes_total: number;
  seconds: number;
}

export interface GameHeader {
  id: number;
  white: string;
  black: string;
  white_elo: number | null;
  black_elo: number | null;
  event: string;
  site: string;
  date: string;
  round: string | null;
  result: string;
  eco: string | null;
  plies: number;
}

export interface SearchReport {
  total: number;
  offset: number;
  games: GameHeader[];
  /** With `all_ids`: every matching game's id, in order (at most 100,000). */
  ids: number[];
  method: string;
  ms: number;
}

export interface MoveJson {
  uci: string;
  san: string;
  /** Position after the move. */
  fen: string;
}

export interface GameJson {
  header: GameHeader;
  start_fen: string;
  moves: MoveJson[];
  pgn: string;
  truncated: boolean;
}

export interface Legal {
  uci: string;
  from: string;
  to: string;
  san: string;
  promotion: string | null;
}

export type Status = 'playing' | 'checkmate' | 'stalemate' | 'insufficient' | 'repetition' | 'fifty';

export interface PositionJson {
  fen: string;
  turn: Color;
  legal: Legal[];
  check: boolean;
  check_square: string | null;
  /** Kept for Analysis and Tactics; games use `ending`. */
  status: Status;
  winner: Color | null;
  fullmove: number;
  /** How the game ended on the board here (checkmate, stalemate,
   *  insufficient material, repetition, fifty moves), or null while it is
   *  on. Repetition is only known from `game_state` and `bot_move`, which
   *  see the whole game; `position` sees one FEN. */
  ending: EndingJson | null;
  /** Whether each side still has the material to checkmate with (for a
   *  flag: a win on time, or a draw). */
  can_mate: Record<Color, boolean>;
}

export interface PlayResult {
  uci: string;
  san: string;
  position: PositionJson;
}

export interface TreeMove {
  uci: string;
  san: string;
  games: number;
  white_wins: number;
  draws: number;
  black_wins: number;
  score: number | null;
  avg_elo: number | null;
  last_year: number | null;
}

export interface TreeJson {
  games: number;
  ended_here: number;
  source: string;
  moves: TreeMove[];
  database_open: boolean;
}

export interface Analysis {
  cp: number | null;
  mate: number | null;
  text: string;
  depth: number;
  nodes: number;
  ms: number;
  best_uci: string | null;
  best_san: string | null;
  pv_uci: string[];
  pv_san: string[];
  /** Which engine answered. */
  engine?: string;
  /** Candidate lines, best first. */
  lines?: AnalysisLine[];
}

export interface AnalysisLine {
  cp: number | null;
  mate: number | null;
  text: string;
  depth: number;
  nodes: number;
  seldepth?: number;
  nps?: number;
  hashfull?: number;
  tbhits?: number;
  time?: number;
  pv_uci: string[];
  pv_san: string[];
}

export interface Puzzle {
  id: string;
  title: string;
  fen: string;
  side: Color;
  mate_in: number;
  solution: string[];
  solution_san: string[];
  source: 'starter' | 'database';
  game_id: number | null;
}

export interface PuzzleMoveResult {
  correct: boolean;
  solved: boolean;
  san: string;
  fen_after: string;
  reply: MoveJson | null;
  remaining: number;
}

/** A game or line to show on the analysis board. */
export interface Line {
  startFen: string;
  moves: MoveJson[];
  header?: GameHeader;
  title?: string;
  /** The side to show at the bottom: the player's, for their own games. */
  orientation?: Color;
  /** The whole game as PGN with variations and comments, when the board has them. */
  pgn?: string;
  /** The move (a node of the game tree; for a plain line, its half-move number) to show first. */
  cur?: number;
  /** Variations and notes that came with the game (pasted PGN); the board starts from these instead of the plain line. */
  imported?: { tree: import('./shell/gametree').GTree; notes: import('./annotations').Notes };
}

/** A UCI engine program the user has added. */
export interface ExternalEngine {
  name: string;
  path: string;
}
