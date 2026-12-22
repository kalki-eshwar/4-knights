//! Built-in engine for 4Knights.
//!
//! A small, dependency-free engine that runs everywhere the core runs
//! (including iOS, where external engine processes are not allowed):
//! hand-written evaluation, iterative-deepening alpha-beta with quiescence
//! search, bot strength levels for casual play, and an exact mate solver
//! used to verify tactics puzzles. Strong analysis uses external UCI
//! engines (Stockfish, Lc0) as separate processes; this is the fallback and
//! the sparring partner.

mod bot;
mod eval;
mod mate;
mod search;

pub use bot::{BOT_LEVELS, bot_move};
pub use eval::evaluate;
pub use mate::{longest_defence, mate_in, mate_length, mates_within};
pub use search::{Limits, Score, SearchInfo, search, search_reporting};
