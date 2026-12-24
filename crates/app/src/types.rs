//! JSON shapes of command arguments and results.

use serde::{Deserialize, Serialize};
use sq_db::GameHeader;

#[derive(Deserialize)]
pub struct PathArgs {
    pub path: String,
}

#[derive(Deserialize)]
pub struct ImportArgs {
    pub path: String,
    /// The database that gets the games; the open one when left out.
    pub into: Option<String>,
}

#[derive(Deserialize)]
pub struct OpenArgs {
    pub path: String,
    /// Create the database if the folder is not one yet.
    #[serde(default)]
    pub create: bool,
}

/// Text to write to a file chosen with the save dialog.
#[derive(Deserialize)]
pub struct SaveArgs {
    pub path: String,
    pub text: String,
}

#[derive(Deserialize)]
pub struct PgnArgs {
    pub text: String,
}

/// A folder or file on the machine that runs the backend.
#[derive(Deserialize)]
pub struct PathArg {
    pub path: String,
}

/// Which games of a database to write out; all of them when nothing is said.
#[derive(Deserialize, Default)]
#[serde(default)]
pub struct GamesTextArgs {
    pub path: String,
    /// Only those with this tag.
    pub label: Option<String>,
    /// Only those with at least this many stars.
    pub min_stars: Option<u8>,
    /// Only these.
    pub ids: Option<Vec<u32>>,
}

#[derive(Deserialize)]
pub struct NameArg {
    pub name: String,
}

/// PGN text to add to the database in the folder `path`, which need not be
/// the open one.
#[derive(Deserialize)]
pub struct IntoArgs {
    pub path: String,
    pub name: String,
    pub text: String,
    /// Games the user deleted from the database are not added again.
    #[serde(default)]
    pub sync: bool,
}

#[derive(Deserialize)]
pub struct TextArgs {
    /// File name, for messages.
    pub name: String,
    pub text: String,
    /// The database that gets the games; the open one when left out.
    pub into: Option<String>,
}

#[derive(Deserialize)]
pub struct CatalogAddArgs {
    pub id: String,
    pub path: String,
}

#[derive(Deserialize)]
pub struct IdStrArgs {
    pub id: String,
}

#[derive(Deserialize)]
pub struct CatalogInstallArgs {
    pub id: String,
    /// The downloaded games (a PGN file, `.zst` or not) to make it from.
    #[serde(default)]
    pub path: Option<String>,
}

#[derive(Deserialize)]
pub struct IdArgs {
    pub id: u32,
}

#[derive(Deserialize)]
pub struct FenArgs {
    pub fen: String,
}

#[derive(Deserialize)]
pub struct PlayArgs {
    pub fen: String,
    pub uci: String,
}

#[derive(Deserialize)]
pub struct GameArgs {
    pub start_fen: String,
    #[serde(default)]
    pub moves: Vec<String>,
}

/// Ends a game other than on the board.
#[derive(Deserialize)]
pub struct EndGameArgs {
    /// The position the game ended in.
    pub fen: String,
    /// "resign", "flag" (ran out of time), "agree" (a draw) or "abort".
    pub event: String,
    /// For resign and flag: the side that resigns or ran out of time,
    /// "w" or "b".
    #[serde(default)]
    pub side: Option<String>,
}

/// The sign-in to wait for: its `state` and how long to wait.
#[derive(Deserialize)]
pub struct OauthWaitArgs {
    pub state: String,
    pub seconds: Option<u64>,
}

/// What an engine outside this program said about a position (the website
/// runs Stockfish in the page), to be put into the form of every analysis.
#[derive(Deserialize)]
pub struct EngineSaidArgs {
    pub fen: String,
    pub engine: String,
    /// Its last `info` line for each candidate move, best first.
    pub infos: Vec<String>,
    #[serde(default)]
    pub best: Option<String>,
    pub ms: f64,
}

/// Which analysis's progress to read.
#[derive(Deserialize)]
pub struct ProgressArgs {
    pub fen: String,
    #[serde(default)]
    pub engine: String,
}

/// Which analysis to stop: one engine's, or every one.
#[derive(Deserialize)]
pub struct StopArgs {
    #[serde(default)]
    pub engine: Option<String>,
}

#[derive(Deserialize)]
pub struct AnalyseArgs {
    pub fen: String,
    pub ms: Option<u64>,
    /// Goes on until it is told to stop, whatever `ms` says.
    #[serde(default)]
    pub infinite: bool,
    /// Ends at this depth, if it gets there before its time is up.
    #[serde(default)]
    pub depth: Option<u32>,
    /// How many engines are analysing side by side, to share the cores.
    #[serde(default)]
    pub share: Option<usize>,
    /// The game that led to `fen`, if any, so the engine knows which
    /// positions would repeat.
    #[serde(default)]
    pub start_fen: Option<String>,
    #[serde(default)]
    pub moves: Vec<String>,
    /// Full path of an external UCI engine to use instead of the built-in
    /// one.
    #[serde(default)]
    pub engine: Option<String>,
    /// A folder of Syzygy tablebases for an external engine to use.
    #[serde(default)]
    pub syzygy: Option<String>,
    /// Settings chosen on the engine settings screen, by option name.
    #[serde(default)]
    pub options: std::collections::HashMap<String, String>,
    /// How many candidate lines an external engine reports (1 to 8).
    #[serde(default)]
    pub lines: Option<u32>,
}

#[derive(Deserialize)]
pub struct BotArgs {
    pub start_fen: String,
    #[serde(default)]
    pub moves: Vec<String>,
    pub level: u8,
}

#[derive(Deserialize)]
pub struct PuzzleArgs {
    pub source: String,
    pub limit: Option<usize>,
}

#[derive(Deserialize)]
pub struct PuzzleMoveArgs {
    pub fen: String,
    pub uci: String,
    /// The stored solution move, if the solver is still on the stored line.
    pub expected: Option<String>,
    /// The stored defence to play after a correct move.
    pub reply_hint: Option<String>,
    /// Attacker moves left until mate, including this one.
    pub remaining: u32,
}

#[derive(Deserialize, Default)]
pub struct SearchArgs {
    pub white: Option<String>,
    pub black: Option<String>,
    pub player: Option<String>,
    pub event: Option<String>,
    pub site: Option<String>,
    pub result: Option<String>,
    pub min_elo: Option<u16>,
    pub year_from: Option<u16>,
    pub year_to: Option<u16>,
    pub eco: Option<String>,
    pub fen: Option<String>,
    pub material: Option<String>,
    /// A kind of position, or something that happens in the game.
    pub pattern: Option<PatternArgs>,
    /// Text in a comment.
    pub comment: Option<String>,
    /// Only games with comments, symbols or variations.
    pub annotated: Option<bool>,
    /// A tag the user gave the game.
    pub label: Option<String>,
    /// At least this many stars.
    pub min_stars: Option<u8>,
    /// What to put the games in order by: `white`, `white_elo`, `black`,
    /// `black_elo`, `elo` (both ratings), `result`, `date`, `event`, `eco`,
    /// `moves`, `site`, `round` or `stars`. Empty keeps the order they were added in.
    pub sort: Option<String>,
    /// Largest or latest first.
    pub descending: Option<bool>,
    /// Give the id of every game that matches, in the order asked for, and
    /// no game headers: for stepping from one game of a search to the next.
    pub all_ids: Option<bool>,
    pub offset: Option<usize>,
    pub limit: Option<usize>,
}

/// See `sq_db::Pattern`. Everything left out is not asked for.
#[derive(Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct PatternArgs {
    /// By square ("e4"): piece letters, `.`, `+` or `-`.
    pub squares: std::collections::BTreeMap<String, String>,
    /// By piece letter ("Q" for White's queens): fewest and most.
    pub material: std::collections::BTreeMap<char, (u8, u8)>,
    pub balance: Option<(i32, i32)>,
    pub features: Vec<String>,
    pub events: Vec<String>,
    pub lasting: Option<u16>,
    pub move_from: Option<u16>,
    pub move_to: Option<u16>,
    pub either_color: bool,
    pub mirrored: bool,
}

#[derive(Deserialize)]
pub struct PatternAtArgs {
    pub id: u32,
    pub pattern: PatternArgs,
}

#[derive(Serialize, Clone, Debug)]
pub struct DbInfo {
    pub path: String,
    pub name: String,
    /// Whether `name` is one the user gave it, stored in the database.
    pub named: bool,
    pub games: u64,
    /// Games the user deleted, which can still be brought back.
    pub deleted: u64,
    pub players: u64,
    pub events: u64,
    pub annotated: u64,
    pub first_year: Option<u16>,
    pub last_year: Option<u16>,
    pub index_positions: u64,
    pub white_wins: u64,
    pub draws: u64,
    pub black_wins: u64,
}

#[derive(Serialize)]
pub struct ImportReport {
    pub file: String,
    pub games: u64,
    pub duplicates: u64,
    pub errors: u64,
    pub seconds: f64,
    pub games_per_second: f64,
    pub database: DbInfo,
}

#[derive(Serialize, Clone, Debug)]
pub struct HeaderJson {
    pub id: u32,
    pub white: String,
    pub black: String,
    pub white_elo: Option<u16>,
    pub black_elo: Option<u16>,
    pub event: String,
    pub site: String,
    pub date: String,
    pub round: Option<String>,
    pub result: String,
    pub eco: Option<String>,
    pub plies: u32,
    /// The user's own stars (0 for none) and tags.
    pub stars: u8,
    pub labels: Vec<String>,
}

impl From<GameHeader> for HeaderJson {
    fn from(h: GameHeader) -> HeaderJson {
        HeaderJson {
            date: h.date_string(),
            result: h.result.as_pgn().to_owned(),
            id: h.id,
            white: h.white,
            black: h.black,
            white_elo: h.white_elo,
            black_elo: h.black_elo,
            event: h.event,
            site: h.site,
            round: h.round,
            eco: h.eco,
            plies: h.plies,
            stars: h.marks.stars,
            labels: h.marks.labels,
        }
    }
}

#[derive(Serialize)]
pub struct SearchReport {
    pub total: usize,
    pub offset: usize,
    pub games: Vec<HeaderJson>,
    /// With `all_ids`: every matching game's id, in order; empty otherwise.
    pub ids: Vec<u32>,
    pub method: String,
    pub ms: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct MoveJson {
    pub uci: String,
    pub san: String,
    /// Position after the move.
    pub fen: String,
}

#[derive(Serialize)]
pub struct GameJson {
    pub header: HeaderJson,
    pub start_fen: String,
    pub moves: Vec<MoveJson>,
    pub pgn: String,
    /// The game as `parse_pgn` reads it, with its variations, symbols and
    /// comments; null for a game stored without any.
    pub annotated: Option<serde_json::Value>,
    /// The folder of the database the game was read from: with its id this
    /// says which game it is, whatever database is open later.
    pub db_path: String,
    pub truncated: bool,
}

#[derive(Serialize, Clone, Debug)]
pub struct LegalJson {
    pub uci: String,
    pub from: String,
    pub to: String,
    pub san: String,
    pub promotion: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
pub struct PositionJson {
    pub fen: String,
    /// "w" or "b".
    pub turn: String,
    pub legal: Vec<LegalJson>,
    pub check: bool,
    pub check_square: Option<String>,
    /// playing, checkmate, stalemate, insufficient, repetition or fifty.
    /// Kept for the screens that read it; `ending` says the same and more.
    pub status: String,
    /// "w" or "b" after a checkmate.
    pub winner: Option<String>,
    pub fullmove: u32,
    /// How the game ended, if it has.
    pub ending: Option<EndingJson>,
    /// Whether each side could still checkmate (for the clock: a side whose
    /// opponent cannot mate draws when its flag falls).
    pub can_mate: CanMateJson,
}

/// How a game ended. The one shape every interface shows endings from.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct EndingJson {
    /// "1-0", "0-1" or "1/2-1/2"; "*" for an aborted game.
    pub result: String,
    /// checkmate, stalemate, insufficient_material, threefold_repetition,
    /// fifty_moves, resignation, timeout, timeout_vs_insufficient_material,
    /// agreement or aborted.
    pub termination: String,
    /// "w" or "b"; null for a draw or an aborted game.
    pub winner: Option<String>,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct CanMateJson {
    pub w: bool,
    pub b: bool,
}

#[derive(Serialize)]
pub struct PlayResult {
    pub uci: String,
    pub san: String,
    pub position: PositionJson,
}

#[derive(Serialize, Default)]
pub struct TreeJson {
    pub games: u64,
    pub ended_here: u64,
    pub source: String,
    pub moves: Vec<TreeMoveJson>,
    pub database_open: bool,
}

#[derive(Serialize)]
pub struct TreeMoveJson {
    pub uci: String,
    pub san: String,
    pub games: u64,
    pub white_wins: u64,
    pub draws: u64,
    pub black_wins: u64,
    /// Score for the side making the move, 0.0-1.0.
    pub score: Option<f64>,
    pub avg_elo: Option<u32>,
    pub last_year: Option<u16>,
}

#[derive(Clone, Serialize)]
pub struct AnalysisJson {
    /// Centipawns from White's point of view.
    pub cp: Option<i32>,
    /// Mate in N moves from White's point of view (negative: Black mates).
    pub mate: Option<i32>,
    /// "+0.35", "#3", "-#2".
    pub text: String,
    pub depth: u32,
    pub nodes: u64,
    pub ms: f64,
    pub best_uci: Option<String>,
    pub best_san: Option<String>,
    pub pv_uci: Vec<String>,
    pub pv_san: Vec<String>,
    /// Which engine answered.
    pub engine: String,
    /// The candidate lines, best first; the fields above are the first.
    pub lines: Vec<AnalysisLine>,
}

/// One candidate line of an analysis.
#[derive(Clone, Serialize)]
pub struct AnalysisLine {
    pub cp: Option<i32>,
    pub mate: Option<i32>,
    pub text: String,
    pub depth: u32,
    pub nodes: u64,
    pub seldepth: u32,
    pub nps: u64,
    pub hashfull: u32,
    pub tbhits: u64,
    pub time: u64,
    pub pv_uci: Vec<String>,
    pub pv_san: Vec<String>,
}

#[derive(Serialize)]
pub struct BotReply {
    pub uci: String,
    pub san: String,
    pub position: PositionJson,
}

#[derive(Serialize)]
pub struct PuzzleMoveResult {
    pub correct: bool,
    pub solved: bool,
    pub san: String,
    pub fen_after: String,
    /// The defender's answer, when the puzzle continues.
    pub reply: Option<MoveJson>,
    /// Attacker moves left after this exchange.
    pub remaining: u32,
}
