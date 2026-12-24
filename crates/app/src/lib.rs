//! The application API: every feature the user interface needs, as named
//! JSON commands. The desktop app calls it through one Tauri command and
//! the local HTTP bridge (`sq serve`) through `POST /api/<command>`, so the
//! interface behaves the same in the desktop window and in a browser.
//! Positions travel as FEN and moves as UCI strings.

mod cloud;
pub mod explain;
mod library;
mod marks;
mod oauth;
mod prep;
mod puzzle_store;
pub use puzzle_store::MOST_PUZZLES;
mod puzzles;
mod types;
mod uci;

use std::collections::HashMap;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, TryLockError};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use sq_db::{
    Database, GameResult, ImportOptions, ImportStats, Material, Pattern, Query, SearchMethod,
    SearchResult, SortBy, TreeSource,
};
use sq_engine::{
    BOT_LEVELS, Limits, Score, SearchInfo, bot_move, longest_defence, mates_within,
    search_reporting,
};
use sq_rules::{Color, Ending, Game, Move, Piece, Position, Square, Termination, can_checkmate};

pub use puzzles::{Puzzle, mine_puzzles, starter_puzzles};
pub use types::*;

/// The search pattern a request describes.
fn pattern_of(a: &PatternArgs) -> Result<Pattern, String> {
    let mut p = Pattern {
        balance: a.balance,
        lasting: a.lasting.unwrap_or(0),
        moves: (a.move_from, a.move_to),
        either_color: a.either_color,
        mirrored: a.mirrored,
        ..Pattern::default()
    };
    for (square, pieces) in &a.squares {
        let sq = Square::parse(square).ok_or_else(|| format!("'{square}' is not a square."))?;
        p.squares.push((sq, pieces.clone()));
    }
    for (letter, range) in &a.material {
        let piece = Piece::from_char(*letter)
            .ok_or_else(|| format!("'{letter}' is not a piece letter."))?;
        p.material[piece.color.index()][piece.role.index()] = Some(*range);
    }
    let parse = |e: sq_db::Error| e.to_string();
    for f in &a.features {
        p.features.push(f.parse().map_err(parse)?);
    }
    for e in &a.events {
        p.events.push(e.parse().map_err(parse)?);
    }
    Ok(p)
}

/// Product name shown in the interface.
pub const PRODUCT_NAME: &str = "4Knights";

/// How long a database command waits for the one using the database before
/// answering that it is busy. Long commands (an import, a search through
/// every game) hold the database for minutes on a big one; waiting for
/// them would leave the interface hanging and, in `sq serve`, tie up a
/// connection per request.
const DB_WAIT: Duration = Duration::from_secs(2);

/// What a command holding the database may be doing for minutes; behind
/// anything else (a search, a game, the opening tree) a command waits its
/// turn, up to [`SHORT_WAIT`], rather than hearing that the database is busy.
const LONG_TASKS: [&str; 3] = ["importing games", "exporting games", "looking for puzzles"];

/// The longest a command waits behind a short one: a search through every
/// game of a big database takes seconds, not minutes.
const SHORT_WAIT: Duration = Duration::from_secs(60);

/// The most game ids `search_games` gives for `all_ids`: enough to step through,
/// small enough to send.
const ALL_IDS_CAP: usize = 100_000;

/// The application state, shared by every thread that runs commands.
///
/// Locks are taken in this order, never the other way round:
/// 1. `opening`, for the whole of opening a database;
/// 2. `db`, for the whole of each database command (see [`DB_WAIT`]);
/// 3. `db_task` and `analysis`, only to read or swap their value.
#[derive(Default)]
pub struct App {
    /// Held while a database is opened, so that one folder is never opened
    /// twice at once: two `Database`s on one folder each repair and rewrite
    /// its index and summary files, and delete each other's temporary ones.
    opening: Mutex<()>,
    db: Mutex<Option<Database>>,
    /// The fingerprints of the games of databases that are synced, by folder.
    prints: Mutex<HashMap<PathBuf, sq_db::Prints>>,
    /// What the command holding `db` is doing, for the busy message.
    db_task: Mutex<Option<&'static str>>,
    /// Stop flags of the analyses in progress, one per engine (the key is
    /// the engine's path, empty for the program's own engine): a new
    /// analysis by an engine stops that engine's earlier one, and no other.
    analysis: Mutex<HashMap<String, Arc<AtomicBool>>>,
    /// What each running analysis has found so far (by the same key), with
    /// the position it is of, read by `analysis_progress`.
    progress: Mutex<HashMap<String, Progress>>,
    /// Told of every report of an analysis, where nobody can ask in the
    /// meantime (see [`App::watch_analysis`]).
    watcher: std::sync::OnceLock<fn(&str, &AnalysisJson)>,
    /// When the progress of each engine was last asked for (same key): an
    /// analysis without a limit ends when nobody has looked for a while.
    asked: Arc<Mutex<HashMap<String, Instant>>>,
    /// The name and options of the Stockfish inside, once it has started:
    /// asking the engine itself would wait for its search to end.
    stockfish_options: Mutex<Option<Value>>,
    /// The address "Sign in with Lichess" comes back to, while one is open.
    oauth: Mutex<Option<std::net::TcpListener>>,
    /// Set to end the wait for that sign-in.
    oauth_cancel: AtomicBool,
    /// How far the import in progress has got, read by `import_progress`
    /// while the import itself holds the database.
    import: Mutex<ImportProgress>,
    /// The last search that replayed games, and what it was of.
    last_scan: Mutex<Option<(String, SearchResult)>>,
    /// The last list of names counted, and what it was of.
    last_names: Mutex<Option<(String, Arc<Vec<sq_db::NameUse>>)>>,
    /// The UCI engines kept running between analyses, one slot for each
    /// (Stockfish inside the program, and any the user added). A slot is
    /// held for the length of one analysis, so engines run side by side.
    uci: Mutex<HashMap<PathBuf, Arc<Mutex<Option<uci::UciEngine>>>>>,
    /// Whether external engines may be started: only where the user
    /// chose to (the desktop app), since it means running a program.
    engines_allowed: AtomicBool,
    /// Where the databases that come with the program are kept, and where
    /// their files are bundled (see [`App::set_catalog`]).
    catalog: Mutex<Option<Catalog>>,
    /// Held while a bundled database is being installed.
    installing: Mutex<()>,
    /// The puzzles kept on the device.
    stored: puzzle_store::Puzzles,
}

/// The databases that come with the program.
struct Builtin {
    id: &'static str,
    name: &'static str,
    about: &'static str,
    license: &'static str,
    /// It is made from one file of games, which the user downloads (or which
    /// comes with the build); if not, from the packs the user chooses.
    bundled: bool,
}

const BUILTIN_DATABASES: &[Builtin] = &[
    Builtin {
        id: "mcd",
        name: "Masters Chess Database",
        about: "Games between players rated 2300 or more, from the Lichess broadcasts of tournaments. Some are online or between engines.",
        license: "CC BY-SA 4.0, from the Lichess broadcasts (lichess.org)",
        bundled: true,
    },
    Builtin {
        id: "ocd",
        name: "Open Chess Database",
        about: "The collections you chose to download, from the earliest games to today.",
        license: "As stated by each pack",
        bundled: false,
    },
];

struct Catalog {
    /// Installed databases live here, one `<id>.sqdb` folder each.
    dir: PathBuf,
    /// The bundled games, one `<id>.pgn.zst` each.
    bundled: PathBuf,
}

struct ImportGuard<'a>(&'a Mutex<ImportProgress>);

impl Drop for ImportGuard<'_> {
    fn drop(&mut self) {
        *lock(self.0) = ImportProgress::default();
    }
}

/// What `import_progress` answers: the import in progress, if any.
#[derive(Clone, Debug, Default, Serialize)]
pub struct ImportProgress {
    pub active: bool,
    /// A compressed file is being unpacked; no game has been read yet.
    pub unpacking: bool,
    pub file: String,
    pub games: u64,
    pub duplicates: u64,
    /// Bytes of the PGN read so far, and its size (0 while unpacking, when
    /// the size is not known yet); while unpacking, the bytes unpacked.
    pub bytes_done: u64,
    pub bytes_total: u64,
    pub seconds: f64,
}

/// Locks a mutex whose value stays valid whatever a panicking holder was
/// doing (a flag or a label).
fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Clears the busy label when the command that set it ends, panics included.
struct Busy<'a>(&'a Mutex<Option<&'static str>>);

impl Drop for Busy<'_> {
    fn drop(&mut self) {
        *lock(self.0) = None;
    }
}

/// The folder or file `path` names. It must be a full path, though `~` at
/// the start stands for the home folder: a relative path would be taken
/// from whatever folder the program happened to start in (`/` for a Mac
/// app, `System32` for a Windows one, wherever `sq serve` was started), and
/// `~` is not expanded by anything else here, so `~/games` would become a
/// folder named `~`.
/// Reads the games of a PGN text as trees: header tags and, for each game,
/// every move with its position, symbols and comments, so the interface can
/// show variations and annotation.
fn parse_pgn(text: &str) -> Result<Value, String> {
    let games: Vec<Value> = sq_pgn::read_games(text)
        .iter()
        .take(500)
        .map(game_tree_json)
        .collect();
    Ok(json!({ "games": games }))
}

/// One game as a tree: its tags and every move with its position, symbols
/// and comments. `intro` is what is said before the first move.
fn game_tree_json(g: &sq_pgn::Game) -> Value {
    let mut positions: Vec<Option<Position>> = vec![None; g.node_count()];
    positions[0] = Some(g.start_position().clone());
    let first = g.node(0).children.first().copied();
    let mut intro = String::new();
    let mut nodes = Vec::new();
    for id in 1..g.node_count() {
        let n = g.node(id as u32);
        let (Some(mv), Some(parent)) = (n.mv, n.parent) else {
            continue;
        };
        let Some(before) = positions[parent as usize].clone() else {
            continue;
        };
        let (san, uci) = (before.san(mv), before.uci(mv));
        let mut after = before;
        after.play(mv);
        let mut said_before = n.pre_comment.clone();
        if first == Some(id as u32) {
            intro = said_before.take().unwrap_or_default();
        }
        let comment = [said_before, n.comment.clone()]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join(" ");
        nodes.push(json!({
            "id": id,
            "parent": parent,
            "uci": uci,
            "san": san,
            "fen": after.to_fen(),
            "nags": n.nags,
            "comment": comment,
        }));
        positions[id] = Some(after);
    }
    json!({
        "tags": g.tags,
        "start_fen": g.start_position().to_fen(),
        "intro": intro,
        "nodes": nodes,
        "errors": g.errors,
    })
}

/// Game `id` of `db`, with its moves and notes.
fn game_json_of(db: &Database, id: u32) -> Result<GameJson, String> {
    let g = db.game(id).map_err(|e| e.to_string())?;
    let header = db
        .headers(&[id])
        .map_err(|e| e.to_string())?
        .into_iter()
        .next()
        .ok_or("game not found")?;
    let mut pos = g.start.clone();
    let mut moves = Vec::with_capacity(g.moves.len());
    for &m in &g.moves {
        let san = pos.san(m);
        let uci = pos.uci(m);
        pos.play(m);
        moves.push(MoveJson {
            uci,
            san,
            fen: pos.to_fen(),
        });
    }
    Ok(GameJson {
        header: HeaderJson::from(header),
        start_fen: g.start.to_fen(),
        moves,
        pgn: g.to_pgn(),
        annotated: g
            .annotated_pgn
            .as_deref()
            .and_then(|text| sq_pgn::read_games(text).first().map(game_tree_json)),
        db_path: db.dir().display().to_string(),
        truncated: g.truncated,
    })
}

fn full_path(path: &str) -> Result<PathBuf, String> {
    if path.trim().is_empty() {
        return Err("No path was given.".into());
    }
    let expanded = match path.strip_prefix('~') {
        Some(rest) if rest.is_empty() || rest.starts_with(std::path::is_separator) => {
            let home = std::env::home_dir()
                .filter(|h| h.is_absolute())
                .ok_or("The home folder is not known; give the full path instead of ~.")?;
            let rest = rest.trim_start_matches(std::path::is_separator);
            if rest.is_empty() {
                home
            } else {
                home.join(rest)
            }
        }
        _ => PathBuf::from(path),
    };
    if !expanded.is_absolute() {
        return Err(format!(
            "{path} is not a full path. Give the whole path, from the top folder."
        ));
    }
    Ok(expanded)
}

/// Whether `a` and `b` are the same folder, through links and different
/// spellings (`/a/./b`, a symbolic link) when both exist.
fn same_folder(a: &Path, b: &Path) -> bool {
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(a), Ok(b)) => a == b,
        _ => a == b,
    }
}

/// Whether `dir` holds nothing a new database could get mixed up with:
/// it is missing, or has only hidden files (`.DS_Store`, say).
fn empty_or_missing(dir: &Path) -> bool {
    match std::fs::read_dir(dir) {
        Ok(entries) => entries
            .flatten()
            .all(|e| e.file_name().to_string_lossy().starts_with('.')),
        Err(e) => e.kind() == std::io::ErrorKind::NotFound,
    }
}

fn parse<T: DeserializeOwned>(args: Value) -> Result<T, String> {
    serde_json::from_value(args).map_err(|e| format!("bad arguments: {e}"))
}

fn to_json<T: serde::Serialize>(v: T) -> Result<Value, String> {
    serde_json::to_value(v).map_err(|e| e.to_string())
}

fn fen_position(fen: &str) -> Result<Position, String> {
    Position::from_fen(fen).map_err(|e| format!("bad FEN: {e}"))
}

fn uci_move(pos: &Position, uci: &str) -> Result<Move, String> {
    pos.parse_uci(uci).map_err(|e| format!("{uci}: {e}"))
}

pub(crate) fn color_code(c: Color) -> String {
    if c.is_white() { "w" } else { "b" }.to_owned()
}

fn parse_color(s: &str) -> Option<Color> {
    match s {
        "w" | "white" => Some(Color::White),
        "b" | "black" => Some(Color::Black),
        _ => None,
    }
}

impl From<Ending> for EndingJson {
    fn from(e: Ending) -> EndingJson {
        EndingJson {
            result: e.result_str().to_owned(),
            termination: e.termination().code().to_owned(),
            winner: e.winner().map(color_code),
        }
    }
}

/// Board state and legal moves of `pos`, with the ending the position
/// decides on its own: checkmate, stalemate, insufficient material or the
/// fifty-move rule. When the moves that led here are known, use
/// [`game_json`] so that repetitions count too.
pub fn position_json(pos: &Position) -> PositionJson {
    board_json(pos, Ending::of_position(pos))
}

/// Board state of a game's current position, with the game's ending
/// (threefold repetition over the whole game included).
pub fn game_json(game: &Game) -> PositionJson {
    board_json(game.position(), game.ending())
}

fn board_json(pos: &Position, ending: Option<Ending>) -> PositionJson {
    let legal: Vec<LegalJson> = pos
        .legal_moves()
        .iter()
        .map(|&m| {
            let uci = pos.uci(m);
            LegalJson {
                from: uci[0..2].to_owned(),
                to: uci[2..4].to_owned(),
                promotion: m
                    .promotion_role()
                    .map(|r| r.char().to_ascii_lowercase().to_string()),
                san: pos.san(m),
                uci,
            }
        })
        .collect();
    let check = pos.is_check();
    // The older status words, for the screens that read them. Only the
    // board decides these.
    let board = ending.filter(|e| e.termination().is_board());
    let status = match board.map(Ending::termination) {
        Some(Termination::Checkmate) => "checkmate",
        Some(Termination::Stalemate) => "stalemate",
        Some(Termination::InsufficientMaterial) => "insufficient",
        Some(Termination::ThreefoldRepetition) => "repetition",
        Some(Termination::FiftyMoves) => "fifty",
        _ => "playing",
    };
    PositionJson {
        fen: pos.to_fen(),
        turn: color_code(pos.turn()),
        check_square: check.then(|| pos.king(pos.turn()).to_string()),
        legal,
        check,
        status: status.to_owned(),
        winner: board.and_then(Ending::winner).map(color_code),
        fullmove: pos.fullmoves(),
        ending: ending.map(EndingJson::from),
        can_mate: CanMateJson {
            w: can_checkmate(pos, Color::White),
            b: can_checkmate(pos, Color::Black),
        },
    }
}

/// What a running analysis has found so far.
struct Progress {
    /// The position it is of.
    fen: String,
    started: Instant,
    found: AnalysisJson,
    /// The positions looked at, counted on between two reports.
    nodes: Option<Arc<AtomicU64>>,
}

/// How long an analysis without a limit goes on with nobody asking about it.
/// Long, because the timers of a window that is out of sight run seldom.
const FORGOTTEN: Duration = Duration::from_secs(300);

/// How long an analysis may take: None for one that goes on until stopped,
/// or that ends at a depth.
fn think_time(a: &AnalyseArgs) -> Option<Duration> {
    if a.infinite || (a.depth.is_some() && a.ms.is_none()) {
        return None;
    }
    Some(Duration::from_millis(
        a.ms.unwrap_or(700).clamp(50, 600_000),
    ))
}

/// Earlier positions of the game, when they lead to the one analysed.
fn line_to(a: &AnalyseArgs, pos: &Position) -> Option<Vec<Position>> {
    replay(a.start_fen.as_ref()?, &a.moves)
        .ok()
        .filter(|ps| ps.last().is_some_and(|p| p.hash() == pos.hash()))
}

/// The position in the words of UCI's `position` command, with the moves
/// that led to it (so that the engine knows what would repeat) if they do.
fn position_words(a: &AnalyseArgs, pos: &Position, with_moves: bool) -> String {
    match &a.start_fen {
        Some(start) if with_moves => format!("fen {start} moves {}", a.moves.join(" ")),
        _ => format!("fen {}", pos.to_fen()),
    }
}

/// What to tell an engine outside this program that is to look at a position.
fn engine_position(a: &AnalyseArgs) -> Result<String, String> {
    let pos = fen_position(&a.fen)?;
    Ok(position_words(a, &pos, line_to(a, &pos).is_some()))
}

/// What such an engine said, as an analysis like any other.
fn engine_said(a: &EngineSaidArgs) -> Result<AnalysisJson, String> {
    let pos = fen_position(&a.fen)?;
    let infos: Vec<uci::Info> = a.infos.iter().filter_map(|l| uci::parse_info(l)).collect();
    let best = a.best.clone().filter(|m| pos.parse_uci(m).is_ok());
    let elapsed = Duration::try_from_secs_f64(a.ms / 1e3).unwrap_or_default();
    Ok(analysis_of(&pos, &infos, best, elapsed, &a.engine))
}

/// An analysis by the program's own small engine, as the app shows it.
fn builtin_analysis(pos: &Position, info: &SearchInfo) -> AnalysisJson {
    let (cp, mate, text) = score_json(info.score, pos.turn());
    let pv: Vec<String> = info.pv.iter().map(|&m| pos.uci(m)).collect();
    let (pv_uci, pv_san) = pv_lines(pos, &pv);
    let ms = info.elapsed.as_secs_f64() * 1e3;
    let first = AnalysisLine {
        cp,
        mate,
        text: text.clone(),
        depth: info.depth,
        nodes: info.nodes,
        seldepth: 0,
        nps: (info.nodes as f64 * 1e3 / ms.max(1.0)) as u64,
        hashfull: 0,
        tbhits: 0,
        time: ms as u64,
        pv_uci: pv_uci.clone(),
        pv_san: pv_san.clone(),
    };
    AnalysisJson {
        cp,
        mate,
        text,
        depth: info.depth,
        nodes: info.nodes,
        ms,
        best_uci: info.best.map(|m| pos.uci(m)),
        best_san: info.best.map(|m| pos.san(m)),
        pv_uci,
        pv_san,
        engine: "Built-in engine".into(),
        lines: vec![first],
    }
}

/// An analysis as the app shows it, from an engine's latest report of each
/// candidate line (best first).
fn analysis_of(
    pos: &Position,
    infos: &[uci::Info],
    best: Option<String>,
    elapsed: Duration,
    engine: &str,
) -> AnalysisJson {
    let lines: Vec<AnalysisLine> = infos
        .iter()
        .map(|i| {
            let (cp, mate, text) = score_json(i.score, pos.turn());
            let (pv_uci, pv_san) = pv_lines(pos, &i.pv);
            AnalysisLine {
                cp,
                mate,
                text,
                depth: i.depth,
                nodes: i.nodes,
                seldepth: i.seldepth,
                nps: i.nps,
                hashfull: i.hashfull,
                tbhits: i.tbhits,
                time: i.time,
                pv_uci,
                pv_san,
            }
        })
        .collect();
    let best_uci = best.or_else(|| lines.first().and_then(|l| l.pv_uci.first().cloned()));
    let best_san = best_uci
        .as_deref()
        .and_then(|m| pos.parse_uci(m).ok())
        .map(|m| pos.san(m));
    let top = lines.first();
    AnalysisJson {
        cp: top.map_or(Some(0), |l| l.cp),
        mate: top.and_then(|l| l.mate),
        text: top.map_or_else(|| "0.00".into(), |l| l.text.clone()),
        depth: infos.first().map_or(0, |i| i.depth),
        nodes: infos.iter().map(|i| i.nodes).sum(),
        ms: elapsed.as_secs_f64() * 1e3,
        best_uci,
        best_san,
        pv_uci: top.map(|l| l.pv_uci.clone()).unwrap_or_default(),
        pv_san: top.map(|l| l.pv_san.clone()).unwrap_or_default(),
        engine: engine.to_owned(),
        lines,
    }
}

fn score_json(score: Score, turn: Color) -> (Option<i32>, Option<i32>, String) {
    // Report from White's point of view, as boards usually display it.
    let sign = if turn.is_white() { 1 } else { -1 };
    match score {
        Score::Cp(cp) => {
            let w = cp * sign;
            (Some(w), None, format!("{:+.2}", w as f64 / 100.0))
        }
        Score::Mate(n) => {
            let w = n * sign;
            (
                None,
                Some(w),
                if w >= 0 {
                    format!("#{}", w.abs())
                } else {
                    format!("-#{}", w.abs())
                },
            )
        }
    }
}

/// A line of play in UCI notation as UCI and SAN lists, cut at the first
/// move that is not legal (an engine's mistake must not be shown as chess).
fn pv_lines(pos: &Position, pv: &[String]) -> (Vec<String>, Vec<String>) {
    let mut p = pos.clone();
    let (mut uci, mut san) = (Vec::new(), Vec::new());
    for text in pv {
        let Ok(m) = p.parse_uci(text) else { break };
        uci.push(p.uci(m));
        san.push(p.san(m));
        p.play(m);
    }
    (uci, san)
}

/// Replays `moves` (UCI) from `start`, returning every position on the way.
fn replay(start_fen: &str, moves: &[String]) -> Result<Vec<Position>, String> {
    let mut positions = vec![fen_position(start_fen)?];
    for uci in moves {
        let pos = positions.last().expect("non-empty");
        let m = uci_move(pos, uci)?;
        positions.push(pos.after(m));
    }
    Ok(positions)
}

/// Replays a game: `moves` (UCI) from `start_fen`, ending it when the
/// board does. A move after the game has ended is an error.
fn replay_game(start_fen: &str, moves: &[String]) -> Result<Game, String> {
    let mut game = Game::new(fen_position(start_fen)?);
    for (played, uci) in moves.iter().enumerate() {
        if let Some(ending) = game.ending() {
            return Err(format!(
                "{uci}: the game was already over after {played} moves ({}).",
                ending.termination().name()
            ));
        }
        let m = uci_move(game.position(), uci)?;
        game.play(m).map_err(|e| format!("{uci}: {e}"))?;
    }
    Ok(game)
}

/// Ends a game other than on the board: by resigning, running out of time,
/// agreeing a draw or aborting.
pub fn end_game(a: EndGameArgs) -> Result<EndingJson, String> {
    let pos = fen_position(&a.fen)?;
    let side = match a.side.as_deref() {
        None => None,
        Some(s) => Some(
            parse_color(s).ok_or_else(|| format!("side must be \"w\" or \"b\", not \"{s}\"."))?,
        ),
    };
    let side_for =
        |event: &str| side.ok_or_else(|| format!("{event} needs the side: \"w\" or \"b\"."));
    let ending = match a.event.as_str() {
        "resign" => Ending::resignation(side_for("resign")?),
        "flag" => Ending::timeout(&pos, side_for("flag")?),
        "agree" => Ending::agreement(),
        "abort" => Ending::aborted(),
        other => {
            return Err(format!(
                "unknown event '{other}': use resign, flag, agree or abort."
            ));
        }
    };
    if let Some(over) = Ending::of_position(&pos) {
        return Err(format!(
            "The game is already over ({}).",
            over.termination().name()
        ));
    }
    Ok(ending.into())
}

impl App {
    pub fn new() -> App {
        App::default()
    }

    /// Runs one command. Errors are user-presentable messages. A bug that
    /// panics becomes an error for that command; the app, and the open
    /// database, carry on. Commands may run on many threads at once.
    pub fn call(&self, command: &str, args: Value) -> Result<Value, String> {
        catch_unwind(AssertUnwindSafe(|| self.dispatch(command, args))).unwrap_or_else(|panic| {
            let why = panic
                .downcast_ref::<&str>()
                .map(|s| s.to_string())
                .or_else(|| panic.downcast_ref::<String>().cloned())
                .unwrap_or_else(|| "unknown".into());
            Err(format!("Internal error in {command}: {why}"))
        })
    }

    fn dispatch(&self, command: &str, args: Value) -> Result<Value, String> {
        match command {
            "info" => to_json(self.info()),
            "open_database" => {
                let a: OpenArgs = parse(args)?;
                let dir = full_path(&a.path)?;
                if !dir.join("games.sqlite").is_file() {
                    if !a.create {
                        return Err(format!(
                            "{} is not a {PRODUCT_NAME} database folder.",
                            a.path
                        ));
                    }
                    // A new database goes in a new (or empty) folder, not
                    // among someone's documents.
                    if !empty_or_missing(&dir) {
                        return Err(format!(
                            "{} already exists and is not an empty folder. Choose a new folder for the database.",
                            a.path
                        ));
                    }
                }
                to_json(self.open_database(&a.path)?)
            }
            "database_info" => to_json(self.database_info()?),
            "catalog" => Ok(self.catalog_list()),
            "catalog_install" => {
                let a: CatalogInstallArgs = parse(args)?;
                self.catalog_install(&a.id, a.path.as_deref())
            }
            "catalog_remove" => self.catalog_remove(&parse::<IdStrArgs>(args)?.id),
            "catalog_add" => {
                let a: CatalogAddArgs = parse(args)?;
                self.catalog_add(&a.id, &a.path)
            }
            "close_database" => {
                let old = self.lock_db()?.take();
                drop(old);
                Ok(Value::Null)
            }
            "import_pgn" => {
                let a: ImportArgs = parse(args)?;
                to_json(self.import_file(&a.path, a.into.as_deref())?)
            }
            "save_text" => {
                let a: SaveArgs = parse(args)?;
                // As for every other file: a full path (or one from ~), not
                // one taken from wherever the program was started.
                let path = full_path(&a.path)?;
                std::fs::write(&path, a.text)
                    .map_err(|e| format!("Could not save {}: {e}", a.path))?;
                Ok(Value::Null)
            }
            "import_progress" => to_json(lock(&self.import).clone()),
            "parse_pgn" => parse_pgn(&parse::<PgnArgs>(args)?.text),
            "merge_database" => {
                let a: ImportArgs = parse(args)?;
                to_json(self.merge_database(&a.path, a.into.as_deref())?)
            }
            "export_database" => to_json(self.export_database(&parse::<PathArg>(args)?.path)?),
            "engine_probe" => self.engine_probe(parse(args)?),
            "engine_options" => self.engine_options(parse(args)?),
            "import_pgn_text" => {
                let a: TextArgs = parse(args)?;
                to_json(self.with_db_of(a.into.as_deref(), "importing games", |db| {
                    self.import_text_on(db, &a.name, &a.text, false)
                })?)
            }
            "import_pgn_text_into" => {
                let a: IntoArgs = parse(args)?;
                to_json(self.import_pgn_text_into(&a.path, &a.name, &a.text, a.sync)?)
            }
            "rename_database" => to_json(self.rename_database(&parse(args)?)?),
            "delete_games" => to_json(self.delete_games(&parse(args)?, true)?),
            "restore_games" => to_json(self.delete_games(&parse(args)?, false)?),
            "sync_list" => self.sync_list(&parse(args)?),
            "sync_texts" => self.sync_texts(&parse(args)?),
            "sync_apply" => self.sync_apply(&parse(args)?),
            "stretch_password" => cloud::stretch_password(&parse(args)?),
            "database_pgn" => self.database_pgn(&parse::<PathArg>(args)?.path),
            "find_players" => to_json(self.find_players(&parse(args)?)?),
            "player_tree" => to_json(self.player_tree(&parse(args)?)?),
            "player_report" => to_json(self.player_report(&parse(args)?)?),
            "mark_games" => to_json(self.mark_games(&parse(args)?)?),
            "set_marks" => to_json(self.set_marks(parse(args)?)?),
            "list_labels" => to_json(self.list_labels(&parse::<PathArg>(args)?.path)?),
            "rename_label" => to_json(self.rename_label(&parse(args)?)?),
            "browse_names" => to_json(self.browse_names(&parse(args)?)?),
            "rename_named" => to_json(self.rename_named(&parse(args)?)?),
            "set_named" => to_json(self.set_named(parse(args)?)?),
            "find_duplicates" => to_json(self.find_duplicates(&parse(args)?)?),
            "similar_names" => to_json(self.similar_names(&parse(args)?)?),
            "rename_players" => to_json(self.rename_players(&parse(args)?)?),
            "set_players" => to_json(self.set_players(parse(args)?)?),
            "update_game" => to_json(self.update_game(&parse(args)?)?),
            "update_game_details" => to_json(self.update_game_details(parse(args)?)?),
            "own_database_path" => Ok(json!(
                self.own_database_path(&parse::<NameArg>(args)?.name)?
            )),
            "search_games" => to_json(self.search_games(parse(args)?)?),
            "pattern_at" => to_json(self.pattern_at(&parse(args)?)?),
            "load_game" => {
                let a: IdArgs = parse(args)?;
                to_json(self.load_game(a.id)?)
            }
            "position" => {
                let a: FenArgs = parse(args)?;
                to_json(position_json(&fen_position(&a.fen)?))
            }
            "play" => {
                let a: PlayArgs = parse(args)?;
                let pos = fen_position(&a.fen)?;
                let m = uci_move(&pos, &a.uci)?;
                let after = pos.after(m);
                to_json(PlayResult {
                    uci: pos.uci(m),
                    san: pos.san(m),
                    position: position_json(&after),
                })
            }
            "game_state" => {
                let a: GameArgs = parse(args)?;
                to_json(game_json(&replay_game(&a.start_fen, &a.moves)?))
            }
            "end_game" => to_json(end_game(parse(args)?)?),
            "tree" => {
                let a: FenArgs = parse(args)?;
                to_json(self.tree(&fen_position(&a.fen)?)?)
            }
            "analyse" => to_json(self.analyse(parse(args)?)?),
            "engine_position" => to_json(engine_position(&parse(args)?)?),
            "engine_said" => to_json(engine_said(&parse(args)?)?),
            "explain" => to_json(explain::explain(&parse(args)?)?),
            "analysis_progress" => to_json(self.analysis_progress(parse(args)?)),
            "stop_analysis" => to_json(self.stop_analysis(&parse(args)?)),
            "oauth_begin" => to_json(self.oauth_begin()?),
            "oauth_wait" => to_json(self.oauth_wait(parse(args)?)?),
            "oauth_cancel" => to_json(self.oauth_cancel()),
            "bot_move" => to_json(self.bot(parse(args)?)?),
            "puzzles" => {
                let a: PuzzleArgs = parse(args)?;
                to_json(self.puzzles(&a)?)
            }
            "puzzle_move" => to_json(puzzle_move(parse(args)?)?),
            "puzzle_store" => to_json(self.puzzle_store()?),
            "stored_puzzles" => to_json(self.stored_puzzles(&parse(args)?)?),
            "add_puzzles" => to_json(self.add_puzzles(&parse(args)?)?),
            "stop_puzzles" => {
                self.stop_puzzles();
                Ok(Value::Null)
            }
            "remove_puzzles" => to_json(self.remove_puzzles()?),
            other => Err(format!("unknown command '{other}'")),
        }
    }

    fn info(&self) -> Value {
        json!({
            "name": PRODUCT_NAME,
            "version": env!("CARGO_PKG_VERSION"),
            "engine": "Built-in engine",
            "bot_levels": BOT_LEVELS
                .iter()
                .enumerate()
                .map(|(i, (name, ..))| json!({ "level": i + 1, "name": name }))
                .collect::<Vec<_>>(),
            "online_play": true,
            "external_engines": self.require_engines().is_ok(),
            "stockfish": sq_stockfish::AVAILABLE.then_some(sq_stockfish::VERSION),
            "start_fen": Position::STARTPOS_FEN,
            "cores": uci::cores(),
        })
    }

    /// Locks the database, waiting [`DB_WAIT`] at most for a long command
    /// using it (see [`LONG_TASKS`]); after that the answer is that the
    /// database is busy, and with what. Behind a short command it waits up
    /// to [`SHORT_WAIT`], so a second search queues behind the first.
    fn lock_db(&self) -> Result<MutexGuard<'_, Option<Database>>, String> {
        let started = Instant::now();
        let deadline = started + DB_WAIT;
        let mut pause = Duration::from_millis(1);
        loop {
            match self.db.try_lock() {
                Ok(guard) => return Ok(guard),
                Err(TryLockError::Poisoned(poisoned)) => {
                    let mut guard = poisoned.into_inner();
                    App::recover(&mut guard);
                    self.db.clear_poison();
                    return Ok(guard);
                }
                Err(TryLockError::WouldBlock) => {}
            }
            let task = *lock(&self.db_task);
            let limit = match task {
                Some(t) if LONG_TASKS.contains(&t) => deadline,
                _ => started + SHORT_WAIT,
            };
            let left = limit.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err(match task {
                    Some(task) => {
                        format!("The database is busy {task}. Try again when that has finished.")
                    }
                    None => "The database is busy. Try again in a moment.".to_owned(),
                });
            }
            std::thread::sleep(pause.min(left));
            pause = (pause * 2).min(Duration::from_millis(25));
        }
    }

    /// A command panicked while using the database, part way through
    /// changing it: its caches in memory (names, duplicate keys, index
    /// segments) may no longer match the files, so it is opened again
    /// from disk. If that fails, no database is open; nor is one created
    /// in its place if its folder has gone (deleted, or on a drive that
    /// was ejected).
    fn recover(slot: &mut Option<Database>) {
        if let Some(db) = slot.take() {
            let dir = db.dir().to_owned();
            drop(db);
            *slot = Database::open_existing(&dir).ok();
        }
    }

    /// Says what the database is doing, for commands that find it busy,
    /// until the returned guard is dropped. Call it holding `db`.
    fn busy(&self, task: &'static str) -> Busy<'_> {
        *lock(&self.db_task) = Some(task);
        Busy(&self.db_task)
    }

    /// Runs `f` on the open database; `task` says what it is doing, for
    /// the commands that have to wait.
    fn with_db<T>(
        &self,
        task: &'static str,
        f: impl FnOnce(&mut Database) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut guard = self.lock_db()?;
        let db = guard.as_mut().ok_or("No database is open.")?;
        let _busy = self.busy(task);
        f(db)
    }

    /// [`App::with_db`], on the database in the folder `into`. The interface
    /// names the database it shows: another one may have become the open one
    /// since (a file dialog can stay open for minutes), and games must not
    /// go there. Without a name it is the open one.
    fn with_db_of<T>(
        &self,
        into: Option<&str>,
        task: &'static str,
        f: impl FnOnce(&mut Database) -> Result<T, String>,
    ) -> Result<T, String> {
        let Some(into) = into else {
            return self.with_db(task, f);
        };
        let dir = full_path(into)?;
        let mut open = self.lock_db()?;
        match open.as_mut() {
            Some(db) if same_folder(db.dir(), &dir) => {
                let _busy = self.busy(task);
                f(db)
            }
            _ => {
                drop(open);
                f(&mut Database::open_existing(&dir).map_err(|e| e.to_string())?)
            }
        }
    }

    fn db_info(db: &Database) -> Result<DbInfo, String> {
        let s = db.stats().map_err(|e| e.to_string())?;
        Ok(DbInfo {
            path: db.dir().display().to_string(),
            name: db.dir().file_name().map_or_else(
                || db.dir().display().to_string(),
                |n| n.to_string_lossy().into_owned(),
            ),
            named: false,
            games: s.games,
            deleted: db.deleted_games().len() as u64,
            players: s.players,
            events: s.events,
            annotated: s.annotated,
            first_year: s.first_year,
            last_year: s.last_year,
            index_positions: s.index_keys,
            white_wins: s.white_wins,
            draws: s.draws,
            black_wins: s.black_wins,
        })
    }

    /// Opens (or creates) the database in the folder `path`, which must be
    /// a full path, and makes it the open one. Opening the folder already
    /// open catches up with it instead of opening it a second time.
    pub fn open_database(&self, path: &str) -> Result<DbInfo, String> {
        let dir = full_path(path)?;
        let _opening = lock(&self.opening);
        {
            let mut guard = self.lock_db()?;
            if let Some(db) = guard.as_mut()
                && same_folder(db.dir(), &dir)
            {
                let _busy = self.busy("catching up with changes");
                db.refresh().map_err(|e| e.to_string())?;
                return self.describe(db);
            }
        }
        // Opening can take a while (repairing the index after a crash):
        // the database open until now stays usable meanwhile.
        let db = Database::open(&dir).map_err(|e| e.to_string())?;
        let info = self.describe(&db)?;
        let old = self.lock_db()?.replace(db);
        drop(old);
        Ok(info)
    }

    /// The open database's summary, caught up first with games another
    /// process (the command-line tool) added since it was opened. When
    /// nothing changed that costs one query and a directory listing.
    fn database_info(&self) -> Result<Option<DbInfo>, String> {
        let mut guard = self.lock_db()?;
        let Some(db) = guard.as_mut() else {
            return Ok(None);
        };
        let _busy = self.busy("catching up with changes");
        db.refresh().map_err(|e| e.to_string())?;
        self.describe(db).map(Some)
    }

    /// Says where the bundled databases are installed to (`dir`) and where
    /// their games ship (`bundled`, holding `<id>.pgn.zst` files).
    pub fn set_catalog(&self, dir: PathBuf, bundled: PathBuf) {
        *lock(&self.catalog) = Some(Catalog { dir, bundled });
    }

    fn catalog_paths(&self) -> Option<(PathBuf, PathBuf)> {
        lock(&self.catalog)
            .as_ref()
            .map(|c| (c.dir.clone(), c.bundled.clone()))
    }

    /// The bundled database whose folder `dir` is, if it is one.
    fn builtin_at(&self, dir: &Path) -> Option<&'static Builtin> {
        let (root, _) = self.catalog_paths()?;
        BUILTIN_DATABASES
            .iter()
            .find(|b| same_folder(dir, &root.join(format!("{}.sqdb", b.id))))
    }

    /// A database's summary, as the interface shows it.
    fn describe(&self, db: &Database) -> Result<DbInfo, String> {
        let mut info = App::db_info(db)?;
        // A name the user gave it comes first. The folder of a bundled
        // database is named by its id; its name is the one it ships with.
        if let Some(name) = db.name().map_err(|e| e.to_string())? {
            info.name = name;
            info.named = true;
        } else if let Some(b) = self.builtin_at(db.dir()) {
            info.name = b.name.into();
        }
        Ok(info)
    }

    /// The bundled databases and whether each is installed.
    fn catalog_list(&self) -> Value {
        let paths = self.catalog_paths();
        let list: Vec<Value> = BUILTIN_DATABASES
            .iter()
            .map(|b| {
                let (installed, path, games, available) = match &paths {
                    Some((dir, bundled)) => {
                        let folder = dir.join(format!("{}.sqdb", b.id));
                        let installed = folder.join("games.sqlite").is_file();
                        let games = std::fs::read_to_string(dir.join(format!("{}.json", b.id)))
                            .ok()
                            .and_then(|t| serde_json::from_str::<Value>(&t).ok())
                            .and_then(|v| v["games"].as_u64());
                        let available =
                            b.bundled && bundled.join(format!("{}.pgn.zst", b.id)).is_file();
                        (
                            installed,
                            Some(folder.display().to_string()),
                            games,
                            available,
                        )
                    }
                    None => (false, None, None, false),
                };
                json!({
                    "id": b.id,
                    "name": b.name,
                    "about": b.about,
                    "license": b.license,
                    "installed": installed,
                    "available": available || installed,
                    "games": games,
                    "path": path,
                })
            })
            .collect();
        Value::Array(list)
    }

    /// Adds the games in the PGN file `path` (a downloaded pack, say) to a
    /// database that is built from packs, creating it the first time.
    fn catalog_add(&self, id: &str, path: &str) -> Result<Value, String> {
        let b = BUILTIN_DATABASES
            .iter()
            .find(|b| b.id == id && !b.bundled)
            .ok_or("There is no such database.")?;
        let _one = lock(&self.installing);
        self.add_pack(b, path)
    }

    /// `catalog_add` for a caller that holds `installing`.
    fn add_pack(&self, b: &Builtin, path: &str) -> Result<Value, String> {
        let (dir, _) = self
            .catalog_paths()
            .ok_or("This database is only available in the app.")?;
        let file = full_path(path)?;
        if !file.is_file() {
            return Err(format!("{path} is not a file."));
        }
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let folder = dir.join(format!("{}.sqdb", b.id));
        let name = file
            .file_name()
            .map_or_else(|| b.name.to_owned(), |n| n.to_string_lossy().into_owned());
        let import = |db: &mut Database| -> Result<u64, String> {
            let _progress = self.start_import(&name);
            db.import_pgn_file(&file, &ImportOptions::default(), &mut |s| {
                self.report_import(&name, s)
            })
            .map_err(|e| e.to_string())?;
            Ok(db.stats().map_err(|e| e.to_string())?.games)
        };
        // If the database is the open one, the open handle does the work
        // (a second one on the same folder would fight over its index).
        let mut open = self.lock_db()?;
        let games = match open.as_mut() {
            Some(db) if same_folder(db.dir(), &folder) => import(db)?,
            _ => {
                drop(open);
                let mut db = Database::open(&folder).map_err(|e| e.to_string())?;
                import(&mut db)?
            }
        };
        let _ = std::fs::write(
            dir.join(format!("{}.json", b.id)),
            json!({ "games": games }).to_string(),
        );
        Ok(self.catalog_list())
    }

    /// Makes a built-in database from its games: the file `path`, which was
    /// downloaded, or the one that came with this build.
    /// Done in a folder of its own, so the open database is not touched, and
    /// moved into place only when complete.
    fn catalog_install(&self, id: &str, path: Option<&str>) -> Result<Value, String> {
        let b = BUILTIN_DATABASES
            .iter()
            .find(|b| b.id == id && b.bundled)
            .ok_or("There is no such database.")?;
        let (dir, bundled) = self
            .catalog_paths()
            .ok_or("The built-in databases are only available in the app.")?;
        let _one = lock(&self.installing);
        let folder = dir.join(format!("{}.sqdb", b.id));
        if folder.join("games.sqlite").is_file() {
            // A newer download adds what is new and leaves the rest alone.
            return match path {
                Some(p) => self.add_pack(b, p),
                None => Ok(self.catalog_list()),
            };
        }
        let source = match path {
            Some(p) => full_path(p)?,
            None => bundled.join(format!("{}.pgn.zst", b.id)),
        };
        if !source.is_file() {
            return Err(format!("The games of the {} are not here.", b.name));
        }
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let partial = dir.join(format!("{}.sqdb.partial", b.id));
        let _ = std::fs::remove_dir_all(&partial);
        let made = (|| -> Result<u64, String> {
            let mut db = Database::open(&partial).map_err(|e| e.to_string())?;
            let _progress = self.start_import(b.name);
            let stats = db
                .import_pgn_file(&source, &ImportOptions::default(), &mut |s| {
                    self.report_import(b.name, s)
                })
                .map_err(|e| e.to_string())?;
            drop(db);
            Ok(stats.games)
        })();
        match made {
            Ok(games) => {
                let _ = std::fs::remove_dir_all(&folder);
                std::fs::rename(&partial, &folder).map_err(|e| e.to_string())?;
                let _ = std::fs::write(
                    dir.join(format!("{}.json", b.id)),
                    json!({ "games": games }).to_string(),
                );
                Ok(self.catalog_list())
            }
            Err(e) => {
                let _ = std::fs::remove_dir_all(&partial);
                Err(e)
            }
        }
    }

    /// Takes a built-in database off this device. It can be got again, but
    /// games and tags the user added to it are gone.
    fn catalog_remove(&self, id: &str) -> Result<Value, String> {
        let b = BUILTIN_DATABASES
            .iter()
            .find(|b| b.id == id)
            .ok_or("There is no such database.")?;
        let (dir, _) = self
            .catalog_paths()
            .ok_or("The built-in databases are only available in the app.")?;
        let _one = lock(&self.installing);
        let folder = dir.join(format!("{}.sqdb", b.id));
        // Held until the folder is gone, so that nothing opens it meanwhile.
        let open = self.lock_db()?;
        if open
            .as_ref()
            .is_some_and(|db| same_folder(db.dir(), &folder))
        {
            return Err(format!(
                "The {} is open. Open another database first.",
                b.name
            ));
        }
        if folder.is_dir() {
            // Renamed first: a folder that is half gone must not look installed.
            let gone = dir.join(format!("{}.sqdb.removed", b.id));
            let _ = std::fs::remove_dir_all(&gone);
            std::fs::rename(&folder, &gone).map_err(|e| e.to_string())?;
            let _ = std::fs::remove_file(dir.join(format!("{}.json", b.id)));
            std::fs::remove_dir_all(&gone).map_err(|e| e.to_string())?;
        }
        drop(open);
        Ok(self.catalog_list())
    }

    /// Lets analyses run external UCI engines. Not done by default: an engine
    /// is a program on this computer, started on the caller's say-so.
    pub fn allow_external_engines(&self) {
        self.engines_allowed.store(true, Ordering::Relaxed);
    }

    fn require_engines(&self) -> Result<(), String> {
        if cfg!(target_family = "wasm") {
            return Err("The website cannot run other chess engines; the desktop app can.".into());
        }
        if cfg!(any(target_os = "ios", target_os = "android")) {
            return Err("Phones and tablets cannot run other chess engines.".into());
        }
        if self.engines_allowed.load(Ordering::Relaxed) {
            Ok(())
        } else {
            Err("Other chess engines can only be used in the desktop app.".into())
        }
    }

    /// Where an engine named by the interface is: the Stockfish inside the
    /// program (allowed everywhere, since nothing is launched), or a program
    /// on this computer (desktop only).
    fn engine_path(&self, path: &str) -> Result<PathBuf, String> {
        if path.trim() == uci::BUILTIN_STOCKFISH {
            return Ok(PathBuf::from(uci::BUILTIN_STOCKFISH));
        }
        self.require_engines()?;
        full_path(path)
    }

    /// The slot an engine's process is kept in between analyses.
    fn engine_slot(&self, path: &Path) -> Arc<Mutex<Option<uci::UciEngine>>> {
        /// Engines kept running at once; the idle ones beyond this are let go.
        const KEPT: usize = 4;
        let mut slots = lock(&self.uci);
        if !slots.contains_key(path) && slots.len() >= KEPT {
            let idle: Option<PathBuf> = slots
                .iter()
                .find(|(_, slot)| Arc::strong_count(slot) == 1)
                .map(|(p, _)| p.clone());
            if let Some(idle) = idle {
                slots.remove(&idle);
            }
        }
        Arc::clone(slots.entry(path.to_owned()).or_default())
    }

    /// The engine in a locked slot, started if it is not running yet.
    fn running_engine<'a>(
        &self,
        slot: &'a mut Option<uci::UciEngine>,
        path: &Path,
    ) -> Result<&'a mut uci::UciEngine, String> {
        if slot.is_none() {
            *slot = Some(if path == Path::new(uci::BUILTIN_STOCKFISH) {
                let engine = uci::UciEngine::start_builtin()?;
                *lock(&self.stockfish_options) =
                    Some(json!({ "name": engine.name, "options": engine.declared }));
                engine
            } else {
                uci::UciEngine::start(path)?
            });
        }
        slot.as_mut()
            .ok_or_else(|| "The engine is not running.".into())
    }

    /// The options the engine at `path` declares, for the settings screen.
    fn engine_options(&self, a: PathArgs) -> Result<Value, String> {
        let path = self.engine_path(&a.path)?;
        if path == Path::new(uci::BUILTIN_STOCKFISH) {
            if let Some(known) = lock(&self.stockfish_options).clone() {
                return Ok(known);
            }
            // Only one copy can run, so ask the one that is kept.
            let slot = self.engine_slot(&path);
            let mut guard = lock(&slot);
            let engine = self.running_engine(&mut guard, &path)?;
            return Ok(json!({ "name": engine.name, "options": engine.declared }));
        }
        let engine = uci::UciEngine::start(&path)?;
        Ok(json!({ "name": engine.name, "options": engine.declared }))
    }

    /// Starts the program at `path` as a UCI engine to see that it is one,
    /// and returns its name.
    fn engine_probe(&self, a: PathArgs) -> Result<Value, String> {
        self.require_engines()?;
        let path = full_path(&a.path)?;
        let engine = uci::UciEngine::start(&path)?;
        Ok(json!({ "name": engine.name, "path": path.display().to_string() }))
    }

    /// Marks an import of `file` as begun; the progress is cleared when the
    /// returned guard goes away, whether the import worked, failed or
    /// panicked.
    fn start_import(&self, file: &str) -> ImportGuard<'_> {
        *lock(&self.import) = ImportProgress {
            active: true,
            file: file.to_owned(),
            ..ImportProgress::default()
        };
        ImportGuard(&self.import)
    }

    /// Reports one step of the import named `file`.
    fn report_import(&self, file: &str, s: &ImportStats) {
        *lock(&self.import) = ImportProgress {
            active: true,
            unpacking: s.unpacking,
            file: file.to_owned(),
            games: s.games,
            duplicates: s.duplicates,
            bytes_done: s.bytes_done,
            bytes_total: if s.unpacking { 0 } else { s.bytes },
            seconds: s.elapsed.as_secs_f64(),
        };
    }

    pub fn import_pgn(&self, path: &str) -> Result<ImportReport, String> {
        self.import_file(path, None)
    }

    fn import_file(&self, path: &str, into: Option<&str>) -> Result<ImportReport, String> {
        let file = full_path(path)?;
        // Only a plain file: a pipe or a device (`/dev/zero`) would never
        // end, holding the database meanwhile.
        match std::fs::metadata(&file) {
            Ok(m) if m.is_file() => {}
            Ok(_) => return Err(format!("{path} is not a file.")),
            Err(e) => return Err(format!("{path}: {e}")),
        }
        self.with_db_of(into, "importing games", |db| {
            let _progress = self.start_import(path);
            let stats = db
                .import_pgn_file(&file, &ImportOptions::default(), &mut |s| {
                    self.report_import(path, s)
                })
                .map_err(|e| e.to_string())?;
            Ok(ImportReport {
                file: path.to_owned(),
                games: stats.games,
                duplicates: stats.duplicates,
                errors: stats.with_errors,
                seconds: stats.elapsed.as_secs_f64(),
                games_per_second: stats.games_per_second(),
                database: self.describe(db)?,
            })
        })
    }

    /// Imports PGN text, for platforms where the interface reads the file
    /// itself (phones, tablets and the browser preview).
    pub fn import_pgn_text(&self, name: &str, text: &str) -> Result<ImportReport, String> {
        self.with_db("importing games", |db| {
            self.import_text_on(db, name, text, false)
        })
    }

    fn import_text_on(
        &self,
        db: &mut Database,
        name: &str,
        text: &str,
        sync: bool,
    ) -> Result<ImportReport, String> {
        let _progress = self.start_import(name);
        let options = ImportOptions {
            skip_deleted: sync,
            ..ImportOptions::default()
        };
        let stats = db
            .import_pgn_bytes(text.as_bytes(), &options, &mut |s| {
                self.report_import(name, s)
            })
            .map_err(|e| e.to_string())?;
        Ok(ImportReport {
            file: name.to_owned(),
            games: stats.games,
            duplicates: stats.duplicates,
            errors: stats.with_errors,
            seconds: stats.elapsed.as_secs_f64(),
            games_per_second: stats.games_per_second(),
            database: self.describe(db)?,
        })
    }

    /// Adds PGN text to the database in the folder `path`, creating it when
    /// it is not there yet. It need not be the open database, which is left
    /// as it is: this is how games reach a database that is not the main one
    /// (the games played on Lichess, say). With `sync`, games the user
    /// deleted from it are left out.
    fn import_pgn_text_into(
        &self,
        path: &str,
        name: &str,
        text: &str,
        sync: bool,
    ) -> Result<ImportReport, String> {
        let dir = full_path(path)?;
        let mut open = self.lock_db()?;
        match open.as_mut() {
            // The open handle does the work (a second one on the same folder
            // would fight over its index).
            Some(db) if same_folder(db.dir(), &dir) => {
                let _busy = self.busy("importing games");
                self.import_text_on(db, name, text, sync)
            }
            _ => {
                drop(open);
                let mut db = Database::open(&dir).map_err(|e| e.to_string())?;
                self.import_text_on(&mut db, name, text, sync)
            }
        }
    }

    /// Where the program keeps databases of its own making (the games played
    /// on Lichess, say): a folder named after `name`, or the one that was
    /// so named before the user renamed it.
    fn own_database_path(&self, name: &str) -> Result<String, String> {
        let (dir, _) = self
            .catalog_paths()
            .ok_or("This is only available in the app.")?;
        let clean: String = name
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
            .collect::<String>()
            .to_ascii_lowercase();
        if clean.is_empty() || clean.len() > 40 {
            return Err("That is not a name a database folder can have.".into());
        }
        let folder = App::folder_with_role(&dir, &clean)
            .unwrap_or_else(|| dir.join(format!("{clean}.sqdb")));
        Ok(folder.display().to_string())
    }

    /// Adds every game of the database in `path` to the one in `into`, or to
    /// the open one. Games it already has are skipped, as with any import.
    fn merge_database(&self, path: &str, into: Option<&str>) -> Result<ImportReport, String> {
        let source = full_path(path)?;
        self.with_db_of(into, "importing games", |db| {
            let same = |a: &Path, b: &Path| match (a.canonicalize(), b.canonicalize()) {
                (Ok(a), Ok(b)) => a == b,
                _ => a == b,
            };
            if same(&source, db.dir()) {
                return Err("A database cannot be merged into itself.".into());
            }
            let from = Database::open_existing(&source).map_err(|e| e.to_string())?;
            let name = source
                .file_name()
                .map_or_else(|| "database".into(), |n| n.to_string_lossy().into_owned());
            let _progress = self.start_import(&name);
            let started = Instant::now();
            let (mut games, mut duplicates, mut errors) = (0u64, 0u64, 0u64);
            let mut chunk = String::new();
            let total = from.last_game_id();
            let mut id = 1u32;
            loop {
                let last = id > total;
                if !last {
                    // A game that cannot be read is left out, not fatal.
                    if let Ok(text) = from.marked_pgn(id) {
                        chunk.push_str(&text);
                        chunk.push('\n');
                    }
                    id += 1;
                }
                if !chunk.is_empty() && (last || chunk.len() > 16 << 20) {
                    let stats = db
                        .import_pgn_bytes(chunk.as_bytes(), &ImportOptions::default(), &mut |_| {})
                        .map_err(|e| e.to_string())?;
                    games += stats.games;
                    duplicates += stats.duplicates;
                    errors += stats.with_errors;
                    chunk.clear();
                    *lock(&self.import) = ImportProgress {
                        active: true,
                        file: name.clone(),
                        games,
                        duplicates,
                        bytes_done: u64::from(id),
                        bytes_total: u64::from(total),
                        seconds: started.elapsed().as_secs_f64(),
                        unpacking: false,
                    };
                }
                if last {
                    break;
                }
            }
            let seconds = started.elapsed().as_secs_f64();
            Ok(ImportReport {
                file: name,
                games,
                duplicates,
                errors,
                seconds,
                games_per_second: if seconds > 0.0 {
                    games as f64 / seconds
                } else {
                    0.0
                },
                database: self.describe(db)?,
            })
        })
    }

    /// Writes every game of the open database to a PGN file.
    fn export_database(&self, path: &str) -> Result<Value, String> {
        let target = full_path(path)?;
        self.with_db("exporting games", |db| {
            let file = std::fs::File::create(&target)
                .map_err(|e| format!("Could not create {}: {e}", target.display()))?;
            let mut out = std::io::BufWriter::new(file);
            let mut games = 0u64;
            for id in 1..=db.last_game_id() {
                if let Ok(text) = db.marked_pgn(id) {
                    use std::io::Write;
                    out.write_all(text.as_bytes())
                        .and_then(|()| out.write_all(b"\n"))
                        .map_err(|e| format!("Could not write {}: {e}", target.display()))?;
                    games += 1;
                }
            }
            std::io::Write::flush(&mut out)
                .map_err(|e| format!("Could not write {}: {e}", target.display()))?;
            Ok(json!({ "games": games, "path": target.display().to_string() }))
        })
    }

    fn search_games(&self, a: SearchArgs) -> Result<SearchReport, String> {
        let result = match a.result.as_deref().filter(|r| !r.is_empty()) {
            None => None,
            Some(r) => match GameResult::from_pgn(r) {
                GameResult::Unknown => return Err("Result must be 1-0, 0-1 or 1/2-1/2.".into()),
                g => Some(g),
            },
        };
        let nonempty = |s: Option<String>| s.filter(|v| !v.trim().is_empty());
        let material = match nonempty(a.material) {
            Some(m) => Some(m.parse::<Material>().map_err(|e| e.to_string())?),
            None => None,
        };
        let position = match nonempty(a.fen) {
            Some(f) => Some(fen_position(&f)?),
            None => None,
        };
        let sort = a.sort.as_deref().unwrap_or("").parse::<SortBy>()?;
        let descending = a.descending.unwrap_or(false);
        let all_ids = a.all_ids.unwrap_or(false);
        let limit = a.limit.unwrap_or(100).min(1000);
        let offset = a.offset.unwrap_or(0);
        let query = Query {
            white: nonempty(a.white),
            black: nonempty(a.black),
            player: nonempty(a.player),
            event: nonempty(a.event),
            site: nonempty(a.site),
            result,
            min_elo: a.min_elo,
            year_from: a.year_from,
            year_to: a.year_to,
            eco: nonempty(a.eco),
            position,
            deep: false,
            material,
            pattern: match &a.pattern {
                Some(p) => Some(pattern_of(p)?).filter(|p| !p.is_empty()),
                None => None,
            },
            comment: nonempty(a.comment),
            annotated: a.annotated.unwrap_or(false),
            label: nonempty(a.label),
            min_stars: a.min_stars.filter(|&n| n > 0),
            // In the order they were added, oldest first, the first page is all
            // that is needed; in any other, every match must be known to find the
            // ones that come first.
            limit: (sort == SortBy::Id && !descending && !all_ids)
                .then(|| offset.saturating_add(limit)),
        };
        self.with_db("searching games", |db| {
            let started = Instant::now();
            // A search that replays every game is kept until another one:
            // its pages, its sorting and the list a game was opened from
            // are the same games.
            let slow = query.pattern.is_some() || query.material.is_some();
            let whole = Query {
                limit: None,
                ..query.clone()
            };
            let marks = db.marks_revision().map_err(|e| e.to_string())?;
            let revision = (db.revision(), marks);
            let key = format!("{} {revision:?} {whole:?}", db.dir().display());
            let kept = slow
                .then(|| lock(&self.last_scan).clone())
                .flatten()
                .filter(|(k, _)| *k == key);
            let mut r = match kept {
                Some((_, r)) => r,
                None => {
                    let query = if slow { &whole } else { &query };
                    let r = db.search(query).map_err(|e| e.to_string())?;
                    if slow {
                        *lock(&self.last_scan) = Some((key, r.clone()));
                    }
                    r
                }
            };
            db.sort_ids(&mut r.ids, sort, descending)
                .map_err(|e| e.to_string())?;
            let page: Vec<u32> = if all_ids {
                Vec::new()
            } else {
                r.ids.iter().skip(offset).take(limit).copied().collect()
            };
            let games = db.headers(&page).map_err(|e| e.to_string())?;
            Ok(SearchReport {
                total: r.total,
                offset,
                games: games.into_iter().map(HeaderJson::from).collect(),
                ids: if all_ids {
                    let mut ids = r.ids;
                    ids.truncate(ALL_IDS_CAP);
                    ids
                } else {
                    Vec::new()
                },
                method: match r.method {
                    SearchMethod::Headers => "headers",
                    SearchMethod::PositionIndex => "position index",
                    SearchMethod::Scan => "full scan",
                }
                .to_owned(),
                ms: started.elapsed().as_secs_f64() * 1e3,
            })
        })
    }

    /// The position in which a game first shows what a pattern describes.
    fn pattern_at(&self, a: &PatternAtArgs) -> Result<Value, String> {
        let pattern = pattern_of(&a.pattern)?;
        self.with_db("reading a game", |db| {
            let ply = db.pattern_ply(a.id, &pattern).map_err(|e| e.to_string())?;
            Ok(json!({ "ply": ply }))
        })
    }

    fn load_game(&self, id: u32) -> Result<GameJson, String> {
        self.with_db("loading a game", |db| game_json_of(db, id))
    }

    fn tree(&self, pos: &Position) -> Result<TreeJson, String> {
        let guard = self.lock_db()?;
        let Some(db) = guard.as_ref() else {
            return Ok(TreeJson::default());
        };
        let _busy = self.busy("reading the opening tree");
        let tree = db.tree(pos, false).map_err(|e| e.to_string())?;
        Ok(TreeJson {
            games: tree.games,
            ended_here: tree.ended_here,
            source: match tree.source {
                TreeSource::Index => "index",
                TreeSource::Scan => "scan",
            }
            .to_owned(),
            moves: tree
                .moves
                .iter()
                .map(|m| TreeMoveJson {
                    uci: pos.uci(m.mv),
                    san: m.san.clone(),
                    games: m.games,
                    white_wins: m.white_wins,
                    draws: m.draws,
                    black_wins: m.black_wins,
                    score: m.score_for(pos.turn()),
                    avg_elo: m.avg_elo(),
                    last_year: (m.last_year > 0).then_some(m.last_year),
                })
                .collect(),
            database_open: true,
        })
    }

    fn analyse(&self, a: AnalyseArgs) -> Result<AnalysisJson, String> {
        let pos = fen_position(&a.fen)?;
        let stop = Arc::new(AtomicBool::new(false));
        let key = a.engine.as_deref().map_or("", str::trim).to_owned();
        if let Some(previous) = lock(&self.analysis).insert(key.clone(), Arc::clone(&stop)) {
            previous.store(true, Ordering::Relaxed);
        }
        // Without threads there is nobody to look; the page ends its worker.
        if think_time(&a).is_none() && !cfg!(target_family = "wasm") {
            self.stop_when_forgotten(&key, &stop);
        }
        let line = line_to(&a, &pos);
        if let Some(path) = a.engine.as_deref().map(str::trim).filter(|p| !p.is_empty()) {
            let position = position_words(&a, &pos, line.is_some());
            return self.analyse_with_engine(&a, &pos, path, &position, &stop);
        }
        let counter = Arc::new(AtomicU64::new(0));
        let limits = Limits {
            depth: a.depth.map_or(64, |d| d.clamp(1, 64)),
            time: think_time(&a),
            nodes: None,
            stop: Some(stop),
            counter: Some(Arc::clone(&counter)),
        };
        let history: Vec<u64> = line
            .map(|ps| ps.iter().map(Position::hash).collect())
            .unwrap_or_default();
        let started = Instant::now();
        let info = search_reporting(&pos, &history, &limits, &mut |i| {
            // The first depths are over before anyone could look.
            if i.elapsed >= Duration::from_millis(50) {
                let found = builtin_analysis(&pos, i);
                self.report_progress(&key, &a.fen, started, found, Some(&counter));
            }
        });
        // A newer analysis may have put its own there already.
        lock(&self.progress).retain(|k, p| *k != key || p.started != started);
        Ok(builtin_analysis(&pos, &info))
    }

    /// Has `tell` called with the position and what was found so far at every
    /// report of an analysis. For the website, whose engine has one thread
    /// and cannot answer `analysis_progress` while it thinks.
    pub fn watch_analysis(&self, tell: fn(&str, &AnalysisJson)) {
        let _ = self.watcher.set(tell);
    }

    fn report_progress(
        &self,
        key: &str,
        fen: &str,
        started: Instant,
        found: AnalysisJson,
        nodes: Option<&Arc<AtomicU64>>,
    ) {
        if let Some(tell) = self.watcher.get() {
            tell(fen, &found);
        }
        lock(&self.progress).insert(
            key.to_owned(),
            Progress {
                fen: fen.to_owned(),
                started,
                found,
                nodes: nodes.cloned(),
            },
        );
    }

    /// Ends an analysis without a limit once nobody has asked how it is
    /// going for [`FORGOTTEN`]: a window that was closed or reloaded says
    /// nothing, and the engine would run on for ever.
    fn stop_when_forgotten(&self, key: &str, stop: &Arc<AtomicBool>) {
        lock(&self.asked).insert(key.to_owned(), Instant::now());
        let (key, stop, asked) = (key.to_owned(), Arc::clone(stop), Arc::clone(&self.asked));
        std::thread::spawn(move || {
            while !stop.load(Ordering::Relaxed) {
                std::thread::sleep(Duration::from_secs(2));
                let last = lock(&asked).get(&key).copied();
                if last.is_none_or(|t| t.elapsed() > FORGOTTEN) {
                    stop.store(true, Ordering::Relaxed);
                }
            }
        });
    }

    /// An analysis by an external UCI engine, started the first time and
    /// kept for the next.
    fn analyse_with_engine(
        &self,
        a: &AnalyseArgs,
        pos: &Position,
        path: &str,
        position: &str,
        stop: &AtomicBool,
    ) -> Result<AnalysisJson, String> {
        let path = self.engine_path(path)?;
        let wanted = a.lines.unwrap_or(1).clamp(1, 8);
        // A newer analysis has told this one to stop; it gets the engine
        // when this has let go of it.
        let slot = self.engine_slot(&path);
        let mut guard = lock(&slot);
        let engine = self.running_engine(&mut guard, &path)?;
        let engine_name = engine.name.clone();
        let mut settings = a.options.clone();
        // The tablebase folder from Settings, unless the engine's own
        // settings name one.
        settings
            .entry("SyzygyPath".into())
            .or_insert_with(|| a.syzygy.as_deref().map(str::trim).unwrap_or("").to_owned());
        let chosen = settings
            .get("Threads")
            .and_then(|t| t.trim().parse().ok())
            .unwrap_or_else(uci::default_threads);
        let threads = uci::shared_threads(chosen, a.share.unwrap_or(1), uci::cores());
        settings.insert("Threads".into(), threads.to_string());
        if let Err(e) = engine.apply_options(&settings) {
            *guard = None;
            return Err(e);
        }
        let key = a.engine.as_deref().map_or("", str::trim).to_owned();
        let name = engine_name.clone();
        let started = Instant::now();
        let mut report = |infos: &[uci::Info], elapsed: Duration| {
            let json = analysis_of(pos, infos, None, elapsed, &name);
            self.report_progress(&key, &a.fen, started, json, None);
        };
        let found =
            match engine.analyse(position, wanted, think_time(a), a.depth, stop, &mut report) {
                Ok(f) => f,
                Err(e) => {
                    // An engine that failed is started afresh next time.
                    *guard = None;
                    return Err(e);
                }
            };
        drop(guard);
        lock(&self.progress).retain(|k, p| *k != key || p.started != started);
        let best = found.best.clone().filter(|m| pos.parse_uci(m).is_ok());
        Ok(analysis_of(
            pos,
            &found.lines,
            best,
            found.elapsed,
            &engine_name,
        ))
    }

    /// Opens the address a sign-in on another website returns to, and says
    /// which port it is on.
    fn oauth_begin(&self) -> Result<Value, String> {
        let (listener, port) = oauth::listen()?;
        self.oauth_cancel.store(false, Ordering::Relaxed);
        *lock(&self.oauth) = Some(listener);
        Ok(json!({ "port": port }))
    }

    /// Waits for the person to be sent back to that address, and gives the
    /// code that came with them.
    fn oauth_wait(&self, a: OauthWaitArgs) -> Result<Value, String> {
        let listener = lock(&self.oauth)
            .take()
            .ok_or("No sign-in is waiting to be finished.")?;
        let seconds = a.seconds.unwrap_or(300).clamp(5, 900);
        let found = oauth::wait(
            &listener,
            &a.state,
            Duration::from_secs(seconds),
            &self.oauth_cancel,
        )?;
        Ok(json!({ "code": found.code }))
    }

    /// Ends a sign-in that is being waited for.
    fn oauth_cancel(&self) -> bool {
        self.oauth_cancel.store(true, Ordering::Relaxed);
        // One that was opened but not yet waited for is closed too.
        lock(&self.oauth).take().is_some()
    }

    /// Tells the analysis in progress by one engine, or every one, to stop
    /// (the board's engine was paused or switched off). Each one answers
    /// with what it has found.
    fn stop_analysis(&self, a: &StopArgs) -> bool {
        let running = lock(&self.analysis);
        let only = a.engine.as_deref().map(str::trim);
        let mut any = false;
        for (_, stop) in running
            .iter()
            .filter(|(key, _)| only.is_none_or(|e| e == key.as_str()))
        {
            stop.store(true, Ordering::Relaxed);
            any = true;
        }
        any
    }

    /// What the analysis in progress by an engine has found so far, if it is
    /// of the position asked about.
    fn analysis_progress(&self, a: ProgressArgs) -> Option<AnalysisJson> {
        let key = a.engine.trim();
        if let Some(asked) = lock(&self.asked).get_mut(key) {
            *asked = Instant::now();
        }
        let running = lock(&self.progress);
        let p = running.get(key).filter(|p| p.fen == a.fen)?;
        // How long it has been at it, not how old its last report is: deep
        // down, minutes pass between two reports.
        let ms = p.started.elapsed().as_secs_f64() * 1e3;
        let mut now = AnalysisJson {
            ms,
            ..p.found.clone()
        };
        if let Some(n) = &p.nodes {
            now.nodes = now.nodes.max(n.load(Ordering::Relaxed));
            if let Some(line) = now.lines.first_mut() {
                line.nodes = now.nodes;
                line.nps = (now.nodes as f64 * 1e3 / ms.max(1.0)) as u64;
            }
        }
        Some(now)
    }

    fn bot(&self, a: BotArgs) -> Result<BotReply, String> {
        let mut game = replay_game(&a.start_fen, &a.moves)?;
        // A drawn game is over too, though moves remain on the board.
        if game.is_over() {
            return Err("The game is over.".into());
        }
        let pos = game.position().clone();
        let history: Vec<u64> = game.positions().iter().map(Position::hash).collect();
        let m = bot_move(&pos, &history, a.level).ok_or("The game is over.")?;
        game.play(m).map_err(|e| e.to_string())?;
        Ok(BotReply {
            uci: pos.uci(m),
            san: pos.san(m),
            position: game_json(&game),
        })
    }

    fn puzzles(&self, a: &PuzzleArgs) -> Result<Vec<Puzzle>, String> {
        let limit = a.limit.unwrap_or(50).clamp(1, 500);
        match a.source.as_str() {
            "starter" => Ok(starter_puzzles()),
            "database" => self.with_db("looking for puzzles", |db| {
                mine_puzzles(db, limit).map_err(|e| e.to_string())
            }),
            other => Err(format!("unknown puzzle source '{other}'")),
        }
    }
}

/// Longest mate a puzzle may ask for: puzzles are found and stored as mate
/// in 3 or less, and the check below is an exponential search.
const MAX_PUZZLE_MOVES: u32 = 3;

/// Checks a move in a mate puzzle. Any move that still forces mate in the
/// remaining number of moves counts as correct, not only the stored one.
pub fn puzzle_move(a: PuzzleMoveArgs) -> Result<PuzzleMoveResult, String> {
    // Mate puzzles here are at most a few moves; more would make the check
    // below an exponential search.
    if !(1..=MAX_PUZZLE_MOVES).contains(&a.remaining) {
        return Err(format!(
            "A puzzle needs 1 to {MAX_PUZZLE_MOVES} moves to go, not {}.",
            a.remaining
        ));
    }
    let pos = fen_position(&a.fen)?;
    let m = uci_move(&pos, &a.uci)?;
    let after = pos.after(m);
    let san = pos.san(m);
    let solved = after.is_checkmate();
    let on_line = a.expected.as_deref() == Some(pos.uci(m).as_str());
    // With one move to go only mate will do, whatever the stored line says.
    let correct = solved || (a.remaining > 1 && (on_line || mates_within(&after, a.remaining)));
    if !correct || solved {
        return Ok(PuzzleMoveResult {
            correct,
            solved,
            san,
            fen_after: after.to_fen(),
            reply: None,
            remaining: a.remaining,
        });
    }
    // The defence: the stored reply after the stored move; after any other
    // move, the reply that holds out longest (the stored one belongs to a
    // different line, and the solver must beat every defence).
    let reply = on_line
        .then(|| {
            a.reply_hint
                .as_deref()
                .and_then(|u| after.parse_uci(u).ok())
        })
        .flatten()
        .or_else(|| longest_defence(&after, a.remaining - 1))
        .ok_or("no reply available")?;
    let after_reply = after.after(reply);
    Ok(PuzzleMoveResult {
        correct: true,
        solved: false,
        san,
        fen_after: after.to_fen(),
        reply: Some(MoveJson {
            uci: after.uci(reply),
            san: after.san(reply),
            fen: after_reply.to_fen(),
        }),
        remaining: a.remaining - 1,
    })
}

/// Result string ("1-0", "0-1" or "1/2-1/2") for a position the board has
/// decided, for the interface.
pub fn outcome_text(pos: &Position) -> Option<&'static str> {
    Ending::of_position(pos).map(Ending::result_str)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn positions_and_moves() {
        let app = App::new();
        let p = app
            .call("position", json!({ "fen": Position::STARTPOS_FEN }))
            .unwrap();
        assert_eq!(p["legal"].as_array().unwrap().len(), 20);
        assert_eq!(p["status"], "playing");
        let r = app
            .call(
                "play",
                json!({ "fen": Position::STARTPOS_FEN, "uci": "e2e4" }),
            )
            .unwrap();
        assert_eq!(r["san"], "e4");
        assert_eq!(r["position"]["turn"], "b");
        assert!(
            app.call(
                "play",
                json!({ "fen": Position::STARTPOS_FEN, "uci": "e2e5" })
            )
            .is_err()
        );
        assert!(app.call("nope", Value::Null).is_err());
        // No database: the tree is empty rather than an error.
        let t = app
            .call("tree", json!({ "fen": Position::STARTPOS_FEN }))
            .unwrap();
        assert_eq!(t["database_open"], false);
    }

    #[test]
    fn play_against_bot_and_detect_mate() {
        let app = App::new();
        let r = app
            .call(
                "bot_move",
                json!({ "start_fen": "6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1", "moves": [], "level": 3 }),
            )
            .unwrap();
        assert_eq!(r["san"], "Ra8#");
        assert_eq!(r["position"]["status"], "checkmate");
        assert_eq!(r["position"]["winner"], "w");
        assert_eq!(
            r["position"]["ending"],
            json!({ "result": "1-0", "termination": "checkmate", "winner": "w" })
        );
        let a = app
            .call(
                "analyse",
                json!({ "fen": "6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1", "ms": 200 }),
            )
            .unwrap();
        assert_eq!(a["mate"], 1);
        assert_eq!(a["text"], "#1");
    }

    const KNIGHT_DANCE: [&str; 8] = [
        "g1f3", "g8f6", "f3g1", "f6g8", "b1c3", "b8c6", "c3b1", "c6b8",
    ];

    fn game_state(app: &App, moves: &[&str]) -> Result<Value, String> {
        app.call(
            "game_state",
            json!({ "start_fen": Position::STARTPOS_FEN, "moves": moves }),
        )
    }

    #[test]
    fn game_state_ends_games_by_the_rules() {
        let app = App::new();
        let mate = game_state(&app, &["f2f3", "e7e5", "g2g4", "d8h4"]).unwrap();
        assert_eq!(mate["status"], "checkmate");
        assert_eq!(mate["winner"], "b");
        assert_eq!(
            mate["ending"],
            json!({ "result": "0-1", "termination": "checkmate", "winner": "b" })
        );

        // The start position a third time, by a different route.
        let draw = game_state(&app, &KNIGHT_DANCE).unwrap();
        assert_eq!(draw["status"], "repetition");
        assert_eq!(draw["winner"], Value::Null);
        assert_eq!(
            draw["ending"],
            json!({ "result": "1/2-1/2", "termination": "threefold_repetition", "winner": null })
        );
        // Twice is not a draw.
        let twice = game_state(&app, &KNIGHT_DANCE[..4]).unwrap();
        assert_eq!(twice["status"], "playing");
        assert_eq!(twice["ending"], Value::Null);

        // No moves after the end.
        let mut more = KNIGHT_DANCE.to_vec();
        more.push("e2e4");
        let err = game_state(&app, &more).unwrap_err();
        assert!(err.contains("already over"), "{err}");

        let fifty = app
            .call(
                "game_state",
                json!({ "start_fen": "4k3/8/8/8/8/8/8/R3K3 w - - 98 60", "moves": ["a1a2", "e8d8"] }),
            )
            .unwrap();
        assert_eq!(fifty["status"], "fifty");
        assert_eq!(fifty["ending"]["termination"], "fifty_moves");
    }

    #[test]
    fn positions_report_endings_and_mating_material() {
        let app = App::new();
        let position = |fen: &str| app.call("position", json!({ "fen": fen })).unwrap();
        let start = position(Position::STARTPOS_FEN);
        assert_eq!(start["ending"], Value::Null);
        assert_eq!(start["can_mate"], json!({ "w": true, "b": true }));

        let dead = position("8/8/4k3/8/8/4KN2/8/8 w - - 0 1");
        assert_eq!(dead["status"], "insufficient");
        assert_eq!(
            dead["ending"],
            json!({ "result": "1/2-1/2", "termination": "insufficient_material", "winner": null })
        );
        assert_eq!(dead["can_mate"], json!({ "w": false, "b": false }));
        let queen = position("4k3/8/8/8/8/8/8/3QK3 w - - 0 1");
        assert_eq!(queen["can_mate"], json!({ "w": true, "b": false }));
        let knight_v_pawn = position("4k3/4p3/8/8/8/8/8/3NK3 b - - 0 1");
        assert_eq!(knight_v_pawn["can_mate"], json!({ "w": true, "b": true }));

        let stalemate = position("k7/2K5/1B6/8/8/8/8/8 b - - 0 1");
        assert_eq!(stalemate["status"], "stalemate");
        assert_eq!(stalemate["ending"]["termination"], "stalemate");

        // Mate on the hundredth half-move wins; any other move draws.
        let fen = "6k1/5ppp/8/8/8/8/8/R5K1 w - - 99 80";
        let mate = app
            .call("play", json!({ "fen": fen, "uci": "a1a8" }))
            .unwrap();
        assert_eq!(mate["position"]["ending"]["termination"], "checkmate");
        assert_eq!(mate["position"]["ending"]["winner"], "w");
        let quiet = app
            .call("play", json!({ "fen": fen, "uci": "a1a2" }))
            .unwrap();
        assert_eq!(quiet["position"]["status"], "fifty");
        assert_eq!(quiet["position"]["ending"]["termination"], "fifty_moves");
    }

    #[test]
    fn end_game_makes_every_other_ending() {
        let app = App::new();
        let end = |args: Value| app.call("end_game", args);
        let start = Position::STARTPOS_FEN;
        assert_eq!(
            end(json!({ "fen": start, "event": "resign", "side": "w" })).unwrap(),
            json!({ "result": "0-1", "termination": "resignation", "winner": "b" })
        );
        assert_eq!(
            end(json!({ "fen": start, "event": "resign", "side": "b" })).unwrap(),
            json!({ "result": "1-0", "termination": "resignation", "winner": "w" })
        );
        // White flags; Black has a bare king and could never mate.
        let queen = "4k3/8/8/8/8/8/8/3QK3 w - - 0 1";
        assert_eq!(
            end(json!({ "fen": queen, "event": "flag", "side": "w" })).unwrap(),
            json!({
                "result": "1/2-1/2",
                "termination": "timeout_vs_insufficient_material",
                "winner": null
            })
        );
        assert_eq!(
            end(json!({ "fen": queen, "event": "flag", "side": "b" })).unwrap(),
            json!({ "result": "1-0", "termination": "timeout", "winner": "w" })
        );
        assert_eq!(
            end(json!({ "fen": start, "event": "agree" })).unwrap(),
            json!({ "result": "1/2-1/2", "termination": "agreement", "winner": null })
        );
        assert_eq!(
            end(json!({ "fen": start, "event": "abort" })).unwrap(),
            json!({ "result": "*", "termination": "aborted", "winner": null })
        );

        for bad in [
            json!({ "fen": start, "event": "resign" }),
            json!({ "fen": start, "event": "flag" }),
            json!({ "fen": start, "event": "resign", "side": "x" }),
            json!({ "fen": start, "event": "surrender", "side": "w" }),
            json!({ "fen": "not a fen", "event": "agree" }),
            json!({ "event": "agree" }),
        ] {
            assert!(end(bad.clone()).is_err(), "{bad} was accepted");
        }
        // A game the board has decided cannot be resigned afterwards.
        let mated = "rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3";
        let err = end(json!({ "fen": mated, "event": "resign", "side": "w" })).unwrap_err();
        assert!(err.contains("already over"), "{err}");
    }

    #[test]
    fn the_bot_does_not_play_on_after_a_draw() {
        let app = App::new();
        for (start, moves) in [
            ("8/8/4k3/8/8/4KN2/8/8 w - - 0 1", vec![]),
            (Position::STARTPOS_FEN, KNIGHT_DANCE.to_vec()),
        ] {
            let r = app.call(
                "bot_move",
                json!({ "start_fen": start, "moves": moves, "level": 1 }),
            );
            assert_eq!(r.unwrap_err(), "The game is over.", "{start} {moves:?}");
        }
    }

    #[test]
    fn new_analysis_stops_the_previous_one() {
        let app = Arc::new(App::new());
        let first = {
            let app = Arc::clone(&app);
            std::thread::spawn(move || {
                let started = Instant::now();
                app.call(
                    "analyse",
                    json!({ "fen": Position::STARTPOS_FEN, "ms": 20_000 }),
                )
                .unwrap();
                started.elapsed()
            })
        };
        std::thread::sleep(Duration::from_millis(200));
        app.call(
            "analyse",
            json!({ "fen": Position::STARTPOS_FEN, "ms": 100 }),
        )
        .unwrap();
        let took = first.join().unwrap();
        assert!(took < Duration::from_secs(3), "first analysis ran {took:?}");
    }

    /// A stand-in UCI engine: a shell script that answers like Stockfish
    /// would, so the whole path (start, handshake, search, lines) is run.
    #[cfg(unix)]
    fn fake_engine(dir: &std::path::Path) -> std::path::PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let path = dir.join("fakefish");
        std::fs::write(
            &path,
            r#"#!/bin/sh
while read line; do
  case "$line" in
    uci) echo "id name FakeFish 1"; echo "option name Hash type spin default 16 min 1 max 1024"; echo "option name MultiPV type spin default 1 min 1 max 5"; echo uciok;;
    isready) echo readyok;;
    go*) echo "info depth 9 multipv 1 score cp 25 nodes 1000 pv e2e4 e7e5 g1f3"
         echo "info depth 9 multipv 2 score cp 10 nodes 1000 pv d2d4 d7d5 nonsense"
         echo "bestmove e2e4 ponder e7e5";;
    quit) exit 0;;
  esac
done
"#,
        )
        .unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        path
    }

    #[test]
    fn a_bundled_database_installs_and_takes_games_like_any_other() {
        let root = std::env::temp_dir().join(format!("sq-catalog-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (dir, bundled) = (root.join("installed"), root.join("bundled"));
        std::fs::create_dir_all(&bundled).unwrap();
        // The importer recognises a file by what is in it, not by its name.
        std::fs::write(
            bundled.join("mcd.pgn.zst"),
            "[White \"A\"]\n[Black \"B\"]\n[Result \"1-0\"]\n\n1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7# 1-0\n\n\
             [White \"C\"]\n[Black \"D\"]\n[Result \"0-1\"]\n\n1. f3 e5 2. g4 Qh4# 0-1\n\n",
        )
        .unwrap();
        let app = App::new();
        // Without a catalog (the browser) nothing is on offer.
        assert_eq!(
            app.call("catalog", json!({})).unwrap()[0]["available"],
            false
        );
        app.set_catalog(dir.clone(), bundled);
        let before = app.call("catalog", json!({})).unwrap();
        assert_eq!(before[0]["installed"], false);
        assert_eq!(before[0]["available"], true);
        let after = app.call("catalog_install", json!({ "id": "mcd" })).unwrap();
        assert_eq!(after[0]["installed"], true);
        assert_eq!(after[0]["games"], 2);
        assert!(
            app.call("catalog_install", json!({ "id": "nope" }))
                .is_err()
        );
        let path = after[0]["path"].as_str().unwrap().to_owned();
        let info = app.call("open_database", json!({ "path": path })).unwrap();
        assert_eq!(info["name"], "Masters Chess Database");
        assert_eq!(info["games"], 2);
        // Games can be added to it, and it keeps its name afterwards.
        let added = app
            .call(
                "import_pgn_text",
                json!({ "name": "x.pgn", "text": "[White \"E\"]\n\n1. e4 e5 2. Nf3 *\n" }),
            )
            .unwrap();
        assert_eq!(added["games"], 1);
        assert_eq!(added["database"]["name"], "Masters Chess Database");
        assert_eq!(added["database"]["games"], 3);
        // Setting it up again must not throw away what was added.
        app.call("catalog_install", json!({ "id": "mcd" })).unwrap();
        assert_eq!(app.call("database_info", json!({})).unwrap()["games"], 3);
        // It cannot be taken away while it is open.
        assert!(app.call("catalog_remove", json!({ "id": "mcd" })).is_err());
        // A database of the user's own works the same.
        let own = root.join("own");
        app.call("open_database", json!({ "path": own, "create": true }))
            .unwrap();
        app.call(
            "import_pgn_text",
            json!({ "name": "x.pgn", "text": "[White \"E\"]\n\n1. e4 *\n" }),
        )
        .unwrap();
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn an_opponent_can_be_prepared_for() {
        let root = std::env::temp_dir().join(format!("sq-opponent-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let app = App::new();
        let path = root.join("db");
        app.call("open_database", json!({ "path": path, "create": true }))
            .unwrap();
        let text = "[White \"A\"]\n[Black \"Doe, Jane\"]\n[Date \"2025.01.01\"]\n[Result \"1-0\"]\n\n1. e4 e5 2. Nf3 Nc6 1-0\n\n\
                    [White \"B\"]\n[Black \"Jane Doe\"]\n[Date \"2020.01.01\"]\n[Result \"1/2-1/2\"]\n\n1. e4 c5 1/2-1/2\n";
        app.call("import_pgn_text", json!({ "name": "x.pgn", "text": text }))
            .unwrap();
        // While another database is the open one, too.
        app.call(
            "open_database",
            json!({ "path": root.join("other"), "create": true }),
        )
        .unwrap();
        let found = app
            .call("find_players", json!({ "path": path, "text": "doe" }))
            .unwrap();
        assert_eq!(found[0].as_array().unwrap().len(), 2, "{found}");
        let names = json!(["Doe, Jane", "Jane Doe"]);
        let e4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
        let tree = |extra: Value| {
            let mut args = json!({ "path": path, "names": names, "side": "b", "fen": e4 });
            args.as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            app.call("player_tree", args).unwrap()
        };
        let all = tree(json!({}));
        assert_eq!(all["record"]["score"], 25.0);
        assert_eq!(all["moves"].as_array().unwrap().len(), 2);
        assert_eq!(all["games"][0]["date"], "2025.01.01");
        assert_eq!(tree(json!({ "year_from": 2024 }))["moves"][0]["san"], "e5");
        let report = |line: Value, side: &str| {
            app.call(
                "player_report",
                json!({ "path": path, "names": names, "side": side, "lines": [line] }),
            )
        };
        let r = report(json!(["e2e4", "e7e5", "g1f3", "g8f6"]), "b").unwrap();
        assert_eq!(r["meetings"][0]["known"], 3);
        assert_eq!(r["meetings"][0]["leaves"]["san"], "Nc6");
        assert!(report(json!(["e2e5"]), "b").is_err());
        assert!(report(json!([]), "x").is_err());
        // The same games as one text, for a backup.
        let pgn = app.call("database_pgn", json!({ "path": path })).unwrap();
        assert_eq!(pgn["games"], 2);
        assert!(pgn["pgn"].as_str().unwrap().contains("Nc6"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn games_can_be_added_to_a_database_that_is_not_the_open_one() {
        let root = std::env::temp_dir().join(format!("sq-into-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let app = App::new();
        // Without a catalog there is no folder of the program's own.
        assert!(
            app.call("own_database_path", json!({ "name": "lichess" }))
                .is_err()
        );
        app.set_catalog(root.join("installed"), root.join("none"));
        let own = app
            .call("own_database_path", json!({ "name": "Lichess" }))
            .unwrap();
        assert!(own.as_str().unwrap().ends_with("lichess.sqdb"));
        // Nothing that could leave the folder is let through.
        for bad in ["../..", "//", ""] {
            assert!(
                app.call("own_database_path", json!({ "name": bad }))
                    .is_err(),
                "{bad}"
            );
        }
        let main = root.join("main");
        app.call("open_database", json!({ "path": main, "create": true }))
            .unwrap();
        let pgn =
            |white: &str| format!("[White \"{white}\"]\n[Black \"Z\"]\n\n1. e4 e5 2. Nf3 *\n");
        // Into a database that does not exist yet: it is made.
        let r = app
            .call(
                "import_pgn_text_into",
                json!({ "path": own, "name": "a.pgn", "text": pgn("A") }),
            )
            .unwrap();
        assert_eq!(r["games"], 1);
        assert_eq!(r["database"]["games"], 1);
        // A file or a text goes to the database that is named, also when
        // another one is open by then.
        let other = root.join("other");
        app.call("open_database", json!({ "path": other, "create": true }))
            .unwrap();
        app.call("open_database", json!({ "path": main, "create": false }))
            .unwrap();
        let file = root.join("f.pgn");
        std::fs::write(&file, pgn("F")).unwrap();
        for (n, call, args) in [
            (1, "import_pgn", json!({ "path": file, "into": other })),
            (
                2,
                "import_pgn_text",
                json!({ "name": "t.pgn", "text": pgn("T"), "into": other }),
            ),
            (3, "merge_database", json!({ "path": own, "into": other })),
        ] {
            let r = app.call(call, args).unwrap();
            assert_eq!(r["games"], 1, "{call}");
            assert_eq!(r["database"]["games"], n, "{call}");
            assert_eq!(r["database"]["name"], "other", "{call}");
        }
        // The open database was not touched.
        assert_eq!(app.call("database_info", json!({})).unwrap()["games"], 0);
        assert_eq!(
            app.call("database_info", json!({})).unwrap()["path"],
            json!(main.display().to_string())
        );
        // Again, with a new game and the same one: only the new one counts.
        let again = app
            .call(
                "import_pgn_text_into",
                json!({ "path": own, "name": "b.pgn", "text": format!("{}\n{}", pgn("A"), pgn("B")) }),
            )
            .unwrap();
        assert_eq!(again["games"], 1);
        assert_eq!(again["duplicates"], 1);
        assert_eq!(again["database"]["games"], 2);
        // Into the open one: the open handle takes it.
        let into_main = app
            .call(
                "import_pgn_text_into",
                json!({ "path": main, "name": "c.pgn", "text": pgn("C") }),
            )
            .unwrap();
        assert_eq!(into_main["games"], 1);
        assert_eq!(app.call("database_info", json!({})).unwrap()["games"], 1);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_built_in_database_is_made_from_a_download_and_removed_again() {
        let root = std::env::temp_dir().join(format!("sq-catalog-get-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let app = App::new();
        app.set_catalog(root.join("installed"), root.join("none"));
        let list = app.call("catalog", json!({})).unwrap();
        assert_eq!(list[0]["available"], false);
        assert!(app.call("catalog_install", json!({ "id": "mcd" })).is_err());
        let file = root.join("games.pgn");
        std::fs::write(&file, "[White \"A\"]\n[Result \"1-0\"]\n\n1. e4 e5 1-0\n").unwrap();
        let get = json!({ "id": "mcd", "path": file });
        for _ in 0..2 {
            let list = app.call("catalog_install", get.clone()).unwrap();
            assert_eq!(
                (&list[0]["installed"], &list[0]["games"]),
                (&json!(true), &json!(1))
            );
            let folder = PathBuf::from(list[0]["path"].as_str().unwrap());
            assert!(folder.is_dir());
            // A newer download of it adds the games that were not there.
            let newer = root.join("newer.pgn");
            std::fs::write(
                &newer,
                "[White \"A\"]\n[Result \"1-0\"]\n\n1. e4 e5 1-0\n\n[White \"B\"]\n\n1. d4 *\n",
            )
            .unwrap();
            let list = app
                .call("catalog_install", json!({ "id": "mcd", "path": newer }))
                .unwrap();
            assert_eq!(list[0]["games"], 2);
            let list = app.call("catalog_remove", json!({ "id": "mcd" })).unwrap();
            assert_eq!(
                (&list[0]["installed"], &list[0]["games"]),
                (&json!(false), &Value::Null)
            );
            assert!(!folder.exists());
        }
        // Removing what is not there is no mistake; an unknown name is.
        assert!(app.call("catalog_remove", json!({ "id": "mcd" })).is_ok());
        assert!(app.call("catalog_remove", json!({ "id": "../x" })).is_err());
        assert!(file.is_file());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn packs_are_added_to_a_database_built_from_packs() {
        let root = std::env::temp_dir().join(format!("sq-packs-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let pack = |name: &str, white: &str| {
            let path = root.join(name);
            std::fs::write(
                &path,
                format!("[White \"{white}\"]\n[Black \"Z\"]\n[Result \"1-0\"]\n\n1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0\n\n"),
            )
            .unwrap();
            path.display().to_string()
        };
        let app = App::new();
        app.set_catalog(root.join("installed"), root.join("none"));
        // Only a database built from packs takes them.
        assert!(
            app.call(
                "catalog_add",
                json!({ "id": "mcd", "path": pack("a.pgn", "A") })
            )
            .is_err()
        );
        let list = app
            .call(
                "catalog_add",
                json!({ "id": "ocd", "path": pack("a.pgn", "A") }),
            )
            .unwrap();
        assert_eq!(list[1]["id"], "ocd");
        assert_eq!(list[1]["installed"], true);
        assert_eq!(list[1]["games"], 1);
        let list = app
            .call(
                "catalog_add",
                json!({ "id": "ocd", "path": pack("b.pgn", "B") }),
            )
            .unwrap();
        assert_eq!(list[1]["games"], 2);
        // Opened, it takes more packs as before.
        let info = app
            .call("open_database", json!({ "path": list[1]["path"] }))
            .unwrap();
        assert_eq!(info["name"], "Open Chess Database");
        let list = app
            .call(
                "catalog_add",
                json!({ "id": "ocd", "path": pack("c.pgn", "C") }),
            )
            .unwrap();
        assert_eq!(list[1]["games"], 3);
        assert_eq!(app.call("database_info", json!({})).unwrap()["games"], 3);
        let _ = std::fs::remove_dir_all(&root);
    }

    /// The Stockfish inside the program is one engine for the whole process,
    /// so the tests that search with it take turns.
    static STOCKFISH_TESTS: Mutex<()> = Mutex::new(());

    #[test]
    fn a_search_in_progress_reports_what_it_has_found() {
        if !sq_stockfish::AVAILABLE {
            return;
        }
        let _one_at_a_time = STOCKFISH_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        let app = std::sync::Arc::new(App::new());
        let fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
        let ask = json!({ "fen": fen, "engine": "builtin:stockfish" });
        // Nothing is running yet.
        assert!(
            app.call("analysis_progress", ask.clone())
                .unwrap()
                .is_null()
        );
        let worker = {
            let app = std::sync::Arc::clone(&app);
            std::thread::spawn(move || {
                app.call(
                    "analyse",
                    json!({ "fen": fen, "ms": 1500, "engine": "builtin:stockfish" }),
                )
                .unwrap()
            })
        };
        // While it runs, a report arrives, for this position only.
        let mut seen = None;
        for _ in 0..40 {
            std::thread::sleep(Duration::from_millis(100));
            let p = app.call("analysis_progress", ask.clone()).unwrap();
            if !p.is_null() {
                seen = Some(p);
                break;
            }
        }
        let p = seen.expect("a report while the search ran");
        assert!(p["depth"].as_u64().unwrap() >= 1);
        let other = json!({ "fen": "8/8/8/8/8/8/8/K6k w - - 0 1", "engine": "builtin:stockfish" });
        assert!(app.call("analysis_progress", other).unwrap().is_null());
        let done = worker.join().unwrap();
        assert!(done["depth"].as_u64().unwrap() >= p["depth"].as_u64().unwrap());
        // And it is gone once the search has ended.
        assert!(app.call("analysis_progress", ask).unwrap().is_null());
    }

    #[test]
    fn an_analysis_without_a_limit_reports_and_goes_on_until_stopped() {
        let _one_at_a_time = STOCKFISH_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        let app = std::sync::Arc::new(App::new());
        let fen = Position::STARTPOS_FEN;
        let mut engines = vec![""];
        if sq_stockfish::AVAILABLE {
            engines.push("builtin:stockfish");
        }
        let start = |engine: &'static str| {
            let app = std::sync::Arc::clone(&app);
            std::thread::spawn(move || {
                app.call(
                    "analyse",
                    json!({ "fen": fen, "infinite": true, "share": 2, "engine": engine }),
                )
                .unwrap()
            })
        };
        let ask = |engine: &str| {
            app.call("analysis_progress", json!({ "fen": fen, "engine": engine }))
                .unwrap()
        };
        let running: Vec<_> = engines.iter().map(|e| (*e, start(e))).collect();
        // Both of them say how they are doing, side by side.
        for engine in &engines {
            let until = Instant::now() + Duration::from_secs(20);
            while ask(engine).is_null() {
                assert!(Instant::now() < until, "'{engine}' reports nothing");
                std::thread::sleep(Duration::from_millis(50));
            }
        }
        // The time goes on between reports.
        let before = ask("")["ms"].as_f64().unwrap();
        std::thread::sleep(Duration::from_millis(300));
        assert!(ask("")["ms"].as_f64().unwrap() >= before + 250.0);
        // The settings can be read while Stockfish is busy.
        if sq_stockfish::AVAILABLE {
            let asked = Instant::now();
            app.call("engine_options", json!({ "path": "builtin:stockfish" }))
                .unwrap();
            assert!(asked.elapsed() < Duration::from_secs(1));
        }
        assert!(running.iter().all(|(_, t)| !t.is_finished()));
        // Stopping one leaves the other at work.
        for (i, (engine, thread)) in running.into_iter().enumerate() {
            app.call("stop_analysis", json!({ "engine": engine }))
                .unwrap();
            let r = thread.join().unwrap();
            assert!(r["depth"].as_u64().unwrap() >= 1);
            assert!(ask(engine).is_null());
            if let Some(next) = engines.get(i + 1) {
                assert!(!ask(next).is_null());
            }
        }
    }

    #[test]
    fn an_analysis_can_end_at_a_depth() {
        let app = App::new();
        let r = app
            .call(
                "analyse",
                json!({ "fen": Position::STARTPOS_FEN, "depth": 3 }),
            )
            .unwrap();
        assert_eq!(r["depth"], 3);
    }

    #[test]
    fn a_search_can_be_stopped_before_its_time_is_up() {
        if !sq_stockfish::AVAILABLE {
            return;
        }
        let _one_at_a_time = STOCKFISH_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        let app = std::sync::Arc::new(App::new());
        let worker = {
            let app = std::sync::Arc::clone(&app);
            std::thread::spawn(move || {
                app.call(
                    "analyse",
                    json!({ "fen": "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
                                "ms": 30000, "engine": "builtin:stockfish" }),
                )
                .unwrap()
            })
        };
        // Once it has something to say, however busy the computer is.
        let ask = json!({ "fen": "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
                          "engine": "builtin:stockfish" });
        while app
            .call("analysis_progress", ask.clone())
            .unwrap()
            .is_null()
        {
            assert!(!worker.is_finished(), "it never reported");
            std::thread::sleep(Duration::from_millis(50));
        }
        let asked = Instant::now();
        assert_eq!(app.call("stop_analysis", json!({})).unwrap(), true);
        let r = worker.join().unwrap();
        let took = asked.elapsed();
        assert!(took < Duration::from_secs(5), "stopped after {took:?}");
        assert!(
            r["depth"].as_u64().unwrap() >= 1,
            "it still answers with what it found"
        );
        assert_eq!(
            app.call("stop_analysis", json!({})).unwrap(),
            true,
            "flags of finished searches stay until replaced"
        );
    }

    #[test]
    fn the_stockfish_inside_analyses_without_any_permission() {
        if !sq_stockfish::AVAILABLE {
            return;
        }
        let _one_at_a_time = STOCKFISH_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        // External engines are not allowed here; this one is not external.
        let app = App::new();
        assert_eq!(
            app.call("info", json!({})).unwrap()["stockfish"],
            "Stockfish 19"
        );
        let r = app
            .call(
                "analyse",
                json!({ "fen": "r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 2 3",
                        "ms": 400, "lines": 2, "engine": "builtin:stockfish" }),
            )
            .unwrap();
        assert_eq!(r["engine"], "Stockfish 19");
        assert_eq!(r["best_san"], "Qxf7#");
        assert_eq!(r["mate"], 1);
        // Its options are listed like any engine's.
        let o = app
            .call("engine_options", json!({ "path": "builtin:stockfish" }))
            .unwrap();
        assert!(
            o["options"]
                .as_array()
                .unwrap()
                .iter()
                .any(|o| o["name"] == "Hash")
        );
        // Another program is still refused.
        assert!(
            app.call(
                "analyse",
                json!({ "fen": Position::STARTPOS_FEN, "engine": "/bin/echo" })
            )
            .is_err()
        );
    }

    #[cfg(unix)]
    #[test]
    fn an_external_uci_engine_analyses_when_allowed() {
        let dir = std::env::temp_dir().join(format!("sq-uci-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let engine = fake_engine(&dir);
        let app = App::new();
        let ask = |app: &App| {
            app.call(
                "analyse",
                json!({ "fen": Position::STARTPOS_FEN, "ms": 100, "lines": 2,
                        "engine": engine.display().to_string() }),
            )
        };
        // Refused until the desktop app says external engines are fine.
        assert!(ask(&app).unwrap_err().contains("desktop app"));
        app.allow_external_engines();
        let r = ask(&app).unwrap();
        assert_eq!(r["engine"], "FakeFish 1");
        assert_eq!(r["best_san"], "e4");
        assert_eq!(r["cp"], 25);
        assert_eq!(r["pv_san"], json!(["e4", "e5", "Nf3"]));
        // The second line's illegal move is cut, not shown.
        assert_eq!(r["lines"][1]["pv_san"], json!(["d4", "d5"]));
        // The same engine answers again without restarting.
        assert_eq!(ask(&app).unwrap()["engine"], "FakeFish 1");
        // The engine's options are listed for the settings screen.
        let o = app
            .call(
                "engine_options",
                json!({ "path": engine.display().to_string() }),
            )
            .unwrap();
        assert_eq!(o["name"], "FakeFish 1");
        assert_eq!(o["options"][0]["name"], "Hash");
        assert_eq!(o["options"][0]["kind"], "spin");
        assert_eq!(o["options"][0]["max"], 1024);
        // Settings are accepted with an analysis (an unknown one is ignored).
        let r = app
            .call(
                "analyse",
                json!({ "fen": Position::STARTPOS_FEN, "ms": 100,
                        "engine": engine.display().to_string(),
                        "options": { "Hash": "128", "Nonsense": "1" } }),
            )
            .unwrap();
        assert_eq!(r["engine"], "FakeFish 1");
        // A program that is not an engine is reported, not hung on.
        let err = app
            .call("engine_probe", json!({ "path": "/bin/echo" }))
            .unwrap_err();
        assert!(err.contains("UCI") || err.contains("uci"), "{err}");
        drop(app);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn engine_options_are_read_in_full() {
        let o = uci::parse_option("Hash type spin default 16 min 1 max 33554432").unwrap();
        assert_eq!(
            (o.kind.as_str(), o.default.as_str(), o.min, o.max),
            ("spin", "16", Some(1), Some(33_554_432))
        );
        let o = uci::parse_option("Style type combo default Normal var Solid var Normal var Risky")
            .unwrap();
        assert_eq!(o.vars, ["Solid", "Normal", "Risky"]);
        let o = uci::parse_option("EvalFile type string default nn file.nnue").unwrap();
        assert_eq!(o.default, "nn file.nnue");
        assert_eq!(
            uci::parse_option("Clear Hash type button").unwrap().name,
            "Clear Hash"
        );
        assert!(uci::parse_option("nonsense").is_none());
    }

    #[test]
    fn a_zstd_pgn_imports_through_the_import_command() {
        let dir = std::env::temp_dir().join(format!("sq-app-zst-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let file = dir.with_extension("pgn.zst");
        let pgn = "[White \"A\"]\n[Black \"B\"]\n[Result \"1-0\"]\n\n1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7# 1-0\n";
        let packed = ruzstd::encoding::compress_to_vec(
            pgn.as_bytes(),
            ruzstd::encoding::CompressionLevel::Fastest,
        );
        std::fs::write(&file, packed).unwrap();
        let app = App::new();
        app.call("open_database", json!({ "path": dir, "create": true }))
            .unwrap();
        let rep = app.call("import_pgn", json!({ "path": file })).unwrap();
        assert_eq!(rep["games"], 1, "{rep}");
        let _ = std::fs::remove_file(&file);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn database_flow() {
        let dir = std::env::temp_dir().join(format!("sq-app-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let pgn = dir.with_extension("pgn");
        std::fs::write(
            &pgn,
            "[White \"A\"]\n[Black \"B\"]\n[Result \"1-0\"]\n\n1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7# 1-0\n\n\
             [White \"C\"]\n[Black \"A\"]\n[Result \"0-1\"]\n\n1. f3 e5 2. g4 Qh4# 0-1\n",
        )
        .unwrap();
        let app = App::new();
        assert!(app.call("search_games", json!({})).is_err());
        assert!(app.call("open_database", json!({ "path": dir })).is_err());
        let info = app
            .call("open_database", json!({ "path": dir, "create": true }))
            .unwrap();
        assert_eq!(info["games"], 0);
        let rep = app.call("import_pgn", json!({ "path": pgn })).unwrap();
        assert_eq!(rep["games"], 2);
        let again = app
            .call(
                "import_pgn_text",
                json!({ "name": "same.pgn", "text": std::fs::read_to_string(&pgn).unwrap() }),
            )
            .unwrap();
        assert_eq!(again["duplicates"], 2);
        let s = app
            .call("search_games", json!({ "player": "A", "limit": 10 }))
            .unwrap();
        assert_eq!(s["total"], 2);
        assert_eq!(s["games"][0]["white"], "A");
        // Sorted, with paging: the order holds across pages.
        let by_moves = |descending: bool, offset: u64| {
            app.call(
                "search_games",
                json!({ "sort": "moves", "descending": descending, "offset": offset, "limit": 1 }),
            )
            .unwrap()
        };
        let longest = by_moves(true, 0);
        let shortest = by_moves(false, 0);
        assert_eq!(longest["total"], 2);
        assert!(longest["games"][0]["plies"].as_u64() >= shortest["games"][0]["plies"].as_u64());
        assert_eq!(
            by_moves(true, 1)["games"][0]["id"],
            shortest["games"][0]["id"]
        );
        assert!(
            app.call("search_games", json!({ "sort": "nonsense" }))
                .is_err()
        );
        let g = app.call("load_game", json!({ "id": 2 })).unwrap();
        assert_eq!(g["moves"][3]["san"], "Qh4#");
        let t = app
            .call("tree", json!({ "fen": Position::STARTPOS_FEN }))
            .unwrap();
        assert_eq!(t["games"], 2);
        let puzzles = app
            .call("puzzles", json!({ "source": "database" }))
            .unwrap();
        let list = puzzles.as_array().unwrap();
        assert_eq!(list.len(), 2, "{puzzles}");
        assert!(list.iter().all(|p| p["mate_in"] == 1));
        std::fs::remove_dir_all(&dir).unwrap();
        std::fs::remove_file(&pgn).unwrap();
    }

    #[test]
    fn puzzle_moves_need_a_sensible_count() {
        for remaining in [0, 4, 6, u32::MAX] {
            let r = puzzle_move(PuzzleMoveArgs {
                fen: "k7/8/2K5/8/8/8/8/7R w - - 0 1".into(),
                uci: "c6b6".into(),
                expected: Some("c6b6".into()),
                reply_hint: None,
                remaining,
            });
            assert!(r.is_err(), "remaining {remaining} was accepted");
        }
    }

    #[test]
    fn a_bad_command_does_not_break_the_app() {
        let app = App::new();
        assert!(
            app.call("position", serde_json::json!({ "fen": "not a fen" }))
                .is_err()
        );
        // The app still answers afterwards.
        assert!(app.call("info", serde_json::json!({})).is_ok());
    }

    #[test]
    fn puzzle_moves() {
        let fen = "k7/8/2K5/8/8/8/8/7R w - - 0 1";
        let wrong = puzzle_move(PuzzleMoveArgs {
            fen: fen.into(),
            uci: "h1h2".into(),
            expected: None,
            reply_hint: None,
            remaining: 2,
        })
        .unwrap();
        assert!(!wrong.correct);
        let right = puzzle_move(PuzzleMoveArgs {
            fen: fen.into(),
            uci: "c6b6".into(),
            expected: Some("c6b6".into()),
            reply_hint: None,
            remaining: 2,
        })
        .unwrap();
        assert!(right.correct && !right.solved);
        let reply = right.reply.unwrap();
        assert_eq!(reply.san, "Kb8");
        let finish = puzzle_move(PuzzleMoveArgs {
            fen: reply.fen,
            uci: "h1h8".into(),
            expected: None,
            reply_hint: None,
            remaining: 1,
        })
        .unwrap();
        assert!(finish.correct && finish.solved);
        // The last move must mate, even if a (broken) stored line says
        // otherwise.
        let r = puzzle_move(PuzzleMoveArgs {
            fen: "1k6/8/1K6/8/8/8/8/7R w - - 0 1".into(),
            uci: "h1h7".into(),
            expected: Some("h1h7".into()),
            reply_hint: None,
            remaining: 1,
        })
        .unwrap();
        assert!(!r.correct && !r.solved);
    }

    /// Plays a puzzle's stored solution through `puzzle_move` the way the
    /// Tactics screen does, checking every answer.
    fn play_stored_line(p: &Puzzle) {
        let mut fen = p.fen.clone();
        let mut remaining = p.mate_in;
        for step in (0..p.solution.len()).step_by(2) {
            let r = puzzle_move(PuzzleMoveArgs {
                fen: fen.clone(),
                uci: p.solution[step].clone(),
                expected: Some(p.solution[step].clone()),
                reply_hint: p.solution.get(step + 1).cloned(),
                remaining,
            })
            .unwrap_or_else(|e| panic!("{}: {e}", p.title));
            assert!(r.correct, "{}: step {step}", p.title);
            assert_eq!(r.san, p.solution_san[step], "{}", p.title);
            if step + 1 == p.solution.len() {
                assert!(
                    r.solved && r.reply.is_none(),
                    "{}: not mate at the end",
                    p.title
                );
                return;
            }
            assert!(!r.solved, "{}: mate before the end", p.title);
            let reply = r.reply.unwrap();
            assert_eq!(reply.uci, p.solution[step + 1], "{}", p.title);
            assert_eq!(reply.san, p.solution_san[step + 1], "{}", p.title);
            assert_eq!(r.remaining, remaining - 1);
            remaining = r.remaining;
            fen = reply.fen;
        }
        panic!("{}: the solution has no last move", p.title);
    }

    #[test]
    fn every_starter_puzzle_is_valid_through_the_api() {
        let all = starter_puzzles();
        assert_eq!(all.len(), 10);
        let mut ids = std::collections::HashSet::new();
        for p in &all {
            assert!(ids.insert(p.id.clone()), "{}: duplicate id", p.title);
            let pos = Position::from_fen(&p.fen).unwrap();
            assert_eq!(p.side, color_code(pos.turn()), "{}", p.title);
            assert!((1..=3).contains(&p.mate_in), "{}", p.title);
            assert_eq!(p.solution.len() as u32, 2 * p.mate_in - 1, "{}", p.title);
            assert_eq!(p.solution.len(), p.solution_san.len(), "{}", p.title);
            // No shorter mate, and the first move is the only one.
            for n in 1..p.mate_in {
                assert!(sq_engine::mate_length(&pos, n).is_none(), "{}", p.title);
            }
            for &m in pos.legal_moves().iter() {
                let r = puzzle_move(PuzzleMoveArgs {
                    fen: p.fen.clone(),
                    uci: pos.uci(m),
                    expected: None,
                    reply_hint: None,
                    remaining: p.mate_in,
                })
                .unwrap();
                assert_eq!(
                    r.correct,
                    pos.uci(m) == p.solution[0],
                    "{}: {}",
                    p.title,
                    pos.san(m)
                );
            }
            // Every attacker move of the line still forces mate against
            // every defence.
            let mut at = pos.clone();
            for (i, uci) in p.solution.iter().enumerate() {
                at.play(at.parse_uci(uci).unwrap());
                let left = p.mate_in - i as u32 / 2;
                if i % 2 == 0 {
                    assert!(
                        at.is_checkmate() || mates_within(&at, left),
                        "{}: {uci} lets the mate go",
                        p.title
                    );
                }
            }
            assert!(at.is_checkmate(), "{}", p.title);
            play_stored_line(p);
        }
    }

    #[test]
    fn off_the_stored_line_the_defence_holds_out_longest() {
        // 1.Kc2 is stored, with 1...Ka3; 1.Kc3 also mates in three, and
        // after it 1...Ka3 would allow 2.Ra5# while 1...Ka1 lasts longer.
        let fen = "8/8/8/2R5/8/8/k2K4/8 w - - 0 1";
        let r = puzzle_move(PuzzleMoveArgs {
            fen: fen.into(),
            uci: "d2c3".into(),
            expected: Some("d2c2".into()),
            reply_hint: Some("a2a3".into()),
            remaining: 3,
        })
        .unwrap();
        assert!(r.correct && !r.solved);
        let reply = r.reply.unwrap();
        assert_ne!(reply.uci, "a2a3");
        let after = Position::from_fen(&reply.fen).unwrap();
        assert_eq!(sq_engine::mate_length(&after, 2), Some(2), "{}", reply.san);
        assert_eq!(r.remaining, 2);
        // On the stored line the stored defence is played.
        let r = puzzle_move(PuzzleMoveArgs {
            fen: fen.into(),
            uci: "d2c2".into(),
            expected: Some("d2c2".into()),
            reply_hint: Some("a2a3".into()),
            remaining: 3,
        })
        .unwrap();
        assert_eq!(r.reply.unwrap().uci, "a2a3");
    }

    #[test]
    fn mined_puzzles_need_a_forced_line() {
        let dir = std::env::temp_dir().join(format!("sq-app-mine-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let app = App::new();
        app.call("open_database", json!({ "path": dir, "create": true }))
            .unwrap();
        // 1.Rb3 is the only mate in three, but 2.Rb4? lets it go (2...Ka3
        // holds); 2...Ka1?? 3.Ra4# still ends the game.
        let slip = "[White \"A\"]\n[Black \"B\"]\n[Result \"1-0\"]\n[SetUp \"1\"]\n\
                    [FEN \"8/8/8/8/8/8/1R6/k1K5 w - - 0 1\"]\n\n1. Rb3 Ka2 2. Rb4 Ka1 3. Ra4# 1-0\n";
        app.call(
            "import_pgn_text",
            json!({ "name": "slip.pgn", "text": slip }),
        )
        .unwrap();
        let list = app
            .call("puzzles", json!({ "source": "database" }))
            .unwrap();
        let list: Vec<Value> = list.as_array().unwrap().clone();
        assert_eq!(list.len(), 1, "{list:?}");
        assert_eq!(list[0]["mate_in"], 1, "{list:?}");
        assert_eq!(list[0]["solution"], json!(["b4a4"]));
        let id = list[0]["id"].as_str().unwrap().to_owned();
        assert!(id.starts_with('d') && id.len() == 17, "{id}");

        // The same finish in another database is the same puzzle, and
        // two games with it are one puzzle.
        let other = dir.with_extension("other");
        let _ = std::fs::remove_dir_all(&other);
        app.call("open_database", json!({ "path": other, "create": true }))
            .unwrap();
        let twice = format!("{}\n{}", slip, slip.replace("\"A\"", "\"C\""));
        app.call(
            "import_pgn_text",
            json!({ "name": "two.pgn", "text": twice }),
        )
        .unwrap();
        let again = app
            .call("puzzles", json!({ "source": "database" }))
            .unwrap();
        assert_eq!(again.as_array().unwrap().len(), 1, "{again}");
        assert_eq!(again[0]["id"], id.as_str());
        app.call("close_database", Value::Null).unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
        std::fs::remove_dir_all(&other).unwrap();
    }

    #[test]
    fn positions_after_castling_promotion_and_en_passant() {
        let app = App::new();
        let play =
            |fen: &str, uci: &str| app.call("play", json!({ "fen": fen, "uci": uci })).unwrap();
        let legal = |p: &Value, uci: &str| {
            p["legal"]
                .as_array()
                .unwrap()
                .iter()
                .find(|m| m["uci"] == uci)
                .cloned()
        };

        // Castling queenside with check from the rook on d1.
        let fen = "3k4/8/8/8/8/8/8/R3K3 w Q - 0 1";
        let before = app.call("position", json!({ "fen": fen })).unwrap();
        let castle = legal(&before, "e1c1").expect("O-O-O is legal");
        assert_eq!(castle["san"], "O-O-O+");
        assert_eq!(
            (castle["from"].as_str(), castle["to"].as_str()),
            (Some("e1"), Some("c1"))
        );
        let r = play(fen, "e1c1");
        assert_eq!(r["san"], "O-O-O+");
        assert_eq!(r["position"]["fen"], "3k4/8/8/8/8/8/8/2KR4 b - - 1 1");
        assert_eq!(r["position"]["check"], true);
        assert_eq!(r["position"]["check_square"], "d8");
        // King onto rook is accepted too, and means the same move.
        assert_eq!(play(fen, "e1a1")["uci"], "e1c1");

        // Promotions: four choices per square, with the piece named.
        let fen = "3k4/1P6/8/8/8/8/8/4K3 w - - 0 1";
        let p = app.call("position", json!({ "fen": fen })).unwrap();
        let promos: Vec<&Value> = p["legal"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|m| m["from"] == "b7")
            .collect();
        assert_eq!(promos.len(), 4);
        assert!(promos.iter().all(|m| m["to"] == "b8"));
        let q = legal(&p, "b7b8q").unwrap();
        assert_eq!(
            (q["promotion"].as_str(), q["san"].as_str()),
            (Some("q"), Some("b8=Q+"))
        );
        let n = legal(&p, "b7b8n").unwrap();
        assert_eq!(
            (n["promotion"].as_str(), n["san"].as_str()),
            (Some("n"), Some("b8=N"))
        );
        let r = play(fen, "b7b8r");
        assert_eq!(r["position"]["fen"], "1R1k4/8/8/8/8/8/8/4K3 b - - 0 1");
        assert_eq!(r["position"]["check_square"], "d8");
        assert!(
            app.call("play", json!({ "fen": fen, "uci": "b7b8" }))
                .is_err()
        );
        assert!(
            app.call("play", json!({ "fen": fen, "uci": "b7b8k" }))
                .is_err()
        );

        // En passant: the only move, and it removes the pawn that passed.
        let fen = "8/8/R7/4k3/2PPp3/2P5/8/K4R2 b - d3 0 1";
        let p = app.call("position", json!({ "fen": fen })).unwrap();
        assert_eq!(p["check_square"], "e5");
        assert_eq!(p["legal"].as_array().unwrap().len(), 1);
        assert_eq!(legal(&p, "e4d3").unwrap()["san"], "exd3");
        let r = play(fen, "e4d3");
        assert_eq!(r["position"]["fen"], "8/8/R7/4k3/2P5/2Pp4/8/K4R2 w - - 0 2");
        assert_eq!(r["position"]["check"], false);
        assert_eq!(r["position"]["check_square"], Value::Null);
    }

    #[test]
    fn bad_arguments_are_errors_not_panics() {
        let app = App::new();
        let long = "x".repeat(1 << 20);
        let cases = [
            ("position", json!({})),
            ("position", json!({ "fen": 5 })),
            ("position", json!({ "fen": "" })),
            ("position", json!({ "fen": long })),
            ("position", json!({ "fen": "8/8/8/8/8/8/8/8 w - - 0 1" })),
            (
                "position",
                json!({ "fen": "4k3/8/8/8/8/8/8/4K2R w KQkq - 0 1" }),
            ),
            (
                "position",
                json!({ "fen": "4k3/8/8/8/8/8/8/4K3 w - - x 1" }),
            ),
            ("play", json!({ "fen": Position::STARTPOS_FEN, "uci": "" })),
            (
                "play",
                json!({ "fen": Position::STARTPOS_FEN, "uci": "e2e4e" }),
            ),
            (
                "play",
                json!({ "fen": Position::STARTPOS_FEN, "uci": "é2e4" }),
            ),
            (
                "play",
                json!({ "fen": Position::STARTPOS_FEN, "uci": "e7e5" }),
            ),
            (
                "play",
                json!({ "fen": Position::STARTPOS_FEN, "uci": long }),
            ),
            (
                "play",
                json!({ "fen": Position::STARTPOS_FEN, "uci": ["e2e4"] }),
            ),
            (
                "game_state",
                json!({ "start_fen": Position::STARTPOS_FEN, "moves": ["e2e4", "e2e4"] }),
            ),
            (
                "game_state",
                json!({ "start_fen": Position::STARTPOS_FEN, "moves": "e2e4" }),
            ),
            ("analyse", json!({ "fen": "nonsense" })),
            (
                "analyse",
                json!({ "fen": Position::STARTPOS_FEN, "ms": -1 }),
            ),
            (
                "bot_move",
                json!({ "start_fen": Position::STARTPOS_FEN, "level": 300 }),
            ),
            (
                "bot_move",
                json!({ "start_fen": Position::STARTPOS_FEN, "level": "1" }),
            ),
            (
                "bot_move",
                json!({ "start_fen": Position::STARTPOS_FEN, "moves": ["e2e5"], "level": 1 }),
            ),
            (
                "bot_move",
                json!({ "start_fen": "R5k1/5ppp/8/8/8/8/8/6K1 b - - 0 1", "level": 1 }),
            ),
            ("puzzles", json!({ "source": "elsewhere" })),
            ("puzzles", json!({ "source": "database" })),
            (
                "puzzle_move",
                json!({ "fen": Position::STARTPOS_FEN, "uci": "e2e4", "remaining": -1 }),
            ),
            (
                "puzzle_move",
                json!({ "fen": Position::STARTPOS_FEN, "uci": "e2e4" }),
            ),
            (
                "puzzle_move",
                json!({ "fen": Position::STARTPOS_FEN, "uci": "e2e5", "remaining": 1 }),
            ),
            ("load_game", json!({ "id": 1 })),
            (
                "end_game",
                json!({ "fen": Position::STARTPOS_FEN, "event": "resign", "side": 1 }),
            ),
        ];
        for (command, args) in cases {
            let shown = args.to_string().chars().take(80).collect::<String>();
            match app.call(command, args) {
                Ok(v) => panic!("{command} {shown} was accepted: {v}"),
                Err(e) => assert!(!e.starts_with("Internal error"), "{command} {shown}: {e}"),
            }
        }
        // Extra fields are ignored rather than refused.
        assert!(
            app.call(
                "position",
                json!({ "fen": Position::STARTPOS_FEN, "extra": 1 })
            )
            .is_ok()
        );
    }

    #[test]
    fn analysis_of_finished_and_dead_positions() {
        let app = App::new();
        let analyse = |fen: &str| {
            app.call("analyse", json!({ "fen": fen, "ms": 100 }))
                .unwrap()
        };
        // White is mated: the score has no side, the interface uses the
        // side to move.
        let mated = analyse("rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3");
        assert_eq!(mated["mate"], 0);
        assert_eq!(mated["best_uci"], Value::Null);
        let stalemate = analyse("k7/2K5/1B6/8/8/8/8/8 b - - 0 1");
        assert_eq!(
            (stalemate["cp"].as_i64(), stalemate["mate"].as_i64()),
            (Some(0), None)
        );
        assert_eq!(stalemate["best_uci"], Value::Null);
        let dead = analyse("8/8/4k3/8/8/4KN2/8/8 w - - 0 1");
        assert_eq!(dead["cp"], 0, "{dead}");
        // Black mates in one: negative, from White's point of view.
        let black = analyse("r5k1/8/8/8/8/8/5PPP/6K1 b - - 0 1");
        assert_eq!(black["mate"], -1);
        assert_eq!(black["text"], "-#1");
        assert_eq!(black["best_san"], "Ra1#");
        assert_eq!(black["pv_uci"], json!(["a8a1"]));
        // Black to move and mated next move: White mates in one.
        let lost = analyse("k7/8/1K6/8/8/8/8/7R b - - 0 1");
        assert_eq!(lost["mate"], 1, "{lost}");
        assert_eq!(lost["text"], "#1");
    }

    #[test]
    fn an_engine_outside_the_program_is_told_and_heard() {
        let app = App::new();
        let start = Position::STARTPOS_FEN;
        let fen = replay(start, &["e2e4".into()])
            .unwrap()
            .last()
            .unwrap()
            .to_fen();
        let told = |moves: Value| {
            app.call(
                "engine_position",
                json!({ "fen": fen, "start_fen": start, "moves": moves }),
            )
            .unwrap()
        };
        assert_eq!(told(json!(["e2e4"])), format!("fen {start} moves e2e4"));
        // Moves that lead elsewhere, or nowhere, are left out.
        assert_eq!(told(json!(["d2d4"])), format!("fen {fen}"));
        assert_eq!(told(json!(["e2e5"])), format!("fen {fen}"));
        assert!(app.call("engine_position", json!({ "fen": "x" })).is_err());
        let said = app
            .call(
                "engine_said",
                json!({ "fen": fen, "engine": "Stockfish 19 Lite", "ms": 1500.0, "best": "c7c5",
                        "infos": ["info depth 20 multipv 1 score cp -30 nodes 900 pv c7c5 g1f3",
                                  "info depth 19 multipv 2 score cp -35 nodes 100 pv e7e5",
                                  "nonsense"] }),
            )
            .unwrap();
        // From White's side, as everywhere.
        assert_eq!((&said["cp"], &said["depth"]), (&json!(30), &json!(20)));
        assert_eq!(said["best_san"], "c5");
        assert_eq!(said["lines"][1]["pv_san"], json!(["e5"]));
        assert_eq!(said["engine"], "Stockfish 19 Lite");
        // It said nothing, or something impossible.
        let none = app
            .call(
                "engine_said",
                json!({ "fen": fen, "engine": "x", "ms": -1.0, "best": "a1a8", "infos": [] }),
            )
            .unwrap();
        assert_eq!(none["best_uci"], Value::Null);
    }

    #[test]
    fn analysis_sees_repetitions_only_from_its_own_game() {
        let app = App::new();
        // White, a queen down, can repeat the position for the third time
        // with Nc3.
        let start = "7k/8/8/7q/8/8/8/KN6 w - - 0 1";
        let moves = [
            "b1c3", "h8g8", "c3a4", "g8h8", "a4c3", "h8g8", "c3b1", "g8h8",
        ];
        let fen = replay(start, &moves.map(String::from))
            .unwrap()
            .last()
            .unwrap()
            .to_fen();
        let a = app
            .call(
                "analyse",
                json!({ "fen": fen, "ms": 200, "start_fen": start, "moves": moves }),
            )
            .unwrap();
        assert_eq!(
            (a["cp"].as_i64(), a["best_san"].as_str()),
            (Some(0), Some("Nc3")),
            "{a}"
        );
        // Moves that do not lead to the position are ignored.
        let a = app
            .call(
                "analyse",
                json!({ "fen": fen, "ms": 200, "start_fen": start, "moves": ["b1c3"] }),
            )
            .unwrap();
        assert!(a["cp"].as_i64().unwrap() < -400, "{a}");
    }

    #[test]
    fn game_list_paging_takes_any_offset() {
        let dir = std::env::temp_dir().join(format!("sq-app-paging-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let app = App::new();
        app.call("open_database", json!({ "path": dir, "create": true }))
            .unwrap();
        app.call(
            "import_pgn_text",
            json!({ "name": "one.pgn", "text": "[Result \"0-1\"]\n\n1. f3 e5 2. g4 Qh4# 0-1\n" }),
        )
        .unwrap();
        for offset in [0, 1, u64::MAX] {
            let r = app
                .call("search_games", json!({ "offset": offset, "limit": 10 }))
                .unwrap_or_else(|e| panic!("offset {offset}: {e}"));
            assert_eq!(r["total"], 1);
            assert_eq!(
                r["games"].as_array().unwrap().len(),
                usize::from(offset == 0)
            );
        }
        let info = app.call("database_info", Value::Null).unwrap();
        assert_eq!(info["games"], 1);
        // Another process (the command-line tool) adds a game: the app's
        // summary and tree catch up.
        let mut other = Database::open(&dir).unwrap();
        other
            .import_pgn_bytes(
                b"[Result \"1-0\"]\n\n1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0\n",
                &ImportOptions::default(),
                &mut |_| {},
            )
            .unwrap();
        drop(other);
        let info = app.call("database_info", Value::Null).unwrap();
        assert_eq!(info["games"], 2);
        let tree = app
            .call("tree", json!({ "fen": Position::STARTPOS_FEN }))
            .unwrap();
        assert_eq!(tree["games"], 2, "{tree}");
        app.call("close_database", Value::Null).unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// A scratch folder for one test, emptied first if a failed run left
    /// it behind.
    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sq-app-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    /// `n` different games (the players differ) as PGN.
    fn pgn_games(n: usize, tag: &str) -> String {
        (0..n)
            .map(|i| {
                format!(
                    "[White \"{tag} {i}\"]\n[Black \"B\"]\n[Result \"0-1\"]\n\n1. f3 e5 2. g4 Qh4# 0-1\n\n"
                )
            })
            .collect()
    }

    fn open(app: &App, dir: &Path) -> Value {
        app.call("open_database", json!({ "path": dir, "create": true }))
            .unwrap()
    }

    #[test]
    fn commands_wait_their_turn_behind_a_search() {
        let dir = scratch("queue");
        let app = Arc::new(App::new());
        open(&app, &dir);
        // A search through every game holds the database for a while.
        let held = app.db.lock().unwrap();
        let busy = app.busy("searching games");
        std::thread::scope(|s| {
            let waiting = {
                let app = Arc::clone(&app);
                s.spawn(move || app.call("search_games", json!({})))
            };
            std::thread::sleep(DB_WAIT + Duration::from_millis(500));
            drop(busy);
            drop(held);
            // It waited past DB_WAIT and then ran, rather than failing.
            waiting.join().unwrap().expect("the second search ran");
        });
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_busy_database_says_so_instead_of_hanging() {
        let dir = scratch("busy");
        let app = Arc::new(App::new());
        open(&app, &dir);
        let start = json!({ "fen": Position::STARTPOS_FEN });
        // An import (say) holds the database for longer than anyone waits.
        let held = app.db.lock().unwrap();
        let busy = app.busy("importing games");
        std::thread::scope(|s| {
            let calls = [
                ("tree", start.clone()),
                ("search_games", json!({})),
                ("load_game", json!({ "id": 1 })),
                ("database_info", Value::Null),
                ("puzzles", json!({ "source": "database" })),
                ("import_pgn_text", json!({ "name": "x.pgn", "text": "" })),
                ("close_database", Value::Null),
                ("open_database", json!({ "path": dir, "create": true })),
            ]
            .map(|(command, args)| {
                let app = Arc::clone(&app);
                s.spawn(move || {
                    let started = Instant::now();
                    (command, app.call(command, args), started.elapsed())
                })
            });
            // Commands that do not need the database go on as usual.
            let started = Instant::now();
            app.call("position", start.clone()).unwrap();
            app.call("info", Value::Null).unwrap();
            assert!(started.elapsed() < Duration::from_millis(500));
            for call in calls {
                let (command, result, took) = call.join().unwrap();
                let err = result.expect_err(command);
                assert!(err.contains("busy importing games"), "{command}: {err}");
                assert!(
                    took < DB_WAIT + Duration::from_secs(2),
                    "{command} took {took:?}"
                );
            }
        });
        drop(busy);
        drop(held);
        // Free again: everything works, and the database is still open.
        assert_eq!(app.call("tree", start).unwrap()["database_open"], true);
        assert_eq!(app.call("database_info", Value::Null).unwrap()["games"], 0);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_database_recovers_from_a_command_that_panicked() {
        let dir = scratch("poison");
        let app = App::new();
        open(&app, &dir);
        app.call(
            "import_pgn_text",
            json!({ "name": "a.pgn", "text": pgn_games(3, "A") }),
        )
        .unwrap();
        // A bug panics while the database is in use (as `call` would catch).
        let panicked = catch_unwind(AssertUnwindSafe(|| {
            let _guard = app.db.lock().unwrap();
            let _busy = app.busy("importing games");
            panic!("a bug");
        }));
        assert!(panicked.is_err() && app.db.is_poisoned());
        assert_eq!(*app.db_task.lock().unwrap(), None);
        // The next command reopens the database from disk and carries on.
        assert_eq!(app.call("database_info", Value::Null).unwrap()["games"], 3);
        assert!(!app.db.is_poisoned());
        let more = app
            .call(
                "import_pgn_text",
                json!({ "name": "b.pgn", "text": pgn_games(2, "B") }),
            )
            .unwrap();
        assert_eq!(more["database"]["games"], 5);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn recovering_from_a_panic_does_not_recreate_a_folder_that_went_away() {
        let dir = scratch("gone");
        let app = App::new();
        open(&app, &dir);
        let panicked = catch_unwind(AssertUnwindSafe(|| {
            let _guard = app.db.lock().unwrap();
            panic!("a bug");
        }));
        assert!(panicked.is_err() && app.db.is_poisoned());
        // Deleted, or on a drive that was ejected, meanwhile.
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(app.call("database_info", Value::Null).unwrap(), Value::Null);
        assert!(!dir.exists(), "an empty database was made in its place");
    }

    #[test]
    fn commands_from_many_threads_at_once() {
        let dir = scratch("threads");
        let app = Arc::new(App::new());
        open(&app, &dir);
        app.call(
            "import_pgn_text",
            json!({ "name": "seed.pgn", "text": pgn_games(50, "Seed") }),
        )
        .unwrap();
        let imported = std::sync::atomic::AtomicUsize::new(0);
        let started = Instant::now();
        std::thread::scope(|s| {
            for t in 0..12 {
                let app = Arc::clone(&app);
                let imported = &imported;
                s.spawn(move || {
                    for round in 0..6 {
                        let fen = Position::STARTPOS_FEN;
                        let result = match (t + round) % 7 {
                            0 => app.call("tree", json!({ "fen": fen })),
                            1 => app.call("search_games", json!({ "player": "Seed 1" })),
                            2 => app.call("load_game", json!({ "id": 1 + round })),
                            3 => app.call("database_info", Value::Null),
                            4 => app.call("analyse", json!({ "fen": fen, "ms": 50 })),
                            5 => app.call("puzzles", json!({ "source": "database", "limit": 5 })),
                            _ => {
                                let text = pgn_games(20, &format!("T{t} R{round}"));
                                let r = app.call(
                                    "import_pgn_text",
                                    json!({ "name": "t.pgn", "text": text }),
                                );
                                if r.is_ok() {
                                    imported.fetch_add(20, Ordering::SeqCst);
                                }
                                r
                            }
                        };
                        // Busy is a fair answer; anything else is a bug.
                        if let Err(e) = result {
                            assert!(e.contains("busy"), "thread {t} round {round}: {e}");
                        }
                    }
                });
            }
        });
        assert!(started.elapsed() < Duration::from_secs(60));
        let info = app.call("database_info", Value::Null).unwrap();
        assert_eq!(
            info["games"],
            50 + imported.load(Ordering::SeqCst) as u64,
            "{info}"
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_open_folder_is_not_opened_twice() {
        let dir = scratch("twice");
        let app = Arc::new(App::new());
        open(&app, &dir);
        app.call(
            "import_pgn_text",
            json!({ "name": "a.pgn", "text": pgn_games(2, "A") }),
        )
        .unwrap();
        // Another spelling of the same folder, and the plain one: both
        // catch up with the open database.
        let other = dir.join(".");
        let again = app
            .call("open_database", json!({ "path": other, "create": false }))
            .unwrap();
        assert_eq!(again["games"], 2);
        // While a long command has it, reopening it waits and then says
        // so, rather than opening a second copy beside the first (which
        // would rewrite and delete the first one's index files).
        let held = app.db.lock().unwrap();
        let busy = app.busy("importing games");
        let reopened = std::thread::scope(|s| {
            s.spawn(|| app.call("open_database", json!({ "path": dir, "create": false })))
                .join()
                .unwrap()
        });
        assert!(reopened.unwrap_err().contains("busy importing games"));
        drop(busy);
        drop(held);
        // Opening two databases at once, from two threads, ends with one
        // of them open and intact.
        let second = scratch("twice-second");
        std::thread::scope(|s| {
            let a = s.spawn(|| app.open_database(&dir.display().to_string()));
            let b = s.spawn(|| app.open_database(&second.display().to_string()));
            a.join().unwrap().unwrap();
            b.join().unwrap().unwrap();
        });
        let info = app.call("database_info", Value::Null).unwrap();
        assert!(info["games"] == 2 || info["games"] == 0, "{info}");
        std::fs::remove_dir_all(&dir).unwrap();
        std::fs::remove_dir_all(&second).unwrap();
    }

    #[test]
    fn paths_must_be_full_and_name_the_right_thing() {
        let app = App::new();
        let err = |command: &str, args: Value| app.call(command, args).unwrap_err();
        // Relative to wherever the program started: refused, not created
        // there.
        for path in ["games", "./games", "../games", "~games", ""] {
            let e = err("open_database", json!({ "path": path, "create": true }));
            assert!(
                e.contains("full path") || e.contains("No path"),
                "{path}: {e}"
            );
            assert!(!Path::new(path).join("games.sqlite").exists());
        }
        // `~` is the home folder.
        let home = std::env::home_dir().unwrap();
        assert_eq!(full_path("~").unwrap(), home);
        assert_eq!(full_path("~/a/b").unwrap(), home.join("a/b"));
        // A new database goes in a new or empty folder only.
        let dir = scratch("paths");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("notes.txt"), "mine").unwrap();
        let e = err("open_database", json!({ "path": dir, "create": true }));
        assert!(e.contains("not an empty folder"), "{e}");
        assert!(!dir.join("games.sqlite").exists());
        let db = dir.join("db");
        std::fs::create_dir_all(&db).unwrap();
        std::fs::write(db.join(".DS_Store"), "").unwrap();
        open(&app, &db);
        // Imports read plain files only: not folders, pipes or devices.
        let e = err("import_pgn", json!({ "path": dir }));
        assert!(e.contains("is not a file"), "{e}");
        let e = err("import_pgn", json!({ "path": "notes.txt" }));
        assert!(e.contains("full path"), "{e}");
        let e = err("import_pgn", json!({ "path": dir.join("missing.pgn") }));
        assert!(e.contains("missing.pgn"), "{e}");
        #[cfg(unix)]
        {
            let e = err("import_pgn", json!({ "path": "/dev/zero" }));
            assert!(e.contains("is not a file"), "{e}");
        }
        // Saving text follows the same rule as every other file.
        let e = err("save_text", json!({ "path": "saved.pgn", "text": "x" }));
        assert!(e.contains("full path"), "{e}");
        assert!(!Path::new("saved.pgn").exists());
        let saved = dir.join("saved.pgn");
        app.call("save_text", json!({ "path": saved, "text": "1. e4 *\n" }))
            .unwrap();
        assert_eq!(std::fs::read_to_string(&saved).unwrap(), "1. e4 *\n");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn analyses_started_together_leave_only_the_last_running() {
        let app = Arc::new(App::new());
        let started = Instant::now();
        std::thread::scope(|s| {
            let long: Vec<_> = (0..6)
                .map(|_| {
                    let app = Arc::clone(&app);
                    s.spawn(move || {
                        app.call(
                            "analyse",
                            json!({ "fen": Position::STARTPOS_FEN, "ms": 20_000 }),
                        )
                    })
                })
                .collect();
            // Each new analysis stops the one before; a short one stops
            // the last of them. (Repeated in case a thread started late.)
            while !long.iter().all(|t| t.is_finished()) {
                assert!(started.elapsed() < Duration::from_secs(10));
                std::thread::sleep(Duration::from_millis(200));
                app.call(
                    "analyse",
                    json!({ "fen": Position::STARTPOS_FEN, "ms": 50 }),
                )
                .unwrap();
            }
            for t in long {
                t.join().unwrap().unwrap();
            }
        });
    }

    #[test]
    fn databases_merge_and_export() {
        let (a, b) = (scratch("merge-a"), scratch("merge-b"));
        let app = App::new();
        open(&app, &a);
        app.call(
            "import_pgn_text",
            json!({ "name": "a.pgn", "text": pgn_games(3, "A") }),
        )
        .unwrap();
        open(&app, &b);
        app.call(
            "import_pgn_text",
            json!({ "name": "b.pgn", "text": pgn_games(2, "A") }),
        )
        .unwrap();
        app.call(
            "import_pgn_text",
            json!({ "name": "b.pgn", "text": pgn_games(2, "B") }),
        )
        .unwrap();
        // Merging a into the open database b: A 0 and A 1 are already there.
        let report = app.call("merge_database", json!({ "path": a })).unwrap();
        assert_eq!(report["games"], 1, "{report}");
        assert_eq!(report["duplicates"], 2, "{report}");
        assert_eq!(report["database"]["games"], 5, "{report}");
        assert!(app.call("merge_database", json!({ "path": b })).is_err());
        let out = a.join("all.pgn");
        let done = app.call("export_database", json!({ "path": out })).unwrap();
        assert_eq!(done["games"], 5);
        let text = std::fs::read_to_string(&out).unwrap();
        assert_eq!(text.matches("[White ").count(), 5);
        app.call("close_database", Value::Null).unwrap();
        std::fs::remove_dir_all(&a).unwrap();
        std::fs::remove_dir_all(&b).unwrap();
    }

    #[test]
    fn pgn_text_is_read_as_a_tree() {
        let app = App::new();
        let pgn = "[White \"W\"]\n[Black \"B\"]\n\n1. e4 $1 {Best} e5 (1... c5 2. Nf3) 2. Nf3 *";
        let r = app.call("parse_pgn", json!({ "text": pgn })).unwrap();
        let game = &r["games"][0];
        assert_eq!(game["tags"][0][1], "W");
        let nodes = game["nodes"].as_array().unwrap();
        assert_eq!(nodes.len(), 5, "{game}");
        assert_eq!(nodes[0]["san"], "e4");
        assert_eq!(nodes[0]["nags"][0], 1);
        assert_eq!(nodes[0]["comment"], "Best");
        assert_eq!(game["intro"], "");
        // c5 is a sibling of e5, both after e4.
        assert_eq!(nodes[1]["parent"], nodes[0]["id"]);
        assert_eq!(nodes[2]["parent"], nodes[0]["id"]);
        assert_eq!(nodes[2]["san"], "c5");
        assert!(r["games"][0]["errors"].as_array().unwrap().is_empty());
        // What is said before the first move is not about that move.
        let r = app
            .call("parse_pgn", json!({ "text": "{Before} 1. e4 {After} *" }))
            .unwrap();
        assert_eq!(r["games"][0]["intro"], "Before");
        assert_eq!(r["games"][0]["nodes"][0]["comment"], "After");
    }

    #[test]
    fn a_stored_game_opens_with_its_comments_and_variations() {
        let dir = std::env::temp_dir().join(format!("sq-app-annotated-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let app = App::new();
        app.call("open_database", json!({ "path": dir, "create": true }))
            .unwrap();
        let text = "[White \"A\"]\n[Black \"B\"]\n[Result \"*\"]\n\n1. e4 {Best} e5 (1... c5 {Sicilian}) 2. Nf3 *\n\n\
                    [White \"C\"]\n[Black \"D\"]\n[Result \"*\"]\n\n1. d4 d5 *\n";
        app.call(
            "import_pgn_text",
            json!({ "name": "two.pgn", "text": text }),
        )
        .unwrap();
        let g = app.call("load_game", json!({ "id": 1 })).unwrap();
        assert_eq!(g["moves"].as_array().unwrap().len(), 3);
        let nodes = g["annotated"]["nodes"].as_array().unwrap();
        assert_eq!(nodes.len(), 4, "{g}");
        assert_eq!(nodes[0]["comment"], "Best");
        assert!(nodes.iter().any(|n| n["comment"] == "Sicilian"));
        // The game says which database it is from, as `database_info` does.
        let info = app.call("database_info", json!({})).unwrap();
        assert_eq!(g["db_path"], info["path"]);
        // A plain game has nothing more to say than its moves.
        let plain = app.call("load_game", json!({ "id": 2 })).unwrap();
        assert!(plain["annotated"].is_null());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
