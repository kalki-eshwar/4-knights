//! Chess rules for 4 Knights.
//!
//! Board representation, legal move generation (standard chess and Chess960),
//! FEN, SAN and UCI notation, Zobrist hashing, and how games end (see
//! [`ending`]). Everything here is written in-house so the product can stay
//! closed source.

pub mod attacks;
mod bitboard;
pub mod ending;
mod fen;
mod movegen;
mod perft;
mod position;
mod san;
mod types;
mod zobrist;

pub use bitboard::Bitboard;
pub use ending::{Ending, Game, GameResult, PlayError, Termination, can_checkmate};
pub use fen::FenError;
pub use movegen::MoveList;
pub use perft::{perft, perft_divide};
pub use position::{CastleSide, Castling, Outcome, Position};
pub use san::SanError;
pub use types::{Color, Move, Piece, Role, Square};
