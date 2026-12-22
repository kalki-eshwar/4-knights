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
  /** Logical processor cores of the computer the engines run on. */
  cores?: number;
  start_fen: string;
}

export interface DbInfo {
  path: string;
  name: string;
  /** Whether `name` is one the user gave it, stored in the database. */
  named?: boolean;
  /** Games the user deleted, which can still be brought back. */
  deleted?: number;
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
  /** The user's own stars (0 for none) and tags; left out for a game that is in no database. */
  stars?: number;
  labels?: string[];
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
  /** The game with the variations, symbols and comments stored with it; null when it has none. */
  annotated: import('./shell/pgnImport').ParsedGame | null;
  /** The database it was read from. */
  db_path: string;
  truncated: boolean;
}

/** A stored game after it was changed; its number is another one if its moves changed. */
export interface GameUpdated {
  game: GameJson;
  database: DbInfo;
}

/** Games stored more than once; the first of each group is the one to keep. */
export interface DuplicatesFound {
  groups: GameHeader[][];
  group_count: number;
  /** Every copy that can go. */
  extra: number[];
}

export interface NameUse {
  name: string;
  games: number;
  years: [number, number] | null;
  avg_elo: number | null;
}

/** How a player did in some games. */
export interface PlayerRecord {
  games: number;
  wins: number;
  draws: number;
  losses: number;
  /** The player's points in a hundred, or null without results. */
  score: number | null;
  last_year: number;
  /** Points in a hundred above (or below) what is usual for the player. */
  versus_usual: number;
}

/** What a player's games did from a position. */
export interface PlayerTree {
  record: PlayerRecord;
  moves: { uci: string; san: string; record: PlayerRecord }[];
  games: GameHeader[];
}

export interface PlayerLine {
  moves: string[];
  sans: string[];
  record: PlayerRecord;
}

export interface PlayerReport {
  record: PlayerRecord;
  weak: PlayerLine[];
  strong: PlayerLine[];
  /** For each line sent: how far the player's games follow it. */
  meetings: {
    known: number;
    games: number;
    likely: number;
    record: PlayerRecord;
    leaves: { after: number; san: string; games: number; of: number } | null;
  }[];
}

/** Names that look like one player's. */
export interface SameName {
  keep: NameUse;
  others: NameUse[];
  certain: boolean;
}

export interface PlayersChanged {
  games: number;
  /** For `set_players`, to put the names back. */
  undo: { name: string; white: number[]; black: number[] }[];
  database: DbInfo;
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
  /** A game that exists nowhere else (just played, or pasted): no other game takes its place on the board. */
  own?: boolean;
  /** The move (a node of the game tree; for a plain line, its half-move number) to show first. */
  cur?: number;
  /** Variations and notes that came with the game (pasted PGN); the board starts from these instead of the plain line. */
  imported?: { tree: import('./shell/gametree').GTree; notes: import('./annotations').Notes };
  /** A database game: the folder of its database. With the header's id it says which game this is. */
  dbPath?: string;
  /** With `imported`, for a database game: the moves the database has for it (`originOf`), as the board may have changed them. */
  origin?: string;
  /** A database game: the variations and notes stored with it. Changes kept on this device come before them. */
  stored?: { tree: import('./shell/gametree').GTree; notes: import('./annotations').Notes };
}

/** A UCI engine program the user has added. */
export interface ExternalEngine {
  name: string;
  path: string;
}
