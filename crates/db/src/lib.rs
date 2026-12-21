//! Game database for 4Knights.
//!
//! A database is a directory holding:
//! - `games.sqlite`: headers (with interned player, event and site names),
//!   the main line of every game at about one byte per move (see
//!   `encode`), and the original text of annotated games;
//! - `meta2.bin`: ten bytes per game (result, Elos, year, ECO code) kept
//!   in memory for fast aggregation and header searches; it is a cache and
//!   is rebuilt if out of step;
//! - `positions/*.idx`: segments of the position index, mapping the
//!   Zobrist hash of every position in the first 40 plies of each game to
//!   the games that reach it and the move played next.

mod db;
mod encode;
mod error;
mod headers;
mod import;
mod index;
mod meta;
mod names;
mod query;
mod schema;
mod tree;

pub use db::{Database, GameRecord, Stats};
pub use encode::{decode_moves, decode_moves_checked, encode_move};
pub use error::{Error, Result};
pub use headers::{GameHeader, SortBy};
pub use import::{ImportOptions, ImportStats};
pub use index::INDEX_PLIES;
pub use meta::GameResult;
pub use names::normalize_name;
pub use query::{Material, Query, SearchMethod, SearchResult};
pub use tree::{Tree, TreeMove, TreeSource};
