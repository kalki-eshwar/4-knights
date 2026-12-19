//! FEN reading and writing, including Shredder-FEN and X-FEN castling
//! fields for Chess960.

use std::fmt;
use std::fmt::Write as _;

use crate::bitboard::Bitboard;
use crate::position::{CastleSide, Position};
use crate::types::{Color, Piece, Role, Square};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FenError {
    Board,
    Turn,
    Castling,
    EnPassant,
    Counters,
    Kings,
    PawnsOnBackRank,
    OppositeCheck,
    /// More pawns or pieces than a game can have: over eight pawns or
    /// sixteen pieces a side, or more promoted pieces than missing pawns.
    Material,
}

impl fmt::Display for FenError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            FenError::Board => "invalid piece placement",
            FenError::Turn => "invalid side to move",
            FenError::Castling => "invalid castling rights",
            FenError::EnPassant => "invalid en passant square",
            FenError::Counters => "invalid move counters",
            FenError::Kings => "each side needs exactly one king",
            FenError::PawnsOnBackRank => "pawns on the first or last rank",
            FenError::OppositeCheck => "the side not to move is in check",
            FenError::Material => "more pieces than a game can have",
        })
    }
}

impl std::error::Error for FenError {}

impl Position {
    /// Parses a FEN. Castling may be given as `KQkq`, X-FEN or Shredder-FEN
    /// file letters. The move counters may be omitted.
    pub fn from_fen(fen: &str) -> Result<Position, FenError> {
        let mut fields = fen.split_ascii_whitespace();
        let board = fields.next().ok_or(FenError::Board)?;
        let mut pos = Position::empty();
        parse_board(&mut pos, board)?;

        pos.turn = match fields.next() {
            None | Some("w") | Some("W") => Color::White,
            Some("b") | Some("B") => Color::Black,
            Some(_) => return Err(FenError::Turn),
        };

        for color in Color::ALL {
            if pos.pieces(color, Role::King).count() != 1 {
                return Err(FenError::Kings);
            }
            if !material_is_possible(&pos, color) {
                return Err(FenError::Material);
            }
        }
        let back_ranks = Bitboard::rank(0) | Bitboard::rank(7);
        if (pos.by_role(Role::Pawn) & back_ranks).any() {
            return Err(FenError::PawnsOnBackRank);
        }
        if pos.is_attacked(pos.king(!pos.turn), pos.turn, pos.occupied()) {
            return Err(FenError::OppositeCheck);
        }

        let file_letters = parse_castling(&mut pos, fields.next().unwrap_or("-"))?;
        pos.chess960 = file_letters || castling_is_nonstandard(&pos);

        match fields.next() {
            None | Some("-") => {}
            Some(field) => {
                let ep = Square::parse(field).ok_or(FenError::EnPassant)?;
                // Keep it only when a legal capture exists, so equal positions
                // compare (and hash) equal.
                let ep_rank = if pos.turn.is_white() { 5 } else { 2 };
                if ep.rank() == ep_rank {
                    // The pawn just passed over `ep` from the square behind
                    // it, so both must be empty; otherwise the "capture"
                    // would land on a piece (even a king).
                    let origin = ep.offset(0, pos.turn.forward()).expect("on board");
                    if pos.occupied().contains(ep) || pos.occupied().contains(origin) {
                        return Err(FenError::EnPassant);
                    }
                }
                if ep.rank() == ep_rank && pos.any_legal_ep(ep) {
                    let pawn_sq = ep.offset(0, -pos.turn.forward()).expect("on board");
                    if pos.pieces(!pos.turn, Role::Pawn).contains(pawn_sq) {
                        pos.ep_square = Some(ep);
                    }
                }
            }
        }

        if let Some(h) = fields.next() {
            pos.halfmoves = h.parse().map_err(|_| FenError::Counters)?;
        }
        if let Some(f) = fields.next() {
            pos.fullmoves = f.parse::<u32>().map_err(|_| FenError::Counters)?.max(1);
        }

        pos.hash = pos.compute_hash();
        Ok(pos)
    }

    /// The piece-placement field of the FEN.
    pub fn board_fen(&self) -> String {
        let mut s = String::with_capacity(64);
        for rank in (0..8).rev() {
            let mut empty = 0;
            for file in 0..8 {
                match self.piece_at(Square::from_coords(file, rank)) {
                    Some(p) => {
                        if empty > 0 {
                            s.push((b'0' + empty) as char);
                            empty = 0;
                        }
                        s.push(p.char());
                    }
                    None => empty += 1,
                }
            }
            if empty > 0 {
                s.push((b'0' + empty) as char);
            }
            if rank > 0 {
                s.push('/');
            }
        }
        s
    }

    /// Castling field in X-FEN: `KQkq` letters when the rook is the
    /// outermost one on its side, the rook's file letter otherwise.
    pub fn castling_fen(&self) -> String {
        let mut s = String::new();
        for color in Color::ALL {
            for side in CastleSide::ALL {
                let Some(file) = self.castling.rook_file(color, side) else {
                    continue;
                };
                let c = if outermost_rook(self, color, side) == Some(file) {
                    match side {
                        CastleSide::King => 'k',
                        CastleSide::Queen => 'q',
                    }
                } else {
                    (b'a' + file) as char
                };
                s.push(if color.is_white() {
                    c.to_ascii_uppercase()
                } else {
                    c
                });
            }
        }
        if s.is_empty() {
            s.push('-');
        }
        s
    }

    pub fn to_fen(&self) -> String {
        let mut s = self.board_fen();
        s.push(' ');
        s.push(if self.turn.is_white() { 'w' } else { 'b' });
        s.push(' ');
        s.push_str(&self.castling_fen());
        s.push(' ');
        match self.ep_square {
            Some(ep) => {
                let _ = write!(s, "{ep}");
            }
            None => s.push('-'),
        }
        let _ = write!(s, " {} {}", self.halfmoves, self.fullmoves);
        s
    }
}

fn parse_board(pos: &mut Position, board: &str) -> Result<(), FenError> {
    let mut rank: i32 = 7;
    let mut file: i32 = 0;
    for c in board.chars() {
        match c {
            '/' => {
                if file != 8 || rank == 0 {
                    return Err(FenError::Board);
                }
                rank -= 1;
                file = 0;
            }
            '1'..='8' => {
                file += c as i32 - '0' as i32;
                if file > 8 {
                    return Err(FenError::Board);
                }
            }
            _ => {
                let piece = Piece::from_char(c).ok_or(FenError::Board)?;
                if file >= 8 {
                    return Err(FenError::Board);
                }
                pos.put(Square::from_coords(file as u8, rank as u8), piece);
                file += 1;
            }
        }
    }
    if rank != 0 || file != 8 {
        return Err(FenError::Board);
    }
    Ok(())
}

/// At most eight pawns, and no more promoted pieces (beyond one queen, two
/// rooks, two knights and one bishop on each colour of square, as bishops
/// never change colour) than pawns gone. Real games stay within 218 legal
/// moves a position; arbitrary piles of queens do not, and would overflow
/// the move list.
fn material_is_possible(pos: &Position, color: Color) -> bool {
    let count = |role| pos.pieces(color, role).count();
    let bishops = pos.pieces(color, Role::Bishop);
    let light = (bishops & Bitboard::LIGHT_SQUARES).count();
    let dark = (bishops & !Bitboard::LIGHT_SQUARES).count();
    let promoted = count(Role::Queen).saturating_sub(1)
        + count(Role::Rook).saturating_sub(2)
        + light.saturating_sub(1)
        + dark.saturating_sub(1)
        + count(Role::Knight).saturating_sub(2);
    count(Role::Pawn) + promoted <= 8
}

fn outermost_rook(pos: &Position, color: Color, side: CastleSide) -> Option<u8> {
    let rank = color.back_rank();
    let king = pos.pieces(color, Role::King).first()?;
    if king.rank() != rank {
        return None;
    }
    let rooks = pos.pieces(color, Role::Rook) & Bitboard::rank(rank);
    let found = match side {
        CastleSide::King => rooks.into_iter().filter(|r| r.file() > king.file()).last(),
        CastleSide::Queen => rooks.into_iter().find(|r| r.file() < king.file()),
    };
    found.map(Square::file)
}

/// Returns whether file letters were used (Shredder-FEN / X-FEN).
fn parse_castling(pos: &mut Position, field: &str) -> Result<bool, FenError> {
    if field == "-" {
        return Ok(false);
    }
    let mut file_letters = false;
    for c in field.chars() {
        let color = if c.is_ascii_uppercase() {
            Color::White
        } else {
            Color::Black
        };
        let rank = color.back_rank();
        let king = pos.king(color);
        if king.rank() != rank {
            return Err(FenError::Castling);
        }
        let (side, file) = match c.to_ascii_lowercase() {
            'k' => (
                CastleSide::King,
                outermost_rook(pos, color, CastleSide::King).ok_or(FenError::Castling)?,
            ),
            'q' => (
                CastleSide::Queen,
                outermost_rook(pos, color, CastleSide::Queen).ok_or(FenError::Castling)?,
            ),
            f @ 'a'..='h' => {
                file_letters = true;
                let file = f as u8 - b'a';
                if !pos
                    .pieces(color, Role::Rook)
                    .contains(Square::from_coords(file, rank))
                    || file == king.file()
                {
                    return Err(FenError::Castling);
                }
                let side = if file > king.file() {
                    CastleSide::King
                } else {
                    CastleSide::Queen
                };
                (side, file)
            }
            _ => return Err(FenError::Castling),
        };
        pos.castling.set(color, side, Some(file));
    }
    Ok(file_letters)
}

fn castling_is_nonstandard(pos: &Position) -> bool {
    Color::ALL.into_iter().any(|color| {
        let king_file = pos.king(color).file();
        CastleSide::ALL
            .into_iter()
            .any(|side| match pos.castling.rook_file(color, side) {
                None => false,
                Some(file) => {
                    let standard_rook = match side {
                        CastleSide::King => 7,
                        CastleSide::Queen => 0,
                    };
                    king_file != 4 || file != standard_rook
                }
            })
    })
}
