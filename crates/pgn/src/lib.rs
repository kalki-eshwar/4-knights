//! PGN for 4 Knights: a streaming zero-copy reader driven by a visitor,
//! an editable game tree with variations, comments and NAGs, and a writer
//! that produces standard export-format PGN.

mod game;
mod reader;
mod text;
mod writer;

pub use game::{Game, GameBuilder, Node, NodeId};
pub use reader::{Reader, Visitor};
pub use text::{decode_text, parse_san_lenient};

/// Reads every game in a PGN text.
pub fn read_games(pgn: &str) -> Vec<Game> {
    let mut reader = Reader::new(pgn.as_bytes());
    let mut games = Vec::new();
    let mut builder = GameBuilder::new();
    while let Some(game) = reader.read_game(&mut builder) {
        games.push(game);
    }
    games
}

/// The standard spelling of a game result found in a file ("1/2" and
/// "½-½" are draws), or `None` if it is not a result.
pub fn normalize_result(result: &str) -> Option<&'static str> {
    match result.trim() {
        "1-0" => Some("1-0"),
        "0-1" => Some("0-1"),
        "1/2-1/2" | "1/2" | "½-½" => Some("1/2-1/2"),
        "*" => Some("*"),
        _ => None,
    }
}

/// Maps the classic move-suffix annotations to their NAG numbers.
pub fn suffix_to_nag(suffix: &[u8]) -> Option<u8> {
    match suffix {
        b"!" => Some(1),
        b"?" => Some(2),
        b"!!" => Some(3),
        b"??" => Some(4),
        b"!?" => Some(5),
        b"?!" => Some(6),
        _ => None,
    }
}
